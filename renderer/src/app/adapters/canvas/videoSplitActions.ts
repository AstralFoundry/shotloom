import { t } from '@/i18n';
import { canvasNodeDimensions } from '../../../services/agentLayoutService';
import { desktopApi } from '../../../services/desktopApi.ts';
import { registerImportedMaterial } from '../../../store/assetStore.ts';
import { addCanvasEdge } from '../../../store/canvasGraphStore.ts';
import { recordCanvasHistory } from '../../../store/canvasHistoryStore.ts';
import { addNode, setSelectedNodeIds } from '../../../store/nodeStore.ts';
import { store, touchProject } from '../../../store/projectStore.ts';
import { showToast } from '../../../store/notificationStore';
import { inlineVideoSegmentPrompt, type InlineVideoTrimRange } from '../../../domain/graph/InlineVideoSplit';
import { selectedNodeLocalMedia } from './canvasMediaSelection';

function safeStem(node: any, path: string) {
  return String(node?.title || path.split(/[\\/]/).pop() || 'video')
    .replace(/\.[a-z0-9]{1,10}$/i, '')
    .replace(/[\\/:*?"<>|]/g, '-');
}

/** Probe a video node's real duration (ms) for the inline split editor. */
export async function probeVideoNodeDuration(id: string): Promise<{ durationMs: number; hasAudio: boolean }> {
  const source: any = (store.project.nodes || []).find((item: any) => item.id === id && !item.archived);
  const path = selectedNodeLocalMedia(store.project, source).sourcePath;
  if (!source || source.type !== 'videoGeneration' || !path) throw new Error(t('videoSplit.noVideo'));
  const info = await desktopApi.file.probeMedia(path);
  const duration = Number(info?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(t('videoSplit.noDuration'));
  return {
    durationMs: Math.round(duration * 1000),
    hasAudio: Boolean(await desktopApi.file.hasAudio(path).catch(() => false)),
  };
}

/**
 * Cut a video node into the given segments. Each segment becomes a real
 * video node linked back to the source; the segment length is also stored as
 * `sourceDurationMs` so the timeline can later snap back to the original beat.
 */
export async function splitVideoNode(id: string, ranges: InlineVideoTrimRange[]): Promise<string[]> {
  const { project, projectDir } = store;
  const source: any = (project.nodes || []).find((item: any) => item.id === id && !item.archived);
  const path = selectedNodeLocalMedia(project, source).sourcePath;
  if (!source || source.type !== 'videoGeneration' || !path) throw new Error(t('videoSplit.noVideo'));
  if (!ranges.length) throw new Error(t('videoSplit.noRange'));
  const stem = safeStem(source, path);
  const names = ranges.map((_range, index) => `${stem}-seg-${String(index + 1).padStart(2, '0')}.mp4`);
  const result: any = await desktopApi.file.splitVideoToProject(
    path,
    ranges.map((range) => ({ startMs: range.startMs, endMs: range.endMs })),
    names,
  );
  const segments: any[] = Array.isArray(result?.segments) ? result.segments : [];
  if (segments.length !== ranges.length) throw new Error(t('videoSplit.failed'));
  if (
    store.project !== project ||
    store.projectDir !== projectDir ||
    !project.nodes.includes(source) ||
    source.archived
  ) {
    await Promise.all(
      segments.map((segment) =>
        desktopApi.file.trash(String(segment.filePath || segment.path || ''), projectDir).catch(() => undefined),
      ),
    );
    throw new Error(t('videoReverse.sourceChanged'));
  }
  recordCanvasHistory(t('videoSplit.label'));
  const sourceSize = canvasNodeDimensions(source);
  const originX = Math.round((Number(source.x) || 0) + sourceSize.width + 96);
  const originY = Math.round(Number(source.y) || 0);
  const ids: string[] = [];
  for (let index = 0; index < ranges.length; index += 1) {
    const range = ranges[index]!;
    const segment = segments[index]!;
    const filePath = String(segment.filePath || segment.path || '');
    if (!filePath) continue;
    const name = String(segment.name || segment.fileName || names[index] || `segment-${index + 1}.mp4`);
    const registered = registerImportedMaterial(
      { ...segment, name, filePath, path: filePath, type: 'video/mp4', mimeType: 'video/mp4' },
      {
        resourceType: 'video',
        source: 'video-split',
        sourceType: 'video-split',
        nodeType: 'videoGeneration',
        assetTag: t('videoSplit.label'),
      },
    );
    if (!registered.material) continue;
    const node: any = addNode('videoGeneration', { select: false });
    const dimensions = { width: segment.width || sourceSize.width, height: segment.height || sourceSize.height };
    Object.assign(node, {
      title: ranges.length > 1 ? `${stem} · 片段 ${index + 1}` : `${stem} · 剪辑片段`,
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
  if (!ids.length) throw new Error(t('videoSplit.failed'));
  setSelectedNodeIds(ids);
  touchProject();
  showToast(t('videoSplit.done', { count: ids.length }));
  return ids;
}

export function notifyVideoSplitError(error: unknown) {
  showToast(
    t('videoSplit.failedWith', {
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}
