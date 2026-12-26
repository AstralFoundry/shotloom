// 文本节点的子任务与分镜解析；模型返回的 JSON 是松散结构，只在这里按字段真实类型收窄。
type AnyRecord = Record<string, any>;

export const TEXT_SUBTASKS = Object.freeze({
  GENERATE: 'text-generation',
  SEMANTIC_SPLIT: 'semantic-split',
  STORYBOARD: 'storyboard-generation',
  STORYBOARD_SCRIPT: 'storyboard-script',
});

export const TEXT_SUBTASK_OPTIONS = Object.freeze([
  { value: TEXT_SUBTASKS.GENERATE, label: '文本生成' },
  { value: TEXT_SUBTASKS.SEMANTIC_SPLIT, label: '语义拆分' },
  { value: TEXT_SUBTASKS.STORYBOARD, label: '分镜生成' },
  { value: TEXT_SUBTASKS.STORYBOARD_SCRIPT, label: '分镜脚本' },
]);

export function normalizeTextSubtask(value: unknown) {
  return TEXT_SUBTASK_OPTIONS.some((option) => option.value === value) ? value : TEXT_SUBTASKS.GENERATE;
}

export function stripJsonFence(value: unknown = '') {
  const text = String(value || '').trim();
  const fenced = text.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?\s*```$/i);
  return fenced ? (fenced[1] as string).trim() : text;
}

export function parseSemanticSplitResult(value: unknown = '') {
  try {
    const parsed = JSON.parse(stripJsonFence(value));
    if (!Array.isArray(parsed)) return null;
    const segments = parsed
      .map((item: AnyRecord, index: number) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const content = typeof item.content === 'string' ? item.content.trim() : '';
        const summary = typeof item.summary === 'string' ? item.summary.trim() : '';
        if (!content || !summary) return null;
        const sourceId = Number(item.id);
        return {
          id: Number.isFinite(sourceId) ? sourceId : index + 1,
          summary,
          content,
        };
      })
      .filter(Boolean);
    return segments.length ? segments : null;
  } catch {
    return null;
  }
}

export function parseStoryboardResult(value: unknown = '', rows = 3, cols = 3) {
  const count = Math.max(1, Number(rows) || 3) * Math.max(1, Number(cols) || 3);
  try {
    const parsed = JSON.parse(stripJsonFence(value));
    if (!Array.isArray(parsed)) return null;
    const cells = parsed
      .map((item: AnyRecord | string, index: number) => {
        if (typeof item === 'string') {
          const content = item.trim();
          return content ? { id: index + 1, content } : null;
        }
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const content = typeof item.content === 'string' ? item.content.trim() : '';
        if (!content) return null;
        const sourceId = Number(item.id);
        return {
          id: Number.isFinite(sourceId) ? sourceId : index + 1,
          summary: typeof item.summary === 'string' ? item.summary.trim() : '',
          content,
          schemaVersion: 2,
          scene: cleanStoryboardText(item.scene),
          shotSize: cleanStoryboardText(item.shotSize),
          cameraMove: cleanStoryboardText(item.cameraMove),
          action: cleanStoryboardText(item.action),
          orientation: cleanStoryboardText(item.orientation),
          spatialRelation: cleanStoryboardText(item.spatialRelation),
          emotion: cleanStoryboardText(item.emotion),
          duration: normalizeStoryboardDuration(item.duration),
          dialogue: cleanStoryboardText(item.dialogue),
          sound: cleanStoryboardText(item.sound),
        };
      })
      .filter(Boolean);
    if (!cells.length) return null;
    return Array.from({ length: count }, (_, index) => ({
      ...(cells[index] || {}),
      id: index + 1,
    }));
  } catch {
    return null;
  }
}

function cleanStoryboardText(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeStoryboardDuration(value: unknown) {
  const duration = Number(String(value ?? '').replace(/\s*s(?:ec(?:onds?)?)?$/i, ''));
  return Number.isFinite(duration) && duration > 0 ? duration : null;
}

export function isStructuredStoryboardCell(cell: AnyRecord | null | undefined) {
  return (
    Number(cell?.schemaVersion) >= 2 ||
    [
      'scene',
      'shotSize',
      'cameraMove',
      'action',
      'orientation',
      'spatialRelation',
      'emotion',
      'duration',
      'dialogue',
      'sound',
    ].some((key) => cell?.[key] !== undefined && cell?.[key] !== '' && cell?.[key] !== null)
  );
}
