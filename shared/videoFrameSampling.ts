export const VIDEO_SAMPLE_DEFAULT_SCENE_THRESHOLD = 0.32;
/** 切点数量上限，避免快切视频生成过多候选帧。 */
export const VIDEO_SAMPLE_MAX_SCENE_CUTS = 240;

export interface VideoSceneCutsResult {
  durationMs: number;
  cutPointsMs: number[];
  truncated: boolean;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function normalizeSceneThreshold(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return VIDEO_SAMPLE_DEFAULT_SCENE_THRESHOLD;
  return clamp(numeric, 0.05, 0.9);
}

/** Explicit scene queries cap distinct interior millisecond positions, not raw log entries. */
export function parseVideoSceneCuts(stderr: string, durationMs: number): VideoSceneCutsResult {
  const points = new Set<number>();
  let truncated = false;
  // Media metadata is also printed to stderr; only consume actual filter frame lines.
  const pattern = /^\[Parsed_showinfo_\d+ @ [^\]\r\n]+\]\s+n:\s*\d+\s+pts:\s*-?\d+\s+pts_time:\s*(\S+)/gm;
  for (const match of stderr.matchAll(pattern)) {
    const ms = Math.round(Number(match[1]) * 1000);
    if (!Number.isFinite(ms) || ms <= 0 || ms >= durationMs || points.has(ms)) continue;
    if (points.size >= VIDEO_SAMPLE_MAX_SCENE_CUTS) {
      truncated = true;
      break;
    }
    points.add(ms);
  }
  return { durationMs, cutPointsMs: [...points].sort((left, right) => left - right), truncated };
}
