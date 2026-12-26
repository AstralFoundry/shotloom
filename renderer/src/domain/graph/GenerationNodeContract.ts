import { t } from '../../i18n/index.ts';
export { isGenerationNodeType } from './NodeType.ts';
import { isRecord } from '../../utils/typeGuards.ts';

type UnknownRecord = Record<string, unknown>;

export interface GenerationConfigParam {
  key: string;
  type?: string;
  numeric?: boolean;
  default?: unknown;
  options?: unknown[];
  valueDefaults?: Record<string, Record<string, unknown>>;
  presentation?: string | { min?: number; max?: number; step?: number } | undefined;
}

/** 本地编排控制，不会原样发送给模型供应商。 */
const LOCAL_CONFIG_KEYS = new Set([
  'mode',
  'inputStrategy',
  'cameraControl',
  'cameraConfig',
  'stylePresetId',
  'customImageStyle',
  'imageCompositionPresetId',
  'videoMotionIds',
  'imageSizeManuallySet',
  'textSubtask',
]);

const OUTPUT_SPEC_KEYS_BY_TYPE: Record<string, Set<string>> = {
  imageGeneration: new Set(['aspectRatio', 'generationCount', 'quality']),
  videoGeneration: new Set(['aspectRatio', 'duration', 'resolution', 'generateAudio', 'quality']),
  audioGeneration: new Set(['duration', 'quality']),
  textGeneration: new Set(),
};

/** 画布 config 只保存模型参数；prompt/model 属于节点顶层字段。 */
export function generationNodeConfig(value: unknown): UnknownRecord {
  const config = isRecord(value) ? { ...value } : {};
  const duplicateFields = ['prompt', 'model'].filter((field) => field in config);
  if (duplicateFields.length) {
    throw new Error(t('graph.validation.topLevel', { value0: duplicateFields.join('/') }));
  }
  return config;
}

function optionValue(value: unknown): unknown {
  return isRecord(value) && 'value' in value ? value.value : value;
}

function coerceParam(param: GenerationConfigParam, value: unknown): unknown {
  let next = value === undefined ? param.default : value;
  if (next === '' || next === null) next = param.default;
  if (param.type === 'boolean') next = Boolean(next);
  if (param.numeric) {
    const number = Number(next);
    next = Number.isFinite(number) ? number : param.default;
    if (typeof next === 'number' && param.presentation && typeof param.presentation === 'object') {
      let normalized = next;
      if (Number.isFinite(param.presentation.min)) normalized = Math.max(normalized, Number(param.presentation.min));
      if (Number.isFinite(param.presentation.max)) normalized = Math.min(normalized, Number(param.presentation.max));
      next = normalized;
    }
  }
  const allowed = (param.options || []).map(optionValue);
  return allowed.length && !allowed.includes(next) ? param.default : next;
}

function ratioValue(value: unknown): number | null {
  const match = String(value || '').match(/^(\d+(?:\.\d+)?)\s*[:x]\s*(\d+(?:\.\d+)?)$/i);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? width / height : null;
}

function pixelArea(value: unknown): number {
  const [width = 0, height = 0] = String(value || '')
    .toLowerCase()
    .split('x')
    .map(Number);
  return width > 0 && height > 0 ? width * height : 0;
}

function closestSize(aspectRatio: unknown, options: unknown[], currentSize?: unknown): unknown {
  const requested = ratioValue(aspectRatio);
  if (!requested) return undefined;
  const currentArea = pixelArea(currentSize);
  const areaDistance = (value: unknown) => {
    const area = pixelArea(value);
    return currentArea && area ? Math.abs(Math.log(area / currentArea)) : 0;
  };
  return options
    .map(optionValue)
    .map((value) => ({ value, ratio: ratioValue(value) }))
    .filter((item): item is { value: unknown; ratio: number } => item.ratio !== null)
    .sort(
      (a, b) =>
        Math.abs(a.ratio - requested) - Math.abs(b.ratio - requested) || areaDistance(a.value) - areaDistance(b.value),
    )[0]?.value;
}

export function imageCompositionSizeParams(
  config: UnknownRecord,
  params: GenerationConfigParam[],
  aspectRatio: string | undefined,
): UnknownRecord {
  if (!aspectRatio || config.imageSizeManuallySet) return {};
  const param =
    params.find(({ key }) => key === 'aspectRatio' || key === 'ratio') ?? params.find(({ key }) => key === 'size');
  if (!param) return {};
  const value = param.options?.length
    ? closestSize(aspectRatio, param.options, config[param.key] ?? param.default)
    : param.key === 'size'
      ? undefined
      : aspectRatio;
  return value === undefined ? {} : { [param.key]: value };
}

/**
 * 把 Agent 的稳定输出意图编译成当前模型 mode 的真实参数。
 * 这是纯同步操作：只做 schema 白名单、默认值和枚举归一化。
 */
export function compileGenerationNodeConfig(
  value: unknown,
  params: GenerationConfigParam[] = [],
  outputSpecValue: unknown = {},
): UnknownRecord {
  const original = generationNodeConfig(value);
  const presets = Object.assign(
    {},
    ...params.map((param) => param.valueDefaults?.[String(original[param.key] ?? param.default)] || {}),
  );
  const source = { ...presets, ...original };
  const outputSpec = isRecord(outputSpecValue) ? outputSpecValue : {};
  const byKey = new Map(
    params.filter((param) => param?.key && !['prompt', 'model'].includes(param.key)).map((param) => [param.key, param]),
  );
  const compiled: UnknownRecord = {};

  for (const [key, next] of Object.entries(source)) {
    if (LOCAL_CONFIG_KEYS.has(key)) compiled[key] = next;
  }
  for (const [key, param] of byKey) {
    let next = source[key] ?? outputSpec[key];
    if (key === 'size') {
      next =
        source.size ??
        source.imageSize ??
        closestSize(outputSpec.aspectRatio ?? source.aspectRatio, param.options || []);
    }
    if (next === undefined && key === 'aspectRatio') next = outputSpec.aspectRatio;
    if (next === undefined && key === 'generationCount') next = outputSpec.generationCount;
    if (next === undefined && key === 'generateAudio') next = outputSpec.generateAudio;
    const coerced = coerceParam(param, next);
    if (coerced !== undefined) compiled[key] = coerced;
  }
  return compiled;
}

/** 从 action 中保留跨模型稳定的创作意图；它不是供应商请求参数。 */
export function generationOutputSpec(
  nodeType: unknown,
  configValue: unknown,
  outputSpecValue: unknown = {},
): UnknownRecord {
  const config = generationNodeConfig(configValue);
  const explicit = isRecord(outputSpecValue) ? outputSpecValue : {};
  const allowed = OUTPUT_SPEC_KEYS_BY_TYPE[String(nodeType || '')] || new Set<string>();
  return Object.fromEntries(
    [...allowed]
      .filter((key) => explicit[key] !== undefined || config[key] !== undefined)
      .map((key) => [key, explicit[key] ?? config[key]]),
  );
}
