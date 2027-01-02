import { t } from '@/i18n';
import { canvasNodeDimensions } from '../../../services/agentLayoutService';
import { desktopApi } from '../../../services/desktopApi.ts';
import { registerImportedMaterial } from '../../../store/assetStore.ts';
import { addCanvasEdge } from '../../../store/canvasGraphStore.ts';
import { recordCanvasHistory } from '../../../store/canvasHistoryStore.ts';
import { addNode, setSelectedNodeIds } from '../../../store/nodeStore.ts';
import { touchProject } from '../../../store/projectStore.ts';
import { showToast } from '../../../store/notificationStore';
import { inlineVideoSegmentPrompt, type InlineVideoTrimRange } from '../../../domain/graph/InlineVideoSplit';
import {
  assertCurrentVideoSplitSource,
  buildVideoSplitStoryboard,
  isCurrentVideoSplitSource,
  safeVideoSplitStem,
  type VideoSplitSource,
} from '../../../services/videoStoryboardSplitService';

export { isCurrentVideoSplitSource, videoSplitSource } from '../../../services/videoStoryboardSplitService';

export async function detectVideoSplitPoints(source: VideoSplitSource) {
  assertCurrentVideoSplitSource(source);
  const result = await desktopApi.file.detectVideoSceneCuts(source.path);
  assertCurrentVideoSplitSource(source);
  return result;
}

/** Probe a video node's real duration (ms) for the inline split editor. */
export async function probeVideoNodeDuration(
  source: VideoSplitSource,
): Promise<{ durationMs: number; hasAudio: boolean }> {
  assertCurrentVideoSplitSource(source);
  const info = await desktopApi.file.probeMedia(source.path);
  const duration = Number(info?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(t('videoSplit.noDuration'));
  const hasAudio = Boolean(await desktopApi.file.hasAudio(source.path).catch(() => false));
  assertCurrentVideoSplitSource(source);
  return { durationMs: Math.round(duration * 1000), hasAudio };
}

/**
 * Cut a video node into the given segments. Each segment becomes a real
 * video node linked back to the source; the segment length is also stored as
 * `sourceDurationMs` so the timeline can later snap back to the original beat.
 */
export async function splitVideoNode(
  selection: VideoSplitSource,
  ranges: InlineVideoTrimRange[],
  { storyboard = false, createClips = true } = {},
): Promise<string[]> {
  assertCurrentVideoSplitSource(selection);
  const { project, projectDir, node: source, path } = selection;
  if (!ranges.length) throw new Error(t('videoSplit.noRange'));
  const stem = safeVideoSplitStem(selection);
  const names = ranges.map((_range, index) => `${stem}-seg-${String(index + 1).padStart(2, '0')}.mp4`);
  let segments: any[] = [];
  if (createClips) {
    const result = await desktopApi.file.splitVideoToProject(
      path,
      ranges.map((range) => ({ startMs: range.startMs, endMs: range.endMs })),
      names,
    );
    segments = Array.isArray(result?.segments) ? result.segments : [];
    const paths = segments.map((segment) => String(segment?.filePath || segment?.path || ''));
    const valid =
      paths.length === ranges.length &&
      paths.every((file) => file && file !== path) &&
      new Set(paths).size === paths.length &&
      segments.every(
        (segment, index) => segment.startMs === ranges[index]?.startMs && segment.endMs === ranges[index]?.endMs,
      );
    if (!valid || !isCurrentVideoSplitSource(selection)) {
      await Promise.all(
        [...new Set(paths.filter((file) => file && file !== path))].map((file) =>
          desktopApi.file.trash(file, projectDir).catch(() => undefined),
        ),
      );
      assertCurrentVideoSplitSource(selection);
      throw new Error(t('videoSplit.failed'));
    }
  }
  recordCanvasHistory(t(storyboard ? 'videoSplit.createStoryboard' : 'videoSplit.label'));
  const sourceSize = canvasNodeDimensions(source);
  const originX = Math.round((Number(source.x) || 0) + sourceSize.width + 96);
  const originY = Math.round(Number(source.y) || 0);
  const ids: string[] = [];
  for (const [index, segment] of segments.entries()) {
    const range = ranges[index]!;
    const filePath = String(segment.filePath || segment.path);
    const name = String(segment.name || segment.fileName || names[index] || `segment-${index + 1}.mp4`);
    const registered = registerImportedMaterial(
      { ...segment, name, filePath, path: filePath, type: 'video/mp4', mimeType: 'video/mp4' },
      {
        resourceType: 'video',
        source: 'video-split',
        sourceType: 'video-split',
        nodeType: 'videoGeneration',
        assetTag: t('videoSplit.label'),
        reuseExisting: false,
      },
    );
    const node: any = addNode('videoGeneration', { select: false, touch: false });
    const dimensions = { width: segment.width || sourceSize.width, height: segment.height || sourceSize.height };
    Object.assign(node, {
      title: `${stem} · ${t('videoSplit.segment', { index: index + 1 })}`,
      prompt: inlineVideoSegmentPrompt(source.title || stem, range, index, ranges.length),
      x: originX,
      y: originY + index * (Math.round(sourceSize.height) + 64),
      materialId: registered.material.id,
      assetId: registered.asset?.id || '',
      resourceType: 'video',
      sourceType: 'video-split',
      generatedFrom: {
        nodeId: source.id,
        type: 'video-split',
        startMs: range.startMs,
        endMs: range.endMs,
        sourceMediaPath: path,
      },
      sourceDurationMs: Math.round(range.endMs - range.startMs),
      uploadedFile: {
        name,
        path: filePath,
        fileName: name,
        filePath,
        type: 'video/mp4',
        mimeType: 'video/mp4',
        size: segment.size || 0,
        duration: (range.endMs - range.startMs) / 1000,
        width: dimensions.width,
        height: dimensions.height,
        materialId: registered.material.id,
        assetId: registered.asset?.id || '',
        resourceType: 'video',
        source: 'video-split',
      },
    });
    registered.material.nodeId = node.id;
    addCanvasEdge(project, source.id, node.id, {
      touch: false,
      kind: 'derived-output',
      edge: { data: { skipTaskInput: true, derivation: 'video-split' } },
    });
    ids.push(node.id);
  }
  if (storyboard) {
    const table = buildVideoSplitStoryboard(
      selection,
      ranges,
      { x: originX + (ids.length ? sourceSize.width + 96 : 0), y: originY },
      ids,
    );
    setSelectedNodeIds([table.id]);
  } else {
    setSelectedNodeIds(ids);
  }
  touchProject();
  return ids;
}

export function notifyVideoSplitError(error: unknown) {
  showToast(
    t('videoSplit.failedWith', {
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}
