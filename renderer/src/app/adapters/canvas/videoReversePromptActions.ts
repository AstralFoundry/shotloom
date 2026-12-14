import { getGenerationInputModes, getModelIdsByType } from '@/domain/catalog/ModelCatalog';
import { canvasNodeDimensions, type CanvasSizedNode } from '@/domain/graph/CanvasNodeDimensions';
import { t } from '@/i18n';
import { desktopApi } from '@/services/desktopApi';
import { registerImportedMaterial } from '@/store/assetStore';
import { addCanvasEdge } from '@/store/canvasGraphStore';
import { recordCanvasHistory } from '@/store/canvasHistoryStore';
import { addNode, defaultGenerationConfig } from '@/store/nodeStore';
import { showToast } from '@/store/notificationStore';
import { store, touchProject } from '@/store/projectStore';
import { isModelAvailable } from '@/store/settingsStore';
import { localMediaPath, selectedNodeMedia } from '@/utils/nodeMedia';
import { videoContactSheet, type VideoFramePreview } from '@/utils/videoContactSheet';

export async function createVideoReversePromptNode(nodeId: string): Promise<void> {
  const { project, projectDir } = store;
  const source = (project.nodes as Array<CanvasSizedNode & { id: string; type: string; archived?: boolean; x?: number; y?: number }>)
    .find((node) => node.id === nodeId && node.type === 'videoGeneration' && !node.archived);
  const path = localMediaPath(selectedNodeMedia(source, project));
  if (!source || !path) return showToast(t('videoReverse.noVideo'));
  if (!projectDir) return showToast(t('videoReverse.noProject'));

  const candidates = getModelIdsByType('textGeneration').flatMap((model) => {
    const mode = getGenerationInputModes(model).find((item) => item.maxImages > 0 && item.slots.includes('reference'));
    return mode ? [{ model, mode }] : [];
  });
  const choice = candidates.find(({ model }) => isModelAvailable(model)) || candidates[0];
  if (!choice) return showToast(t('imageReverse.error.noModel'));

  const sourceIsCurrent = () => store.project === project && store.projectDir === projectDir
    && project.nodes.includes(source) && !source.archived && localMediaPath(selectedNodeMedia(source, project)) === path;

  try {
    const { duration, frames }: { duration: number; frames: VideoFramePreview[] } = await desktopApi.file.sampleVideoFrames(path);
    const dataUrl = await videoContactSheet(frames);
    if (!sourceIsCurrent()) throw new Error(t('videoReverse.sourceChanged'));
    const file = await desktopApi.file.saveDataUrlToProject(dataUrl, `video-frames-${crypto.randomUUID()}.jpg`);
    const filePath = String(file?.filePath || file?.path || '');
    if (!filePath) throw new Error(t('videoReverse.noSheet'));
    if (!sourceIsCurrent()) {
      await desktopApi.file.trash(filePath, projectDir).catch(() => undefined);
      throw new Error(t('videoReverse.sourceChanged'));
    }

    recordCanvasHistory(t('videoReverse.label'));
    const evidence = addNode('imageGeneration', { select: false });
    const title = t('videoReverse.sheet');
    const { material } = registerImportedMaterial({ ...file, mimeType: 'image/jpeg' }, {
      resourceType: 'image', sourceType: 'video-reverse-prompt', nodeType: 'imageGeneration',
    });
    const evidenceX = Math.round(Number(source.x || 0) + canvasNodeDimensions(source).width + 96);
    const rowY = Math.round(Number(source.y || 0));
    Object.assign(evidence, { title, x: evidenceX, y: rowY, materialId: material.id, filePath, resourceType: 'image', sourceType: 'video-reverse-prompt' });
    material.nodeId = evidence.id;

    const analysis = addNode('textGeneration');
    Object.assign(analysis, {
      title: t('videoReverse.label'),
      x: evidenceX + canvasNodeDimensions(evidence).width + 96,
      y: rowY,
      model: choice.model,
      inputMode: choice.mode.value,
      config: defaultGenerationConfig('textGeneration', choice.model),
      prompt: t('videoReverse.prompt', {
        duration: Number(duration.toFixed(3)),
        times: frames.map(({ seconds }) => seconds).join(', '),
      }),
    });
    addCanvasEdge(project, source.id, evidence.id, {
      touch: false, kind: 'derived-output', edge: { data: { skipTaskInput: true, derivation: 'video-reverse-prompt' } },
    });
    addCanvasEdge(project, evidence.id, analysis.id, {
      touch: false, kind: 'typed-input',
      edge: { data: { inputRole: 'referenceImage', inputSlot: 'reference', required: true, creationSource: 'video-reverse-prompt' } },
    });
    touchProject();
    showToast(t('videoReverse.ready'));
  } catch (error) {
    showToast(t('videoReverse.failed', { error: error instanceof Error ? error.message : String(error) }));
  }
}
