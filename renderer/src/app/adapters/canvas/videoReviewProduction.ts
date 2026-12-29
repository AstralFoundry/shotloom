import { resolveProjectDefaultModel } from '@/config/projectModelDefaults';
import { getGenerationInputModes, getModelIdsByType, resolveModelModeConfig } from '@/domain/catalog/ModelCatalog';
import { canvasNodeDimensions, MEDIA_NODE_MAX_HEIGHT, type CanvasSizedNode } from '@/domain/graph/CanvasNodeDimensions';
import type { GenerationInputMode } from '@/domain/graph/GenerationInputContract';
import { MAX_STORYBOARD_SHOTS } from '@/domain/graph/StoryboardScript';
import { compileVideoReverseFacts, type CompileVideoReverseOptions } from '@/domain/graph/VideoReverseCompiler';
import { storyboardFromVideoFacts, type VideoReverseFacts } from '@/domain/graph/VideoReverseFacts';
import { t } from '@/i18n';
import { desktopApi } from '@/services/desktopApi';
import {
  connectStoryboardContext,
  createStoryboardScriptNode,
  ensureStoryboardShotNode,
  storyboardAssetCandidates,
} from '@/services/storyboardScriptService';
import { registerImportedMaterial } from '@/store/assetStore';
import { addCanvasEdge } from '@/store/canvasGraphStore';
import { recordCanvasHistory } from '@/store/canvasHistoryStore';
import { addNode, defaultGenerationConfig, ensureGenerationConfig, setSelectedNodeIds } from '@/store/nodeStore';
import { store, touchProject } from '@/store/projectStore';
import { isModelAvailable } from '@/store/settingsStore';
import { videoReviewSource } from './videoReversePromptActions';

export type ReviewProduction =
  | { mode: 'recreate'; scope: 'clip' | 'shots'; frame: 'source' | 'redraw' | 'none' }
  | { mode: 'adapt' | 'style'; idea: string; preserve: string[]; references: string[] };

type CanvasItem = CanvasSizedNode & { id: string; x?: number; y?: number; archived?: boolean };
type Frame = { path: string; name: string; size?: number; seconds: number; sourceId: string };

export function reviewReferenceOptions() {
  return storyboardAssetCandidates(new Set()).flatMap(({ node, media }) =>
    media === 'image' && !node.archived && node.sourceType !== 'video-reverse-prompt'
      ? [{ value: String(node.id), label: String(node.title || node.id) }]
      : [],
  );
}

function videoChoice(withFrame: boolean) {
  const preferred = resolveProjectDefaultModel(store.project.settings, 'videoGeneration');
  const models = new Set([preferred, ...getModelIdsByType('videoGeneration')]);
  const choices = [...models].flatMap<{ model: string; inputMode?: GenerationInputMode }>((model) => {
    if (!withFrame) return resolveModelModeConfig(model, []) ? [{ model }] : [];
    const mode = getGenerationInputModes(model).find((item) => {
      if (!item.slots.includes('firstFrame') || !item.maxImages) return false;
      const config = resolveModelModeConfig(model, ['referenceImage'], item.modeId);
      return config && (config.inputConstraints?.images?.min ?? 0) <= 1;
    });
    return mode ? [{ model, inputMode: mode.value }] : [];
  });
  const choice = choices.find((item) => isModelAvailable(item.model)) ?? choices[0];
  if (!choice) throw new Error(t('videoCreate.noModel'));
  return choice;
}

async function prepareFrames(nodeId: string, times: (number | null)[]) {
  const { project, projectDir } = store;
  const source = videoReviewSource(nodeId);
  if (!source?.verified || !projectDir || times.includes(null)) throw new Error(t('videoCreate.noFrames'));
  const frames: Frame[] = [];
  try {
    for (const seconds of times) {
      if (seconds === null) throw new Error(t('videoCreate.noFrames'));
      const name = `review-${crypto.randomUUID()}.png`;
      const file = await desktopApi.file.captureVideoFrameToProject(source.path, seconds, name);
      const path = file?.filePath || file?.path;
      if (!path) throw new Error(t('videoCreate.noFrames'));
      frames.push({ path, name: file.name || name, size: file.size, seconds, sourceId: source.id });
      if (
        store.project !== project ||
        store.projectDir !== projectDir ||
        videoReviewSource(nodeId)?.path !== source.path
      ) {
        throw new Error(t('videoReverse.sourceChanged'));
      }
    }
    return frames;
  } catch (error) {
    await Promise.all(frames.map((frame) => desktopApi.file.trash(frame.path, projectDir).catch(() => undefined)));
    throw error;
  }
}

function bindFrame(node: { id: string }, frame: Frame) {
  const file = {
    path: frame.path,
    filePath: frame.path,
    name: frame.name,
    size: frame.size,
    type: 'image/png',
    mimeType: 'image/png',
  };
  const { material, asset } = registerImportedMaterial(file, {
    resourceType: 'image',
    sourceType: 'video-frame',
    nodeType: 'imageGeneration',
  });
  material.nodeId = node.id;
  const ids = { materialId: material.id, assetId: asset?.id || '', resourceType: 'image' };
  Object.assign(node, ids, {
    filePath: frame.path,
    sourceType: 'video-frame',
    uploadedFile: { ...file, ...ids, source: 'video-frame' },
    generatedFrom: { nodeId: frame.sourceId, type: 'video-frame', seconds: frame.seconds },
  });
}

export async function createReviewProduction(
  nodeId: string,
  facts: VideoReverseFacts,
  plan: ReviewProduction,
  duration?: number,
) {
  const { project } = store;
  const nodes = project.nodes as CanvasItem[];
  const review = nodes.find((node) => node.id === nodeId && !node.archived);
  if (!review) throw new Error(t('videoReverse.sourceChanged'));
  const choice = plan.mode === 'recreate' ? videoChoice(plan.frame !== 'none') : null;
  const isClip = plan.mode === 'recreate' && plan.scope === 'clip';
  if (plan.mode === 'recreate') {
    if (isClip ? !facts.videoPrompt || (plan.frame === 'redraw' && !facts.openingFramePrompt) : !facts.shots.length) {
      throw new Error(t('videoReverse.empty'));
    }
  } else {
    if (!plan.idea.trim() || (plan.mode === 'style' && !Object.values(facts.style).some(Boolean)))
      throw new Error(t('videoReverse.empty'));
    const options = reviewReferenceOptions();
    if (plan.references.some((id) => !options.some((option) => option.value === id)))
      throw new Error(t('videoReverse.sourceChanged'));
  }
  const frames =
    plan.mode === 'recreate' && plan.frame === 'source'
      ? await prepareFrames(nodeId, isClip ? [0] : facts.shots.map((shot) => shot.start))
      : [];
  if (store.project !== project || !nodes.includes(review) || review.archived)
    throw new Error(t('videoReverse.sourceChanged'));
  const x = Number(review.x || 0) + canvasNodeDimensions(review).width + 96;
  let y = Number(review.y || 0);
  const bounds = nodes
    .filter((node) => !node.archived && node.type !== 'canvasSection')
    .map((node) => ({ x: Number(node.x || 0), y: Number(node.y || 0), ...canvasNodeDimensions(node) }))
    .sort((left, right) => left.y - right.y);
  const height = (isClip || plan.mode !== 'recreate' ? 1 : facts.shots.length) * (MEDIA_NODE_MAX_HEIGHT + 96);
  for (const box of bounds) {
    if (box.x + box.width > x && box.x < x + 2640 && box.y + box.height + 96 > y && box.y < y + height) {
      y = box.y + box.height + 96;
    }
  }
  recordCanvasHistory(t('videoCreate.open'));
  const derived = (target: string) =>
    addCanvasEdge(project, nodeId, target, {
      touch: false,
      kind: 'derived-output',
      edge: { data: { skipTaskInput: true, derivation: 'video-review-production' } },
    });
  const selected: string[] = [];
  if (plan.mode !== 'recreate') {
    const script = createStoryboardScriptNode({ x, y }, { history: false });
    script.storyboardShots = [];
    script.storyboardVideoInputMode = 'keyframe';
    script.prompt = plan.idea.trim();
    script.storyboardExtraRequirement = [
      plan.mode === 'style' ? t('videoCreate.styleInstruction') : t('videoCreate.adaptInstruction'),
      plan.mode === 'adapt' && plan.preserve.length ? `${t('videoCreate.keep')}: ${plan.preserve.join(', ')}` : '',
      JSON.stringify(plan.mode === 'style' ? facts.style : facts),
    ]
      .filter(Boolean)
      .join('\n');
    derived(script.id);
    for (const id of plan.references) connectStoryboardContext(id, script.id);
    selected.push(script.id);
  } else if (isClip && choice) {
    const image = plan.frame === 'none' ? null : addNode('imageGeneration', { select: false });
    if (image) {
      Object.assign(image, { x, y, prompt: facts.openingFramePrompt, title: t('videoReverse.openingFrame') });
      if (frames[0]) bindFrame(image, frames[0]);
      derived(image.id);
    }
    const video = addNode('videoGeneration', { select: false });
    Object.assign(video, {
      x: image ? x + canvasNodeDimensions(image).width + 96 : x,
      y,
      prompt: facts.videoPrompt,
      model: choice.model,
      inputMode: choice.inputMode,
      config: defaultGenerationConfig('videoGeneration', choice.model),
    });
    if (duration && Number.isFinite(duration) && duration > 0) {
      video.outputSpec = { duration };
      video.sourceDurationMs = Math.round(duration * 1000);
      ensureGenerationConfig(video);
    }
    if (image) {
      addCanvasEdge(project, image.id, video.id, {
        touch: false,
        kind: 'typed-input',
        edge: { data: { inputRole: 'referenceImage', inputSlot: 'firstFrame', required: true } },
      });
    } else derived(video.id);
    selected.push(image?.id ?? video.id);
  } else if (choice) {
    const rows = storyboardFromVideoFacts(facts);
    for (let offset = 0; offset < rows.length; offset += MAX_STORYBOARD_SHOTS) {
      const script = createStoryboardScriptNode({ x, y }, { history: false, select: false });
      const batch = rows
        .slice(offset, offset + MAX_STORYBOARD_SHOTS)
        .map((row, index) => ({ ...row, shotNumber: index + 1 }));
      script.storyboardShots = batch;
      script.storyboardVideoInputMode = plan.frame === 'none' ? 'direct' : 'keyframe';
      derived(script.id);
      for (const [index, row] of batch.entries()) {
        if (plan.frame !== 'none') {
          const image = ensureStoryboardShotNode(script.id, row.id, 'image');
          const frame = frames[offset + index];
          if (image && frame) bindFrame(image as { id: string }, frame);
        }
        ensureStoryboardShotNode(script.id, row.id, 'video', choice.model);
      }
      if (!offset) selected.push(script.id);
      y += batch.length * (MEDIA_NODE_MAX_HEIGHT + 96);
    }
  }
  setSelectedNodeIds(selected);
  touchProject();
  return selected;
}

function cloneVideoChoice() {
  const preferred = resolveProjectDefaultModel(store.project.settings, 'videoGeneration');
  const models = new Set([preferred, ...getModelIdsByType('videoGeneration')]);
  for (const model of models) {
    if (!model || !isModelAvailable(model)) continue;
    const mode = getGenerationInputModes(model).find((item) => item.slots.includes('reference') && item.maxImages > 0);
    return { model, inputMode: mode?.value };
  }
  return null;
}

/**
 * "Build the clone group (free)": one click creates draft nodes and edges from the
 * compiled reverse facts — anchor image drafts (characters / scenes), an optional
 * locked-composition first-frame draft and the video draft(s). Drafts only carry
 * prompts and connections; nothing is submitted until the user runs them.
 */
export function createVideoReverseCloneGroup(
  nodeId: string,
  facts: VideoReverseFacts,
  compileOptions: CompileVideoReverseOptions = {},
): string[] {
  const { project } = store;
  const review = (project.nodes as CanvasItem[]).find((node) => node.id === nodeId && !node.archived);
  if (!review) throw new Error(t('videoReverse.sourceChanged'));
  const compiled = compileVideoReverseFacts(facts, compileOptions);
  if (!compiled.parts.length && !compiled.videoPrompt.trim()) throw new Error(t('videoCompile.noPrompt'));
  const choice = cloneVideoChoice();
  if (!choice) throw new Error(t('videoCompile.noModel'));

  const gapX = 96;
  const gapY = 64;
  let originX = Number(review.x || 0) + canvasNodeDimensions(review).width + gapX;
  let originY = Number(review.y || 0);
  const bounds = (project.nodes as CanvasItem[])
    .filter((node) => !node.archived && node.type !== 'canvasSection')
    .map((node) => ({
      x: Number(node.x || 0),
      y: Number(node.y || 0),
      ...canvasNodeDimensions(node),
    }))
    .sort((left, right) => left.y - right.y);
  for (const box of bounds) {
    if (
      box.x + box.width > originX &&
      box.x < originX + 1800 &&
      box.y + box.height + 96 > originY &&
      box.y < originY + 900
    ) {
      originY = box.y + box.height + 96;
    }
  }

  recordCanvasHistory(t('videoCompile.createGroup'));
  const section = addNode('canvasSection', { select: false });
  Object.assign(section, {
    title: t('videoCompile.createGroup'),
    canvasSectionAutoLayout: true,
    x: originX,
    y: originY,
    canvasWidth: 1500,
    canvasHeight: 900,
  });
  const derived = (target: string) =>
    addCanvasEdge(project, nodeId, target, {
      touch: false,
      kind: 'derived-output',
      edge: { data: { skipTaskInput: true, derivation: 'video-review-clone' } },
    });
  const padding = 48;
  const anchors: string[] = [];
  let anchorX = originX + padding;
  let anchorY = originY + padding;
  let rowHeight = 0;
  const addAnchor = (prompt: string, title: string, role: 'character' | 'scene') => {
    const node = addNode('imageGeneration', { select: false });
    const size = canvasNodeDimensions(node);
    if (anchorX + size.width > originX + 1400) {
      anchorX = originX + padding;
      anchorY += rowHeight + gapY;
      rowHeight = 0;
    }
    Object.assign(node, {
      title,
      prompt,
      x: anchorX,
      y: anchorY,
      canvasSectionId: section.id,
      artifactType: role,
    });
    derived(node.id);
    anchors.push(node.id);
    anchorX += size.width + gapX;
    rowHeight = Math.max(rowHeight, size.height);
  };
  for (const entity of facts.entities) {
    const detail = [entity.appearance, entity.costumeAndProps].filter(Boolean).join('；') || entity.role;
    addAnchor(
      t('videoCompile.anchorEntityPrompt', { detail }),
      t('videoCompile.entityAnchorTitle', { role: entity.role || entity.id }),
      'character',
    );
  }
  for (const location of facts.locations) {
    const detail = [location.name, location.details].filter(Boolean).join('；') || location.id;
    addAnchor(
      t('videoCompile.anchorLocationPrompt', { detail }),
      t('videoCompile.locationAnchorTitle', { name: location.name || location.id }),
      'scene',
    );
  }

  if (anchorY > originY + padding) {
    anchorX = originX + padding;
    anchorY += rowHeight + gapY;
    rowHeight = 0;
  }
  let firstFrameId = '';
  if ((compileOptions.preserveComposition || compiled.outputMode === 'frame_and_video') && compiled.framePrompt) {
    const frame = addNode('imageGeneration', { select: false });
    const size = canvasNodeDimensions(frame);
    Object.assign(frame, {
      title: t('videoCompile.firstFrameTitle'),
      prompt: compiled.framePrompt,
      x: anchorX,
      y: anchorY,
      canvasSectionId: section.id,
    });
    derived(frame.id);
    firstFrameId = frame.id;
    anchorX += size.width + gapX;
    rowHeight = Math.max(rowHeight, size.height);
  }
  anchorY += rowHeight + gapY;

  const prompts =
    compiled.outputMode === 'video_prompt' ? compiled.parts.map((part) => part.prompt) : [compiled.videoPrompt];
  const videoIds: string[] = [];
  let videoX = originX + padding;
  for (const [index, prompt] of prompts.filter(Boolean).entries()) {
    const video = addNode('videoGeneration', { select: false });
    const size = canvasNodeDimensions(video);
    Object.assign(video, {
      title: prompts.length > 1 ? t('videoCompile.partTitle', { index: index + 1 }) : t('videoCompile.videoDraftTitle'),
      prompt,
      x: videoX,
      y: anchorY,
      model: choice.model,
      ...(choice.inputMode ? { inputMode: choice.inputMode } : {}),
      config: defaultGenerationConfig('videoGeneration', choice.model),
      canvasSectionId: section.id,
    });
    const part = compiled.parts[index];
    if (part) {
      video.outputSpec = { duration: Math.max(4, Math.round(part.endSec - part.startSec) || 10) };
      video.sourceDurationMs = Math.round((part.endSec - part.startSec) * 1000);
    }
    ensureGenerationConfig(video);
    derived(video.id);
    for (const anchorId of anchors) {
      addCanvasEdge(project, anchorId, video.id, {
        touch: false,
        kind: 'typed-input',
        edge: { data: { inputRole: 'referenceImage', inputSlot: 'reference', required: true } },
      });
    }
    if (firstFrameId) {
      addCanvasEdge(project, firstFrameId, video.id, {
        touch: false,
        kind: 'typed-input',
        edge: { data: { inputRole: 'referenceImage', inputSlot: 'firstFrame', required: true } },
      });
    }
    videoIds.push(video.id);
    videoX += size.width + gapX;
  }
  setSelectedNodeIds([section.id]);
  touchProject();
  return [section.id, ...anchors, ...(firstFrameId ? [firstFrameId] : []), ...videoIds];
}
