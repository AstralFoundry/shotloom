import { desktopApi } from '../../services/desktopApi';
import { store } from '../../store/projectStore';
import { nodeToolbarScope } from '../../utils/canvasNodeToolbar';
import { localMediaPath, selectedNodeMedia } from '../../utils/nodeMedia';
import type { WorkflowNodeData } from './WorkflowCanvas';

export function creativeSelection(project: typeof store.project, nodeId: string) {
  return [...new Set([nodeId, ...store.selectedNodeIds])].filter(id =>
    id && project.nodes.some((node: WorkflowNodeData) => node.id === id && !node.archived && localMediaPath(selectedNodeMedia(node))));
}

export async function readCreativeInputs(project: typeof store.project, ids: readonly string[], check: () => void) {
  const inputs = [];
  for (const id of ids) {
    check();
    const node = project.nodes.find((item: WorkflowNodeData) => item.id === id && !item.archived) as WorkflowNodeData | undefined;
    const media = selectedNodeMedia(node);
    const path = localMediaPath(media);
    const type = nodeToolbarScope(node?.type);
    if (!node || !path || !type) continue;
    const bytes = await desktopApi.file.readArrayBuffer(path);
    check();
    if (node.archived || !project.nodes.includes(node) || localMediaPath(selectedNodeMedia(node)) !== path) continue;
    const mime = String(media?.mimeType || media?.type || '');
    inputs.push({ id, type, bytes, mime: mime.startsWith(`${type}/`) ? mime : '', name: String(node.title || type) });
  }
  return inputs;
}
