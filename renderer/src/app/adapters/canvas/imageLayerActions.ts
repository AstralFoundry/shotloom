import {
  canvasNodeDimensions,
  mediaCanvasNodeDimensions,
  type CanvasSizedNode,
} from '@/domain/graph/CanvasNodeDimensions';
import { t } from '@/i18n';
import { desktopApi } from '@/services/desktopApi';
import { registerImportedMaterial } from '@/store/assetStore';
import { addCanvasEdge } from '@/store/canvasGraphStore';
import { recordCanvasHistory } from '@/store/canvasHistoryStore';
import { addNode, setSelectedNodeIds } from '@/store/nodeStore';
import { store, touchProject } from '@/store/projectStore';
import { localMediaPath, selectedNodeMedia } from '@/utils/nodeMedia';

export type ImageLayer = { id: number; name: string; selected: boolean };
export type LayerMap = { width: number; height: number; labels: Uint16Array };

export function isolateLayer(pixels: Uint8ClampedArray, width: number, height: number, map: LayerMap, id: number) {
  let visible = false;
  for (let row = 0; row < height; row++) {
    const offset = Math.floor(((row + 0.5) * map.height) / height) * map.width;
    for (let column = 0; column < width; column++) {
      const index = (row * width + column) * 4;
      if (map.labels[offset + Math.floor(((column + 0.5) * map.width) / width)] !== id)
        pixels.fill(0, index, index + 4);
      else if (pixels[index + 3]) visible = true;
    }
  }
  return visible;
}

export async function saveImageLayers(
  nodeId: string,
  path: string,
  width: number,
  height: number,
  layers: ImageLayer[],
  render: (id: number) => string | null,
) {
  const { project, projectDir } = store;
  const source = (
    project.nodes as (CanvasSizedNode & { id: string; archived?: boolean; x?: number; y?: number })[]
  ).find((node) => node.id === nodeId && node.type === 'imageGeneration');
  if (!projectDir || !source) throw new Error(t('imageEdit.error.source'));
  function checkSource() {
    if (
      project !== store.project ||
      projectDir !== store.projectDir ||
      !source ||
      source.archived ||
      !project.nodes.includes(source) ||
      localMediaPath(selectedNodeMedia(source, project)) !== path
    ) {
      throw new Error(t('imageEdit.error.source'));
    }
  }
  const files: { path: string; name: string; title: string; size?: number; layer: number }[] = [];
  const group = crypto.randomUUID();
  try {
    checkSource();
    for (const layer of layers) {
      if (!layer.selected) continue;
      const png = render(layer.id);
      if (!png) continue;
      if (!png.startsWith('data:image/png;base64,')) throw new Error(t('layers.failed'));
      const name = `layer-${group}-${layer.id}.png`;
      const file = await desktopApi.file.saveDataUrlToProject(png, name);
      const saved = file?.path || file?.filePath;
      if (!saved) throw new Error(t('layers.failed'));
      files.push({ path: saved, name, title: layer.name.trim() || name, size: file.size, layer: layer.id });
      checkSource();
    }
    if (!files.length) throw new Error(t('layers.empty'));
  } catch (error) {
    await Promise.all(files.map((file) => desktopApi.file.trash(file.path, projectDir).catch(() => undefined)));
    throw error;
  }
  recordCanvasHistory(t('layers.title'));
  const size = mediaCanvasNodeDimensions(width, height);
  const left = Number(source.x || 0) + canvasNodeDimensions(source).width + 96;
  const top = Number(source.y || 0);
  const created = files.map((file, index) => {
    const png = {
      name: file.name,
      path: file.path,
      filePath: file.path,
      size: file.size,
      type: 'image/png',
      mimeType: 'image/png',
    };
    const { material, asset } = registerImportedMaterial(png, {
      resourceType: 'image',
      sourceType: 'image-layer',
      nodeType: 'imageGeneration',
    });
    const node = addNode('imageGeneration', { select: false });
    const ids = { materialId: material.id, assetId: asset?.id || '', resourceType: 'image' };
    Object.assign(node, ids, {
      title: file.title,
      titleOverride: file.title,
      filePath: file.path,
      sourceType: 'image-layer',
      uploadedFile: { ...png, ...ids, source: 'image-layer' },
      canvasWidth: size.width,
      canvasHeight: size.height,
      x: Math.round(left + (index % 2) * (size.width + 72)),
      y: Math.round(top + Math.floor(index / 2) * (size.height + 96)),
      generatedFrom: { nodeId, type: 'image-layer', group, layer: file.layer, width, height },
    });
    material.nodeId = node.id;
    addCanvasEdge(project, nodeId, node.id, {
      touch: false,
      kind: 'derived-output',
      edge: { data: { skipTaskInput: true, derivation: 'image-layer' } },
    });
    return node.id;
  });
  setSelectedNodeIds(created);
  touchProject();
  return created;
}
