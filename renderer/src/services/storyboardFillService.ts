import { normalizeStoryboardShots } from '@/domain/graph/StoryboardScript';
import { t } from '@/i18n';
import { recordCanvasHistory } from '@/store/canvasHistoryStore';

export const STORYBOARD_FILL_FIELDS = [
  'plot',
  'shotSize',
  'camera',
  'motion',
  'imagePrompt',
  'videoPrompt',
  'dialogue',
  'sound',
  'characters',
  'negativePrompt',
] as const;

export type StoryboardFillField = (typeof STORYBOARD_FILL_FIELDS)[number];
export type StoryboardFillPatch = { shotId: string } & Partial<Record<StoryboardFillField, string>>;

type FillReceipt = {
  applied: boolean;
  updated: Array<{ shotId: string; fields: StoryboardFillField[] }>;
  skipped: Array<{
    shotId: string;
    field?: string;
    reason: 'missing_shot' | 'ambiguous_shot' | 'not_empty' | 'empty_value' | 'unsupported_field' | 'locked';
  }>;
};

const fillFields: ReadonlySet<string> = new Set(STORYBOARD_FILL_FIELDS);

/** Only write explicitly supplied, blank text fields. The caller owns project persistence. */
export function fillStoryboardMissingFields(
  node: { storyboardShots?: unknown; locked?: boolean },
  patches: readonly StoryboardFillPatch[],
): FillReceipt {
  const skipped: FillReceipt['skipped'] = [];
  if (node.locked) {
    return { applied: false, updated: [], skipped: patches.map(({ shotId }) => ({ shotId, reason: 'locked' })) };
  }

  const rows = Array.isArray(node.storyboardShots) ? node.storyboardShots : [];
  const existing = new Map(normalizeStoryboardShots(rows).map((row) => [row.id, row]));
  const rowIndices = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    if (id) rowIndices.set(id, rowIndices.has(id) ? -1 : index);
  }

  const updates = new Map<string, Partial<Record<StoryboardFillField, string>>>();
  for (const { shotId, ...patch } of patches) {
    const index = rowIndices.get(shotId);
    const row = existing.get(shotId);
    if (index === -1 || index === undefined || !row) {
      skipped.push({ shotId, reason: index === -1 ? 'ambiguous_shot' : 'missing_shot' });
      continue;
    }
    for (const [field, value] of Object.entries(patch)) {
      if (!fillFields.has(field)) {
        skipped.push({ shotId, field, reason: 'unsupported_field' });
        continue;
      }
      const key = field as StoryboardFillField;
      const pending = updates.get(shotId);
      if (row[key].trim() || pending?.[key]) skipped.push({ shotId, field, reason: 'not_empty' });
      else if (typeof value !== 'string' || !value.trim()) skipped.push({ shotId, field, reason: 'empty_value' });
      else if (pending) pending[key] = value;
      else updates.set(shotId, { [key]: value });
    }
  }

  const updated: FillReceipt['updated'] = [];
  if (!updates.size) return { applied: false, updated, skipped };
  recordCanvasHistory(t('canvas.storyboard.edit'));
  const next = rows.slice();
  for (const [shotId, patch] of updates) {
    const index = rowIndices.get(shotId)!;
    next[index] = { ...rows[index], ...patch };
    updated.push({ shotId, fields: STORYBOARD_FILL_FIELDS.filter((field) => Object.hasOwn(patch, field)) });
  }
  node.storyboardShots = next;
  return { applied: true, updated, skipped };
}
