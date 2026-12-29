export type BatchUploadItem = {
  /** Media type used to group and size the node. */
  kind: 'image' | 'video' | 'audio' | 'text';
  width: number;
  height: number;
};

export type BatchUploadPlacement = { x: number; y: number };

export const BATCH_UPLOAD_GAP_X = 48;
export const BATCH_UPLOAD_GAP_Y = 48;
/** Group order keeps media types together so a large batch reads as tidy shelves. */
const GROUP_ORDER: ReadonlyArray<BatchUploadItem['kind']> = ['video', 'image', 'audio', 'text'];

/**
 * Packs a batch of uploaded files into a compact, type-grouped grid starting at
 * `origin`. Each group takes its own rows: a row holds as many cards as fit
 * within `maxRowWidth` (defaults to four cards, or the widest card times four).
 */
export function planBatchUploadLayout(
  items: readonly BatchUploadItem[],
  origin: BatchUploadPlacement,
  options: { maxRowWidth?: number } = {},
): BatchUploadPlacement[] {
  const placements: BatchUploadPlacement[] = new Array(items.length);
  if (!items.length) return placements;
  const widest = Math.max(...items.map((item) => Math.max(1, item.width)));
  const maxRowWidth = Math.max(widest, options.maxRowWidth ?? widest * 4 + BATCH_UPLOAD_GAP_X * 3);
  let cursorY = origin.y;

  for (const kind of GROUP_ORDER) {
    const indexes = items.flatMap((item, index) => (item.kind === kind ? [index] : []));
    if (!indexes.length) continue;
    let cursorX = origin.x;
    let rowHeight = 0;
    let firstRowInGroup = true;
    for (const index of indexes) {
      const item = items[index]!;
      const width = Math.max(1, item.width);
      const height = Math.max(1, item.height);
      if (!firstRowInGroup && cursorX + width > origin.x + maxRowWidth) {
        cursorX = origin.x;
        cursorY += rowHeight + BATCH_UPLOAD_GAP_Y;
        rowHeight = 0;
      }
      placements[index] = { x: Math.round(cursorX), y: Math.round(cursorY) };
      cursorX += width + BATCH_UPLOAD_GAP_X;
      rowHeight = Math.max(rowHeight, height);
      firstRowInGroup = false;
    }
    cursorY += rowHeight + BATCH_UPLOAD_GAP_Y;
  }
  return placements;
}
