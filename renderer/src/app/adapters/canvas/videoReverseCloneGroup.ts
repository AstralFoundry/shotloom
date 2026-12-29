import { resolveProjectDefaultModel } from '@/config/projectModelDefaults';
import { getGenerationInputModes, getModelIdsByType } from '@/domain/catalog/ModelCatalog';
import { canvasNodeDimensions, type CanvasSizedNode } from '@/domain/graph/CanvasNodeDimensions';
import {
  compileVideoReverseFacts,
  inferVideoReverseDialect,
  videoReverseTotalSeconds,
  type CompileVideoReverseOptions,
} from '@/domain/graph/VideoReverseCompiler';
import type { VideoReverseFacts } from '@/domain/graph/VideoReverseFacts';
import { t } from '@/i18n';
import { addCanvasEdge } from '@/store/canvasGraphStore';
import { recordCanvasHistory } from '@/store/canvasHistoryStore';
import { addNode, defaultGenerationConfig, ensureGenerationConfig, setSelectedNodeIds } from '@/store/nodeStore';
import { store, touchProject } from '@/store/projectStore';
import { isModelAvailable } from '@/store/settingsStore';
import { videoReviewSource } from './videoReversePromptActions';

type CanvasItem = CanvasSizedNode & { id: string; x?: number; y?: number; archived?: boolean };

/**
 * Picks a workspace video model for the clone drafts. Mirrors BeefTV: the
 * replacement flow needs the reference mode (images + optional source clip);
 * the single-image firstFrame mode has no room for anchors.
 */
function cloneVideoChoice(targetModel: string) {
  const dialect = inferVideoReverseDialect(targetModel);
  const preferred = resolveProjectDefaultModel(store.project.settings, 'videoGeneration');
  const models = [...new Set([preferred, ...getModelIdsByType('videoGeneration')])];
  const candidates = models.flatMap((model) => {
    if (!model || !isModelAvailable(model)) return [];
    const mode = getGenerationInputModes(model).find((item) => item.slots.includes('reference') && item.maxImages > 0);
    return mode ? [{ model, inputMode: mode.value, dialect: inferVideoReverseDialect(model) }] : [];
  });
  return candidates.find((item) => item.dialect === dialect) ?? candidates[0] ?? null;
}

/**
 * "一键搭好复刻分组（¥0）" — mirrors BeefTV's buildClonePipelineGroupFromReversePrompt:
 * builds anchor image drafts (characters left, scenes right) wired into the
 * downstream video drafts inside one collapsible group, with the source clip
 * attached as the video reference when the whole clip fits a single model clip.
 * Drafts carry prompts and connections only; nothing is submitted until run.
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
  const choice = cloneVideoChoice(compileOptions.targetModel || '');
  if (!choice) throw new Error(t('videoCompile.noModel'));
  const source = videoReviewSource(nodeId);
  const sourceMode = getGenerationInputModes(choice.model).find((mode) => mode.value === choice.inputMode);
  // Reference dialect (Ref2VA): the original clip goes into the model's video
  // input. Only for a single-clip draft; split drafts stay reference-only until
  // the user cuts the source into per-part clips.
  const attachSourceVideo =
    compileOptions.preserveComposition !== true &&
    compiled.outputMode === 'video_prompt' &&
    compiled.partCount === 1 &&
    Boolean(source?.verified) &&
    Boolean(sourceMode?.slots.includes('inputVideo')) &&
    videoReverseTotalSeconds(facts) <= compiled.maxClipSeconds;

  const gapX = 96;
  const gapY = 64;
  const originX = Math.round(Number(review.x || 0) + canvasNodeDimensions(review).width + gapX);
  let originY = Number(review.y || 0);
  const bounds = (project.nodes as CanvasItem[])
    .filter((node) => !node.archived && node.type !== 'canvasSection')
    .map((node) => ({ x: Number(node.x || 0), y: Number(node.y || 0), ...canvasNodeDimensions(node) }))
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
  for (const entity of facts.entities.slice(0, 6)) {
    const detail = [entity.appearance, entity.costumeAndProps].filter(Boolean).join('；') || entity.role;
    addAnchor(
      t('videoCompile.anchorEntityPrompt', { detail }),
      t('videoCompile.entityAnchorTitle', { role: entity.role || entity.id }),
      'character',
    );
  }
  for (const location of facts.locations.slice(0, 4)) {
    const detail = [location.name, location.details].filter(Boolean).join('；') || location.id;
    addAnchor(
      t('videoCompile.anchorLocationPrompt', { detail }),
      t('videoCompile.locationAnchorTitle', { name: location.name || location.id }),
      'scene',
    );
  }
  if (anchors.length) anchorY += rowHeight + gapY;

  const prompts =
    compiled.outputMode === 'video_prompt' ? compiled.parts.map((part) => part.prompt) : [compiled.videoPrompt];
  const videoIds: string[] = [];
  let videoX = originX + padding;
  const firstRowY = anchorY;
  for (const [index, prompt] of prompts.filter(Boolean).entries()) {
    const video = addNode('videoGeneration', { select: false });
    const size = canvasNodeDimensions(video);
    Object.assign(video, {
      title: prompts.length > 1 ? t('videoCompile.partTitle', { index: index + 1 }) : t('videoCompile.videoDraftTitle'),
      prompt,
      x: videoX,
      y: firstRowY,
      model: choice.model,
      inputMode: choice.inputMode,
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
    // Reference order matches BeefTV: the source clip first (when attached),
    // then the anchor cards in creation order.
    if (attachSourceVideo && source) {
      addCanvasEdge(project, source.id, video.id, {
        touch: false,
        kind: 'typed-input',
        edge: { data: { inputRole: 'inputVideo', inputSlot: 'inputVideo', required: true } },
      });
    }
    for (const anchorId of anchors) {
      addCanvasEdge(project, anchorId, video.id, {
        touch: false,
        kind: 'typed-input',
        edge: { data: { inputRole: 'referenceImage', inputSlot: 'reference', required: true } },
      });
    }
    videoIds.push(video.id);
    videoX += size.width + gapX;
  }
  setSelectedNodeIds([section.id]);
  touchProject();
  return [section.id, ...anchors, ...videoIds];
}
