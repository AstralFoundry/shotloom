import { t } from '@/i18n';
import { isLocalFilePath } from '../../../shared/localFilePath';
import type { VideoSceneCutsResult } from '../../../shared/videoFrameSampling';
import {
  INLINE_VIDEO_SPLIT_MAX_POINTS,
  planInlineVideoSceneCuts,
  strictInlineVideoSplitRanges,
  type InlineVideoTrimRange,
} from '../domain/graph/InlineVideoSplit';
import { createStoryboardShot } from '../domain/graph/StoryboardScript';
import { recordCanvasHistory } from '../store/canvasHistoryStore.ts';
import { setSelectedNodeIds } from '../store/nodeStore.ts';
import { store, touchProject } from '../store/projectStore.ts';
import { mediaSourcePath, selectedNodeMedia } from '../utils/nodeMedia';
import { canvasNodeDimensions } from './agentLayoutService';
import { desktopApi } from './desktopApi.ts';
import { createStoryboardScriptNode, storyboardSourceVideo } from './storyboardScriptService';

export function videoSplitSource(nodeId: string) {
  const { project, projectDir, filePath: projectFilePath } = store;
  const node = project.nodes.find((item) => item.id === nodeId && !item.archived);
  const media = selectedNodeMedia(node, project);
  const path = mediaSourcePath(media);
  if (node?.type !== 'videoGeneration' || !media || !path) return null;
  const mediaKind = media === node ? 'node' : media === node.uploadedFile ? 'upload' : 'output';
  const outputId = mediaKind === 'output' ? String(media.id || '') : '';
  const explicitMaterialId = String(media.materialId || '');
  const materialId =
    explicitMaterialId || String(project.materials.find((material) => mediaSourcePath(material) === path)?.id || '');
  return {
    project,
    projectId: project.id,
    projectDir,
    projectFilePath,
    node,
    nodeId,
    path,
    mediaKind,
    outputId,
    materialId,
    explicitMaterialId,
  };
}

export type VideoSplitSource = NonNullable<ReturnType<typeof videoSplitSource>>;

function sourceIdentity(source: VideoSplitSource) {
  return [
    source.projectId,
    source.projectDir,
    source.projectFilePath,
    source.nodeId,
    source.mediaKind,
    source.outputId,
    source.materialId,
    source.path,
  ];
}

export function isCurrentVideoSplitSource(source: VideoSplitSource) {
  const current = videoSplitSource(source.nodeId);
  if (current?.project !== source.project || current.node !== source.node) return false;
  const currentIdentity = sourceIdentity(current);
  return sourceIdentity(source).every((value, index) => value === currentIdentity[index]);
}

type ErrorCode = 'LOCAL_VIDEO_REQUIRED' | 'VIDEO_SOURCE_CHANGED' | 'INVALID_SHOT_CUTS' | 'VIDEO_SCAN_FAILED';

export class VideoStoryboardSplitError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'VideoStoryboardSplitError';
  }
}

export function assertCurrentVideoSplitSource(source: VideoSplitSource) {
  if (!isCurrentVideoSplitSource(source)) throw sourceChanged();
}

function sourceChanged() {
  return new VideoStoryboardSplitError('VIDEO_SOURCE_CHANGED', t('videoReverse.sourceChanged'));
}

function localVideoRequired() {
  return new VideoStoryboardSplitError('LOCAL_VIDEO_REQUIRED', t('videoSplit.noVideo'));
}

function scanFailed() {
  return new VideoStoryboardSplitError('VIDEO_SCAN_FAILED', t('videoSplit.failed'));
}

function requireLocalSplitSource(nodeId: string) {
  const source = videoSplitSource(nodeId);
  const platform = desktopApi.platform === 'browser' ? undefined : desktopApi.platform;
  // Use the desktop platform when available, so Windows device/UNC aliases cannot masquerade as POSIX paths.
  if (!source || !isLocalFilePath(source.path, platform)) throw localVideoRequired();
  if (!isPinnedLocalSource(source)) throw localVideoRequired();
  return source;
}

function isPinnedLocalSource(source: VideoSplitSource) {
  const pinned = storyboardSourceVideo({ ...storyboardSourcePin(source), startMs: 0, endMs: 1 }, source.project);
  if (mediaSourcePath(pinned?.media) !== source.path) return false;
  // Stable output or explicit material IDs take precedence over the legacy path fallback.
  return (
    Boolean(source.outputId || source.explicitMaterialId) ||
    source.project.materials.filter((item) => mediaSourcePath(item) === source.path).length === 1
  );
}

async function readCurrent<T>(source: VideoSplitSource, read: () => Promise<T>, failure: () => Error): Promise<T> {
  assertCurrentVideoSplitSource(source);
  let result: T;
  try {
    result = await read();
  } catch {
    assertCurrentVideoSplitSource(source);
    throw failure();
  }
  assertCurrentVideoSplitSource(source);
  return result;
}

const localOnly = { localOnly: true } as const;

async function fileVersion(source: VideoSplitSource, failure: () => Error) {
  const result = await readCurrent<{ checksum: string; checksumAlgorithm: string; size: number }>(
    source,
    () => desktopApi.file.checksum(source.path, localOnly),
    failure,
  );
  if (
    typeof result?.checksum !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(result.checksum) ||
    result.checksumAlgorithm !== 'sha256' ||
    !Number.isSafeInteger(result.size) ||
    result.size <= 0
  ) {
    throw failure();
  }
  return `${result.checksum.toLowerCase()}:${result.size}`;
}

async function fingerprint(source: VideoSplitSource, version: string, durationMs: number) {
  // Stable across app reloads; no path or source identity is serialized into the tool result.
  const bytes = new TextEncoder().encode(
    JSON.stringify(['video-split-v1', ...sourceIdentity(source), version, durationMs]),
  );
  const digest = await readCurrent(source, () => crypto.subtle.digest('SHA-256', bytes), scanFailed);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function detectVideoSceneCandidates(nodeId: string): Promise<{
  durationMs: number;
  pointsMs: number[];
  truncated: boolean;
  sourceToken: string;
}> {
  const source = requireLocalSplitSource(nodeId);
  const before = await fileVersion(source, localVideoRequired);
  const result = await readCurrent<VideoSceneCutsResult>(
    source,
    () => desktopApi.file.detectVideoSceneCuts(source.path, localOnly),
    scanFailed,
  );
  if (!Number.isSafeInteger(result?.durationMs) || result.durationMs <= 0 || !Array.isArray(result.cutPointsMs)) {
    throw scanFailed();
  }
  if ((await fileVersion(source, sourceChanged)) !== before) throw sourceChanged();
  const sourceToken = await fingerprint(source, before, result.durationMs);
  assertCurrentVideoSplitSource(source);
  if (!isPinnedLocalSource(source)) throw sourceChanged();
  const { points, truncated } = planInlineVideoSceneCuts(result.cutPointsMs, result.durationMs);
  return {
    durationMs: result.durationMs,
    pointsMs: points,
    truncated: truncated || result.truncated === true,
    sourceToken,
  };
}

export function safeVideoSplitStem(source: VideoSplitSource) {
  return String(source.node.title || source.path.split(/[\\/]/).pop() || 'video')
    .replace(/\.[a-z0-9]{1,10}$/i, '')
    .replace(/[\\/:*?"<>|]/g, '-');
}

function storyboardSourcePin({ nodeId, outputId, materialId }: VideoSplitSource) {
  return { nodeId, ...(outputId ? { outputId } : {}), ...(materialId ? { materialId } : {}) };
}

/** Shared table construction; UI may attach independently created clips as shot references. */
export function buildVideoSplitStoryboard(
  source: VideoSplitSource,
  ranges: readonly InlineVideoTrimRange[],
  position: { x: number; y: number },
  clipIds: readonly string[] = [],
) {
  const pin = storyboardSourcePin(source);
  const shots = ranges.map(({ startMs, endMs }, index) => {
    const clipId = clipIds[index];
    return {
      ...createStoryboardShot(index + 1, { sourceRange: { ...pin, startMs, endMs } }),
      ...(clipId ? { referenceNodeIds: [clipId], assetRoles: { [clipId]: 'motion' as const } } : {}),
    };
  });
  const table = createStoryboardScriptNode(position, { history: false, select: false, touch: false, shots });
  table.title = t('videoSplit.storyboardTitle', { name: safeVideoSplitStem(source) });
  table.titleOverride = table.title;
  return table;
}

/** Only creates a draft table. Never makes clips, imports files or submits model tasks. */
export async function createStoryboardFromVideoCuts(
  nodeId: string,
  pointsMs: readonly number[],
  sourceToken: string,
  assertCanWrite?: () => void,
  { touch = true, select = false } = {},
): Promise<{ storyboardNodeId: string; shotCount: number }> {
  if (typeof sourceToken !== 'string' || !/^[0-9a-f]{64}$/.test(sourceToken)) throw sourceChanged();
  const invalidCuts = () => new VideoStoryboardSplitError('INVALID_SHOT_CUTS', t('videoSplit.tooClose'));
  if (!Array.isArray(pointsMs) || pointsMs.length > INLINE_VIDEO_SPLIT_MAX_POINTS) throw invalidCuts();
  const requestedPoints = [...pointsMs];
  const source = requireLocalSplitSource(nodeId);
  const before = await fileVersion(source, sourceChanged);
  const probe = await readCurrent<{ duration: number | null; width: number | null; height: number | null }>(
    source,
    () => desktopApi.file.probeMedia(source.path, localOnly),
    scanFailed,
  );
  const durationMs = Math.round(Number(probe?.duration) * 1000);
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs <= 0 ||
    !(Number(probe?.width) > 0 && Number(probe?.height) > 0)
  ) {
    throw scanFailed();
  }
  if ((await fingerprint(source, before, durationMs)) !== sourceToken) throw sourceChanged();
  const ranges = strictInlineVideoSplitRanges(requestedPoints, durationMs);
  if (!ranges) throw invalidCuts();
  if ((await fileVersion(source, sourceChanged)) !== before) throw sourceChanged();

  // No asynchronous boundary from the fence through the first mutation.
  assertCanWrite?.();
  assertCurrentVideoSplitSource(source);
  if (!isPinnedLocalSource(source)) throw sourceChanged();
  const { width } = canvasNodeDimensions(source.node);
  recordCanvasHistory(t('videoSplit.createStoryboard'));
  const table = buildVideoSplitStoryboard(source, ranges, {
    x: (Number(source.node.x) || 0) + width + 96,
    y: Number(source.node.y) || 0,
  });
  if (select) setSelectedNodeIds([table.id]);
  if (touch) touchProject();
  return { storyboardNodeId: table.id, shotCount: ranges.length };
}
