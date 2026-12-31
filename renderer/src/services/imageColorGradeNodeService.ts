import { t } from '../i18n/index.ts';
import { desktopApi } from '@/services/desktopApi';
import { addCanvasEdge, type CanvasProjectLike } from '@/store/canvasGraphStore';
import { semanticOutputFileName } from '@/utils/generatedOutputNaming.ts';
import { uid } from '@/utils/format';
import { normalizeImageColorGrade, type ImageColorGradeOptions } from '../../../shared/imageColorGrade';
import { imageSourcePath } from './coloredPencilNodeService';

type LooseRecord = Record<string, any>;

export const COLOR_GRADE_STYLE_ID = 'color-grade';

function rewireDownstreamEdges(project: LooseRecord, sourceNodeId: string, derivedNodeId: string, edgeIds: string[]) {
  const wanted = new Set(edgeIds);
  let rewired = 0;
  for (const edge of project?.edges || []) {
    if (!wanted.has(edge.id) || edge.source !== sourceNodeId) continue;
    edge.source = derivedNodeId;
    rewired += 1;
  }
  return rewired;
}

/**
 * 本地图片调色：在源节点右侧派生新图片节点，不覆盖原图。
 * 调色参数与预设记录在素材 metadata 与节点 generatedFrom 中，便于审计与再次调整。
 */
export async function createColorGradedImageNode(
  project: LooseRecord,
  sourceNode: LooseRecord,
  input: ImageColorGradeOptions & { presetId?: string },
) {
  const sourcePath = imageSourcePath(project, sourceNode);
  if (!sourcePath) return { ok: false, error: t('media.noLocalSource') };
  const options = normalizeImageColorGrade(input);
  const presetId = typeof input.presetId === 'string' && input.presetId ? input.presetId : 'custom';
  const downstreamEdgeIds = (project.edges || [])
    .filter((edge: LooseRecord) => edge.source === sourceNode.id && edge.data?.skipTaskInput !== true)
    .map((edge: LooseRecord) => String(edge.id));
  const derived: LooseRecord = {
    id: uid(),
    type: 'imageGeneration',
    title: t('imageColorGrade.derivedTitle', { name: sourceNode.title || t('ui.canvasMediaActions.text.be8da62e') }),
    prompt: sourceNode.prompt || '',
    model: sourceNode.model || '',
    config: { ...(sourceNode.config || {}) },
    ...(sourceNode.outputSpec ? { outputSpec: { ...sourceNode.outputSpec } } : {}),
    status: 'running',
    progress: 20,
    error: '',
    width: Number(sourceNode.width) || 600,
    height: Number(sourceNode.height) || 285,
    x: Math.round((Number(sourceNode.x) || 0) + 430),
    y: Math.round(Number(sourceNode.y) || 0),
    createdAt: new Date().toISOString(),
    colorGrade: { ...options, presetId },
  };
  project.nodes.push(derived);
  addCanvasEdge(project as CanvasProjectLike, sourceNode.id, derived.id, {
    touch: false,
    kind: 'typed-input',
    edge: { data: { inputRole: 'referenceImage', required: true } },
  });
  try {
    const outputId = uid();
    const preferredName = semanticOutputFileName(derived.title, 'png');
    const file = await desktopApi.file.colorGradeImageToProject(sourcePath, preferredName, options);
    const filePath = file?.filePath || file?.path || '';
    if (!filePath) throw new Error(t('errors.78ada4752b'));
    const material = {
      projectAssetOwnerId: project.id,
      storageScope: 'project',
      id: outputId,
      name: file.name || preferredName,
      path: filePath,
      filePath,
      ext: 'png',
      size: file.size || 0,
      mimeType: 'image/png',
      resourceType: 'image',
      source: 'generation',
      sourceType: 'local-filter',
      nodeId: derived.id,
      nodeType: derived.type,
      model: derived.model || 'local-color-grade',
      metadata: {
        styleId: COLOR_GRADE_STYLE_ID,
        presetId,
        colorGrade: options,
        engine: 'local-filter',
        scope: 'full-image',
      },
      importedAt: new Date().toISOString(),
    };
    project.materials ||= [];
    project.materials.unshift(material);
    derived.selectedOutputNodeId = `material:${material.id}`;
    derived.selectedOutputTaskId = '';
    derived.status = 'completed';
    derived.progress = 100;
    derived.generatedFrom = { nodeId: sourceNode.id, type: 'color-grade', presetId, colorGrade: options };
    const rewiredEdgeCount = rewireDownstreamEdges(project, sourceNode.id, derived.id, downstreamEdgeIds);
    return { ok: true, node: derived, material, rewiredEdgeCount };
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    derived.status = 'failed';
    derived.progress = 0;
    derived.error = error;
    return { ok: false, node: derived, error };
  }
}
