export type InlineVideoTrimRange = { startMs: number; endMs: number };

export const INLINE_VIDEO_TRIM_MIN_MS = 100;
export const INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS = INLINE_VIDEO_TRIM_MIN_MS;
export const INLINE_VIDEO_SPLIT_MAX_POINTS = 15;

export type InlineVideoSplitChunkPreset = {
  id: string;
  /** Max segment length; balanced equal chunks stay strictly under the model limit. */
  maxSegmentMs: number;
  limitLabel: string;
};

export const INLINE_VIDEO_SPLIT_CHUNK_PRESETS: readonly InlineVideoSplitChunkPreset[] = [
  { id: '15s', maxSegmentMs: 14_800, limitLabel: '15s' },
  { id: '30s', maxSegmentMs: 29_800, limitLabel: '30s' },
  { id: '45s', maxSegmentMs: 44_800, limitLabel: '45s' },
];

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** Parses loose human time input into integer ms: "30", "30s", "30秒", "MM:SS(.cc)", "HH:MM:SS(.cc)". */
export function parseInlineVideoTrimTimeMs(raw: string): number | null {
  const normalized = raw
    .trim()
    .replace(/：/g, ':')
    .replace(/[。，]/g, '.')
    .replace(/\s*(?:secs?|seconds?|s|秒)\s*$/i, '')
    .trim();
  if (!normalized) return null;
  if (!normalized.includes(':')) {
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
    const seconds = Number(normalized);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
  }
  const parts = normalized.split(':');
  if (parts.length < 2 || parts.length > 3) return null;
  const last = parts[parts.length - 1] ?? '';
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(last)) return null;
  const seconds = Number(last);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  for (let index = 0; index < parts.length - 1; index += 1) {
    if (!/^\d+$/.test(parts[index] ?? '')) return null;
  }
  if (parts.length === 2) {
    const total = Math.round((Number(parts[0]) * 60 + seconds) * 1000);
    return Number.isFinite(total) ? total : null;
  }
  const total = Math.round((Number(parts[0]) * 3600 + Number(parts[1]) * 60 + seconds) * 1000);
  return Number.isFinite(total) ? total : null;
}

export function formatInlineVideoTrimPoint(ms: number): string {
  const totalCentiseconds = Math.max(0, Math.round(ms / 10));
  const hours = Math.floor(totalCentiseconds / 360_000);
  const minutes = Math.floor((totalCentiseconds % 360_000) / 6_000);
  const seconds = Math.floor((totalCentiseconds % 6_000) / 100);
  const centiseconds = totalCentiseconds % 100;
  const base = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centiseconds).padStart(2, '0')}`;
  return hours > 0 ? `${hours}:${base}` : base;
}

export function formatInlineVideoTrimDuration(ms: number): string {
  const roundedSeconds = Math.max(0, Math.round(ms / 10)) / 100;
  return `${roundedSeconds.toFixed(2)} s`;
}

/** Keeps split points strictly inside the clip and at least one min-segment apart. */
export function normalizeInlineVideoSplitPoints(pointsMs: readonly number[], durationMs: number): number[] {
  return collectInlineVideoSplitPoints(pointsMs, durationMs, INLINE_VIDEO_SPLIT_MAX_POINTS);
}

export function planInlineVideoSceneCuts(pointsMs: readonly number[], durationMs: number) {
  const candidates = collectInlineVideoSplitPoints(pointsMs, durationMs, Infinity);
  const limit = INLINE_VIDEO_SPLIT_MAX_POINTS;
  const truncated = candidates.length > limit;
  // Keep candidates from the whole clip, not just the first busy sequence.
  const points = truncated
    ? Array.from(
        { length: limit },
        (_, index) => candidates[Math.round((index * (candidates.length - 1)) / (limit - 1))]!,
      )
    : candidates;
  return { points, truncated };
}

function collectInlineVideoSplitPoints(pointsMs: readonly number[], durationMs: number, maxPoints: number): number[] {
  const duration = Math.round(durationMs);
  if (!Number.isFinite(duration) || duration < INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS * 2) return [];
  const minPoint = INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS;
  const maxPoint = duration - INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS;
  const sorted = pointsMs
    .filter((point) => Number.isFinite(point))
    .map((point) => Math.round(point))
    .filter((point) => point >= minPoint && point <= maxPoint)
    .sort((left, right) => left - right);
  const kept: number[] = [];
  for (const point of sorted) {
    if (kept.length >= maxPoints) break;
    const previous = kept[kept.length - 1];
    if (previous !== undefined && point - previous < INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS) continue;
    kept.push(point);
  }
  return kept;
}

/** Strict write validation. Unlike timeline editing, this never snaps, sorts or drops user cuts. */
export function strictInlineVideoSplitRanges(
  pointsMs: readonly number[],
  durationMs: number,
): InlineVideoTrimRange[] | null {
  if (
    !Number.isSafeInteger(durationMs) ||
    !Array.isArray(pointsMs) ||
    pointsMs.length > INLINE_VIDEO_SPLIT_MAX_POINTS
  ) {
    return null;
  }
  const ranges: InlineVideoTrimRange[] = [];
  let startMs = 0;
  for (const endMs of [...pointsMs, durationMs]) {
    if (!Number.isSafeInteger(endMs) || endMs - startMs < INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS || endMs > durationMs) {
      return null;
    }
    ranges.push({ startMs, endMs });
    startMs = endMs;
  }
  return ranges;
}

export function inlineVideoSplitRanges(pointsMs: readonly number[], durationMs: number): InlineVideoTrimRange[] {
  const duration = Math.round(durationMs);
  const normalized = normalizeInlineVideoSplitPoints(pointsMs, duration);
  if (!normalized.length) return [];
  const boundaries = [0, ...normalized, duration];
  const ranges: InlineVideoTrimRange[] = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    ranges.push({ startMs: boundaries[index] ?? 0, endMs: boundaries[index + 1] ?? duration });
  }
  return ranges;
}

/**
 * Balanced equal-chunk cut points so every segment stays within maxSegmentMs.
 * Avoids a tiny trailing stub (e.g. 45s at <=15s -> 3 x 15s, never 15/15/12/3).
 */
export function buildInlineVideoFixedChunkSplitPoints(durationMs: number, maxSegmentMs: number): number[] {
  if (
    !Number.isFinite(durationMs) ||
    !Number.isFinite(maxSegmentMs) ||
    maxSegmentMs < INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS ||
    durationMs <= maxSegmentMs ||
    durationMs < INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS * 2
  ) {
    return [];
  }
  const segmentCount = Math.min(INLINE_VIDEO_SPLIT_MAX_POINTS + 1, Math.max(2, Math.ceil(durationMs / maxSegmentMs)));
  const points: number[] = [];
  for (let index = 1; index < segmentCount; index += 1) {
    points.push(Math.round((durationMs * index) / segmentCount));
  }
  return normalizeInlineVideoSplitPoints(points, durationMs);
}

export function insertInlineVideoSplitPoint(
  pointsMs: readonly number[],
  candidateMs: number,
  durationMs: number,
): { pointsMs: number[]; addedMs: number | null; reason?: 'too_short' | 'too_many' | 'too_close' } {
  const duration = Math.round(durationMs);
  const current = normalizeInlineVideoSplitPoints(pointsMs, duration);
  if (!Number.isFinite(duration) || duration < INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS * 2) {
    return { pointsMs: current, addedMs: null, reason: 'too_short' };
  }
  if (current.length >= INLINE_VIDEO_SPLIT_MAX_POINTS) {
    return { pointsMs: current, addedMs: null, reason: 'too_many' };
  }
  if (!Number.isFinite(candidateMs)) return { pointsMs: current, addedMs: null, reason: 'too_close' };
  const target = Math.round(candidateMs);
  if (target < INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS || target > duration - INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS) {
    return { pointsMs: current, addedMs: null, reason: 'too_close' };
  }
  if (current.some((point) => Math.abs(point - target) < INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS)) {
    return { pointsMs: current, addedMs: null, reason: 'too_close' };
  }
  return { pointsMs: [...current, target].sort((left, right) => left - right), addedMs: target };
}

export function moveInlineVideoSplitPoint(
  pointsMs: readonly number[],
  index: number,
  targetMs: number,
  durationMs: number,
): number[] {
  const duration = Math.round(durationMs);
  const current = normalizeInlineVideoSplitPoints(pointsMs, duration);
  if (index < 0 || index >= current.length || !Number.isFinite(targetMs)) return current;
  const prevBoundary = index === 0 ? 0 : (current[index - 1] ?? 0);
  const nextBoundary = index === current.length - 1 ? duration : (current[index + 1] ?? duration);
  const minTarget = prevBoundary + INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS;
  const maxTarget = nextBoundary - INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS;
  if (minTarget > maxTarget) return current;
  const clamped = clampNumber(Math.round(targetMs), minTarget, maxTarget);
  if (clamped === current[index]) return current;
  const next = [...current];
  next[index] = clamped;
  return next;
}

export function removeInlineVideoSplitPoint(pointsMs: readonly number[], index: number): number[] {
  if (index < 0 || index >= pointsMs.length) return [...pointsMs];
  return pointsMs.filter((_, itemIndex) => itemIndex !== index);
}

/** Snap radius in ms for a given grid size, based on timeline width in pixels. */
export function inlineVideoSplitSnapRadiusMs(durationMs: number, timelineWidthPx: number, gridMs = 1000): number {
  if (!(durationMs > 0) || !(timelineWidthPx > 0)) return 0;
  return Math.max(
    1,
    Math.round((Math.min(5, (gridMs / durationMs) * timelineWidthPx * 0.22) / timelineWidthPx) * durationMs),
  );
}

export function snapInlineVideoSplitPointMs(
  rawMs: number,
  pointsMs: readonly number[],
  index: number,
  durationMs: number,
  timelineWidthPx: number,
  options?: { disableSnap?: boolean },
): { valueMs: number; snapped: boolean } {
  const duration = Math.round(durationMs);
  const current = normalizeInlineVideoSplitPoints(pointsMs, duration);
  const prevBoundary = index > 0 && index < current.length ? (current[index - 1] ?? 0) : 0;
  const nextBoundary = index >= 0 && index < current.length - 1 ? (current[index + 1] ?? duration) : duration;
  const minBound = prevBoundary + INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS;
  const maxBound = nextBoundary - INLINE_VIDEO_SPLIT_MIN_SEGMENT_MS;
  const clamped =
    minBound <= maxBound
      ? clampNumber(Math.round(rawMs), minBound, maxBound)
      : clampNumber(Math.round(rawMs), 0, duration);
  if (options?.disableSnap || timelineWidthPx <= 0 || minBound > maxBound) return { valueMs: clamped, snapped: false };
  const gridMs = duration <= 60_000 ? 1000 : duration <= 180_000 ? 5000 : 10_000;
  const radius = inlineVideoSplitSnapRadiusMs(duration, timelineWidthPx, gridMs);
  const candidates = new Set<number>();
  const nearestGrid = Math.round(clamped / gridMs) * gridMs;
  if (nearestGrid >= minBound && nearestGrid <= maxBound) candidates.add(nearestGrid);
  const midpoint = Math.round(duration / 2);
  if (midpoint >= minBound && midpoint <= maxBound) candidates.add(midpoint);
  let bestValue = clamped;
  let bestDistance = radius + 1;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate - clamped);
    if (distance <= radius && distance < bestDistance) {
      bestDistance = distance;
      bestValue = candidate;
    }
  }
  return bestDistance <= radius ? { valueMs: bestValue, snapped: true } : { valueMs: clamped, snapped: false };
}

export function inlineVideoSegmentTitle(sourceTitle: string, index: number, total: number): string {
  const base = (sourceTitle || '').trim() || 'Video';
  return total > 1 ? `${base} · 片段 ${index + 1}` : `${base} · 剪辑片段`;
}

export function inlineVideoSegmentPrompt(
  sourceTitle: string,
  range: InlineVideoTrimRange,
  index: number,
  total: number,
): string {
  const base = (sourceTitle || '').trim() || '视频';
  return `从「${base}」分段 ${index + 1}/${total}（${formatInlineVideoTrimPoint(range.startMs)}–${formatInlineVideoTrimPoint(range.endMs)}）`;
}
