import { t } from '@/i18n';
import { fillStoryboardMissingFields } from '@/services/storyboardFillService';
import { planVideoStoryboardFacts } from '@/services/videoStoryboardFacts';
import {
  createStoryboardFromVideoCuts,
  detectVideoSceneCandidates,
  VideoStoryboardSplitError,
} from '@/services/videoStoryboardSplitService';
import { store } from '@/store/projectStore';
import { registerAgentTool } from '../core/toolRegistry';
import type { AgentToolContext } from '../core/types';
import type { JsonObject } from '@/services/agentTypes';

type Storyboard = NonNullable<Parameters<typeof fillStoryboardMissingFields>[0]>;
type ToolHelpers = {
  resolveNodeId: (raw: unknown) => string;
  assertContext: (context: AgentToolContext) => void;
  assertWriteFence: (context: AgentToolContext) => void;
  advanceWriteFence: (context: AgentToolContext) => void;
  findStoryboard: (nodeId: string) => Storyboard | null;
  storyboardResult: (node: Storyboard) => object;
};

function splitFailure(error: unknown) {
  if (!(error instanceof VideoStoryboardSplitError)) throw error;
  const message = {
    LOCAL_VIDEO_REQUIRED: 'tool.feedback.videoStoryboard.localRequired',
    VIDEO_SOURCE_CHANGED: 'videoReverse.sourceChanged',
    INVALID_SHOT_CUTS: 'tool.feedback.videoStoryboard.invalidCuts',
    VIDEO_SCAN_FAILED: 'tool.feedback.videoStoryboard.scanFailed',
  } as const;
  return { success: false, applied: false, code: error.code, error: t(message[error.code]) };
}

export function registerVideoStoryboardTools(helpers: ToolHelpers) {
  const { resolveNodeId, assertContext, assertWriteFence, advanceWriteFence, findStoryboard, storyboardResult } =
    helpers;
  registerAgentTool<JsonObject>({
    id: 'canvas_detect_video_shots',
    title: t('tool.title.canvas_detect_video_shots'),
    icon: 'film',
    effect: 'read',
    description:
      '仅在本机检测指定画布视频当前产物的候选切点。返回毫秒时码、时长与来源校验凭据；不切文件、上传、分析语义或启动模型。没有切点不代表读取失败。',
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      additionalProperties: false,
      properties: { nodeId: { type: 'string', description: '当前画布的本地视频节点 ID 或别名' } },
    },
    summarizeInput: (input) => String(input.nodeId || ''),
    execute: async (input, context) => {
      assertContext(context);
      const nodeId = resolveNodeId(input.nodeId);
      try {
        const candidates = await detectVideoSceneCandidates(nodeId);
        assertContext(context);
        return { success: true, nodeId, ...candidates };
      } catch (error) {
        assertContext(context);
        return splitFailure(error);
      }
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_storyboard_from_video',
    title: t('tool.title.canvas_storyboard_from_video'),
    icon: 'film',
    effect: 'canvas_write',
    description:
      '用已确认或采用的候选切点，从同一个本地视频产物创建可编辑分镜骨架。需要先查 canvas_detect_video_shots；[] 表示整片一镜。不切文件、不绑定生成输入、不运行模型。读取或补写已有分镜时，不要新建重复表。',
    inputSchema: {
      type: 'object',
      required: ['nodeId', 'sourceToken', 'pointsMs'],
      additionalProperties: false,
      properties: {
        nodeId: { type: 'string', description: '与切点查询相同的视频节点 ID 或别名' },
        sourceToken: { type: 'string', description: '切点查询原样返回的来源凭据' },
        pointsMs: {
          type: 'array',
          items: { type: 'integer' },
          description: '选定的毫秒切点，严格递增；不包含片头或片尾',
        },
      },
    },
    summarizeInput: (input) => String(input.nodeId || ''),
    execute: async (input, context) => {
      assertWriteFence(context);
      try {
        const result = await createStoryboardFromVideoCuts(
          resolveNodeId(input.nodeId),
          input.pointsMs as number[],
          String(input.sourceToken),
          () => assertWriteFence(context),
          { touch: false },
        );
        advanceWriteFence(context);
        const storyboard = findStoryboard(result.storyboardNodeId);
        return {
          ...(storyboard ? storyboardResult(storyboard) : {}),
          success: true,
          applied: true,
          nodeId: result.storyboardNodeId,
          shotCount: result.shotCount,
        };
      } catch (error) {
        assertContext(context);
        return splitFailure(error);
      }
    },
  });

  registerAgentTool<JsonObject>({
    id: 'canvas_storyboard_fill_cached_facts',
    title: t('tool.title.canvas_storyboard_fill_cached_facts'),
    icon: 'text',
    effect: 'canvas_write',
    description:
      '仅复用项目中已有、同源且有时码的视频反推结果，为分镜空字段补观察到的画面、景别、机位、动作和主体。保留用户内容和素材绑定，不把台词、声音或生成提示词当作事实补写。无可信结果时返回原因，可用分析节点不唯一时要求指定。不重新分析、上传、绑定参考或启动生成。',
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      additionalProperties: false,
      properties: {
        nodeId: { type: 'string', description: '要补写的分镜表节点 ID 或别名' },
        analysisNodeId: { type: 'string', description: '可选的反推结果节点 ID 或别名；多个匹配结果时必须明确选择' },
      },
    },
    summarizeInput: (input) => String(input.nodeId || ''),
    execute: (input, context) => {
      assertWriteFence(context);
      const nodeId = resolveNodeId(input.nodeId);
      const storyboard = findStoryboard(nodeId);
      if (!storyboard) return { success: false, applied: false, error: t('tool.feedback.canvas.missingStoryboard') };
      const plan = planVideoStoryboardFacts(
        store.project,
        storyboard,
        input.analysisNodeId ? resolveNodeId(input.analysisNodeId) : undefined,
      );
      if (plan.status !== 'ready') {
        return {
          success: false,
          applied: false,
          reason: plan.reason,
          error: t('tool.feedback.videoStoryboard.noCachedFacts'),
          candidates: plan.candidates,
          unmatched: plan.unmatched,
        };
      }
      const fill = fillStoryboardMissingFields(
        storyboard,
        plan.patches.map(({ shotId, patch }) => ({ shotId, ...patch })),
      );
      if (fill.applied) advanceWriteFence(context);
      return { success: true, nodeId, analysisNodeId: plan.analysisNodeId, unmatched: plan.unmatched, ...fill };
    },
  });
}
