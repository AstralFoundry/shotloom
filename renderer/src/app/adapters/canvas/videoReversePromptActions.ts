import { getGenerationInputModes, getModelIdsByType } from '@/domain/catalog/ModelCatalog';
import { canvasNodeDimensions, type CanvasSizedNode } from '@/domain/graph/CanvasNodeDimensions';
import { MAX_STORYBOARD_SHOTS } from '@/domain/graph/StoryboardScript';
import {
  VIDEO_REVERSE_JSON_EXAMPLE,
  VIDEO_REVERSE_SCHEMA,
  storyboardFromVideoFacts,
  type VideoReverseFacts,
} from '@/domain/graph/VideoReverseFacts';
import { t } from '@/i18n';
import { desktopApi } from '@/services/desktopApi';
import { createStoryboardScriptNode } from '@/services/storyboardScriptService';
import { registerImportedMaterial } from '@/store/assetStore';
import { addCanvasEdge } from '@/store/canvasGraphStore';
import { recordCanvasHistory } from '@/store/canvasHistoryStore';
import { addNode, defaultGenerationConfig } from '@/store/nodeStore';
import { showToast } from '@/store/notificationStore';
import { store, touchProject } from '@/store/projectStore';
import { isModelAvailable, saveAppSettings, settingsStore } from '@/store/settingsStore';
import { normalizeCustomImageStyle } from '@/utils/imageStylePresets';
import { createNodeMediaCatalog, localMediaPath, selectedNodeMedia } from '@/utils/nodeMedia';
import { videoContactSheet, type VideoFramePreview } from '@/utils/videoContactSheet';
import { captureVideoFrame } from './canvasMediaActions';

type ReviewNode = CanvasSizedNode & {
  id: string;
  title?: string;
  archived?: boolean;
  videoReviewVersion?: number;
  x?: number;
  y?: number;
};
type ReviewEdge = { source: string; target: string; data?: Record<string, unknown> };

export function videoReviewSource(nodeId: string) {
  const project = store.project;
  const edges = project.edges as ReviewEdge[];
  const nodes = project.nodes as ReviewNode[];
  const review = nodes.find((node) => node.id === nodeId && !node.archived);
  if (!review) return null;
  const binding = edges.find((edge) => edge.target === nodeId && edge.data?.derivation === 'video-review-source');
  if (binding) {
    const source = nodes.find(
      (node) => node.id === binding.source && node.type === 'videoGeneration' && !node.archived,
    );
    if (!source) return null;
    const media = createNodeMediaCatalog(project);
    const path = [media.selected(source), ...media.outputs(source)]
      .map(localMediaPath)
      .find((item) => item && item === binding.data?.sourceMediaPath);
    return path ? { id: source.id, title: source.title || '', path, verified: true } : null;
  }
  if (review.videoReviewVersion === 1) return null;
  const evidence = edges.find(
    (edge) =>
      edge.target === nodeId &&
      edge.data?.creationSource === 'video-reverse-prompt' &&
      edge.data?.inputRole === 'referenceImage',
  );
  const origin =
    evidence &&
    edges.find((edge) => edge.target === evidence.source && edge.data?.derivation === 'video-reverse-prompt');
  const source =
    origin && nodes.find((node) => node.id === origin.source && node.type === 'videoGeneration' && !node.archived);
  const path = localMediaPath(selectedNodeMedia(source, project));
  return source && path ? { id: source.id, title: source.title || '', path, verified: false } : null;
}

export async function captureVideoReviewFrame(nodeId: string, seconds: number | 'last') {
  const source = videoReviewSource(nodeId);
  if (!source) throw new Error(t('videoReview.noSource'));
  await captureVideoFrame(source.id, seconds, {
    path: source.path,
    parentId: nodeId,
    sourceIsCurrent: () => videoReviewSource(nodeId)?.path === source.path,
  });
}

export async function createVideoReversePromptNode(nodeId: string): Promise<void> {
  const { project, projectDir } = store;
  const source = (
    project.nodes as Array<CanvasSizedNode & { id: string; type: string; archived?: boolean; x?: number; y?: number }>
  ).find((node) => node.id === nodeId && node.type === 'videoGeneration' && !node.archived);
  const path = localMediaPath(selectedNodeMedia(source, project));
  if (!source || !path) return showToast(t('videoReverse.noVideo'));
  if (!projectDir) return showToast(t('videoReverse.noProject'));

  const candidates = getModelIdsByType('textGeneration').flatMap((model) => {
    const mode = getGenerationInputModes(model).find((item) => item.maxImages > 0 && item.slots.includes('reference'));
    return mode ? [{ model, mode }] : [];
  });
  const supportsAudio = ({ mode }: (typeof candidates)[number]) =>
    mode.maxAudios > 0 && mode.slots.includes('referenceAudio');
  const configured = candidates.filter(({ model }) => isModelAvailable(model));
  const choice = configured.find(supportsAudio) || configured[0] || candidates.find(supportsAudio) || candidates[0];
  if (!choice) return showToast(t('imageReverse.error.noModel'));

  const sourceIsCurrent = () =>
    store.project === project &&
    store.projectDir === projectDir &&
    project.nodes.includes(source) &&
    !source.archived &&
    localMediaPath(selectedNodeMedia(source, project)) === path;

  const temporaryPaths: string[] = [];
  try {
    const { duration, frames }: { duration: number; frames: VideoFramePreview[] } =
      await desktopApi.file.sampleVideoFrames(path);
    const dataUrl = await videoContactSheet(frames);
    let audioData = '';
    let audioNotes = t('videoReverse.visualOnly');
    if (supportsAudio(choice)) {
      try {
        audioData = await desktopApi.file.extractAnalysisAudio(path);
        audioNotes = audioData
          ? t('videoReverse.withAudio', { seconds: Math.min(Math.ceil(duration), 1200) })
          : t('videoReverse.noAudio');
      } catch {
        audioNotes = t('videoReverse.audioUnavailable');
      }
    }
    if (!sourceIsCurrent()) throw new Error(t('videoReverse.sourceChanged'));
    const file = await desktopApi.file.saveDataUrlToProject(dataUrl, `video-frames-${crypto.randomUUID()}.jpg`);
    const filePath = String(file?.filePath || file?.path || '');
    if (!filePath) throw new Error(t('videoReverse.noSheet'));
    temporaryPaths.push(filePath);
    if (!sourceIsCurrent()) throw new Error(t('videoReverse.sourceChanged'));
    let audioFile: typeof file | undefined;
    if (audioData) {
      audioFile = await desktopApi.file.saveDataUrlToProject(audioData, `video-analysis-${crypto.randomUUID()}.mp3`);
      const audioPath = String(audioFile?.filePath || audioFile?.path || '');
      if (!audioPath) throw new Error(t('videoReverse.audioUnreadable'));
      temporaryPaths.push(audioPath);
      if (!sourceIsCurrent()) throw new Error(t('videoReverse.sourceChanged'));
    }

    recordCanvasHistory(t('videoReverse.label'));
    const evidence = addNode('imageGeneration', { select: false });
    const title = t('videoReverse.sheet');
    const { material } = registerImportedMaterial(
      { ...file, mimeType: 'image/jpeg' },
      {
        resourceType: 'image',
        sourceType: 'video-reverse-prompt',
        nodeType: 'imageGeneration',
      },
    );
    const evidenceX = Math.round(Number(source.x || 0) + canvasNodeDimensions(source).width + 96);
    const rowY = Math.round(Number(source.y || 0));
    Object.assign(evidence, {
      title,
      x: evidenceX,
      y: rowY,
      materialId: material.id,
      filePath,
      resourceType: 'image',
      sourceType: 'video-reverse-prompt',
    });
    material.nodeId = evidence.id;
    const audio = audioFile ? addNode('audioGeneration', { select: false }) : null;
    if (audio && audioFile) {
      const resourceType = 'audio';
      const { material: track } = registerImportedMaterial(
        { ...audioFile, mimeType: 'audio/mpeg' },
        {
          resourceType,
          sourceType: 'video-reverse-prompt',
          nodeType: 'audioGeneration',
        },
      );
      Object.assign(audio, {
        title: t('videoReverse.audioTrack'),
        x: evidenceX,
        y: rowY + canvasNodeDimensions(evidence).height + 64,
        resourceType,
        materialId: track.id,
        filePath: track.path,
        sourceType: 'video-reverse-prompt',
      });
      track.nodeId = audio.id;
    }

    const analysis = addNode('textGeneration');
    Object.assign(analysis, {
      title: t('videoReview.node'),
      x: evidenceX + canvasNodeDimensions(evidence).width + 96,
      y: rowY,
      model: choice.model,
      inputMode: choice.mode.value,
      config: defaultGenerationConfig('textGeneration', choice.model),
      videoReverseSchema: VIDEO_REVERSE_SCHEMA,
      videoReviewVersion: 1,
      prompt: `${t('videoReverse.prompt', {
        duration: Number(duration.toFixed(3)),
        times: frames.map(({ seconds }) => seconds).join(', '),
        audioNotes,
      })}\n${t('videoReview.prompt')}\n${JSON.stringify(VIDEO_REVERSE_JSON_EXAMPLE)}`,
    });
    addCanvasEdge(project, source.id, evidence.id, {
      touch: false,
      kind: 'derived-output',
      edge: { data: { skipTaskInput: true, derivation: 'video-reverse-prompt' } },
    });
    addCanvasEdge(project, evidence.id, analysis.id, {
      touch: false,
      kind: 'typed-input',
      edge: {
        data: {
          inputRole: 'referenceImage',
          inputSlot: 'reference',
          required: true,
          creationSource: 'video-reverse-prompt',
        },
      },
    });
    addCanvasEdge(project, source.id, analysis.id, {
      touch: false,
      kind: 'derived-output',
      edge: { data: { skipTaskInput: true, derivation: 'video-review-source', sourceMediaPath: path } },
    });
    if (audio) {
      addCanvasEdge(project, source.id, audio.id, {
        touch: false,
        kind: 'derived-output',
        edge: { data: { skipTaskInput: true, derivation: 'video-reverse-prompt' } },
      });
      addCanvasEdge(project, audio.id, analysis.id, {
        touch: false,
        kind: 'typed-input',
        edge: {
          data: {
            inputRole: 'referenceAudio',
            inputSlot: 'referenceAudio',
            required: true,
            creationSource: 'video-reverse-prompt',
          },
        },
      });
    }
    temporaryPaths.length = 0;
    touchProject();
    if (!audio) showToast(audioNotes);
    showToast(t('videoReverse.ready'));
  } catch (error) {
    await Promise.all(temporaryPaths.map((path) => desktopApi.file.trash(path, projectDir).catch(() => undefined)));
    showToast(t('videoReverse.failed', { error: error instanceof Error ? error.message : String(error) }));
  }
}

export function createStoryboardFromVideoReverse(nodeId: string, facts: VideoReverseFacts): boolean {
  const source = store.project.nodes.find(
    (item: { id: string; archived?: boolean }) => item.id === nodeId && !item.archived,
  );
  if (!source || !facts.shots.length) return false;
  const rows = storyboardFromVideoFacts(facts);
  recordCanvasHistory(t('videoReverse.makeStoryboard'));
  let nextY = Number(source.y || 0);
  for (let index = 0; index < rows.length; index += MAX_STORYBOARD_SHOTS) {
    const node = createStoryboardScriptNode(
      {
        x: Number(source.x || 0) + canvasNodeDimensions(source).width + 96,
        y: nextY,
      },
      { history: false, select: index === 0 },
    );
    node.storyboardShots = rows
      .slice(index, index + MAX_STORYBOARD_SHOTS)
      .map((row, rowIndex) => ({ ...row, shotNumber: rowIndex + 1 }));
    addCanvasEdge(store.project, source.id, node.id, {
      touch: false,
      kind: 'derived-output',
      edge: { data: { skipTaskInput: true, derivation: 'video-reverse-prompt' } },
    });
    nextY += canvasNodeDimensions({ ...node, type: 'textGeneration' }).height + 96;
  }
  touchProject();
  return true;
}

export async function saveVideoReverseStyle(label: string, facts: VideoReverseFacts): Promise<boolean> {
  const style = normalizeCustomImageStyle({
    id: `custom:${crypto.randomUUID()}`,
    label,
    prompt: facts.style.prompt,
    category: 'other',
  });
  if (!style) return false;
  await saveAppSettings({ imageStyleLibrary: { custom: [...settingsStore.imageStyleLibrary.custom, style] } });
  return true;
}
