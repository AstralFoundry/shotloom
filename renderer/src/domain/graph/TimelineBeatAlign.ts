/**
 * 时间线「卡拍衔接」：按原片单镜时长（视频节点上的 sourceDurationMs）裁回
 * 未锁定的视觉轨片段、闭合空隙，并为相邻视频接缝补上轻量声音淡入/淡出。
 * 纯规划：不直接改时间线，调用方把返回的 actions 交给剪辑器执行（可撤销）。
 */

export type BeatAlignClip = {
  id: string;
  type: string;
  assetId?: string;
  timelineStart: number;
  duration: number;
  trimStart?: number;
  trimEnd?: number;
  speed?: number;
  fadeIn?: number;
  fadeOut?: number;
};

export type BeatAlignTrack = {
  id: string;
  type: string;
  locked?: boolean;
  clips: BeatAlignClip[];
};

export type BeatAlignProject = {
  tracks: BeatAlignTrack[];
};

export type BeatAlignAction =
  | { type: 'clip/move'; params: { clipId: string; trackId: string; startTime: number } }
  | { type: 'clip/trim'; params: { clipId: string; inPoint: number; outPoint: number } }
  | { type: 'audio/setFade'; params: { clipId: string; fadeIn: number; fadeOut: number } };

export type BeatAlignPlan = {
  actions: BeatAlignAction[];
  trimmedCount: number;
  fadedCount: number;
  closedGaps: boolean;
};

export const DEFAULT_SEAM_FADE_SECONDS = 0.1;
const MIN_CLIP_SECONDS = 0.1;

/** Extracts a usable beat length (seconds) from a canvas node's `sourceDurationMs`. */
export function sourceBeatSeconds(sourceDurationMs: unknown): number | null {
  const ms = Number(sourceDurationMs);
  if (!Number.isFinite(ms) || ms < MIN_CLIP_SECONDS * 1000) return null;
  return Math.round(ms) / 1000;
}

/**
 * Maps editor asset ids (`canvas:<nodeId>:<outputId>`) to the beat length
 * recorded on the owning canvas node, so the timeline can trim back to it.
 */
export function sourceBeatSecondsByAsset(
  assetIds: readonly string[],
  nodes: ReadonlyArray<Record<string, any>>,
): Map<string, number> {
  const result = new Map<string, number>();
  const nodeById = new Map(nodes.map((node) => [String(node.id || ''), node]));
  for (const assetId of assetIds) {
    const match = /^canvas:([^:]+):/.exec(assetId);
    const nodeId = match?.[1] || '';
    if (!nodeId) continue;
    const beat = sourceBeatSeconds(nodeById.get(nodeId)?.sourceDurationMs);
    if (beat !== null) result.set(assetId, beat);
  }
  return result;
}

export function planTimelineBeatAlignment(
  project: BeatAlignProject,
  durationSecByAssetId: ReadonlyMap<string, number>,
  options: { seamFadeSec?: number } = {},
): BeatAlignPlan {
  const seamFade = Math.max(0, Number(options.seamFadeSec ?? DEFAULT_SEAM_FADE_SECONDS));
  const actions: BeatAlignAction[] = [];
  let trimmedCount = 0;
  let fadedCount = 0;
  let closedGaps = false;

  for (const track of project.tracks || []) {
    if (track.type !== 'video' && track.type !== 'image') continue;
    if (track.locked) continue;
    const clips = [...(track.clips || [])].sort((a, b) => a.timelineStart - b.timelineStart);
    if (!clips.length) continue;

    // Only visual clips (video / image) participate; text/effect rows keep their timing.
    const visual = clips.filter((clip) => clip.type === 'video' || clip.type === 'image');
    if (!visual.length) continue;

    let cursor = 0;
    const rebuilt: Array<{ clip: BeatAlignClip; start: number; duration: number; trimmed: boolean }> = [];
    for (const clip of visual) {
      let duration = Math.max(MIN_CLIP_SECONDS, Number(clip.duration) || MIN_CLIP_SECONDS);
      let trimmed = false;
      if (clip.type === 'video' && clip.assetId) {
        const target = durationSecByAssetId.get(clip.assetId);
        if (target !== undefined && target >= MIN_CLIP_SECONDS && target < duration - 0.001) {
          duration = Math.max(MIN_CLIP_SECONDS, target);
          trimmed = true;
        }
      }
      const start = cursor;
      if (Math.abs(start - clip.timelineStart) > 0.001) {
        closedGaps = true;
        actions.push({
          type: 'clip/move',
          params: { clipId: clip.id, trackId: track.id, startTime: round(start) },
        });
      }
      if (trimmed) {
        trimmedCount += 1;
        const speed = Number(clip.speed) > 0 ? Number(clip.speed) : 1;
        const inPoint = Math.max(0, Number(clip.trimStart) || 0);
        const outPoint = inPoint + duration * speed;
        actions.push({
          type: 'clip/trim',
          params: { clipId: clip.id, inPoint: round(inPoint), outPoint: round(outPoint) },
        });
      }
      rebuilt.push({ clip, start, duration, trimmed });
      cursor = start + duration;
    }

    // Seam fades only when there are two or more video clips on the track.
    const videoIndexes = rebuilt.flatMap((entry, index) => (entry.clip.type === 'video' ? [index] : []));
    if (seamFade > 0 && videoIndexes.length >= 2) {
      for (let k = 0; k < videoIndexes.length; k += 1) {
        const index = videoIndexes[k]!;
        const entry = rebuilt[index]!;
        const maxFade = entry.duration / 2;
        const existingIn = Number(entry.clip.fadeIn) || 0;
        const existingOut = Number(entry.clip.fadeOut) || 0;
        let fadeIn = existingIn;
        let fadeOut = existingOut;
        if (k > 0) fadeIn = Math.min(maxFade, Math.max(existingIn, seamFade));
        if (k < videoIndexes.length - 1) fadeOut = Math.min(maxFade, Math.max(existingOut, seamFade));
        if (fadeIn > existingIn + 0.001 || fadeOut > existingOut + 0.001) {
          fadedCount += 1;
          actions.push({
            type: 'audio/setFade',
            params: { clipId: entry.clip.id, fadeIn: round(fadeIn), fadeOut: round(fadeOut) },
          });
        }
      }
    }
  }

  return { actions, trimmedCount, fadedCount, closedGaps };
}

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}
