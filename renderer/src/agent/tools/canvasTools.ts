import { CANVAS_ARTIFACT_TYPES } from '@/services/agentTypes';
import { formatToolCount } from '@/utils/format';
import { t } from '@/i18n/index';
import { inferMediaType } from '../../utils/mediaType.ts';
import { selectedNodeMedia, mediaSourcePath } from '../../utils/nodeMedia.ts';
import {
  executeAgentActions,
  getAgentCanvasSnapshot,
  layoutAgentCanvasNodes,
  manageAgentCanvasSection,
} from '@/services/agent/agentCanvasExecutor';
import type { AgentAction, AgentActionRequest, JsonObject } from '@/services/agentTypes';
import { registerAgentTool } from '../core/toolRegistry';
import type { AgentToolContext, CanvasActionToolInput } from '../core/types';
import { assertAgentProject } from '@/services/agentProjectIdentity';
import { agentNodeAliasMaps } from '@/services/agentCanvasSnapshot';
import { store as projectStore } from '@/store/projectStore';
import { settingsStore } from '@/store/settingsStore';
import { setSelectedNodeIds } from '@/store/nodeStore';
import { redoCanvas, undoCanvas } from '@/store/canvasHistoryStore';
import actionContract from '@/config/agent-action-contract.json';
import { validateAgentActionShape } from '@/services/agent/agentActionValidator';
import { buildAgentActionSchema, flattenAgentActionSchema, normalizeAgentActions } from './agentProtocol';
import { canvasWriteFenceConflict, canvasWriteFenceFingerprint } from '@/utils/canvasMutationFingerprint.ts';
import { desktopApi } from '@/services/desktopApi';
import { videoContactSheet } from '@/utils/videoContactSheet';
import { separateCanvasVideoAudio } from '@/services/canvasVideoAudioService';
import type { AgentSectionInput } from '@/services/agentCanvasSections';

function imageDataUrl(bytes: ArrayBuffer) {
  const data = new Uint8Array(bytes);
  let binary = '';
  for (let offset = 0; offset < data.length; offset += 0x8000) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 0x8000));
  }
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

const generationActions = new Set(['start_generation']);
// 模型只看到这份白名单中的 Action。完整存储契约可以包含内部动作，
// 但不会因为存在于 JSON 文件中就自动暴露给 Agent。

function assertContextProject(context: AgentToolContext) {
  return assertAgentProject(context.projectKey, context.projectInstanceId, context.projectGeneration);
}

function assertCanvasWriteFence(context: AgentToolContext) {
  assertContextProject(context);
  const { expectedCanvasFingerprint } = context.run;
  if (canvasWriteFenceConflict(expectedCanvasFingerprint, projectStore.project)) {
    const error = new Error(t('tool.feedback.canvas.conflict'));
    error.name = 'AgentCanvasRevisionConflictError';
    throw error;
  }
}

function advanceCanvasWriteFence(context: AgentToolContext) {
  context.run.expectedCanvasFingerprint = canvasWriteFenceFingerprint(projectStore.project);
}

function focusedActionSchema(types: string[]) {
  return flattenAgentActionSchema(buildAgentActionSchema(actionContract, { allowedTypes: types }));
}

/**
 * 工具回执里给用户看的节点名。模型传进来的可能是别名或真实 ID，
 * 但 UI 绝不能把 UUID 直接摊给用户，所以统一解析成画布上显示的那个名字。
 */
function nodeSummaryLabel(rawId: unknown) {
  const raw = String(rawId || '').trim();
  if (!raw) return t('tool.feedback.canvas.noNode');
  const nodes = projectStore.project.nodes || [];
  const aliasMap = agentNodeAliasMaps(nodes).aliasMap;
  const nodeId = String(aliasMap[raw.toUpperCase()] || raw);
  const node = nodes.find((item: { id: string }) => String(item.id) === nodeId) as Record<string, any> | undefined;
  if (!node) return t('tool.feedback.canvas.missingNode');
  const outputs = Array.isArray(node.generatedOutputs) ? node.generatedOutputs : [];
  return String(
    outputs.at(-1)?.fileName || node.uploadedFile?.name || node.title || node.type || t('tool.feedback.canvas.unnamed'),
  );
}

/** 读取类工具用真实快照条目数量描述产出，界面才不会出现没有结果的"已运行"。 */
function snapshotDisplay(result: any) {
  const parts = [
    [result?.nodes, 'nodes'],
    [result?.edges, 'edges'],
    [result?.tasks, 'tasks'],
  ] as Array<[unknown, 'nodes' | 'edges' | 'tasks']>;
  const counted = parts
    .map(([value, label]) => ({ total: Array.isArray(value) ? value.length : 0, label }))
    .filter((item) => item.total > 0)
    .map((item) => formatToolCount(item.label, item.total));
  return counted.length ? { summary: counted.join(' · ') } : undefined;
}

async function executeFocusedAction(input: JsonObject, context: AgentToolContext) {
  assertCanvasWriteFence(context);
  return executeActions({ actions: [input as AgentAction] }, context);
}

async function executeActions(input: CanvasActionToolInput, context: AgentToolContext) {
  // 工具层采用“有效动作保留、无效动作跳过”的局部成功语义。这样模型修复
  // 单个坏 Action 时不会重复创建前面已经成功的节点。
  // A focused tool call contains one action, so using only the run id would
  // assign every independent create in the run the same fallback tempId.
  // turnId includes the native tool call id: retries of the same call remain
  // idempotent while separate calls receive separate identities.
  const actions = normalizeAgentActions(input.actions, context.turnId);
  const checked = actions.map((action, index) => ({ action, index, validation: validateAgentActionShape(action) }));
  const valid = checked.filter((item) => item.validation.valid);
  const skipped = checked
    .filter((item) => !item.validation.valid)
    .map((item) => ({
      index: item.index,
      type: item.action.type,
      applied: false,
      error: item.validation.error,
    }));
  // 细粒度工具共享这个执行入口；其中启动生成由独立的
  // media_generation 工具暴露，避免付费动作伪装成普通画布修改。
  const hasMedia = valid.some(({ action }) => generationActions.has(action.type));
  if (!valid.length) {
    return {
      success: false,
      complete: false,
      appliedCount: 0,
      skippedCount: skipped.length,
      error: skipped.map((item) => item.error).join('；') || t('tool.feedback.canvas.noActions'),
      actionResults: skipped,
    };
  }
  const request: AgentActionRequest = {
    actions: valid.map((item) => item.action),
    title: input.title || (hasMedia ? t('tool.feedback.canvas.generation') : t('tool.feedback.canvas.operation')),
    ...(input.autoLayout === undefined ? {} : { autoLayout: input.autoLayout }),
    ...(input.selectCreated === undefined ? {} : { selectCreated: input.selectCreated }),
    source: `typescript-agent:${context.requestId}`,
    projectKey: context.projectKey,
    projectInstanceId: context.projectInstanceId,
    projectGeneration: context.projectGeneration,
    conversationId: context.conversationId,
    runId: context.requestId,
  };
  const result = await executeAgentActions(request);
  if (result.success) advanceCanvasWriteFence(context);
  const actionResults = [
    ...skipped,
    ...(result.actionResults || []).map((item) => ({
      ...item,
      index: valid[Number(item.index) || 0]?.index ?? item.index,
    })),
  ].sort((a, b) => Number(a.index) - Number(b.index));
  return {
    ...result,
    success: Number(result.appliedCount || 0) > 0,
    complete: skipped.length === 0 && result.complete === true,
    partial: skipped.length > 0 || result.partial === true,
    skippedCount: skipped.length + Number(result.skippedCount || 0),
    actionResults,
  };
}

export function registerCanvasTools(): void {
  registerAgentTool({
    id: 'canvas_list_nodes',
    icon: 'grid',
    title: t('tool.title.canvas_list_nodes'),
    description:
      '浏览画布节点索引、连线摘要、任务状态和稳定别名；artifactType 可只看 character 人物、scene 场景、storyboard 分镜、prop 道具、voice 配音、music 音乐、soundEffect 音效或 other 未分类/其他节点。过滤时返回该类当前视图并省略无关素材库及历史记录，不使用 sinceRevision 差量；timeline 按显式分段组织。需要完整素材库 assets/materials 时用不带 artifactType 的 full 视图。写操作前先建立当前 revision 基线。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: ['summary', 'timeline', 'selection', 'full'] },
        artifactType: { type: 'string', enum: [...CANVAS_ARTIFACT_TYPES] },
        sinceRevision: { type: 'number' },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => [String(input.view || 'summary'), input.artifactType].filter(Boolean).join(' · '),
    summarizeResult: snapshotDisplay,
    execute: (input, context) => {
      assertContextProject(context);
      const snapshot = getAgentCanvasSnapshot(input);
      advanceCanvasWriteFence(context);
      return snapshot;
    },
  });

  registerAgentTool({
    id: 'canvas_get_node',
    icon: 'search',
    title: t('tool.title.canvas_get_node'),
    description:
      '按真实节点 ID、稳定别名或语义 ID读取一个节点及其一跳上下游、相关连线和任务。用于局部核验，避免重复读取完整画布。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      properties: { nodeId: { type: 'string' } },
      additionalProperties: false,
    },
    summarizeInput: (input) => nodeSummaryLabel(input.nodeId),
    summarizeResult: snapshotDisplay,
    execute: (input, context) => {
      assertContextProject(context);
      const raw = String(input.nodeId || '').trim();
      const aliasMap = agentNodeAliasMaps(projectStore.project.nodes || []).aliasMap;
      const nodeId = String(aliasMap[raw.toUpperCase()] || raw);
      const snapshot = getAgentCanvasSnapshot({ view: 'working', nodeIds: [nodeId] });
      advanceCanvasWriteFence(context);
      return snapshot;
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_media_frame',
    icon: 'film',
    title: t('tool.title.canvas_media_frame'),
    description:
      '读取画布视频节点或本地视频文件路径，在指定时间点用 FFmpeg 抽帧。nodeId 与 filePath 二选一；一次最多 24 个时间点。多时间点概览优先传 outputMode=contact_sheet，将帧拼成一张紧凑图片并逐格标秒数；需要检查单帧细节时用 frames（省略时的默认值）逐张返回。仅根据实际返回的画面判断内容。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      required: ['timesSec'],
      properties: {
        nodeId: { type: 'string', description: '画布视频节点 ID；与 filePath 二选一。' },
        filePath: { type: 'string', description: '本地视频文件的绝对路径；与 nodeId 二选一。' },
        timesSec: {
          type: 'array',
          description: '要查看的秒数，1 至 24 个非负时间点。',
          minItems: 1,
          maxItems: 24,
          items: { type: 'number', minimum: 0 },
        },
        outputMode: {
          type: 'string',
          enum: ['frames', 'contact_sheet'],
          description:
            '多时间点概览优先选 contact_sheet：拼接成一张紧凑图片，每格标注秒数。需要辨认单帧细节时选 frames，逐张返回；省略时默认 frames。',
        },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) =>
      `${input.filePath ? String(input.filePath).split(/[\\/]/).at(-1) : nodeSummaryLabel(input.nodeId)} @ ${Array.isArray(input.timesSec) ? input.timesSec.join(', ') : ''}s`,
    execute: async (input, context) => {
      assertContextProject(context);
      const rawNodeId = String(input.nodeId || '').trim();
      const filePath = String(input.filePath || '').trim();
      if (Boolean(rawNodeId) === Boolean(filePath))
        return { success: false, error: t('tool.feedback.canvas.videoSourceRequired') };
      let nodeId = '';
      let source = filePath;
      let displayName = filePath.split(/[\\/]/).at(-1) || 'video';
      if (filePath) {
        if (!/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(filePath) || /^(?:https?:|blob:|data:)/i.test(filePath)) {
          return { success: false, error: t('tool.feedback.canvas.invalidVideoPath') };
        }
        if (inferMediaType(filePath) !== 'video') return { success: false, error: t('tool.feedback.canvas.notVideo') };
      } else {
        const aliasMap = agentNodeAliasMaps(projectStore.project.nodes || []).aliasMap;
        nodeId = String(aliasMap[rawNodeId.toUpperCase()] || rawNodeId);
        const node = (projectStore.project.nodes || []).find((item: any) => String(item.id) === nodeId) as
          | Record<string, any>
          | undefined;
        if (!node || node.archived) return { success: false, error: t('tool.feedback.canvas.missingVideoNode') };
        const candidate = selectedNodeMedia(node, projectStore.project) || node;
        source = mediaSourcePath(candidate);
        if (!source) return { success: false, error: t('tool.feedback.canvas.noVideoFile') };
        if (inferMediaType(candidate) !== 'video') return { success: false, error: t('tool.feedback.canvas.notVideo') };
        displayName = String(node.title || node.fileName || nodeId);
      }
      const times = [
        ...new Set(
          (Array.isArray(input.timesSec) ? input.timesSec : [])
            .map((value) => Number(value))
            .filter((value) => Number.isFinite(value) && value >= 0),
        ),
      ];
      if (!times.length) return { success: false, error: t('tool.feedback.canvas.noTimes') };
      const attachments: JsonObject[] = [];
      const frames: JsonObject[] = [];
      const previews: Array<{ seconds: number; dataUrl: string }> = [];
      for (const seconds of times) {
        try {
          const frame = await desktopApi.file.captureVideoFrameToProject(
            source,
            seconds,
            `agent-frame-${crypto.randomUUID()}-${seconds.toFixed(3)}.jpg`,
          );
          const path = String(frame?.filePath || frame?.path || '');
          if (!path) throw new Error(t('tool.feedback.frame.noFile'));
          const bytes = await desktopApi.file.readImagePreview(path, 1280);
          if (!bytes?.byteLength) throw new Error(t('tool.feedback.frame.unreadable'));
          const filename = `${displayName}-${seconds.toFixed(3)}s.jpg`;
          const dataUrl = imageDataUrl(bytes);
          previews.push({ seconds, dataUrl });
          if (input.outputMode !== 'contact_sheet')
            attachments.push({ type: 'file', mime: 'image/jpeg', filename, url: dataUrl });
          frames.push({ seconds, filename, path });
        } catch (error) {
          frames.push({ seconds, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (!previews.length) return { success: false, nodeId, frames, error: t('tool.feedback.canvas.noFrames') };
      let contactSheetPath = '';
      let contactSheetWarning = '';
      if (input.outputMode === 'contact_sheet') {
        try {
          const dataUrl = await videoContactSheet(previews);
          attachments.push({
            type: 'file',
            mime: 'image/jpeg',
            filename: `${displayName}-contact-sheet.jpg`,
            url: dataUrl,
          });
          try {
            const sheet = await desktopApi.file.saveDataUrlToProject(
              dataUrl,
              `agent-contact-sheet-${crypto.randomUUID()}.jpg`,
            );
            contactSheetPath = String(sheet?.filePath || sheet?.path || '');
          } catch (error) {
            // The model still receives the assembled image; existing source-frame previews remain available to the user.
            contactSheetWarning = error instanceof Error ? error.message : String(error);
          }
        } catch (error) {
          return { success: false, nodeId, frames, error: error instanceof Error ? error.message : String(error) };
        }
      }
      return {
        success: true,
        nodeId,
        sourceFile: source,
        frames,
        outputMode: input.outputMode === 'contact_sheet' ? 'contact_sheet' : 'frames',
        ...(contactSheetPath ? { contactSheetPath } : {}),
        // 拼接图已交给模型，但没有落进工程：让模型知道文件缺失，而不是默认它已保存。
        ...(contactSheetWarning ? { warning: contactSheetWarning } : {}),
        evidence: '源视频帧；不含画布叠层或剪辑合成效果',
        __toolAttachments: attachments,
      };
    },
    // 抽帧是模型看得见、用户看不见的典型：把真实帧文件交给界面显示，用户才能核对 Agent 的依据。
    summarizeResult: (result: any) => {
      const frames = (Array.isArray(result?.frames) ? result.frames : []).filter((frame: any) => frame?.path);
      if (!frames.length) return undefined;
      return {
        summary: formatToolCount('frames', frames.length),
        previews: result?.contactSheetPath
          ? [{ path: String(result.contactSheetPath), label: `${frames.length} frames` }]
          : frames.map((frame: any) => ({
              path: String(frame.path),
              label: `${Number(frame.seconds).toFixed(1)}s`,
            })),
      };
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_media_image',
    icon: 'image',
    title: t('tool.title.canvas_media_image'),
    description:
      '读取画布节点的真实图片文件，按比例缩放后以图片附件返回给模型。用于判断图片画面内容、比对角色与场景一致性；不修改画布，不用文件名或路径猜测内容。一次最多读取 4 个节点，视频请用 canvas_media_frame。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      required: ['nodeIds'],
      properties: {
        nodeIds: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'string' } },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => (Array.isArray(input.nodeIds) ? input.nodeIds : []).map(nodeSummaryLabel).join('、'),
    execute: async (input, context) => {
      assertContextProject(context);
      const aliasMap = agentNodeAliasMaps(projectStore.project.nodes || []).aliasMap;
      const nodeIds = [
        ...new Set(
          (Array.isArray(input.nodeIds) ? input.nodeIds : [])
            .map((value) => String(aliasMap[String(value || '').toUpperCase()] || value || '').trim())
            .filter(Boolean),
        ),
      ];
      if (!nodeIds.length) return { success: false, error: t('tool.feedback.canvas.noNodes') };
      const nodes = projectStore.project.nodes || [];
      const images: JsonObject[] = [];
      const attachments: JsonObject[] = [];
      for (const nodeId of nodeIds) {
        const node = nodes.find((item: any) => String(item.id) === nodeId) as Record<string, any> | undefined;
        if (!node || node.archived) {
          images.push({ nodeId, error: t('tool.feedback.canvas.missingImageNode') });
          continue;
        }
        const candidate = selectedNodeMedia(node, projectStore.project) || node;
        const source = mediaSourcePath(candidate);
        if (!source) {
          images.push({ nodeId, error: t('tool.feedback.canvas.noImageFile') });
          continue;
        }
        if (inferMediaType(candidate) !== 'image') {
          images.push({ nodeId, path: source, error: t('tool.feedback.canvas.notImage') });
          continue;
        }
        try {
          const bytes = await desktopApi.file.readImagePreview(source, 1280);
          if (!bytes?.byteLength) throw new Error(t('tool.feedback.image.unreadable'));
          const filename = `${String(node.title || node.fileName || nodeId)}.jpg`;
          attachments.push({ type: 'file', mime: 'image/jpeg', filename, url: imageDataUrl(bytes) });
          images.push({ nodeId, filename, path: source });
        } catch (error) {
          images.push({ nodeId, path: source, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (!attachments.length) return { success: false, images, error: t('tool.feedback.canvas.noImages') };
      return {
        success: true,
        images,
        evidence: '节点真实输出图片的缩放预览；不含画布叠层、裁剪与标注效果',
        __toolAttachments: attachments,
      };
    },
    // 与抽帧同理：模型看到的像素必须能落到用户屏幕上，核验才有依据。
    summarizeResult: (result: any) => {
      const images = (Array.isArray(result?.images) ? result.images : []).filter(
        (item: any) => item?.path && !item?.error,
      );
      if (!images.length) return undefined;
      return {
        summary: formatToolCount('images', images.length),
        previews: images.map((item: any) => ({ path: String(item.path), label: String(item.filename || '') })),
      };
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_video_separate_audio',
    icon: 'waveform',
    title: t('tool.title.canvas_video_separate_audio'),
    description:
      '把一个画布视频节点的音轨分离为独立音频节点和去掉音轨的无声视频节点（本地 FFmpeg，免费，不需要模型）。返回新增的无声视频节点、音频节点及文件路径。若源视频没有音轨会返回明确错误；此时不要原样重试，按真实回执自行决定下一步。',
    effect: 'canvas_write',
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      properties: {
        nodeId: { type: 'string', description: '画布视频节点 ID 或稳定别名' },
        audioTitle: { type: 'string', description: '可选：独立音频节点标题' },
        mutedVideoTitle: { type: 'string', description: '可选：无声视频节点标题' },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => nodeSummaryLabel(input.nodeId),
    summarizeResult: (result: any) =>
      result?.success ? { summary: t('tool.feedback.canvas.audioSeparated') } : undefined,
    async execute(input, context) {
      assertCanvasWriteFence(context);
      const raw = String(input.nodeId || '').trim();
      const aliasMap = agentNodeAliasMaps(projectStore.project.nodes || []).aliasMap;
      const nodeId = String(aliasMap[raw.toUpperCase()] || raw);
      const node = (projectStore.project.nodes || []).find((item: any) => String(item.id) === nodeId && !item.archived);
      if (!node || node.type !== 'videoGeneration') {
        return { success: false, error: t('tool.feedback.canvas.missingVideoNode') };
      }
      try {
        const result = await separateCanvasVideoAudio(nodeId, {
          ...(typeof input.audioTitle === 'string' && input.audioTitle.trim()
            ? { audioTitle: input.audioTitle.trim() }
            : {}),
          ...(typeof input.mutedVideoTitle === 'string' && input.mutedVideoTitle.trim()
            ? { mutedVideoTitle: input.mutedVideoTitle.trim() }
            : {}),
        });
        advanceCanvasWriteFence(context);
        return result;
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  });

  registerAgentTool({
    id: 'canvas_focus_nodes',
    icon: 'cursor',
    title: t('tool.title.canvas_focus_nodes'),
    description:
      '按 canvas_list_nodes 返回的真实节点 ID或稳定别名选择并聚焦节点；这是瞬时 UI 操作，不修改项目。传空数组可清空选择。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      required: ['nodeIds'],
      properties: {
        nodeIds: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => formatToolCount('nodes', (input.nodeIds as string[] | undefined)?.length || 0),
    execute: (input, context) => {
      assertContextProject(context);
      const aliasMap = agentNodeAliasMaps(projectStore.project.nodes || []).aliasMap;
      const existing = new Set((projectStore.project.nodes || []).map((node: any) => String(node.id)));
      const resolved = ((input.nodeIds as string[] | undefined) || []).flatMap((value) => {
        const raw = String(value || '').trim();
        const id = String(aliasMap[raw.toUpperCase()] || raw);
        return existing.has(id) ? [id] : [];
      });
      setSelectedNodeIds(resolved);
      return {
        success: true,
        selectedNodeIds: [...new Set(resolved)],
        missingCount: ((input.nodeIds as string[] | undefined) || []).length - resolved.length,
      };
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_create_node',
    icon: 'plus',
    title: t('tool.title.canvas_create_node'),
    description: '创建一个生成节点，或把已有真实素材放回画布。成功回执中的 nodeIds 可直接用于后续连接。',
    effect: 'canvas_write',
    inputSchema: focusedActionSchema(['create_gen_node', 'place_asset_on_canvas']),
    summarizeInput: (input) => String(input.title || input.type || 'create node'),
    execute: executeFocusedAction,
  });

  registerAgentTool<AgentSectionInput>({
    id: 'canvas_manage_section',
    icon: 'shapes',
    title: t('tool.title.canvas_manage_section'),
    description:
      '管理画布分区：create 创建（nodeIds 可包住已有节点）；update 改名、位置、尺寸、自动排列；add_nodes 将节点加入分区并转移原归属；remove_nodes 移出；arrange 整理；delete 仅移除分区并保留内容节点。除 create 外必须传 sectionId。支持真实 ID、稳定别名和语义 ID，不允许嵌套分区。自动排列默认开启，关闭时保留节点位置并扩展边框包住成员。移动分区会一起移动其成员。返回实际分区尺寸与成员 ID，支持撤销。',
    effect: 'canvas_write',
    inputSchema: {
      type: 'object',
      required: ['operation'],
      properties: {
        operation: { type: 'string', enum: ['create', 'update', 'add_nodes', 'remove_nodes', 'arrange', 'delete'] },
        sectionId: { type: 'string' },
        nodeIds: { type: 'array', items: { type: 'string' } },
        title: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number', minimum: 240 },
        height: { type: 'number', minimum: 160 },
        autoLayout: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => input.title || nodeSummaryLabel(input.sectionId),
    execute: async (input, context) => {
      assertCanvasWriteFence(context);
      const result = await manageAgentCanvasSection({
        ...input,
        projectKey: context.projectKey,
        projectInstanceId: context.projectInstanceId,
        projectGeneration: context.projectGeneration,
      });
      if (result.success) advanceCanvasWriteFence(context);
      return result;
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_layout_nodes',
    icon: 'shapes',
    title: t('tool.title.canvas_layout_nodes'),
    description:
      '根据真实连线拓扑、显式分段和节点尺寸整理指定节点。代码只处理几何和碰撞，不从标题或关键词猜测制作语义。',
    effect: 'canvas_write',
    inputSchema: {
      type: 'object',
      required: ['nodeIds'],
      properties: {
        nodeIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        scope: { type: 'string', enum: ['selection', 'workflow', 'all'] },
        mode: { type: 'string', enum: ['workflow', 'horizontal', 'vertical', 'grid'] },
        includeConnected: { type: 'boolean' },
        avoidCollisions: { type: 'boolean' },
        x: { type: 'number' },
        y: { type: 'number' },
        gapX: { type: 'number' },
        gapY: { type: 'number' },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => formatToolCount('nodes', Array.isArray(input.nodeIds) ? input.nodeIds.length : 0),
    execute: async (input, context) => {
      assertCanvasWriteFence(context);
      const result = await layoutAgentCanvasNodes({
        ...input,
        projectKey: context.projectKey,
        projectInstanceId: context.projectInstanceId,
        projectGeneration: context.projectGeneration,
      });
      if (result.success) advanceCanvasWriteFence(context);
      return result;
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_update_node',
    icon: 'pencil',
    title: t('tool.title.canvas_update_node'),
    description:
      '更新生成配置、移动节点，或用 set_artifact_type 为任意已有节点标注 character/scene/prop/storyboard/voice/music/soundEffect/other。只提交需要变化的字段。',
    effect: 'canvas_write',
    inputSchema: focusedActionSchema(['update_gen_config', 'set_artifact_type', 'move_node']),
    summarizeInput: (input) => nodeSummaryLabel(input.nodeId),
    execute: executeFocusedAction,
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_connect_nodes',
    icon: 'link',
    title: t('tool.title.canvas_connect_nodes'),
    description: '连接两个真实节点，并为特殊媒体输入明确指定 slot。返回真实 edgeIds 和受影响节点。',
    effect: 'canvas_write',
    inputSchema: focusedActionSchema(['connect_nodes']),
    summarizeInput: (input) => `${nodeSummaryLabel(input.source)} -> ${nodeSummaryLabel(input.target)}`,
    execute: executeFocusedAction,
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_delete_node',
    icon: 'trash',
    title: t('tool.title.canvas_delete_node'),
    description: '删除一个真实节点及相关连线。只有用户目标明确要求删除时使用。',
    effect: 'canvas_write',
    inputSchema: focusedActionSchema(['delete_node']),
    summarizeInput: (input) => nodeSummaryLabel(input.nodeId),
    execute: executeFocusedAction,
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_update_edge',
    icon: 'workflow',
    title: t('tool.title.canvas_update_edge'),
    description: '删除、启用或禁用一条真实连线。优先使用 edgeId；没有 edgeId 时使用 source 和 target。',
    effect: 'canvas_write',
    inputSchema: focusedActionSchema(['delete_edge', 'toggle_edge']),
    summarizeInput: (input) =>
      input.edgeId
        ? `连线 ${String(input.edgeId)}`
        : `${nodeSummaryLabel(input.source)} -> ${nodeSummaryLabel(input.target)}`,
    execute: executeFocusedAction,
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_start_generation',
    icon: 'play',
    title: t('tool.title.canvas_start_generation'),
    description: '启动一个已配置完整的生成节点。返回 taskId 后使用 inspect_tasks 核验真实状态，不要重复启动。',
    effect: 'media_generation',
    isAvailable: (context) => context.capabilities.nodeExecution && settingsStore.agentCanRunNodes === true,
    inputSchema: focusedActionSchema(['start_generation']),
    summarizeInput: (input) => nodeSummaryLabel(input.nodeId),
    execute: executeFocusedAction,
  });

  registerAgentTool({
    id: 'undo_canvas',
    icon: 'undo',
    title: t('tool.title.undo_canvas'),
    description:
      '撤销最近一次可撤销的画布操作，包括 Agent 批量动作。只在用户明确要求撤销或需要恢复刚才的误操作时调用。',
    effect: 'canvas_write',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    summarizeInput: () => 'undo',
    execute: (_input, context) => {
      assertCanvasWriteFence(context);
      const applied = undoCanvas();
      if (applied) advanceCanvasWriteFence(context);
      return { success: applied, applied, error: applied ? '' : t('tool.feedback.canvas.noUndo') };
    },
  });

  registerAgentTool({
    id: 'redo_canvas',
    icon: 'redo',
    title: t('tool.title.redo_canvas'),
    description: '恢复最近一次被撤销的画布操作。只在用户明确要求重做时调用。',
    effect: 'canvas_write',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    summarizeInput: () => 'redo',
    execute: (_input, context) => {
      assertCanvasWriteFence(context);
      const applied = redoCanvas();
      if (applied) advanceCanvasWriteFence(context);
      return { success: applied, applied, error: applied ? '' : t('tool.feedback.canvas.noRedo') };
    },
  });

  registerAgentTool({
    id: 'inspect_tasks',
    icon: 'task',
    title: t('tool.title.inspect_tasks'),
    description:
      '读取指定生成任务的当前真实状态。该工具不会等待或推测结果；complete=false 时不得构造依赖实际媒体输出的下游阶段。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: { taskIds: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    },
    execute: (input, context) => {
      assertContextProject(context);
      const snapshot = getAgentCanvasSnapshot({ view: 'summary' }) as JsonObject;
      const ids = new Set((input.taskIds as string[] | undefined) || []);
      const tasks = ((snapshot.tasks as JsonObject[] | undefined) || []).filter(
        (task) => !ids.size || ids.has(String(task.id)),
      );
      const foundIds = new Set(tasks.map((task) => String(task.id)));
      const missingTaskIds = [...ids].filter((id) => !foundIds.has(id));
      const success = missingTaskIds.length === 0;
      return {
        success,
        tasks,
        missingTaskIds,
        complete: success && tasks.length > 0 && tasks.every((task) => String(task.status) === 'completed'),
        error: success ? '' : t('tool.feedback.missingTasks', { ids: missingTaskIds.join(', ') }),
      };
    },
  });
}
