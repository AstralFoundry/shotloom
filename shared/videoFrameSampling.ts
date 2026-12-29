/**
 * 视频抽帧时间点规划（Electron 主进程与测试共用）。
 *
 * 短视频保持 2fps 密采样，方便看清动作；长视频改为「等比采样 + 镜头切换帧」：
 * 等比帧覆盖整体节奏，scene 探测到的切点补充真实镜头边界，预算受 maxFrames 限制。
 * 这样 10 分钟素材不再只有十几张等距帧，而是在有限张数内尽量覆盖每个镜头。
 */

export const VIDEO_SAMPLE_DEFAULT_MAX_FRAMES = 48;
export const VIDEO_SAMPLE_HARD_MAX_FRAMES = 120;
/** 短片按 2fps 采样；超过这个时长才启用镜头切换补帧。 */
export const VIDEO_SAMPLE_SHORT_SECONDS = 15;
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

export function normalizeSampleMaxFrames(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return VIDEO_SAMPLE_DEFAULT_MAX_FRAMES;
  return Math.round(clamp(numeric, 2, VIDEO_SAMPLE_HARD_MAX_FRAMES));
}

export function normalizeSceneThreshold(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return VIDEO_SAMPLE_DEFAULT_SCENE_THRESHOLD;
  return clamp(numeric, 0.05, 0.9);
}

/** 短视频按 2fps（至少 2 帧）；长视频先用少量等比帧打底，剩余预算留给切点。 */
export function uniformSampleCount(durationSeconds: number, maxFrames: number): number {
  const duration = Math.max(0, Number(durationSeconds) || 0);
  if (!(duration > 0)) return 0;
  if (duration <= VIDEO_SAMPLE_SHORT_SECONDS) {
    return Math.min(maxFrames, Math.max(2, Math.ceil(duration * 2)));
  }
  // Long clips: roughly one uniform frame every 10s, but leave part of the
  // budget for scene-cut frames so shot boundaries are not missed.
  const raw = Math.max(8, Math.ceil(duration / 10));
  const cap = Math.min(maxFrames, Math.max(8, Math.floor(maxFrames * 0.6)));
  return Math.min(maxFrames, Math.max(2, Math.min(raw, cap)));
}

function pickEvenly<T>(items: readonly T[], count: number): T[] {
  if (count <= 0 || !items.length) return [];
  if (items.length <= count) return [...items];
  const result: T[] = [];
  for (let index = 0; index < count; index += 1) {
    const position = Math.floor((index * items.length) / count);
    result.push(items[Math.min(items.length - 1, position)]!);
  }
  return result;
}

export type VideoFramePlanOptions = {
  maxFrames?: number;
  sceneCuts?: readonly number[];
};

/**
 * Builds sorted, de-duplicated sample timestamps for a video. Uniform frames run
 * first (always including t=0), then scene-cut frames fill the remaining budget
 * when the clip is long enough for cuts to matter. Frames closer than the min gap
 * are skipped so the contact sheet does not spend cells on near-identical images.
 */
export function planVideoFrameTimestamps(durationSeconds: number, options: VideoFramePlanOptions = {}): number[] {
  const duration = Number(durationSeconds);
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const maxFrames = normalizeSampleMaxFrames(options.maxFrames);
  const baseCount = uniformSampleCount(duration, maxFrames);
  const timestamps: number[] = [];
  for (let index = 0; index < baseCount; index += 1) {
    timestamps.push(Number(((duration * index) / baseCount).toFixed(3)));
  }

  const useSceneCuts = duration > VIDEO_SAMPLE_SHORT_SECONDS;
  if (useSceneCuts) {
    const minGap = Math.max(0.2, duration / maxFrames / 3);
    const cuts = [...new Set((options.sceneCuts ?? []).map((item) => Number(item)))]
      .filter((time) => Number.isFinite(time) && time > 0.01 && time < duration - 0.01)
      .sort((left, right) => left - right);
    const remaining = Math.max(0, maxFrames - timestamps.length);
    const candidates = pickEvenly(cuts, Math.min(cuts.length, remaining + Math.ceil(remaining / 2)));
    for (const cut of candidates) {
      if (timestamps.length >= maxFrames) break;
      if (timestamps.some((existing) => Math.abs(existing - cut) < minGap)) continue;
      timestamps.push(Number(cut.toFixed(3)));
    }
  }
  return timestamps.sort((left, right) => left - right);
}

/** Reads ffmpeg `showinfo` output (pts_time) into sorted scene-cut seconds. */
export function parseSceneCutsFromShowinfo(stderr: string, durationSeconds: number): number[] {
  const cuts: number[] = [];
  const pattern = /pts_time:\s*([0-9]+(?:\.[0-9]+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(stderr)) && cuts.length < VIDEO_SAMPLE_MAX_SCENE_CUTS) {
    const time = Number(match[1]);
    if (Number.isFinite(time) && time > 0 && time < durationSeconds) cuts.push(Number(time.toFixed(3)));
  }
  return [...new Set(cuts)].sort((left, right) => left - right);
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
