import {
  isStoryboardScriptNode,
  normalizeStoryboardShots,
  STORYBOARD_CONTEXT_HANDLE,
  storyboardShotIdFromHandle,
} from '@/domain/graph/StoryboardScript';
import { t } from '../i18n/index.ts';
import { store as rawStore, touchProject } from '@/store/projectStore';
import { uid } from '@/utils/format';
import { assertProjectOperationIdle } from '@/services/projectOperationGuards';
import { removeDirectorHarnessSessions, trashBoundHarnessSessions } from '@/services/harnessSessionStore';
import { getAgentProjectKey } from '@/services/agentProjectIdentity';
import { desktopApi } from '@/services/desktopApi';
import { flushDirectorSessionDeletes, setHarnessSessionsArchived } from '@/services/harnessArchive';
import { queueDeletedNodeAssets } from '@/services/projectAssetCleanup';

// projectStore 的顶层字段只有最小类型，画布图对象在这里放宽为 any 边界。
type ProjectLike = {
  nodes: any[];
  edges: EdgeLike[];
  tasks: any[];
  pendingDirectorSessionDeletes?: Array<{ nodeId: string; conversationId: string }>;
  [key: string]: any;
};
type StoreShape = {
  project: ProjectLike;
  selectedNodeId: any;
  selectedNodeIds: any;
  connectFromId: any;
};

type EdgeLike = { id?: string; source?: string; target?: string; [key: string]: unknown };

// projectStore ↔ taskStore ↔ nodeStore ↔ canvasGraphStore 存在循环依赖，
// 模块体执行时 projectStore 的导出可能尚未初始化，因此只能在调用时读取 live binding。
function store(): StoreShape {
  return rawStore as unknown as StoreShape;
}

// 过渡期：画布工程对象仍来自未类型化存储，各调用方以自身形状传入。
export type CanvasProjectLike = { [key: string]: any; nodes: any[]; edges: any[] };

export function deleteCanvasNodeData(nodeId: string, { touch = true }: { touch?: boolean } = {}): boolean {
  const current = store();
  assertProjectOperationIdle(current.project, [nodeId]);
  const node = current.project.nodes.find((item) => item.id === nodeId);
  if (!node) return false;
  const projectKey = getAgentProjectKey();
  const before = new Set(
    (current.project.harnessSessions || [])
      .filter((session: any) => session.textNodeId === nodeId || session.editorNodeId === nodeId)
      .map((session: any) => session.harnessSessionId)
      .filter(Boolean),
  );
  if (node.type === 'threeDDirector') removeDirectorHarnessSessions(current.project, nodeId);
  trashBoundHarnessSessions(current.project, nodeId);
  for (const member of current.project.nodes) {
    if (member.canvasSectionId === nodeId) member.canvasSectionId = null;
  }
  current.project.nodes = current.project.nodes.filter((item) => item.id !== nodeId);
  current.project.edges = current.project.edges.filter((edge) => edge.source !== nodeId && edge.target !== nodeId);
  const removedTasks = current.project.tasks.filter(
    (task) => task.nodeId === nodeId && !task.requestPayload?.processingContract,
  );
  current.project.tasks = current.project.tasks.filter(
    (task) => task.nodeId !== nodeId || task.requestPayload?.processingContract,
  );
  queueDeletedNodeAssets(current.project, rawStore.projectDir, node, removedTasks);
  if (current.selectedNodeId === nodeId) current.selectedNodeId = null;
  if (Array.isArray(current.selectedNodeIds)) {
    current.selectedNodeIds = current.selectedNodeIds.filter((id) => id !== nodeId);
  }
  if (current.connectFromId === nodeId) current.connectFromId = null;
  if (touch) touchProject();
  if (node.type === 'threeDDirector')
    void flushDirectorSessionDeletes(current.project, projectKey, () => {
      if (store().project === current.project) touchProject();
    }).catch((error) => console.error('World engine session deletion is pending', error));
  if (desktopApi.platform !== 'browser' && before.size)
    void setHarnessSessionsArchived(projectKey, [...before] as string[], true).catch((error) =>
      console.error('Failed to archive deleted node sessions', error),
    );
  return true;
}

export function wouldCreateCanvasCycle(
  project: { edges?: EdgeLike[] } | null | undefined,
  sourceId: string,
  targetId: string,
  edges: EdgeLike[] = project?.edges || [],
): boolean {
  if (!project || !sourceId || !targetId) return false;
  if (sourceId === targetId) return true;
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge?.source || !edge?.target) continue;
    const targets = outgoing.get(edge.source);
    if (targets) targets.push(edge.target);
    else outgoing.set(edge.source, [edge.target]);
  }
  const stack = [targetId];
  const visited = new Set<string>();
  while (stack.length) {
    const current = stack.pop();
    if (current === undefined) break;
    if (current === sourceId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of outgoing.get(current) || []) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return false;
}

export type CanvasConnectResult = { ok: true; edge?: EdgeLike; existed: boolean } | { ok: false; error: string };

export function canConnectCanvasNodes(
  project: CanvasProjectLike | null | undefined,
  sourceId: string,
  targetId: string,
  edges: EdgeLike[] = project?.edges || [],
): CanvasConnectResult {
  if (!project || !sourceId || !targetId) return { ok: false, error: t('ui.canvasGraphStore.text.0e12c8c0') };
  if (sourceId === targetId) return { ok: false, error: t('ui.canvasGraphStore.text.d77ea665') };
  const source = project.nodes?.find((node) => node.id === sourceId);
  const target = project.nodes?.find((node) => node.id === targetId);
  if (!source) return { ok: false, error: t('ui.canvasGraphStore.text.945ffbe2') };
  if (!target) return { ok: false, error: t('ui.canvasGraphStore.text.6d3d6060') };
  const existing = edges.find((edge) => edge.source === sourceId && edge.target === targetId);
  if (existing) return { ok: true, edge: existing, existed: true };
  if (wouldCreateCanvasCycle(project, sourceId, targetId, edges)) {
    return { ok: false, error: t('ui.canvasGraphStore.text.b459c64b') };
  }
  return { ok: true, existed: false };
}

export function addCanvasEdge(
  project: CanvasProjectLike,
  sourceId: string,
  targetId: string,
  options: { id?: string; kind?: string; edge?: EdgeLike; touch?: boolean; updateExisting?: boolean } = {},
): CanvasConnectResult {
  const targetHandle = typeof options.edge?.targetHandle === 'string' ? options.edge.targetHandle : '';
  const storyboardTarget = targetHandle === STORYBOARD_CONTEXT_HANDLE || storyboardShotIdFromHandle(targetHandle, 'in');
  const edges = project.edges || [];
  const candidates = storyboardTarget
    ? edges.filter((edge) => edge.source !== sourceId || edge.target !== targetId || edge.targetHandle === targetHandle)
    : edges;
  const result = canConnectCanvasNodes(project, sourceId, targetId, candidates);
  if (!result.ok) return result;
  if (result.existed) {
    if (options.updateExisting && result.edge && options.edge) Object.assign(result.edge, options.edge);
    return result;
  }
  const edge: EdgeLike = {
    id: options.id || uid(),
    source: sourceId,
    target: targetId,
    ...(options.kind ? { kind: options.kind } : {}),
    ...(options.edge || {}),
  };
  project.edges.push(edge);
  if (options.touch !== false) touchProject();
  return { ok: true, edge, existed: false };
}

export function remapImportedNodeReferences(
  nodes: any[],
  idMap?: Map<string, string>,
  materialIdMap?: Map<string, string>,
): any[] {
  return nodes
    .filter((node) => node.type !== 'group')
    .map((node) => {
      if (node.parentGroupId) delete node.parentGroupId;
      if (node.canvasSectionId) node.canvasSectionId = idMap?.get(node.canvasSectionId) ?? null;
      if (!idMap) return node;
      if (isStoryboardScriptNode(node)) {
        node.storyboardShots = normalizeStoryboardShots(node.storyboardShots).map((shot) => {
          const { assetRoles, actionBoardNodeId, sourceRange, ...row } = shot;
          const copiedBoard = idMap.get(actionBoardNodeId || '');
          const referenceNodeIds = row.referenceNodeIds.flatMap((id) => {
            const copied = idMap.get(id);
            return copied ? [copied] : [];
          });
          const copiedRoles = Object.fromEntries(
            Object.entries(assetRoles || {}).flatMap(([id, role]) => {
              const copied = idMap.get(id);
              return copied && role ? [[copied, role]] : [];
            }),
          );
          const copiedSource = sourceRange && idMap.get(sourceRange.nodeId);
          const materialId = sourceRange?.materialId;
          const outputId = sourceRange?.outputId;
          const outputMaterialId = outputId?.startsWith('material:') ? outputId.slice('material:'.length) : '';
          const copiedMaterial = materialId && materialIdMap?.get(materialId);
          const copiedOutputMaterial = outputMaterialId && materialIdMap?.get(outputMaterialId);
          const copiedOutput = outputId && idMap.get(outputId);
          return {
            ...row,
            ...(sourceRange
              ? {
                  sourceRange: {
                    ...sourceRange,
                    nodeId: copiedSource || sourceRange.nodeId,
                    ...(copiedMaterial ? { materialId: copiedMaterial } : {}),
                    ...(copiedOutputMaterial
                      ? { outputId: `material:${copiedOutputMaterial}` }
                      : copiedOutput
                        ? { outputId: copiedOutput }
                        : {}),
                  },
                }
              : {}),
            referenceNodeIds,
            assetRoles: copiedRoles,
            imageNodeId: idMap.get(row.imageNodeId) || '',
            videoNodeId: idMap.get(row.videoNodeId) || '',
            ...(copiedBoard ? { actionBoardNodeId: copiedBoard } : {}),
            status: 'idle',
            error: '',
          };
        });
        if (Array.isArray(node.promptReferences)) {
          node.promptReferences = node.promptReferences.flatMap((reference: { nodeId: string; alias: string }) => {
            const mapped = idMap.get(reference.nodeId);
            return mapped ? [{ ...reference, nodeId: mapped }] : [];
          });
        }
        delete node.storyboardBatch;
        delete node.storyboardBatches;
      }
      for (const field of ['storyboardSourceNodeId', 'storyboardFinalSourceId']) {
        if (!node[field]) continue;
        const mapped = idMap.get(node[field]);
        if (mapped) node[field] = mapped;
        else delete node[field];
      }
      return node;
    });
}
