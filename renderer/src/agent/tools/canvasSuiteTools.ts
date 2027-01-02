import { t } from '@/i18n';
import { registerAgentTool } from '../core/toolRegistry';
import type { AgentToolContext, JsonObject } from '../core/types';
import { registerVideoStoryboardTools } from './videoStoryboardTools';
import { store, touchProject } from '@/store/projectStore';
import { addNode, deleteNodeById } from '@/store/nodeStore';
import { recordCanvasHistory } from '@/store/canvasHistoryStore';
import { getAvailableModelIdsByType, settingsStore } from '@/store/settingsStore';
import { assertAgentProject } from '@/services/agentProjectIdentity';
import { agentNodeAliasMaps } from '@/services/agentCanvasSnapshot';
import { canvasWriteFenceConflict, canvasWriteFenceFingerprint } from '@/utils/canvasMutationFingerprint';
import { isModelForType } from '@/domain/catalog/ModelCatalog';
import {
  MAX_STORYBOARD_SHOTS,
  STORYBOARD_SCRIPT_SUBTASK,
  STORYBOARD_SCRIPT_VIEW,
  normalizeStoryboardShots,
  pruneStoryboardRowEdges,
  storyboardShotSummary,
  type StoryboardShot,
} from '@/domain/graph/StoryboardScript';
import {
  MAX_BATCH_REFERENCE_COLUMNS,
  MAX_BATCH_ROWS,
  batchRowColumnReferences,
  batchRowReady,
  batchRowReferences,
  normalizeBatchTable,
  type BatchRow,
  type BatchTableData,
} from '@/domain/graph/BatchTable';
import {
  batchReferenceInputs,
  batchTableData,
  ensureBatchTableData,
  isCanvasImageNode,
} from '@/services/batchTableService';
import {
  isStoryboardRunActive,
  runStoryboardScriptGeneration,
  runStoryboardShots,
  storyboardAssetMedia,
  storyboardShotAssetBindings,
  storyboardShots,
  storyboardVideoPromptDraftForShot,
} from '@/services/storyboardScriptService';
import {
  fillStoryboardMissingFields,
  STORYBOARD_FILL_FIELDS,
  type StoryboardFillPatch,
} from '@/services/storyboardFillService';
import { videoPromptValidationForNode } from '@/domain/graph/generationPayload';
import { condenseVideoPrompt } from '@/services/videoPromptCondenseService';
import { isBatchTableRunActive, runBatchTable } from '@/services/batchTableService';

type AnyRecord = Record<string, any>;

function project() {
  return store.project;
}

function resolveNodeId(raw: unknown): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  const aliasMap = agentNodeAliasMaps(project().nodes || []).aliasMap;
  return String(aliasMap[value.toUpperCase()] || value);
}

function assertContext(context: AgentToolContext) {
  assertAgentProject(context.projectKey, context.projectInstanceId, context.projectGeneration);
}

function assertWriteFence(context: AgentToolContext) {
  assertContext(context);
  if (canvasWriteFenceConflict(context.run.expectedCanvasFingerprint, store.project)) {
    const error = new Error(t('tool.feedback.canvas.conflict'));
    error.name = 'AgentCanvasRevisionConflictError';
    throw error;
  }
}

function advanceWriteFence(context: AgentToolContext) {
  context.run.expectedCanvasFingerprint = canvasWriteFenceFingerprint(store.project);
}

function findStoryboard(nodeId: string): AnyRecord | null {
  const node = (project().nodes as AnyRecord[]).find((item) => item.id === nodeId && !item.archived) || null;
  return node && node.type === 'textGeneration' && node.canvasView === STORYBOARD_SCRIPT_VIEW ? node : null;
}

function findBatchTable(nodeId: string): AnyRecord | null {
  const node = (project().nodes as AnyRecord[]).find((item) => item.id === nodeId && !item.archived) || null;
  return node && node.type === 'batchTable' ? node : null;
}

function findVideoNode(nodeId: string): AnyRecord | null {
  const node = (project().nodes as AnyRecord[]).find((item) => item.id === nodeId && !item.archived) || null;
  return node && node.type === 'videoGeneration' ? node : null;
}

function videoPromptDraftResult(input: JsonObject) {
  const nodeId = resolveNodeId(input.nodeId);
  const node = (project().nodes as AnyRecord[]).find((item) => item.id === nodeId && !item.archived) || null;
  if (!node) return { success: false, error: t('tool.feedback.canvas.missingNode') };
  const videoNode = findVideoNode(nodeId);
  if (videoNode) {
    const validation = videoPromptValidationForNode(videoNode, project());
    const source = String(videoNode.storyboardSourceNodeId || '');
    const shotId = String(videoNode.storyboardShotId || '');
    const draft =
      source && shotId ? storyboardVideoPromptDraftForShot(source, shotId, { outputId: videoNode.id }) : null;
    return {
      success: true,
      nodeId: String(videoNode.id),
      title: String(videoNode.title || ''),
      model: String(videoNode.model || ''),
      chars: validation?.chars || 0,
      maxChars: validation?.maxChars || 0,
      issues: (validation?.issues || []).map((issue) => ({ code: issue.code, message: issue.message })),
      ok: (validation?.issues || []).length === 0,
      ...(draft
        ? {
            shotId: draft.shotId,
            shotNumber: draft.shotNumber,
            draft: draft.budget.draft,
            draftChars: draft.budget.chars,
            draftMaxChars: draft.budget.maxChars,
            omitted: draft.budget.omitted,
          }
        : {}),
    };
  }
  const script = findStoryboard(nodeId);
  if (!script) return { success: false, error: t('tool.feedback.canvas.missingStoryboard') };
  const shots = storyboardShots(script);
  const wanted = String(input.shotId || '');
  const shotNumber = Number(input.shotNumber || 0);
  const shot = wanted
    ? shots.find((item) => item.id === wanted)
    : shotNumber > 0
      ? shots.find((item) => item.shotNumber === shotNumber)
      : shots[0];
  if (!shot) return { success: false, error: t('tool.feedback.canvas.missingShot') };
  const model = String(input.model || '');
  if (model && !isModelForType('videoGeneration', model)) {
    return { success: false, error: t('tool.feedback.canvas.videoModel') };
  }
  const result = storyboardVideoPromptDraftForShot(String(script.id), shot.id, model ? { model } : {});
  if (!result) return { success: false, error: t('tool.feedback.canvas.missingShot') };
  return {
    success: true,
    nodeId: String(script.id),
    shotId: result.shotId,
    shotNumber: result.shotNumber,
    model: result.model,
    hasRealInputs: result.hasRealInputs,
    chars: result.budget.chars,
    maxChars: result.budget.maxChars,
    draft: result.budget.draft,
    omitted: result.budget.omitted,
  };
}

function storyboardResult(node: AnyRecord) {
  const rows = storyboardShots(node);
  const summary = storyboardShotSummary(rows);
  return {
    success: true,
    nodeId: String(node.id),
    title: String(node.title || ''),
    source: String(node.prompt || ''),
    model: String(node.model || ''),
    shotCount: Number(node.storyboardShotCount) > 0 ? Number(node.storyboardShotCount) : 'auto',
    shotDuration: Number(node.storyboardShotDuration) > 0 ? Number(node.storyboardShotDuration) : 'auto',
    extraRequirement: String(node.storyboardExtraRequirement || ''),
    count: summary.count,
    totalDuration: summary.totalDuration,
    rows: rows.map((shot) => ({
      id: shot.id,
      shotNumber: shot.shotNumber,
      durationSeconds: shot.durationSeconds,
      plot: shot.plot,
      shotSize: shot.shotSize,
      camera: shot.camera,
      motion: shot.motion,
      imagePrompt: shot.imagePrompt,
      videoPrompt: shot.videoPrompt,
      dialogue: shot.dialogue,
      sound: shot.sound,
      characters: shot.characters,
      negativePrompt: shot.negativePrompt,
      referenceNodeIds: shot.referenceNodeIds,
      assetRoles: shot.assetRoles ?? {},
      assetBindings: storyboardShotAssetBindings(String(node.id), shot),
      imageNodeId: shot.imageNodeId,
      videoNodeId: shot.videoNodeId,
      actionBoardNodeId: shot.actionBoardNodeId ?? '',
      sourceRange: shot.sourceRange ?? null,
      status: shot.status,
    })),
  };
}

function batchResult(node: AnyRecord) {
  const table = batchTableData(node);
  const columns = batchReferenceInputs(String(node.id));
  return {
    success: true,
    nodeId: String(node.id),
    title: String(node.title || ''),
    operation: table.operation,
    concurrency: table.concurrency,
    globalPrompt: table.globalPrompt,
    columns: table.columns,
    defaults: batchRowColumnReferences(columns, 0),
    rows: table.rows.map((row: BatchRow, index: number) => ({
      index,
      id: row.id,
      enabled: row.enabled,
      prompt: row.prompt,
      referenceNodeIds: row.referenceNodeIds,
      resolvedReferences: batchRowReferences(row, batchRowColumnReferences(columns, index)),
      outputNodeId: row.outputNodeId,
    })),
  };
}

const storyboardTextProperties = Object.fromEntries(STORYBOARD_FILL_FIELDS.map((field) => [field, { type: 'string' }]));

export function registerCanvasSuiteTools(): void {
  registerVideoStoryboardTools({
    resolveNodeId,
    assertContext,
    assertWriteFence,
    advanceWriteFence,
    findStoryboard,
    storyboardResult,
  });
  registerAgentTool<JsonObject>({
    id: 'canvas_video_prompt_draft',
    icon: 'film',
    title: t('tool.title.canvas_video_prompt_draft'),
    description:
      '读取视频提示词素材稿与客观校验结果。传分镜脚本节点（nodeId + 可选 shotId/shotNumber/model）返回该镜头的确定性素材稿：镜头时间码、逐字台词、真实参考素材标签、上镜承接和当前模型字符上限；传已有视频节点返回其最终提示词的引用编号、台词、时间码、占位符与篇幅校验问题。只读，不修改画布。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      properties: {
        nodeId: { type: 'string', description: '分镜脚本节点或视频生成节点的真实 ID / 稳定别名' },
        shotId: { type: 'string', description: '分镜脚本中的镜头行 ID；省略时按 shotNumber 或首镜' },
        shotNumber: { type: 'number', minimum: 1, description: '分镜脚本中的镜号；省略时取首镜' },
        model: { type: 'string', description: '生成素材稿时使用的视频模型 ID；省略时用节点真实模型或首个可用模型' },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) =>
      `${String(input.nodeId || '')}${input.shotNumber ? ` · 镜头 ${String(input.shotNumber)}` : ''}`,
    execute: (input, context) => {
      assertContext(context);
      return videoPromptDraftResult(input);
    },
  });
  registerAgentTool<JsonObject>({
    id: 'canvas_condense_video_prompt',
    icon: 'spark',
    title: t('tool.title.canvas_condense_video_prompt'),
    description:
      '把一段超出模型字符上限的视频提示词按上限自动精简（最多两次尝试），保留镜头时间码、逐字台词、说话人和参考编号，不截断原文，不修改画布。精简后仍校验台词、引用与时间码；仍超限时如实返回问题，由你继续改写。',
    effect: 'agent_state_write',
    inputSchema: {
      type: 'object',
      required: ['prompt', 'maxChars'],
      properties: {
        prompt: { type: 'string', description: '需要精简的最终视频提示词正文' },
        maxChars: {
          type: 'number',
          minimum: 100,
          description: '最终允许的字符上限；可从 canvas_video_prompt_draft 或模型目录读取',
        },
        model: { type: 'string', description: '用于精简的文本模型 ID；省略时用当前偏好的文本模型' },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => t('tool.feedback.canvas.condenseSummary', { count: String(input.maxChars || '') }),
    execute: async (input, context) => {
      assertContext(context);
      const result = await condenseVideoPrompt({
        prompt: String(input.prompt || ''),
        maxChars: Number(input.maxChars || 0),
        ...(input.model ? { model: String(input.model) } : {}),
      });
      return { success: result.ok, ...result };
    },
  });
  registerAgentTool<JsonObject>({
    id: 'canvas_get_storyboard',
    icon: 'text',
    title: t('tool.title.canvas_get_storyboard'),
    description:
      '读取分镜脚本的真实镜头行、原片时段 sourceRange（毫秒）、可编辑生成时长 durationSeconds（秒）、素材角色及产出节点 ID。只读，不修改画布。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      properties: { nodeId: { type: 'string', description: '真实分镜节点 ID 或稳定别名' } },
      additionalProperties: false,
    },
    summarizeInput: (input) => String(input.nodeId || ''),
    execute: (input, context) => {
      assertContext(context);
      const node = findStoryboard(resolveNodeId(input.nodeId));
      if (!node) return { success: false, error: t('tool.feedback.canvas.missingStoryboard') };
      return storyboardResult(node);
    },
  });
  registerAgentTool<JsonObject>({
    id: 'canvas_get_batch_table',
    icon: 'table',
    title: t('tool.title.canvas_get_batch_table'),
    description: '读取批量创作表的任务类型、并发、全局提示词、参考列、行 ID、行参考与产出节点。只读，不提交生成。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      properties: { nodeId: { type: 'string', description: '真实批量创作表节点 ID 或稳定别名' } },
      additionalProperties: false,
    },
    summarizeInput: (input) => String(input.nodeId || ''),
    execute: (input, context) => {
      assertContext(context);
      const node = findBatchTable(resolveNodeId(input.nodeId));
      if (!node) return { success: false, error: t('tool.feedback.canvas.missingBatchTable') };
      return batchResult(node);
    },
  });
  registerAgentTool<JsonObject>({
    id: 'canvas_storyboard',
    icon: 'text',
    title: t('tool.title.canvas_storyboard'),
    description:
      '创建、更新或补全分镜脚本节点，不提交生成。读取请用 canvas_get_storyboard。update 的 shots 会整表替换镜头行，同 ID 保留来源与产出，省略 referenceNodeIds 时保留素材。fill_missing 的 patches 按稳定 shotId 仅填当前空白文本，不改时码、素材或连线。',
    effect: 'canvas_write',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'fill_missing'] },
        nodeId: { type: 'string', description: '真实分镜节点 ID 或稳定别名' },
        patches: {
          type: 'array',
          description: '仅用于 fill_missing；每个补丁包含现有镜头 shotId 和待补空的文本字段。',
          maxItems: MAX_STORYBOARD_SHOTS,
          items: {
            type: 'object',
            required: ['shotId'],
            properties: { shotId: { type: 'string' }, ...storyboardTextProperties },
            additionalProperties: false,
          },
        },
        title: { type: 'string' },
        source: { type: 'string', description: '剧情、剧本或创意原文；生成分镜时作为模型输入' },
        model: { type: 'string', description: '可用的文本模型 ID' },
        shotCount: { type: 'number', minimum: 0, maximum: 100, description: '0 表示由模型自动决定镜头数' },
        shotDuration: { type: 'number', minimum: 0, maximum: 600, description: '0 表示单镜时长自动' },
        extraRequirement: { type: 'string' },
        shots: {
          type: 'array',
          maxItems: MAX_STORYBOARD_SHOTS,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              shotNumber: { type: 'number' },
              durationSeconds: { type: 'number' },
              ...storyboardTextProperties,
              referenceNodeIds: { type: 'array', items: { type: 'string' } },
            },
            additionalProperties: false,
          },
        },
        x: { type: 'number' },
        y: { type: 'number' },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => `${String(input.action || '')} ${String(input.title || input.nodeId || '')}`.trim(),
    execute: (input, context) => {
      assertWriteFence(context);
      const fail = (error: string) => ({ success: false, applied: false, error });
      const action = String(input.action || '');
      if (action !== 'create' && action !== 'update' && action !== 'fill_missing')
        return fail(t('tool.feedback.canvas.unknownOperation'));
      const node = action === 'create' ? null : findStoryboard(resolveNodeId(input.nodeId));
      if (action !== 'create' && !node) return fail(t('tool.feedback.canvas.missingStoryboard'));
      if (action === 'fill_missing' && node) {
        const patches = (Array.isArray(input.patches) ? input.patches : []) as StoryboardFillPatch[];
        const receipt = fillStoryboardMissingFields(node, patches);
        if (receipt.applied) advanceWriteFence(context);
        return { success: true, nodeId: String(node.id), ...receipt };
      }
      if (node?.locked) return fail(t('tool.feedback.canvas.storyboardLocked'));
      if (input.model && !isModelForType('textGeneration', String(input.model)))
        return fail(t('tool.feedback.canvas.storyboardModel'));

      const previousRows = storyboardShots(node);
      const candidate = Array.isArray(input.shots)
        ? prepareStoryboardRows(input.shots as JsonObject[], previousRows)
        : null;
      if (candidate && 'error' in candidate) return fail(candidate.error);
      const rows = candidate?.rows;
      const patch = storyboardSettingsPatch(input);
      if (!node) {
        recordCanvasHistory(t('canvas.storyboard.create'));
        const created: AnyRecord = addNode('textGeneration', { touch: false });
        const title = String(input.title || t('canvas.storyboard.title'));
        Object.assign(created, {
          prompt: '',
          storyboardShotCount: 0,
          storyboardShotDuration: 0,
          storyboardExtraRequirement: '',
          ...patch,
          title,
          titleOverride: title,
          canvasView: STORYBOARD_SCRIPT_VIEW,
          artifactType: 'storyboard',
          canvasWidth: 920,
          canvasHeight: 440,
          config: { ...(created.config || {}), textSubtask: STORYBOARD_SCRIPT_SUBTASK },
          storyboardShots: rows ?? [],
        });
        if (Number.isFinite(Number(input.x))) created.x = Math.round(Number(input.x));
        if (Number.isFinite(Number(input.y))) created.y = Math.round(Number(input.y));
        advanceWriteFence(context);
        return { ...storyboardResult(created), applied: true };
      }

      const rowsChanged = rows && JSON.stringify(rows) !== JSON.stringify(previousRows);
      if (!rowsChanged && Object.entries(patch).every(([key, value]) => node[key] === value)) {
        return { ...storyboardResult(node), applied: false };
      }
      recordCanvasHistory(t('canvas.storyboard.edit'));
      Object.assign(node, patch);
      if (rowsChanged) {
        node.storyboardShots = rows;
        pruneStoryboardRowEdges(project(), String(node.id), rows);
      }
      advanceWriteFence(context);
      return { ...storyboardResult(node), applied: true };
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_batch_table',
    icon: 'table',
    title: t('tool.title.canvas_batch_table'),
    description:
      '读取、创建或更新批量创作表。operation 支持 try_on（每行至少两张参考图）和 creative（至少一张）；referenceNodeIds 必须是当前画布真实图片节点。update 的 rows 会整表替换任务行。工具只改计划，不提交生成。',
    effect: 'canvas_write',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'update'] },
        nodeId: { type: 'string' },
        title: { type: 'string' },
        operation: { type: 'string', enum: ['try_on', 'creative'] },
        concurrency: { type: 'number', enum: [1, 5, 10] },
        globalPrompt: { type: 'string' },
        columnCount: { type: 'number', minimum: 1, maximum: MAX_BATCH_REFERENCE_COLUMNS },
        rows: {
          type: 'array',
          maxItems: MAX_BATCH_ROWS,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              enabled: { type: 'boolean' },
              prompt: { type: 'string' },
              referenceNodeIds: { type: 'array', items: { type: 'string' }, maxItems: MAX_BATCH_REFERENCE_COLUMNS },
            },
            additionalProperties: false,
          },
        },
        x: { type: 'number' },
        y: { type: 'number' },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => `${String(input.action || '')} ${String(input.title || input.nodeId || '')}`.trim(),
    execute: (input, context) => {
      const action = String(input.action || '');
      if (action === 'create') {
        assertWriteFence(context);
        const node: AnyRecord = addNode('batchTable');
        node.title = String(input.title || t('canvas.batch.title'));
        node.titleOverride = node.title;
        node.canvasWidth = 1280;
        node.canvasHeight = 560;
        if (Number.isFinite(Number(input.x))) node.x = Math.round(Number(input.x));
        if (Number.isFinite(Number(input.y))) node.y = Math.round(Number(input.y));
        ensureBatchTableData(node);
        applyBatchPatch(node, input);
        const invalid = validateBatchReferences(node);
        if (invalid) {
          deleteNodeById(String(node.id));
          return { success: false, error: invalid };
        }
        touchProject();
        advanceWriteFence(context);
        return batchResult(node);
      }
      if (action !== 'update') return { success: false, error: t('tool.feedback.canvas.unknownOperation') };
      const node = findBatchTable(resolveNodeId(input.nodeId));
      if (!node) return { success: false, error: t('tool.feedback.canvas.missingBatchTable') };
      assertWriteFence(context);
      recordCanvasHistory(t('canvas.batch.edit'));
      const previousTable = node.batchTable;
      const previousTitle = node.title;
      const previousTitleOverride = node.titleOverride;
      if (input.title !== undefined) {
        node.title = String(input.title);
        node.titleOverride = node.title;
      }
      applyBatchPatch(node, input);
      const invalid = validateBatchReferences(node);
      if (invalid) {
        node.batchTable = previousTable;
        node.title = previousTitle;
        node.titleOverride = previousTitleOverride;
        return { success: false, error: invalid };
      }
      touchProject();
      advanceWriteFence(context);
      return batchResult(node);
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_generate_storyboard',
    icon: 'spark',
    title: t('tool.title.canvas_generate_storyboard'),
    description:
      '启动真实的分镜生成：kind=script 用当前文本模型拆分镜头；kind=image/video 为所选镜头创建或复用生成节点并提交任务。需要用户允许 Agent 运行节点。返回启动的任务/节点后使用 inspect_tasks 核验，不要重复提交。',
    effect: 'media_generation',
    isAvailable: (context) => context.capabilities.nodeExecution && settingsStore.agentCanRunNodes === true,
    inputSchema: {
      type: 'object',
      required: ['nodeId', 'kind'],
      properties: {
        nodeId: { type: 'string' },
        kind: { type: 'string', enum: ['script', 'image', 'video'] },
        shotIds: { type: 'array', items: { type: 'string' }, maxItems: MAX_STORYBOARD_SHOTS },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => `${String(input.kind || '')} ${String(input.nodeId || '')}`,
    execute: (input, context) => {
      assertContext(context);
      const node = findStoryboard(resolveNodeId(input.nodeId));
      if (!node) return { success: false, error: t('tool.feedback.canvas.missingStoryboard') };
      const kind = String(input.kind);
      if (kind === 'script') {
        if (!String(node.prompt || '').trim()) return { success: false, error: t('canvas.storyboard.needSource') };
        const task = runStoryboardScriptGeneration(String(node.id));
        if (!task) return { success: false, error: String(node.error || t('tool.feedback.canvas.generationRejected')) };
        return { success: true, taskId: String(task.id), nodeId: String(node.id) };
      }
      if (kind !== 'image' && kind !== 'video')
        return { success: false, error: t('tool.feedback.canvas.unknownOperation') };
      const shotIds = Array.isArray(input.shotIds) ? input.shotIds.map(String) : undefined;
      const shots = storyboardShots(node).filter((shot: StoryboardShot) => !shotIds || shotIds.includes(shot.id));
      if (!shots.length) return { success: false, error: t('canvas.storyboard.nothingToRun') };
      if (!getAvailableModelIdsByType(kind === 'image' ? 'imageGeneration' : 'videoGeneration').length) {
        return { success: false, error: t('canvas.storyboard.noModel') };
      }
      if (isStoryboardRunActive(String(node.id))) return { success: false, error: t('canvas.storyboard.runBusy') };
      void runStoryboardShots(String(node.id), kind, shotIds);
      return { success: true, started: shots.length, nodeId: String(node.id), kind };
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_run_batch_table',
    icon: 'play',
    title: t('tool.title.canvas_run_batch_table'),
    description:
      '启动批量创作表中的任务；rowIds 为空时只启动可运行且未完成的行。需要用户允许 Agent 运行节点。返回启动行数后使用 inspect_tasks 核验真实状态，不要重复提交。',
    effect: 'media_generation',
    isAvailable: (context) => context.capabilities.nodeExecution && settingsStore.agentCanRunNodes === true,
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      properties: {
        nodeId: { type: 'string' },
        rowIds: { type: 'array', items: { type: 'string' }, maxItems: MAX_BATCH_ROWS },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => String(input.nodeId || ''),
    execute: (input, context) => {
      assertContext(context);
      const node = findBatchTable(resolveNodeId(input.nodeId));
      if (!node) return { success: false, error: t('tool.feedback.canvas.missingBatchTable') };
      if (!getAvailableModelIdsByType('imageGeneration').length)
        return { success: false, error: t('canvas.batch.noModel') };
      if (isBatchTableRunActive(String(node.id))) return { success: false, error: t('canvas.batch.runBusy') };
      const rowIds = Array.isArray(input.rowIds) ? input.rowIds.map(String) : undefined;
      const table = batchTableData(node);
      const columns = batchReferenceInputs(String(node.id));
      const targets = table.rows.filter(
        (row, index) =>
          (!rowIds || rowIds.includes(row.id)) &&
          batchRowReady(table, row, batchRowReferences(row, batchRowColumnReferences(columns, index))),
      );
      if (!targets.length) return { success: false, error: t('canvas.batch.nothingToRun') };
      void runBatchTable(String(node.id), { ...(rowIds ? { rowIds } : {}), force: Boolean(rowIds) });
      return { success: true, started: targets.length, nodeId: String(node.id) };
    },
  });
}

function applyBatchPatch(node: AnyRecord, input: JsonObject): void {
  const table = batchTableData(node);
  const current = normalizeBatchTable(table);
  const operation =
    input.operation === 'creative' ? 'creative' : input.operation === 'try_on' ? 'try_on' : current.operation;
  const concurrency = [1, 5, 10].includes(Number(input.concurrency)) ? Number(input.concurrency) : current.concurrency;
  const columnCount =
    Number(input.columnCount) >= 1 && Number(input.columnCount) <= MAX_BATCH_REFERENCE_COLUMNS
      ? Math.round(Number(input.columnCount))
      : current.columns.length;
  const columns = Array.from(
    { length: columnCount },
    (_, index) =>
      current.columns[index] || {
        id: `column-${index + 1}-${Math.random().toString(36).slice(2, 8)}`,
        label: `参考图 ${index + 1}`,
      },
  ).map((column, index) => ({ ...column, label: `参考图 ${index + 1}` }));
  const rows = Array.isArray(input.rows)
    ? (() => {
        const previous = new Map(current.rows.map((row) => [row.id, row]));
        return normalizeBatchTable({
          operation,
          concurrency,
          globalPrompt: input.globalPrompt ?? current.globalPrompt,
          columns,
          rows: input.rows,
        }).rows.map((row) => {
          const old = previous.get(row.id);
          return old && !row.outputNodeId ? { ...row, outputNodeId: old.outputNodeId } : row;
        });
      })()
    : current.rows.map((row) => ({ ...row, referenceNodeIds: row.referenceNodeIds.slice(0, columnCount) }));
  node.batchTable = {
    ...current,
    operation,
    concurrency,
    globalPrompt: input.globalPrompt !== undefined ? String(input.globalPrompt) : current.globalPrompt,
    columns,
    rows,
  } satisfies BatchTableData;
}

function storyboardSettingsPatch(input: JsonObject): AnyRecord {
  const patch: AnyRecord = {};
  if (input.title !== undefined) patch.title = patch.titleOverride = String(input.title);
  if (input.source !== undefined) patch.prompt = String(input.source);
  if (input.extraRequirement !== undefined) patch.storyboardExtraRequirement = String(input.extraRequirement);
  if (input.shotCount !== undefined)
    patch.storyboardShotCount = Math.max(0, Math.min(MAX_STORYBOARD_SHOTS, Number(input.shotCount)));
  if (input.shotDuration !== undefined)
    patch.storyboardShotDuration = Math.max(0, Math.min(600, Number(input.shotDuration)));
  if (input.model) patch.model = String(input.model);
  return patch;
}

function prepareStoryboardRows(
  inputRows: JsonObject[],
  previousRows: StoryboardShot[],
): { rows: StoryboardShot[] } | { error: string } {
  const previous = new Map(previousRows.map((row) => [row.id, row]));
  const nodes = new Map(project().nodes.map((node) => [String(node.id), node]));
  const invalidReferences = new Set<string>();
  // 分镜规划常早于素材实际生成：已创建的图片/视频/音频生成节点本身就是有效关联来源，
  // 等产物落盘后会自动成为可引用素材，不能因为暂时没有输出就拒绝关联。
  const isReferenceSource = (node: AnyRecord) =>
    !node.archived &&
    (Boolean(storyboardAssetMedia(node)) ||
      ['imageGeneration', 'videoGeneration', 'audioGeneration'].includes(String(node.type)));
  const rows = normalizeStoryboardShots(
    inputRows.map((input) => {
      const old = previous.get(String(input.id ?? '').trim());
      const referenceNodeIds = Array.isArray(input.referenceNodeIds)
        ? input.referenceNodeIds.map((id) => {
            const resolved = resolveNodeId(id);
            if (!resolved) return '';
            const node = nodes.get(resolved);
            if (!node || !isReferenceSource(node)) invalidReferences.add(resolved);
            return resolved;
          })
        : old?.referenceNodeIds;
      return {
        ...input,
        referenceNodeIds,
        assetRoles: old?.assetRoles,
        durationSeconds: input.durationSeconds ?? old?.durationSeconds,
        sourceRange: old?.sourceRange,
        actionBoardNodeId: old?.actionBoardNodeId,
        imageNodeId: old?.imageNodeId,
        videoNodeId: old?.videoNodeId,
        status: old?.status,
        error: old?.error,
      };
    }),
  );
  if (invalidReferences.size)
    return {
      error: t('tool.feedback.canvas.invalidStoryboardReferences', { value0: [...invalidReferences].join(', ') }),
    };
  const ids = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const { id } of rows) {
    if (ids.has(id)) duplicateIds.add(id);
    ids.add(id);
  }
  return duplicateIds.size
    ? { error: t('tool.feedback.canvas.duplicateStoryboardShotIds', { value0: [...duplicateIds].join(', ') }) }
    : { rows };
}

function validateBatchReferences(node: AnyRecord): string {
  const invalid: string[] = [];
  for (const row of batchTableData(node).rows) {
    for (const id of row.referenceNodeIds.filter(Boolean)) {
      if (!isCanvasImageNode(id)) invalid.push(id);
    }
  }
  return invalid.length
    ? t('tool.feedback.canvas.invalidBatchReferences', { value0: [...new Set(invalid)].join(', ') })
    : '';
}
