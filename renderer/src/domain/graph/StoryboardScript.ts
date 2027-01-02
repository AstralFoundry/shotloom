export const STORYBOARD_CONTEXT_HANDLE = 'storyboard:context';
export const storyboardRowHandle = (shotId: string, side: 'in' | 'out') => `storyboard-${side}:${shotId}`;

export function storyboardShotIdFromHandle(handle: string | null | undefined, side: 'in' | 'out'): string {
  const prefix = `storyboard-${side}:`;
  return handle?.startsWith(prefix) ? handle.slice(prefix.length) : '';
}

import { t } from '../../i18n/index.ts';
import { uid } from '../../utils/format.ts';

/**
 * 分镜脚本节点是 textGeneration 节点的一种画布视图：模型输出被解析成真实镜头行，
 * 行数据只服务画布里的分镜表与逐镜生成，不参与供应商请求结构。
 *
 * 所有字段都保留用户可编辑的原文；解析器只做类型收窄和编号整理，不按关键词猜测
 * 镜头质量，也不把模型没给的字段补成看似真实的内容。
 */
export const STORYBOARD_SCRIPT_SUBTASK = 'storyboard-script';
export const STORYBOARD_SCRIPT_VIEW = 'storyboard-script';
export const MAX_STORYBOARD_SHOTS = 100;

export const STORYBOARD_ASSET_ROLES = [
  'character',
  'environment',
  'wardrobe',
  'prop',
  'weapon',
  'style',
  'motion',
  'audio',
] as const;
export type StoryboardAssetRole = (typeof STORYBOARD_ASSET_ROLES)[number];
export type StoryboardAssetBinding = { nodeId: string; role: StoryboardAssetRole };

export function storyboardAssetRole(value: unknown): StoryboardAssetRole | undefined {
  return STORYBOARD_ASSET_ROLES.find((role) => role === value);
}

export type StoryboardOutputKind = 'image' | 'video' | 'actionBoard';

export const storyboardOutputFields = {
  image: 'imageNodeId',
  video: 'videoNodeId',
  actionBoard: 'actionBoardNodeId',
} as const;

export function storyboardOutputMedia(kind: StoryboardOutputKind): 'image' | 'video' {
  return kind === 'video' ? 'video' : 'image';
}

export type StoryboardShotStatus = 'idle' | 'running' | 'completed' | 'failed';

export interface StoryboardSourceRange {
  nodeId: string;
  outputId?: string;
  materialId?: string;
  startMs: number;
  endMs: number;
}

export interface StoryboardShot {
  id: string;
  shotNumber: number;
  durationSeconds: number;
  plot: string;
  shotSize: string;
  camera: string;
  motion: string;
  imagePrompt: string;
  videoPrompt: string;
  dialogue: string;
  sound: string;
  characters: string;
  negativePrompt: string;
  /** 镜头单独关联的资产，兼容既有仅保存节点 ID 的分镜。 */
  referenceNodeIds: string[];
  assetRoles?: Partial<Record<string, StoryboardAssetRole>>;
  imageNodeId: string;
  videoNodeId: string;
  actionBoardNodeId?: string;
  /** 原片中的区间，不是生成产出或生成时长。 */
  sourceRange?: StoryboardSourceRange;
  status: StoryboardShotStatus;
  error: string;
}

export interface StoryboardShotPatch {
  durationSeconds?: unknown;
  plot?: unknown;
  shotSize?: unknown;
  camera?: unknown;
  motion?: unknown;
  imagePrompt?: unknown;
  videoPrompt?: unknown;
  dialogue?: unknown;
  sound?: unknown;
  characters?: unknown;
  negativePrompt?: unknown;
  sourceRange?: unknown;
}

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as UnknownRecord) : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function firstText(source: UnknownRecord, keys: readonly string[]): string {
  for (const key of keys) {
    const value = text(source[key]);
    if (value) return value;
  }
  return '';
}

function editableText(source: UnknownRecord, key: string, aliases: readonly string[]): string {
  const value = source[key];
  return typeof value === 'string' ? value : firstText(source, aliases);
}

function positiveNumber(value: unknown, fallback: number, scale = 10): number {
  const number = Number(String(value ?? '').replace(/\s*s(?:ec(?:onds?)?)?$/i, ''));
  return Number.isFinite(number) && number > 0 ? Math.round(number * scale) / scale : fallback;
}

export function normalizeStoryboardSourceRange(value: unknown): StoryboardSourceRange | undefined {
  const source = record(value);
  if (!source) return undefined;
  const nodeId = text(source.nodeId);
  const outputId = text(source.outputId);
  const materialId = text(source.materialId);
  const { startMs, endMs } = source;
  if (
    !nodeId ||
    typeof startMs !== 'number' ||
    typeof endMs !== 'number' ||
    !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) ||
    startMs < 0 ||
    endMs <= startMs
  )
    return undefined;
  return { nodeId, ...(outputId ? { outputId } : {}), ...(materialId ? { materialId } : {}), startMs, endMs };
}

export function storyboardSourceMaterialIds(shots: unknown): string[] {
  if (!Array.isArray(shots)) return [];
  const prefix = 'material:';
  return shots.flatMap((shot) => {
    const range = normalizeStoryboardSourceRange(record(shot)?.sourceRange);
    const id = range?.materialId || (range?.outputId?.startsWith(prefix) ? range.outputId.slice(prefix.length) : '');
    return id ? [id] : [];
  });
}

function characters(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        const entry = record(item);
        return entry ? firstText(entry, ['name', 'label', '角色', '姓名']) : '';
      })
      .filter(Boolean)
      .join('、');
  }
  return typeof value === 'string' ? value : '';
}

/** 镜头行按画布字段建模；未知输入只取真实存在的字段，缺失字段留空。 */
export function createStoryboardShot(shotNumber: number, patch: StoryboardShotPatch = {}): StoryboardShot {
  const sourceRange = normalizeStoryboardSourceRange(patch.sourceRange);
  return normalizeStoryboardShot(
    {
      ...normalizeShotFields({ ...patch }, sourceRange),
      sourceRange,
      shotNumber,
    },
    shotNumber,
  );
}

function normalizeShotFields(
  source: UnknownRecord,
  sourceRange?: StoryboardSourceRange,
): Omit<
  StoryboardShot,
  | 'id'
  | 'shotNumber'
  | 'status'
  | 'referenceNodeIds'
  | 'assetRoles'
  | 'imageNodeId'
  | 'videoNodeId'
  | 'actionBoardNodeId'
  | 'sourceRange'
  | 'error'
> {
  return {
    durationSeconds: sourceRange
      ? positiveNumber(source.durationSeconds, (sourceRange.endMs - sourceRange.startMs) / 1000, 1000)
      : positiveNumber(source.durationSeconds, 4),
    plot: editableText(source, 'plot', ['plotDescription', 'content', '画面', '画面描述', '镜头内容', 'description']),
    shotSize: editableText(source, 'shotSize', ['景别']),
    camera: editableText(source, 'camera', ['cameraMove', '机位', '运镜']),
    motion: editableText(source, 'motion', ['cameraMove', '动作', '运动']),
    imagePrompt: editableText(source, 'imagePrompt', ['imageGenerationPrompt', 'image', '图片提示词', '画面提示词']),
    videoPrompt: editableText(source, 'videoPrompt', ['videoMotionPrompt', 'video', '视频提示词', '运动提示词']),
    dialogue: editableText(source, 'dialogue', ['台词', '对白']),
    sound: editableText(source, 'sound', ['audioEffects', '音效', '声音']),
    characters: characters(source.characters),
    negativePrompt: editableText(source, 'negativePrompt', ['negative', '负面提示词']),
  };
}

function normalizeStoryboardShot(source: UnknownRecord, fallbackNumber: number): StoryboardShot {
  const id = text(source.id) || uid();
  const number = Number(source.shotNumber);
  const status = source.status;
  const actionBoardNodeId = text(source.actionBoardNodeId);
  const sourceRange = normalizeStoryboardSourceRange(source.sourceRange);
  const referenceNodeIds = Array.isArray(source.referenceNodeIds)
    ? [...new Set(source.referenceNodeIds.map((id) => text(id)).filter(Boolean))]
    : [];
  const savedRoles = record(source.assetRoles);
  const assetRoles = Object.fromEntries(
    referenceNodeIds.flatMap((id) => {
      const role = storyboardAssetRole(savedRoles?.[id]);
      return role ? [[id, role]] : [];
    }),
  );
  return {
    id,
    shotNumber: Number.isFinite(number) && number > 0 ? Math.round(number) : fallbackNumber,
    ...normalizeShotFields(source, sourceRange),
    ...(sourceRange ? { sourceRange } : {}),
    referenceNodeIds,
    ...(Object.keys(assetRoles).length ? { assetRoles } : {}),
    imageNodeId: text(source.imageNodeId),
    videoNodeId: text(source.videoNodeId),
    ...(actionBoardNodeId ? { actionBoardNodeId } : {}),
    status: status === 'running' || status === 'completed' || status === 'failed' ? status : 'idle',
    error: text(source.error),
  };
}

/** 保留已有行 ID、产出节点和错误状态，只更新用户可编辑内容。 */
export function patchStoryboardShot(shot: StoryboardShot, patch: StoryboardShotPatch): StoryboardShot {
  const { sourceRange: previousRange, ...row } = shot;
  const sourceRange = normalizeStoryboardSourceRange(patch.sourceRange ?? previousRange) ?? previousRange;
  return {
    ...row,
    ...normalizeShotFields({ ...row, ...patch }, sourceRange),
    ...(sourceRange ? { sourceRange } : {}),
  };
}

export function renumberStoryboardShots(shots: StoryboardShot[]): StoryboardShot[] {
  return shots.map((shot, index) => (shot.shotNumber === index + 1 ? shot : { ...shot, shotNumber: index + 1 }));
}

export function normalizeStoryboardShots(value: unknown): StoryboardShot[] {
  if (!Array.isArray(value)) return [];
  return renumberStoryboardShots(
    value
      .map((item, index) => (record(item) ? normalizeStoryboardShot(item as UnknownRecord, index + 1) : null))
      .filter((shot): shot is StoryboardShot => Boolean(shot))
      .slice(0, MAX_STORYBOARD_SHOTS),
  );
}

export function isStoryboardScriptNode(node: Record<string, unknown> | null | undefined): boolean {
  return Boolean(node && node.canvasView === STORYBOARD_SCRIPT_VIEW);
}

/** 模型偶尔会包 ```json 或混入解释；只取第一个 JSON 数组或带 shots 的对象。 */
export function parseStoryboardScriptResult(value: unknown): StoryboardShot[] | null {
  let payload: unknown = value;
  if (typeof payload === 'string') {
    let source = payload.trim();
    const fenced = source.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?\s*```$/i);
    if (fenced) source = (fenced[1] as string).trim();
    try {
      payload = JSON.parse(source);
    } catch {
      const start = source.search(/[[{]/);
      if (start < 0) return null;
      const end = Math.max(source.lastIndexOf(']'), source.lastIndexOf('}'));
      if (end <= start) return null;
      try {
        payload = JSON.parse(source.slice(start, end + 1));
      } catch {
        return null;
      }
    }
  }
  const root = record(payload);
  const rows = Array.isArray(payload) ? payload : Array.isArray(root?.shots) ? root.shots : null;
  if (!rows?.length) return null;
  const seenIds = new Set<string>();
  const shots = rows
    .map((item, index) => {
      const entry = record(item);
      // Only locally created rows can claim that they point into existing media.
      return entry ? normalizeStoryboardShot({ ...entry, sourceRange: undefined }, index + 1) : null;
    })
    .filter((shot): shot is StoryboardShot => Boolean(shot))
    .map((shot) => {
      if (!seenIds.has(shot.id)) {
        seenIds.add(shot.id);
        return shot;
      }
      const next = { ...shot, id: uid() };
      seenIds.add(next.id);
      return next;
    });
  return shots.length ? renumberStoryboardShots(shots.slice(0, MAX_STORYBOARD_SHOTS)) : null;
}

/** 请求模型输出可持久化的镜头行；镜头数量只限制输出规模，不限制用户已有镜头。 */
export function storyboardScriptInstruction(
  count: number | 'auto',
  extra = '',
  duration: number | 'auto' = 'auto',
): string {
  const autoCount = count === 'auto' || !Number.isFinite(Number(count)) || Number(count) <= 0;
  const shotCount = autoCount ? 0 : Math.max(1, Math.min(MAX_STORYBOARD_SHOTS, Math.round(Number(count))));
  const requirement = text(extra);
  const durationHint =
    duration === 'auto' || !Number.isFinite(Number(duration)) || Number(duration) <= 0
      ? '单镜时长由内容决定，通常 3–10 秒；台词较长时可以延长。'
      : `每个镜头时长以 ${Math.round(Number(duration))} 秒为基准，可根据台词和动作在合理范围内微调。`;
  return [
    '你是专业的影视分镜师。请把下面提供的剧情/创意拆成可逐镜拍摄和生成的分镜脚本。',
    autoCount
      ? '请根据内容决定镜头数量，通常 6–12 个镜头；不要为了凑数拆分没有变化的内容，也不要合并叙事职责不同的镜头。'
      : `输出恰好 ${shotCount} 个镜头（如果素材实在不足可以少于此数，但不要凑无关镜头）。`,
    '每个镜头按时间顺序连续，保持角色身份、服装、道具和空间轴线一致；发生转身、换位或过轴时写进画面描述。',
    '图片提示词只描述这一镜的静态画面，不包含“镜头运动”等视频语义；视频提示词描述本镜的动作、表演与镜头运动。',
    '台词逐字保留用户提供的原话，没有台词就留空；音效只写画面里真实存在的声源。',
    durationHint,
    '只输出合法 JSON，不要 Markdown 代码块或解释。结构必须是：',
    '{"shots":[{"shotNumber":1,"durationSeconds":4,"plot":"画面事件与动作","shotSize":"中景","camera":"固定机位","motion":"缓慢推近","imagePrompt":"完整图片生成提示词","videoPrompt":"完整视频运动提示词","dialogue":"台词或空字符串","sound":"音效或空字符串","characters":"出场角色","negativePrompt":"负面提示词或空字符串"}]}',
    'durationSeconds 是秒数数字；shotNumber 从 1 连续编号。',
    requirement ? `补充要求：${requirement}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 单镜生成使用行内提示词；用户没写时退回画面描述，保证请求仍有真实内容。 */
export function storyboardShotPrompt(shot: StoryboardShot, kind: StoryboardOutputKind): string {
  if (kind === 'actionBoard') {
    const action = [shot.plot, shot.videoPrompt, shot.imagePrompt].find((value) => value.trim());
    return action
      ? [
          t('canvas.storyboard.actionBoardPromptLayout'),
          t('canvas.storyboard.actionBoardPromptShot', { index: shot.shotNumber, action: action.trim() }),
          shot.characters.trim()
            ? t('canvas.storyboard.actionBoardPromptCharacters', { characters: shot.characters.trim() })
            : '',
          t('canvas.storyboard.actionBoardPromptBeats'),
        ]
          .filter(Boolean)
          .join('\n')
      : '';
  }
  if (kind === 'image') {
    if (shot.imagePrompt.trim()) return shot.imagePrompt;
    return [
      shot.plot,
      shot.shotSize ? `景别：${shot.shotSize}` : '',
      shot.camera ? `机位：${shot.camera}` : '',
      shot.characters ? `出场角色：${shot.characters}` : '',
      shot.negativePrompt ? `避免：${shot.negativePrompt}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }
  const base =
    shot.videoPrompt.trim() ||
    [shot.plot, shot.motion ? `运动：${shot.motion}` : '', shot.camera ? `机位：${shot.camera}` : '']
      .filter(Boolean)
      .join('\n')
      .trim();
  if (!base) return '';
  const dialogue = shot.dialogue.trim();
  const sound = shot.sound.trim();
  return [
    base,
    dialogue && !base.includes(dialogue) ? `台词/旁白：${dialogue}` : '',
    sound && !base.includes(sound) ? `音效：${sound}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function storyboardShotSummary(shots: StoryboardShot[]) {
  const totalDuration = shots.reduce((sum, shot) => sum + (Number(shot.durationSeconds) || 0), 0);
  return { count: shots.length, totalDuration: Math.round(totalDuration * 10) / 10 };
}

export function pruneStoryboardRowEdges(
  project: {
    edges: Array<{ source?: unknown; target?: unknown; sourceHandle?: string | null; targetHandle?: string | null }>;
  },
  scriptId: string,
  rows: StoryboardShot[],
): void {
  const live = new Set(rows.map((row) => row.id));
  const retained = project.edges.filter((edge) => {
    const shotId =
      edge.source === scriptId
        ? storyboardShotIdFromHandle(edge.sourceHandle, 'out')
        : edge.target === scriptId
          ? storyboardShotIdFromHandle(edge.targetHandle, 'in')
          : '';
    return !shotId || live.has(shotId);
  });
  if (retained.length !== project.edges.length) project.edges.splice(0, project.edges.length, ...retained);
}
