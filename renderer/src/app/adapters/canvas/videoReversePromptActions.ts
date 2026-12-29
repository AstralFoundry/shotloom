import { getGenerationInputModes, getModelIdsByType } from '@/domain/catalog/ModelCatalog';
import { canvasNodeDimensions } from '@/domain/graph/CanvasNodeDimensions';
import { normalizeVideoReverseOutputMode, type VideoReverseOutputMode } from '@/domain/graph/VideoReverseCompiler';
import { VIDEO_REVERSE_JSON_EXAMPLE } from '@/domain/graph/VideoReverseFacts';
import { isVideoReversePromptState, type VideoReversePromptState } from '@/domain/graph/VideoReversePromptState';
import { t } from '@/i18n';
import { desktopApi } from '@/services/desktopApi';
import { videoReviewSourceIdentity } from '@/services/videoStoryboardFacts';
import { registerImportedMaterial } from '@/store/assetStore';
import { addCanvasEdge } from '@/store/canvasGraphStore';
import { recordCanvasHistory } from '@/store/canvasHistoryStore';
import { addNode, defaultGenerationConfig } from '@/store/nodeStore';
import { showToast } from '@/store/notificationStore';
import { isModelAvailable } from '@/store/settingsStore';
import { runNode } from '@/store/taskStore';
import { store, touchProject } from '@/store/projectStore';
import { mediaSourcePath, selectedNodeMedia } from '@/utils/nodeMedia';
import { videoContactSheet, type VideoFramePreview } from '@/utils/videoContactSheet';

/** Short model label used in result titles, matching BeefTV's title pattern. */
function modelShortName(model: string) {
  const raw = String(model || '').trim();
  const afterProvider = raw.includes('::') ? raw.slice(raw.lastIndexOf('::') + 2) : raw;
  return afterProvider.includes('/') ? afterProvider.slice(afterProvider.lastIndexOf('/') + 1) : afterProvider;
}

export function buildReversePromptResultTitle(
  sourceTitle: string,
  outputMode: VideoReverseOutputMode,
  targetModel: string,
): string {
  const base = (sourceTitle || t('videoReverse.defaultSource')).trim().slice(0, 18);
  const modeLabel = t(`videoCompile.mode.${outputMode}`);
  if (outputMode === 'video_prompt' || outputMode === 'frame_and_video') {
    const model = modelShortName(targetModel);
    return model ? `${base} · ${modeLabel} (${model})` : `${base} · ${modeLabel}`;
  }
  return `${base} · ${modeLabel}`;
}

export function videoReviewSource(nodeId: string) {
  const project = store.project;
  const review = (project.nodes || []).find(
    (node: any) => node.id === nodeId && !node.archived && isVideoReversePromptState(node.videoReversePrompt),
  );
  if (!review) return null;
  const sourceId = (review.videoReversePrompt as VideoReversePromptState).sourceNodeId;
  const source = (project.nodes || []).find(
    (node: any) => node.id === sourceId && node.type === 'videoGeneration' && !node.archived,
  );
  if (!source) return null;
  // Prefer the exact file the review was built from; the source node may have
  // gained new outputs since, and switching outputs must not retarget the review.
  const binding = (project.edges || []).find(
    (edge) => edge.source === source.id && edge.target === nodeId && edge.data?.derivation === 'video-review-source',
  );
  const path = String(binding?.data?.sourceMediaPath || '');
  return path ? { id: source.id, title: source.title || '', path, verified: true } : null;
}

export type CreateVideoReversePromptOptions = Partial<
  Omit<VideoReversePromptState, 'sourceNodeId' | 'source' | 'facts'>
>;

export type VideoReverseAnalysisCandidate = {
  model: string;
  /** The mode that consumes the original clip directly (video understanding). */
  supportsVideo: boolean;
  supportsImages: boolean;
  supportsAudio: boolean;
};

/**
 * Text models that can analyze a video. Models whose mode takes `inputVideo`
 * (e.g. Gemini video reference analysis) come first; image+audio vision models
 * are the fallback when only a contact sheet can be sent.
 */
export function videoReverseAnalysisCandidates(): VideoReverseAnalysisCandidate[] {
  const candidates: VideoReverseAnalysisCandidate[] = [];
  for (const model of getModelIdsByType('textGeneration')) {
    const modes = getGenerationInputModes(model);
    const mediaMode = modes.find((item) => item.maxVideos > 0 && item.slots.includes('inputVideo'));
    const imageMode = modes.find((item) => item.maxImages > 0 && item.slots.includes('reference'));
    const mode = mediaMode || imageMode;
    if (!mode) continue;
    candidates.push({
      model,
      supportsVideo: Boolean(mediaMode),
      supportsImages: mode.maxImages > 0,
      supportsAudio: Boolean(mode.maxAudios) && mode.slots.includes('referenceAudio'),
    });
  }
  const configured = candidates.filter((item) => isModelAvailable(item.model));
  const ordered = (list: VideoReverseAnalysisCandidate[]) => [
    ...list.filter((item) => item.supportsVideo && item.supportsAudio),
    ...list.filter((item) => item.supportsVideo && !item.supportsAudio),
    ...list.filter((item) => !item.supportsVideo && item.supportsAudio),
    ...list.filter((item) => !item.supportsVideo && !item.supportsAudio),
  ];
  return ordered(configured.length ? configured : candidates);
}

/** The default analysis model: configured video-capable model first. */
export function resolveVideoReverseAnalysisModel(): string {
  return videoReverseAnalysisCandidates()[0]?.model || '';
}

export async function createVideoReversePromptNode(
  nodeId: string,
  input: CreateVideoReversePromptOptions = {},
): Promise<void> {
  const { project, projectDir } = store;
  const source = project.nodes.find(
    (node: any) => node.id === nodeId && node.type === 'videoGeneration' && !node.archived,
  );
  const media = selectedNodeMedia(source, project);
  const path = mediaSourcePath(media);
  if (!source || !media || !path) return showToast(t('videoReverse.noVideo'));
  if (!projectDir) return showToast(t('videoReverse.noProject'));

  const candidates = videoReverseAnalysisCandidates();
  const chosenModel =
    input.reviewModel && candidates.some((item) => item.model === input.reviewModel)
      ? input.reviewModel
      : candidates[0]?.model;
  const chosen = candidates.find((item) => item.model === chosenModel);
  const modes = chosenModel ? getGenerationInputModes(chosenModel) : [];
  const mode =
    modes.find((item) => item.maxVideos > 0 && item.slots.includes('inputVideo')) ||
    modes.find((item) => item.maxImages > 0 && item.slots.includes('reference'));
  if (!chosen || !mode) return showToast(t('imageReverse.error.noModel'));
  const choice = { model: chosenModel, mode };

  const identity = videoReviewSourceIdentity(project, source, media);
  const sourceIsCurrent = () => {
    if (
      store.project !== project ||
      store.projectDir !== projectDir ||
      !project.nodes.includes(source) ||
      source.archived
    )
      return false;
    const current = selectedNodeMedia(source, project);
    return Boolean(
      current &&
        mediaSourcePath(current) === path &&
        JSON.stringify(videoReviewSourceIdentity(project, source, current)) === JSON.stringify(identity),
    );
  };

  const temporaryPaths: string[] = [];
  try {
    const { duration, frames }: { duration: number; frames: VideoFramePreview[] } =
      await desktopApi.file.sampleVideoFrames(path);
    const dataUrl = await videoContactSheet(frames);
    let audioData = '';
    let audioNotes = t('videoReverse.visualOnly');
    if (chosen.supportsAudio) {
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
      { resourceType: 'image', sourceType: 'video-reverse-prompt', nodeType: 'imageGeneration' },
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
        { resourceType, sourceType: 'video-reverse-prompt', nodeType: 'audioGeneration' },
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

    const outputMode = normalizeVideoReverseOutputMode(input.outputMode);
    const state: VideoReversePromptState = {
      sourceNodeId: source.id,
      source: { ...identity, evidenceNodeId: evidence.id, evidenceMaterialId: material.id },
      ...(choice.model ? { reviewModel: choice.model } : {}),
      outputMode,
      targetModel: input.targetModel || '',
      includeNegative: input.includeNegative !== false,
      includeAudio: input.includeAudio !== false,
      preserveComposition: input.preserveComposition === true,
      replacementSubject: String(input.replacementSubject || '').trim(),
      replacementSetting: String(input.replacementSetting || '').trim(),
    };
    const analysis = addNode('textGeneration');
    Object.assign(analysis, {
      title: buildReversePromptResultTitle(source.title || '', outputMode, state.targetModel),
      x: evidenceX + canvasNodeDimensions(evidence).width + 96,
      y: rowY,
      model: choice.model,
      inputMode: choice.mode.value,
      config: defaultGenerationConfig('textGeneration', choice.model),
      videoReversePrompt: state,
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
    // The source edge is provenance only. Generation inputs do not support pinning a
    // specific video output, so send the fixed contact sheet instead of a mutable video slot.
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
    // BeefTV runs the analysis right after "开始反推"; the result node shows a
    // loading state until the model returns the structured facts.
    const task = runNode(analysis);
    if (task?.id && state.source) {
      state.source.taskId = String(task.id);
      touchProject();
    }
    showToast(t('videoReverse.ready'));
  } catch (error) {
    await Promise.all(temporaryPaths.map((path) => desktopApi.file.trash(path, projectDir).catch(() => undefined)));
    showToast(t('videoReverse.failed', { error: error instanceof Error ? error.message : String(error) }));
  }
}
