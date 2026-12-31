import { readPrevisScene } from './previsBridge';
import { creativeNodePlugins, nativeNodeAvailable } from '../../store/creativePluginStore';
import { getModelCredentialStatus } from '@/store/settingsStore';
import { defaultCanvasNodeDimensions } from '@/domain/graph/CanvasNodeDimensions';
import { t } from '@/i18n';
import { confirmAction } from '../ui/confirm/confirmService';
import { editorCanvasCandidate } from '../../services/editorMediaCatalog';
import { createNodeMediaCatalog, mediaSourcePath, selectedNodeMedia } from '../../utils/nodeMedia.ts';
import { textNodeContent } from '../../utils/textNodeContent';
import { findMaterialCanvasTarget } from './canvas/canvasMediaSelection';
import type { Connection } from '@xyflow/react';
import { canvasNodeDimensions, layoutAgentNodes } from '../../services/agentLayoutService';
import { createColoredPencilImageNode } from '../../services/coloredPencilNodeService';
import { imageSourcePath } from '../../services/coloredPencilNodeService';
import { createColorGradedImageNode } from '../../services/imageColorGradeNodeService';
// Canonical edge persistence: addCanvasEdge(store.project, connection.source, connection.target).
import { desktopApi } from '../../services/desktopApi.ts';
import { saveBrowserFile } from '../../services/browserFileStorage';
import { openMediaViewer } from '../store/overlayStore';
import {
  applyMaterialToCanvas,
  copyFileIntoProjectAssets,
  inferFileResourceType,
  registerImportedMaterial,
} from '../../store/assetStore.ts';
import { useLocalAssetInProject } from '../../store/localAssetLibraryStore.ts';
import { addCanvasEdge, wouldCreateCanvasCycle } from '../../store/canvasGraphStore.ts';
import { getGenerationInputModes, getModelIdsByType } from '../../domain/catalog/ModelCatalog';
import {
  defaultInputSlot,
  type GenerationInputModeDescriptor,
  isSlotValidForMode,
  reconcileGenerationInputEdges,
  type GenerationInputMode,
  type GenerationInputSlot,
} from '../../domain/graph/GenerationInputContract';
import { validateAgentInputRole } from '../../services/agentInputRole';
import { pasteStagedWorkflow, stageSelectedWorkflow } from '../../store/clipboardStore.ts';
import {
  recordCanvasHistory,
  recordCanvasHistoryState,
  recordCanvasPositionHistory,
  redoCanvas,
  undoCanvas,
} from '../../store/canvasHistoryStore.ts';
import {
  addNode,
  deleteNodeById,
  deleteSelectedNodes,
  ensureGenerationConfig,
  selectNode,
  setSelectedNodeIds,
} from '../../store/nodeStore.ts';
import {
  noteCanvasViewportActivity,
  persistCanvasViewport,
  flushProjectCheckpoint,
  store as rawStore,
  touchProject,
} from '../../store/projectStore.ts';
import {
  archiveResourceNode,
  connectResourceToNode,
  replaceResourceNode,
  selectGeneratedOutput,
} from '../../store/resourceNodeStore.ts';
import { runNode } from '../../store/taskStore.ts';
import { uid } from '../../utils/format.ts';
import { updatedTextVersions } from '../../utils/textNodeVersions.ts';
import {
  canvasSectionBounds,
  canvasSectionMembers,
  retainCanvasSectionMembership,
  fitCanvasSectionsToMembers,
  moveCanvasSectionNodes,
  arrangeCanvasSection,
  canvasSectionDropTarget,
} from '../../domain/graph/CanvasSections.ts';
import { showSuccessToast, showToast } from '../../store/notificationStore';
import type {
  WorkflowCanvasController,
  WorkflowNodeActions,
  WorkflowNodeData,
  WorkflowEdge,
  WorkflowReferenceCandidate,
} from '../canvas/WorkflowCanvas';
import {
  cropImage,
  createAnnotationNode,
  createWatermarkNode,
  splitImageGrid,
  captureVideoFrame,
  extractAudio,
  saveToAssets,
} from './canvas/canvasMediaActions';
import { buildCanvasViewData } from './canvas/canvasViewData';
import { createUploadedNode } from './canvas/canvasUploadActions';
import { planBatchUploadLayout, type BatchUploadItem } from '../../domain/graph/BatchUploadLayout';
import { inferMediaType } from '../../utils/mediaType';
import { applyImageRecipe } from './canvas/imageRecipeActions';
import { applyMaskEdit } from './canvas/imageMaskActions';
import { applyEmotionEdit } from './canvas/imageEmotionActions';
import { createImageReversePromptNode } from './canvas/imageReversePromptActions';
import { openWorkspaceVideoEditor, createClipNode } from './canvas/videoEditorActions';
import { canvasVideoSources, mergeCanvasVideos } from '@/services/canvasVideoMergeService';
import {
  isStoryboardScriptNode,
  STORYBOARD_CONTEXT_HANDLE,
  storyboardShotIdFromHandle,
} from '@/domain/graph/StoryboardScript';
import {
  connectStoryboardContext,
  connectStoryboardRowAsset,
  connectStoryboardRowOutput,
  createStoryboardScriptNode,
} from '@/services/storyboardScriptService';
import { batchTableData, isCanvasImageNode, setBatchCellReference } from '@/services/batchTableService';
import { batchColumnHandle, parseBatchCellEdgeId, parseBatchCellHandle } from '@/domain/graph/BatchTable';
import {
  acknowledgeEntityCardEdges,
  createEntityCard,
  ensureEntityCardForAsset,
  ensureEntityCardNode,
  entityCardForNode,
  listEntityCards,
  staleEntityCardEdges,
  syncEntityCardToNodes,
} from '@/store/entityCardStore';
import { exportSectionTemplate, saveSectionAsTemplate } from '@/services/groupTemplateService';
import { planSection, planSelection, runCanvasSection, runPlan } from './canvas/sectionRunActions';

const store: any = rawStore;
// 画布挂载后到布局稳定之间的一小段，跨路由定位要等它过去再推视口。
const CANVAS_SETTLE_MS = 140;
let fitViewHandler: (() => void) | null = null;
type FocusNodesHandler = (nodeIds: string[], options?: { keepZoom?: boolean }) => void;
let focusNodesHandler: FocusNodesHandler | null = null;
// 画布只在 creation 路由挂载，从任务页或搜索面板跳过来时 handler 还没注册，
// 所以把最后一次请求留到注册那一刻再执行。
let pendingFocusNodeIds: string[] | null = null;

const referenceRoleByKind = {
  image: 'referenceImage',
  video: 'inputVideo',
  audio: 'referenceAudio',
} as const;

/**
 * @ 引用的候选：连到当前节点的算「当前参考素材」，其余画布产物和项目素材库文件
 * 都还能继续引用。素材库条目还没有画布身份，被选中时才落成节点。
 */
function referenceCandidates(targetId: string): WorkflowReferenceCandidate[] {
  const target = store.project.nodes.find((item: WorkflowNodeData) => item.id === targetId);
  if (!target) return [];
  const modes = getGenerationInputModes(String(target.model || ''));
  const mode = modes.find((item) => item.value === target.inputMode) || modes[0];
  if (!mode) return [];
  const activeEdges = (store.project.edges || []).filter(
    (edge: WorkflowEdge) => edge.target === targetId && edge.data?.skipTaskInput !== true,
  );
  const count = (role: string) =>
    activeEdges.filter((edge: WorkflowEdge) => {
      const source = store.project.nodes.find((item: WorkflowNodeData) => item.id === edge.source);
      return validateAgentInputRole(store.project, source, target, 'auto').role === role;
    }).length;
  const capacity = (kind: 'image' | 'video' | 'audio') =>
    kind === 'image' ? mode.maxImages : kind === 'video' ? mode.maxVideos : mode.maxAudios;
  const nodes: WorkflowReferenceCandidate[] = [];
  // 已经以节点形式出现在候选里的素材不再作为素材条目重复列出。
  const covered = new Set<string>();
  for (const source of store.project.nodes) {
    if (source.id === targetId || source.archived || !(Number(source.x) < Number(target.x))) continue;
    if (wouldCreateCanvasCycle(store.project, source.id, targetId)) continue;
    const validation = validateAgentInputRole(store.project, source, target, 'auto');
    if (!validation.valid) continue;
    const kind =
      validation.role === 'referenceImage'
        ? 'image'
        : validation.role === 'inputVideo'
          ? 'video'
          : validation.role === 'referenceAudio'
            ? 'audio'
            : '';
    if (!kind) continue;
    const connected = activeEdges.some((edge: WorkflowEdge) => edge.source === source.id);
    if (!capacity(kind) || (!connected && count(validation.role) >= capacity(kind))) continue;
    const media = selectedNodeMedia(source, store.project) || source;
    const name = String(
      source.title ||
        source.uploadedFile?.name ||
        source.fileName ||
        t('ui.canvasAdapter.text.198d2966', {
          value0:
            kind === 'image'
              ? t('ui.canvasMediaActions.text.be8da62e')
              : kind === 'video'
                ? t('ui.canvasMediaActions.text.fa4e33b6')
                : t('ui.canvasAdapter.label.461189f1'),
        }),
    ).trim();
    nodes.push({
      id: source.id,
      name,
      kind,
      group: connected ? 'current' : 'asset',
      media,
    });
    for (const key of [source.materialId, media.materialId, mediaSourcePath(media)]) {
      if (key) covered.add(String(key));
    }
    const mediaKey = String(media.id || '');
    if (mediaKey.startsWith('material:')) covered.add(mediaKey.slice('material:'.length));
  }
  const materials = (store.project.materials || []).flatMap((material: any): WorkflowReferenceCandidate[] => {
    const kind = inferFileResourceType(material);
    if (kind !== 'image' && kind !== 'video' && kind !== 'audio') return [];
    const path = String(material.path || material.filePath || '');
    if (!path || covered.has(String(material.id)) || covered.has(path)) return [];
    if (count(referenceRoleByKind[kind]) >= capacity(kind)) return [];
    const name = String(material.name || material.fileName || path.split(/[\\/]/).pop() || '').trim();
    return [{ id: String(material.id), name, kind, group: 'asset', media: material }];
  });
  // 主体卡作为 @ 引用候选：选择后自动创建/复用画布上的主体卡节点并连线。
  const entityCandidates: WorkflowReferenceCandidate[] = capacity('image')
    ? listEntityCards()
        .flatMap((asset: any): WorkflowReferenceCandidate[] => {
          const card = asset.entityCard;
          const materialId = String(card?.references?.[0]?.materialId || asset.materialId || '');
          const material = (store.project.materials || []).find((item: any) => item.id === materialId);
          if (!material) return [];
          return [
            {
              id: `entity:${asset.id}`,
              name: String(asset.name || material.name || '').trim(),
              kind: 'image',
              group: 'asset',
              media: { ...material, entityCardId: String(asset.id), entityCardVersion: Number(card?.version || 1) },
            },
          ];
        })
        .slice(0, 8)
    : [];
  return [...nodes, ...materials, ...entityCandidates];
}

/** 素材库条目还没有画布身份：引用时先复用同素材的节点，没有才在目标左侧新建一个。 */
async function referenceSourceNode(targetId: string, candidateId: string) {
  const existing = store.project.nodes.find((item: WorkflowNodeData) => item.id === candidateId && !item.archived);
  if (existing) return existing;
  const target = store.project.nodes.find((item: WorkflowNodeData) => item.id === targetId);
  const entityAssetId = candidateId.startsWith('entity:') ? candidateId.slice('entity:'.length) : '';
  if (entityAssetId) {
    const incoming = (store.project.edges || []).filter(
      (edge: WorkflowEdge) => edge.target === targetId && edge.data?.skipTaskInput !== true,
    ).length;
    recordCanvasHistory(t('ui.canvasAdapter.text.51d6e89f'));
    return ensureEntityCardNode(entityAssetId, {
      x: Number(target?.x || 0) - 340,
      y: Number(target?.y || 0) + incoming * 36,
    });
  }
  const material = (store.project.materials || []).find((item: WorkflowNodeData) => String(item.id) === candidateId);
  if (!target || !material) return null;
  // 素材变成画布引用会连带建节点、连线和写引用，撤销要一起回到引用前的画布。
  recordCanvasHistory(t('ui.canvasAdapter.text.51d6e89f'));
  const reusable = store.project.nodes.find((item: any) => {
    if (item.archived || item.id === targetId) return false;
    if (
      String(item.materialId || '') !== candidateId &&
      String(selectedNodeMedia(item, store.project)?.materialId || '') !== candidateId
    )
      return false;
    return (
      !wouldCreateCanvasCycle(store.project, item.id, targetId) &&
      validateAgentInputRole(store.project, item, target, 'auto').valid
    );
  });
  if (reusable) return reusable;
  const incomingCount = (store.project.edges || []).filter(
    (edge: WorkflowEdge) => edge.target === targetId && edge.data?.skipTaskInput !== true,
  ).length;
  try {
    return await createUploadedNode(
      { ...material, path: String(material.path || material.filePath || '') },
      {
        x: Number(target.x || 0) - 340,
        y: Number(target.y || 0) + incomingCount * 36,
      },
    );
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error));
    return null;
  }
}

export function focusCanvasNodes(nodeIds: string[]) {
  setSelectedNodeIds(nodeIds);
  if (focusNodesHandler) focusNodesHandler(nodeIds);
  else pendingFocusNodeIds = nodeIds;
}

export function renameTextNodeVersion(nodeId: string, versionId: string, name: string) {
  const node: any = store.project.nodes.find(
    (item: WorkflowNodeData) => item.id === nodeId && item.type === 'textGeneration',
  );
  const version = node?.textVersions?.find((item: any) => item.id === versionId);
  if (!version) return false;
  version.name = name.trim().slice(0, 80);
  touchProject();
  return true;
}

export function copyTextNodeVersion(nodeId: string, versionId: string) {
  const source: any = store.project.nodes.find(
    (item: WorkflowNodeData) => item.id === nodeId && item.type === 'textGeneration',
  );
  const version = source?.textVersions?.find((item: any) => item.id === versionId);
  if (!source || !version) return false;
  recordCanvasHistory(t('ui.canvasAdapter.text.2d866e8e'));
  const copy: WorkflowNodeData = addNode('textGeneration');
  copy.title = String(
    version.name ||
      t('ui.canvasAdapter.text.2429d214', { value0: source.title || t('ui.canvasAdapter.label.f1926e9b') }),
  ).slice(0, 80);
  copy.prompt = '';
  copy.textContent = version.content;
  copy.textVersions = [
    {
      id: uid(),
      content: version.content,
      createdAt: new Date().toISOString(),
      name: t('ui.canvasAdapter.name.24eddf1f'),
    },
  ];
  copy.x = Math.round((Number(source.x) || 0) + canvasNodeDimensions(source).width + 80);
  copy.y = Math.round(Number(source.y) || 0);
  setSelectedNodeIds([copy.id]);
  touchProject();
  focusNodesHandler?.([copy.id]);
  return true;
}

export function canvasViewData() {
  return buildCanvasViewData(store);
}

const portGenerationTypes = ['textGeneration', 'imageGeneration', 'videoGeneration', 'audioGeneration'];

function portInputModeSupports(mode: GenerationInputModeDescriptor, role: string) {
  return role === 'referenceImage'
    ? mode.maxImages > 0
    : role === 'inputVideo'
      ? mode.maxVideos > 0
      : role === 'referenceAudio'
        ? mode.maxAudios > 0
        : true;
}

function portCreationPlan(node: WorkflowNodeData, type: string, side: 'left' | 'right'): { models: string[] } | null {
  if (!portGenerationTypes.includes(node.type) || isStoryboardScriptNode(node)) return null;
  if (side === 'right' && type === 'storyboardScript') {
    return node.type === 'textGeneration' || isCanvasImageNode(node.id) ? { models: [] } : null;
  }
  if (side === 'right' && type === 'batchTable') return isCanvasImageNode(node.id) ? { models: [] } : null;
  if (!portGenerationTypes.includes(type)) return null;
  const prospective = { id: '__new_port_node__', type, title: '' };
  const existing = { id: node.id, type: node.type, title: String(node.title || '') };
  const source = side === 'left' ? prospective : existing;
  const target = side === 'left' ? existing : prospective;
  const validation = validateAgentInputRole(store.project, source, target);
  if (!validation.valid) return null;
  if (validation.role === 'textContext') return { models: [] };

  const targetModel = side === 'left' ? String(node.model || '') : '';
  const candidates = targetModel ? [targetModel] : getModelIdsByType(target.type);
  const models = candidates.filter((model) =>
    getGenerationInputModes(model).some((mode) => portInputModeSupports(mode, validation.role)),
  );
  return models.length ? { models } : null;
}

export const canvasController: WorkflowCanvasController = {
  createSection(position) {
    const viewport = store.project.canvasViewport || { x: 0, y: 0, zoom: 1 };
    const fallback = position || { x: (120 - viewport.x) / viewport.zoom, y: (100 - viewport.y) / viewport.zoom };
    const selected = position
      ? []
      : store.project.nodes.filter((node: WorkflowNodeData) => store.selectedNodeIds.includes(node.id));
    const bounds = canvasSectionBounds(selected, fallback);
    recordCanvasHistory(t('canvas.section.create'));
    const count = store.project.nodes.filter((node: WorkflowNodeData) => node.type === 'canvasSection').length;
    const node = addNode('canvasSection');
    retainCanvasSectionMembership(store.project.nodes);
    Object.assign(node, bounds, {
      title: `${t('canvas.section.default')} ${count + 1}`,
      canvasSectionAutoLayout: true,
    });
    for (const member of selected) {
      if (member.type !== 'canvasSection' && !member.archived) member.canvasSectionId = node.id;
    }
    touchProject();
  },
  moveNodes(positions, options = {}) {
    if (!positions.length) return;
    if (options.recordHistory !== false) {
      if (store.project.nodes.some((node: WorkflowNodeData) => node.type === 'canvasSection'))
        recordCanvasHistory(t('ui.canvasHistoryStore.text.c4aa4abc'));
      else recordCanvasPositionHistory(positions.map((item) => item.id));
    }
    moveCanvasSectionNodes(store.project.nodes, positions);
    touchProject({ sessionDelay: 250, coalesceSession: true });
  },
  selectNodes(ids) {
    store.selectedEdgeId = null;
    setSelectedNodeIds(ids);
  },
  selectEdge(id) {
    store.selectedEdgeId = id;
  },
  connect(connection: Connection, { history = true } = {}) {
    if (!connection.source || !connection.target) return false;
    const source = store.project.nodes.find((node: WorkflowNodeData) => node.id === connection.source);
    const target = store.project.nodes.find((node: WorkflowNodeData) => node.id === connection.target);
    const batchCell = target?.type === 'batchTable' ? parseBatchCellHandle(connection.targetHandle) : null;
    if (batchCell) {
      if (!isCanvasImageNode(connection.source)) {
        showToast(t('canvas.batch.onlyImages'));
        return false;
      }
      return setBatchCellReference(connection.target, batchCell.rowId, batchCell.columnId, connection.source);
    }
    if (history) recordCanvasHistory(t('ui.canvasAdapter.text.7a1f52e5'));
    const incomingShot = storyboardShotIdFromHandle(connection.targetHandle, 'in');
    const outgoingShot = storyboardShotIdFromHandle(connection.sourceHandle, 'out');
    if (incomingShot || outgoingShot) {
      const connected = incomingShot
        ? connectStoryboardRowAsset(connection.source, connection.target, incomingShot)
        : connectStoryboardRowOutput(connection.source, outgoingShot, connection.target);
      if (!connected)
        showToast(t(incomingShot ? 'canvas.storyboard.rowAssetConnection' : 'canvas.storyboard.rowOutputConnection'));
      return connected;
    }
    if (connection.targetHandle === STORYBOARD_CONTEXT_HANDLE) {
      const connected = connectStoryboardContext(connection.source, connection.target);
      if (!connected) showToast(t('canvas.storyboard.contextConnection'));
      return connected;
    }
    if (target?.type === 'creative') {
      if (!isCanvasImageNode(connection.source)) {
        showToast(t('canvas.batch.onlyImages'));
        return false;
      }
      const result = addCanvasEdge(store.project, connection.source, connection.target, {
        edge: {
          sourceHandle: connection.sourceHandle,
          targetHandle: connection.targetHandle,
          data: { inputRole: 'referenceImage', creationSource: 'manual' },
        },
      });
      if (!result.ok) showToast(result.error);
      return result.ok;
    }
    if (target?.type === 'clipStudio') {
      const candidate = editorCanvasCandidate(String(connection.source));
      if (!candidate) {
        showToast(t('ui.canvasAdapter.text.d210e170'));
        return false;
      }
      const result = addCanvasEdge(store.project, connection.source, connection.target, {
        edge: {
          sourceHandle: connection.sourceHandle,
          targetHandle: connection.targetHandle,
          data: { skipTaskInput: true, derivation: 'clip-source', assetId: candidate.key, creationSource: 'manual' },
        },
      });
      if (!result.ok) showToast(result.error);
      return result.ok;
    }
    if (target?.type === 'batchTable') {
      if (source?.type !== 'imageGeneration' || !isCanvasImageNode(String(source.id))) {
        showToast(t('canvas.batch.onlyImages'));
        return false;
      }
      const targetHandle = String(connection.targetHandle || '');
      const columnId = targetHandle.startsWith('batch-reference:') ? targetHandle.slice('batch-reference:'.length) : '';
      if (columnId) {
        const table = target.batchTable || {};
        if (!Array.isArray(table.columns) || !table.columns.some((column: any) => String(column.id) === columnId)) {
          showToast(t('canvas.batch.onlyImages'));
          return false;
        }
        const exists = (store.project.edges || []).some(
          (edge: WorkflowEdge) =>
            edge.source === connection.source &&
            edge.target === connection.target &&
            edge.data?.batchColumnId === columnId,
        );
        if (exists) return true;
        store.project.edges.push({
          id: uid(),
          source: connection.source,
          target: connection.target,
          targetHandle,
          kind: 'typed-input',
          data: { inputRole: 'referenceImage', batchColumnId: columnId, creationSource: 'batch-table-connection' },
        });
        touchProject();
        return true;
      }
      const result = addCanvasEdge(store.project, connection.source, connection.target, {
        edge: {
          kind: 'typed-input',
          data: { inputRole: 'referenceImage', creationSource: 'batch-table-connection' },
        },
      });
      if (!result.ok) showToast(result.error || t('canvas.batch.onlyImages'));
      return result.ok;
    }
    const validation = validateAgentInputRole(store.project, source, target, 'auto');
    if (!validation.valid) {
      showToast(validation.error || t('ui.canvasAdapter.text.2c056f18'));
      return false;
    }
    const availableModes = getGenerationInputModes(String(target?.model || ''));
    const supportsRole = (item: GenerationInputModeDescriptor) => portInputModeSupports(item, validation.role);
    const activeMode =
      availableModes.find((item) => item.value === target?.inputMode && supportsRole(item)) ||
      availableModes.find(supportsRole);
    if (activeMode && validation.role !== 'textContext') target.inputMode = activeMode.value;
    const occupied = (store.project.edges || [])
      .filter((edge: WorkflowEdge) => edge.target === target?.id)
      .map((edge: WorkflowEdge) => edge.data?.inputSlot)
      .filter(Boolean) as GenerationInputSlot[];
    const inputSlot =
      validation.role === 'textContext'
        ? undefined
        : defaultInputSlot((activeMode?.value || 'reference') as GenerationInputMode, validation.role, occupied);
    const entityAsset = entityCardForNode(source);
    const entityCard = entityAsset
      ? { entityCardId: String(entityAsset.id), entityCardVersion: Number(entityAsset.entityCard?.version || 1) }
      : {};
    const result = addCanvasEdge(store.project, connection.source, connection.target, {
      edge: {
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
        kind: 'typed-input',
        data: {
          inputRole: validation.role,
          ...(inputSlot ? { inputSlot } : {}),
          required: true,
          creationSource: 'manual',
          ...entityCard,
        },
      },
    });
    if (!result.ok) showToast(result.error || t('ui.canvasAdapter.text.2c056f18'));
    return result.ok;
  },
  portNodeTypes(nodeId, side) {
    const node = store.project.nodes.find((item: WorkflowNodeData) => item.id === nodeId && !item.archived);
    const candidates =
      side === 'left' ? portGenerationTypes : [...portGenerationTypes, 'storyboardScript', 'batchTable'];
    return node ? candidates.filter((type) => portCreationPlan(node, type, side)) : [];
  },
  async createNodeFromPort(nodeId, side, type) {
    const anchor: WorkflowNodeData | undefined = store.project.nodes.find(
      (node: WorkflowNodeData) => node.id === nodeId && !node.archived,
    );
    if (!anchor) return;
    const plan = portCreationPlan(anchor, type, side);
    if (!plan) return;
    const anchorSize = canvasNodeDimensions(anchor);
    const size = defaultCanvasNodeDimensions(type);
    const x = Math.round(Number(anchor.x || 0) + (side === 'left' ? -size.width - 96 : anchorSize.width + 96));
    const y = Math.round(Number(anchor.y || 0) + (anchorSize.height - size.height) / 2);
    recordCanvasHistory(t('ui.canvasAdapter.text.9d160ec2'));
    const node =
      type === 'storyboardScript'
        ? createStoryboardScriptNode({ x, y }, { history: false, select: false })
        : addNode(type, { select: false });
    const id = node.id;
    if (!id) return;
    node.x = x;
    node.y = type === 'storyboardScript' ? Math.round(Number(anchor.y || 0)) : y;
    node.canvasSectionId =
      canvasSectionDropTarget({ ...node, id, type: node.type || type }, store.project.nodes)?.id ?? null;
    const fallbackModel = plan.models.find((model) => getModelCredentialStatus(model).available) || plan.models[0];
    if (side === 'right' && fallbackModel && !plan.models.includes(String(node.model || ''))) {
      node.model = fallbackModel;
      ensureGenerationConfig(node);
    }
    const firstColumn = type === 'batchTable' ? batchTableData(node).columns[0] : undefined;
    const targetHandle =
      type === 'storyboardScript'
        ? STORYBOARD_CONTEXT_HANDLE
        : firstColumn
          ? batchColumnHandle(firstColumn.id)
          : 'port-left';
    const created = await this.connect(
      {
        source: side === 'left' ? id : nodeId,
        target: side === 'left' ? nodeId : id,
        sourceHandle: 'port-right',
        targetHandle,
      },
      { history: false },
    );
    if (!created) {
      deleteNodeById(id);
      return;
    }
    setSelectedNodeIds([id]);
  },
  onViewportActivity: noteCanvasViewportActivity,
  saveViewport(viewport) {
    persistCanvasViewport(viewport);
  },
  async createNodeAt(type, position) {
    if (!nativeNodeAvailable(type)) return;
    if (type.startsWith('creative:')) {
      const plugin = creativeNodePlugins().find((item) => item.key === type);
      if (!plugin) return;
      const { id, version, schema } = plugin.manifest;
      const { title: name, width, height } = plugin.node;
      recordCanvasHistory(name);
      const node = addNode('creative');
      Object.assign(node, {
        title: name,
        x: Math.round(position.x),
        y: Math.round(position.y),
        ...(width && { canvasWidth: width }),
        ...(height && { canvasHeight: height }),
        creative: {
          id,
          version,
          schema,
          revision: 0,
          state: null,
          ...(plugin.node.id && { nodeType: plugin.node.id }),
        },
      });
      touchProject();
      return;
    }
    if (type === '__markdown__') {
      canvasCommands.createCanvasMarkdown(position);
      return;
    }
    if (type === 'canvasSection') {
      this.createSection?.(position);
      return;
    }
    if (type === 'storyboardScript') {
      const node: any = createStoryboardScriptNode(position);
      node.canvasSectionId = canvasSectionDropTarget(node, store.project.nodes)?.id ?? null;
      touchProject();
      return;
    }
    if (type === '__upload__') {
      const file = await desktopApi.file.pickResource();
      if (file) {
        recordCanvasHistory(t('ui.canvasAdapter.text.d3ac5ec3'));
        await createUploadedNode(file, position);
      }
      return;
    }
    recordCanvasHistory(t('ui.canvasAdapter.text.9d160ec2'));
    const node: WorkflowNodeData = addNode(type);
    node.x = Math.round(position.x);
    node.y = Math.round(position.y);
    node.canvasSectionId = canvasSectionDropTarget(node, store.project.nodes)?.id ?? null;
    touchProject();
  },
  createArtifactNodeAt(artifactId, position) {
    const project = store.project;
    let source: WorkflowNodeData = project.nodes.find(
      (item: WorkflowNodeData) => item.id === artifactId && !item.archived,
    );
    if (!source) {
      for (const node of project.nodes) {
        source = (node.generatedOutputs || []).find((item: WorkflowNodeData) => item.id === artifactId);
        if (source) break;
      }
    }
    if (!source && artifactId.startsWith('material:')) {
      const materialId = artifactId.slice('material:'.length);
      source = (project.materials || []).find((item: WorkflowNodeData) => item.id === materialId);
    }
    if (!source) return showToast(t('ui.canvasAdapter.text.b14319bb'));
    const rawPath = String(source.filePath || source.path || '');
    const remotePath = /^(https?:|blob:|data:)/i.test(rawPath);
    const filePath = remotePath ? '' : rawPath;
    const url = String(source.previewUrl || source.url || source.resourceUrl || (remotePath ? rawPath : ''));
    const content = String(source.content || source.textContent || '');
    if (!filePath && !url && !content) return showToast(t('ui.canvasAdapter.text.d100a7bd'));
    const declaredType = String(source.resourceType || source.mediaType || '').toLowerCase();
    const inferredType = inferFileResourceType({ ...source, name: source.fileName || source.title });
    const resourceType =
      ['image', 'video', 'audio', 'text'].find((kind) => declaredType.includes(kind)) ||
      (inferredType === 'file' && content ? 'text' : inferredType);
    const nodeType =
      {
        image: 'imageGeneration',
        video: 'videoGeneration',
        audio: 'audioGeneration',
        text: 'textGeneration',
      }[resourceType] || 'textGeneration';
    const title = String(source.fileName || source.title || source.name || t('ui.canvasAdapter.text.38198529'));
    recordCanvasHistory(t('ui.canvasAdapter.text.40570e0c'));
    const node: WorkflowNodeData = addNode(nodeType);
    node.title = title;
    node.x = Math.round(position.x);
    node.y = Math.round(position.y);
    node.resourceType = resourceType;
    node.sourceType = 'agent-artifact';
    node.sourceArtifactId = artifactId;
    node.content = content;
    if (resourceType === 'text') node.textContent = content;
    node.uploadedFile = {
      name: title,
      fileName: title,
      path: filePath,
      filePath,
      previewUrl: url,
      resourceType,
      mimeType: String(source.mimeType || ''),
      content,
      source: 'agent-artifact',
    };
    touchProject();
  },
  deleteSelection() {
    if (!(store.selectedNodeIds?.length || store.selectedNodeId || store.selectedEdgeId)) return;
    const edgeId = store.selectedEdgeId;
    const cell = edgeId && parseBatchCellEdgeId(edgeId);
    if (cell) {
      store.selectedEdgeId = null;
      setBatchCellReference(cell.tableId, cell.rowId, cell.columnId, '');
      return;
    }
    const edge = edgeId ? store.project.edges.find((item: WorkflowNodeData) => item.id === edgeId) : undefined;
    const clip =
      edge &&
      store.project.nodes.find((item: WorkflowNodeData) => item.id === edge.target && item.type === 'clipStudio');
    const remove = () => {
      recordCanvasHistory(t('ui.canvasAdapter.text.e89139b8'));
      if (edgeId) {
        store.project.edges = store.project.edges.filter((item: { id: string }) => item.id !== edgeId);
        store.selectedEdgeId = null;
        touchProject();
      } else deleteSelectedNodes();
    };
    if (!clip) {
      remove();
      return;
    }
    void confirmAction({
      title: t('ui.canvasAdapter.text.03eb83ea', { value0: edge?.data?.clipIds?.length || 0 }),
      danger: true,
    }).then((confirmed) => {
      if (confirmed) remove();
    });
  },
  async copySelection(withUpstream = false) {
    try {
      await stageSelectedWorkflow({ withUpstream });
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : String(cause));
    }
  },
  async pasteSelection(position) {
    try {
      const pasted = await pasteStagedWorkflow(position);
      if (pasted) return;
      const media = await desktopApi.clipboard.readMedia?.();
      if (!media) return showToast(t('ui.canvasAdapter.text.b78cd0e2'));
      recordCanvasHistory(t('ui.canvasAdapter.text.d745aaeb'));
      await createUploadedNode(media, position);
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : String(cause));
    }
  },
  undo: undoCanvas,
  redo: redoCanvas,
  runSelection() {
    if (
      store.selectedNodeIds?.some((id: string) =>
        store.project.nodes.some((node: WorkflowNodeData) => node.id === id && node.type === 'canvasSection'),
      )
    ) {
      // 选中分区时按分区波次运行整组节点，未填槽位会被拦截。
      const selectedIds = (store.project.nodes || [])
        .filter(
          (node: WorkflowNodeData) => (store.selectedNodeIds || []).includes(node.id) && node.type === 'canvasSection',
        )
        .map((node: WorkflowNodeData) => node.id);
      for (const sectionId of selectedIds) void runPlan(planSection(String(sectionId)));
      return;
    }
    const ids = new Set(store.selectedNodeIds || []);
    const nodes = (store.project.nodes || []).filter(
      (node: WorkflowNodeData) => ids.has(node.id) && /Generation$/.test(node.type),
    );
    if (!nodes.length) return showToast(t('ui.canvasAdapter.text.637a5e4c'));
    if (ids.size === 1) {
      nodes.forEach((node: WorkflowNodeData) => runNode(node));
      return;
    }
    void runPlan(planSelection(nodes.map((node: WorkflowNodeData) => String(node.id))));
  },
  runSection(sectionId) {
    void runCanvasSection(sectionId);
  },
  registerFitView(handler) {
    fitViewHandler = handler;
  },
  registerFocusNodes(handler) {
    focusNodesHandler = handler;
    if (!handler || !pendingFocusNodeIds) return;
    const nodeIds = pendingFocusNodeIds;
    pendingFocusNodeIds = null;
    window.setTimeout(() => handler(nodeIds), CANVAS_SETTLE_MS);
  },
};

export const nodeActions: WorkflowNodeActions = {
  beginCreativeSection(id, input) {
    const project = store.project;
    const source = project.nodes.find((item: WorkflowNodeData) => item.id === id);
    const existing = project.nodes.find(
      (node: WorkflowNodeData) =>
        node.type === 'canvasSection' && !node.archived && node.creativeTask?.taskId === input.taskId,
    );
    const failure = input.failureLabel ? { failureLabel: input.failureLabel } : {};
    if (existing) {
      const label = input.label || existing.creativeTask?.label || '任务运行中';
      if (
        existing.creativeTask?.status !== 'running' ||
        existing.creativeTask.label !== label ||
        existing.creativeTask.failureLabel !== input.failureLabel
      ) {
        Object.assign(existing, { creativeTask: { ...failure, taskId: input.taskId, label, status: 'running' } });
        touchProject();
      }
      if (input.focus !== false)
        window.setTimeout(() => {
          if (store.project === project) focusCanvasNodes([existing.id]);
        }, CANVAS_SETTLE_MS + 80);
      return existing.id;
    }
    recordCanvasHistory(input.title);
    const section = addNode('canvasSection', { select: false });
    Object.assign(section, {
      title: input.title,
      canvasSectionAutoLayout: true,
      x: source ? Number(source.x) + Number(source.canvasWidth || 360) + 96 : 120,
      y: Number(source?.y || 0),
      canvasWidth: 900,
      canvasHeight: 420,
      creativeTask: { ...failure, taskId: input.taskId, label: input.label || '任务运行中', status: 'running' },
    });
    touchProject();
    if (input.focus !== false)
      window.setTimeout(() => {
        if (store.project === project) focusCanvasNodes([section.id]);
      }, CANVAS_SETTLE_MS + 80);
    return section.id;
  },
  async publishCreativeGroup(id, title, items, check, options) {
    const project = store.project;
    const directory = store.projectDir;
    const source = project.nodes.find((item: WorkflowNodeData) => item.id === id);
    const verify = () => {
      check();
      if (
        project !== store.project ||
        directory !== store.projectDir ||
        (id && (!source || source.archived || !project.nodes.includes(source)))
      )
        throw new Error('Plugin source unavailable');
    };
    const saved = [];
    for (const item of items) {
      verify();
      const file = await desktopApi.file.saveDataUrlToProject(item.data, item.name);
      const path = file?.filePath || file?.path;
      if (!path) throw new Error('Unable to save plugin media');
      saved.push({ ...file, name: item.name, path, type: item.mime, mimeType: item.mime, resourceType: item.kind });
    }
    verify();
    recordCanvasHistory(title);
    const targetGroupSection = options?.sectionId
      ? project.nodes.find(
          (item: WorkflowNodeData) => item.id === options.sectionId && item.type === 'canvasSection' && !item.archived,
        )
      : undefined;
    const section = targetGroupSection ?? addNode('canvasSection', { select: false });
    if (targetGroupSection) {
      delete targetGroupSection.creativeTask;
      Object.assign(targetGroupSection, { title });
    } else {
      Object.assign(section, {
        title,
        canvasSectionAutoLayout: true,
        x: source ? Number(source.x) + Number(source.canvasWidth || 360) + 96 : 120,
        y: Number(source?.y || 0),
        canvasWidth: 900,
        canvasHeight: 420,
      });
    }
    const members = saved.map((file) => {
      const nodeType = `${file.resourceType}Generation`;
      const output = addNode(nodeType, { select: false });
      const { material } = registerImportedMaterial(file, {
        resourceType: file.resourceType,
        sourceType: 'creative',
        nodeType,
        reuseExisting: false,
      });
      material.nodeId = output.id;
      Object.assign(output, {
        title: file.name,
        prompt: '',
        canvasSectionId: section.id,
        materialId: material.id,
        filePath: file.path,
        resourceType: file.resourceType,
        sourceType: 'creative',
        uploadedFile: { ...file, materialId: material.id, source: 'creative' },
      });
      if (source) {
        output.generatedFrom = { nodeId: id, type: 'creative' };
        addCanvasEdge(project, id, output.id, { touch: false });
      }
      return output;
    });
    arrangeCanvasSection(section, members);
    touchProject();
    return { sectionId: section.id, nodeIds: members.map((member) => member.id) };
  },
  reserveCreativeImageOutputs(sectionId, taskId, titles, details) {
    const project = store.project;
    const section = project.nodes.find(
      (node: WorkflowNodeData) =>
        node.id === sectionId &&
        node.type === 'canvasSection' &&
        !node.archived &&
        node.creativeTask?.taskId === taskId,
    );
    if (!section) throw new Error('Task section unavailable');
    const prompts = details?.prompts ?? [];
    const model = details?.model ?? '';
    const members = titles.map((title, index) => {
      const existing = project.nodes.find(
        (node: WorkflowNodeData) =>
          node.canvasSectionId === sectionId &&
          !node.archived &&
          node.creativeOutput?.taskId === taskId &&
          node.creativeOutput.index === index,
      );
      const prompt = typeof prompts[index] === 'string' ? prompts[index] : '';
      if (existing) {
        if (prompt && !existing.prompt) existing.prompt = prompt;
        return existing;
      }
      const node = addNode('imageGeneration', { select: false });
      Object.assign(node, {
        title,
        prompt,
        canvasSectionId: sectionId,
        creativeOutput: { taskId, index },
        status: 'running',
        progress: 0,
      });
      if (model && model !== node.model && getModelIdsByType('imageGeneration').includes(model)) {
        node.model = model;
        const mode = getGenerationInputModes(model)[0]?.value;
        if (mode) node.inputMode = mode;
        ensureGenerationConfig(node);
      }
      return node;
    });
    arrangeCanvasSection(section, members);
    touchProject();
    return members.map((node) => node.id);
  },
  async publishCreativeLayers(id, title, layers, check, options) {
    const project = store.project;
    const directory = store.projectDir;
    const source = project.nodes.find((item: WorkflowNodeData) => item.id === id);
    const taskId = options?.taskId;
    const slot = options?.slot;
    const slots = options?.slots ?? [];
    const ownedSection = () =>
      project.nodes.find(
        (node: WorkflowNodeData) =>
          node.id === options?.sectionId &&
          node.type === 'canvasSection' &&
          !node.archived &&
          node.creativeTask?.taskId === taskId,
      );
    const ownedSlot = (index: number) =>
      project.nodes.find(
        (node: WorkflowNodeData) =>
          node.type === 'imageGeneration' &&
          node.id === slots[index] &&
          node.canvasSectionId === options?.sectionId &&
          !node.archived &&
          node.creativeOutput?.taskId === taskId &&
          node.creativeOutput?.index === index,
      );
    const verify = () => {
      check();
      if (
        project !== store.project ||
        directory !== store.projectDir ||
        (id && (!source || source.archived || !project.nodes.includes(source)))
      )
        throw new Error('Plugin source unavailable');
      if (taskId && !ownedSection()) throw new Error('Task section unavailable');
      if (slot !== undefined && !ownedSlot(slot)) throw new Error('Task output unavailable');
      if (slot === undefined && slots.slice(0, layers.length).some((_, index) => !ownedSlot(index)))
        throw new Error('Task output unavailable');
    };
    const saved = [];
    for (const layer of [...layers].sort((first, second) => first.zIndex - second.zIndex)) {
      verify();
      const file = await desktopApi.file.saveDataUrlToProject(layer.data, layer.name);
      const path = file?.filePath || file?.path;
      if (!path) throw new Error('Unable to save plugin media');
      const { name: _name, data: _data, ...layerMetadata } = layer;
      saved.push({
        ...file,
        name: layer.name,
        path,
        type: layer.mime,
        mimeType: layer.mime,
        resourceType: 'image',
        layer: { ...layerMetadata, name: layer.name },
      });
    }
    verify();
    recordCanvasHistory(title);
    const targetLayerSection = options?.sectionId
      ? project.nodes.find(
          (item: WorkflowNodeData) => item.id === options.sectionId && item.type === 'canvasSection' && !item.archived,
        )
      : undefined;
    const section = targetLayerSection ?? addNode('canvasSection', { select: false });
    if (targetLayerSection && slot === undefined) {
      delete targetLayerSection.creativeTask;
      Object.assign(targetLayerSection, { title });
    } else if (!targetLayerSection) {
      Object.assign(section, {
        title,
        canvasSectionAutoLayout: true,
        x: source ? Number(source.x) + Number(source.canvasWidth || 360) + 96 : 120,
        y: Number(source?.y || 0),
        canvasWidth: 900,
        canvasHeight: 420,
      });
    }
    const members = saved.map((file, index) => {
      const nodeType = 'imageGeneration';
      const outputIndex = slot ?? index;
      const output = (taskId ? ownedSlot(outputIndex) : undefined) ?? addNode(nodeType, { select: false });
      const { material } = registerImportedMaterial(file, {
        resourceType: 'image',
        sourceType: 'creative',
        nodeType,
        reuseExisting: false,
      });
      material.metadata = { ...(material.metadata || {}), layer: file.layer };
      material.nodeId = output.id;
      const layer = {
        ...file.layer,
        group: section.id,
        index: outputIndex,
        ...(slot !== undefined ? { zIndex: slot } : {}),
      };
      delete output.creativeOutput;
      Object.assign(output, {
        title: file.name,
        canvasSectionId: section.id,
        materialId: material.id,
        filePath: file.path,
        resourceType: 'image',
        sourceType: 'creative',
        status: 'completed',
        progress: 100,
        error: '',
        uploadedFile: { ...file, layer, materialId: material.id, source: 'creative' },
        ...(source ? { generatedFrom: { nodeId: id, type: 'creative' } } : {}),
        imageLayer: layer,
      });
      if (source)
        addCanvasEdge(project, id, output.id, {
          touch: false,
          kind: 'derived-output',
          edge: { data: { skipTaskInput: true, derivation: 'image-layer' } },
        });
      return output;
    });
    if (slot === undefined && taskId) {
      for (let index = members.length; index < slots.length; index++) {
        const node = ownedSlot(index);
        if (node) deleteNodeById(node.id);
      }
    }
    if (slot === undefined) arrangeCanvasSection(section, project.nodes);
    touchProject();
    return { sectionId: section.id, nodeIds: members.map((member) => member.id) };
  },
  createClipNode,
  updateDirectorScene(id, scene, base) {
    const node = store.project.nodes.find(
      (item: WorkflowNodeData) => item.id === id && item.type === 'threeDDirector' && !item.archived,
    );
    if (!node) return undefined;
    const data = (node.directorData || {}) as Record<string, unknown>;
    const current = readPrevisScene(data.scene);
    if (base !== undefined && (base?.id !== current?.id || base?.updatedAt !== current?.updatedAt)) return current;
    if (JSON.stringify(current) !== JSON.stringify(scene)) {
      node.directorData = { ...data, scene };
      node.updatedAt = new Date().toISOString();
      touchProject({ sessionDelay: 250, coalesceSession: true });
    }
    return undefined;
  },
  update(id, patch) {
    const node = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    if (node) {
      if (node.type === 'canvasSection' && Object.keys(patch).some((key) => node[key] !== patch[key]))
        recordCanvasHistory(t('canvas.section.edit'));
      if (node.type === 'textGeneration' && Object.hasOwn(patch, 'textContent')) {
        const versions = updatedTextVersions(node, patch.textContent);
        if (versions.length !== (Array.isArray(node.textVersions) ? node.textVersions.length : 0)) {
          patch = { ...patch, textVersions: versions };
        }
      }
      retainCanvasSectionMembership(store.project.nodes);
      Object.assign(node, patch);
      fitCanvasSectionsToMembers(store.project.nodes);
      touchProject({ sessionDelay: 250, coalesceSession: true });
    }
  },
  select(id) {
    store.selectedEdgeId = null;
    selectNode(id);
  },
  arrangeSection(id) {
    const section = store.project.nodes.find(
      (node: WorkflowNodeData) => node.id === id && node.type === 'canvasSection',
    );
    if (!section) return;
    recordCanvasHistory(t('canvas.section.arrange'));
    retainCanvasSectionMembership(store.project.nodes);
    arrangeCanvasSection(section, store.project.nodes);
    touchProject();
  },
  runSection(id) {
    void runCanvasSection(id);
  },
  saveSectionTemplate(id) {
    void saveSectionAsTemplate(id);
  },
  exportSectionTemplate(id) {
    void exportSectionTemplate(id);
  },
  async saveNodeAsEntityCard(id, category) {
    const node = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    if (!node) return;
    const media = selectedNodeMedia(node, store.project) || node;
    const materialId = String(media.materialId || node.materialId || '');
    let assetId = String(node.entityCardId || '');
    try {
      if (assetId) {
        ensureEntityCardForAsset(assetId, category);
      } else {
        // 先把真实文件加入项目素材库，再把该库条目升级为主体卡。
        const material = (store.project.materials || []).find((item: any) => String(item.id) === materialId);
        const path = String(material?.path || material?.filePath || node.filePath || '');
        if (!material && !path) {
          showToast(t('entityCard.noMedia'));
          return;
        }
        let asset = (store.project.assets || []).find((item: any) => String(item.materialId) === materialId);
        if (!asset) {
          recordCanvasHistory(t('entityCard.create'));
          asset = createEntityCard({
            name: String(
              node.title ||
                material?.name ||
                t('entityCard.defaultName', { category: t(`assets.purpose.${category}`) }),
            ),
            category,
            materialId,
            definition: { description: String(node.prompt || '').trim() },
          });
        } else {
          asset = ensureEntityCardForAsset(String(asset.id), category) || asset;
        }
        assetId = String(asset.id);
        node.entityCardId = assetId;
        node.entityCardRole = category;
        const card = (asset as any).entityCard;
        node.entityCardVersion = Number(card?.version || 1);
        syncEntityCardToNodes(asset);
        touchProject();
      }
      showToast(
        t('entityCard.saved', {
          name: String(store.project.assets.find((item: any) => String(item.id) === assetId)?.name || node.title || ''),
        }),
      );
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : String(cause));
    }
  },
  acknowledgeEntityCard(id) {
    const stale = staleEntityCardEdges(id);
    if (!stale.length) return;
    acknowledgeEntityCardEdges(
      stale.map((item) => item.edgeId),
      new Map(stale.map((item) => [item.assetId, item.version])),
    );
    touchProject();
  },
  regenerateForEntityCard(id) {
    const stale = staleEntityCardEdges(id);
    if (stale.length) {
      acknowledgeEntityCardEdges(
        stale.map((item) => item.edgeId),
        new Map(stale.map((item) => [item.assetId, item.version])),
      );
    }
    // 直接用主体卡当前版本对应的节点替换旧连线不影响生成：仅重新提交真实节点。
    const node = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    if (!node) return;
    // 旧版主体卡节点若存在则同步到新版本；随后按原有生成流程重跑。
    const assets = new Map<string, Record<string, any>>(
      (store.project.assets || []).map((asset: Record<string, any>) => [String(asset.id), asset]),
    );
    for (const card of stale) {
      const cardAsset = assets.get(card.assetId);
      if (cardAsset) syncEntityCardToNodes(cardAsset);
    }
    runNode(node);
  },
  selectSectionContents(id) {
    const section = store.project.nodes.find(
      (node: WorkflowNodeData) => node.id === id && node.type === 'canvasSection',
    );
    if (section)
      setSelectedNodeIds(
        canvasSectionMembers(section, store.project.nodes as WorkflowNodeData[]).map((node) => node.id),
      );
  },
  delete(id) {
    recordCanvasHistory(t('ui.canvasAdapter.text.ff37dc39'));
    deleteNodeById(id);
  },
  async upload(id) {
    const node = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    if (!node || !/Generation$/.test(node.type)) return;
    const uploadKinds: Record<string, { type: string; label: string }> = {
      imageGeneration: { type: 'image', label: t('ui.canvasMediaActions.text.be8da62e') },
      videoGeneration: { type: 'video', label: t('ui.canvasMediaActions.text.fa4e33b6') },
      audioGeneration: { type: 'audio', label: t('ui.canvasAdapter.label.461189f1') },
      textGeneration: { type: 'text', label: t('ui.canvasAdapter.label.f1926e9b') },
    };
    const expected = uploadKinds[String(node.type)];
    if (!expected) return;
    const picked: WorkflowNodeData = await desktopApi.file.pickResource(expected.type);
    if (!picked) return;
    const pickedType = inferFileResourceType(picked);
    if (pickedType !== expected.type) {
      showToast(t('ui.canvasAdapter.text.5eb30d9b', { value0: expected.label }));
      return;
    }
    const file: any = await copyFileIntoProjectAssets(picked);
    const path = String(file.path || file.filePath || '');
    if (!path) return showToast(t('ui.canvasAdapter.text.401f5cb5'));
    const registered: any = file.reusedMaterialId
      ? {
          material: store.project.materials.find((item: WorkflowNodeData) => item.id === file.reusedMaterialId),
          asset: null,
        }
      : registerImportedMaterial(file, {
          resourceType: expected.type,
          source: 'node-upload',
          sourceType: 'node-upload',
          nodeType: node.type,
          assetTag: t('ui.canvasAdapter.assetTag.7e6ec243'),
        });
    if (!registered.material) return showToast(t('ui.canvasAdapter.text.0dca47b9'));
    let textContent = '';
    if (expected.type === 'text') {
      try {
        const buffer = await desktopApi.file.readArrayBuffer?.(path);
        if (buffer) textContent = new TextDecoder().decode(buffer);
      } catch {
        return showToast(t('ui.canvasAdapter.text.9b06f7a0'));
      }
    }
    recordCanvasHistory(t('ui.canvasAdapter.text.3b3e5ecf'));
    Object.assign(node, {
      materialId: registered.material.id,
      assetId: registered.asset?.id || '',
      resourceType: expected.type,
      sourceType: 'node-upload',
      uploadedFile: {
        name: file.name || file.fileName || t('ui.canvasAdapter.text.484a03ac'),
        path,
        filePath: path,
        type: file.type || file.mimeType || '',
        size: file.size || 0,
        materialId: registered.material.id,
        assetId: registered.asset?.id || '',
        resourceType: expected.type,
        source: 'node-upload',
        ...(textContent ? { content: textContent } : {}),
      },
      ...(expected.type === 'text' ? { textContent } : {}),
      updatedAt: new Date().toISOString(),
    });
    touchProject();
    showToast(t('ui.canvasAdapter.text.05a56c84'));
  },
  async addReference(id, requestedSlot) {
    const target = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    if (!target || !/Generation$/.test(target.type)) return;
    const modes = getGenerationInputModes(String(target.model || ''));
    const currentMode = modes.find((item) => item.value === target.inputMode);
    // An @ mention means the user is identifying an upstream asset. When the
    // selected model exposes a real multi-reference mode, enter that mode
    // instead of silently treating the first mentioned asset as a first frame.
    // Models that only expose firstFrame naturally fall back to their declared
    // mode and remain limited to one image.
    const referenceMode = !requestedSlot
      ? modes.find((item) => item.value === 'reference' && item.maxImages > 0)
      : undefined;
    const mode = referenceMode || currentMode || modes[0];
    if (!mode) return showToast(t('ui.canvasAdapter.text.ad5cf842'));
    const slot = String(requestedSlot || mode.slots[0] || 'reference') as GenerationInputSlot;
    const expectedKind =
      ['firstFrame', 'lastFrame', 'reference'].includes(slot) && mode.maxVideos === 0 && mode.maxAudios === 0
        ? 'image'
        : undefined;
    const picked = await desktopApi.file.pickResource(expectedKind);
    if (!picked) return;
    const pickedType = inferFileResourceType(picked);
    const maxForKind =
      pickedType === 'image'
        ? mode.maxImages
        : pickedType === 'video'
          ? mode.maxVideos
          : pickedType === 'audio'
            ? mode.maxAudios
            : 0;
    if (!maxForKind)
      return showToast(
        t('ui.canvasAdapter.text.b6bc1616', {
          value0: mode.label,
          value1:
            pickedType === 'image'
              ? t('ui.canvasMediaActions.text.be8da62e')
              : pickedType === 'video'
                ? t('ui.canvasMediaActions.text.fa4e33b6')
                : pickedType === 'audio'
                  ? t('ui.canvasAdapter.label.461189f1')
                  : t('ui.canvasAdapter.text.17226b0a'),
        }),
      );
    const incomingCount = (store.project.edges || []).filter(
      (edge: WorkflowEdge) => edge.target === id && edge.data?.skipTaskInput !== true,
    ).length;
    recordCanvasHistory(t('ui.canvasAdapter.text.c65f9eb1'));
    const source: any = await createUploadedNode(picked, {
      x: Number(target.x || 0) - 340,
      y: Number(target.y || 0) + incomingCount * 36,
    });
    if (!source?.id) return;
    const validation = validateAgentInputRole(store.project, source, target, 'auto');
    if (!validation.valid) return showToast(validation.error || t('ui.canvasAdapter.text.aafdc6fb'));
    target.inputMode = mode.value;
    if (referenceMode && currentMode?.value !== mode.value) {
      const incoming = (store.project.edges || []).filter((edge: WorkflowEdge) => edge.target === id);
      store.project.edges = [
        ...(store.project.edges || []).filter((edge: WorkflowEdge) => edge.target !== id),
        ...reconcileGenerationInputEdges(incoming, mode),
      ];
    }
    const occupied = (store.project.edges || [])
      .filter((edge: WorkflowEdge) => edge.target === id)
      .map((edge: WorkflowEdge) => edge.data?.inputSlot)
      .filter(Boolean);
    const resolvedSlot = requestedSlot || defaultInputSlot(mode.value, validation.role, occupied);
    const result = addCanvasEdge(store.project, source.id, id, {
      touch: false,
      edge: { kind: 'typed-input', data: { inputRole: validation.role, inputSlot: resolvedSlot, required: true } },
    });
    if (!result.ok) {
      showToast(result.error || t('ui.canvasAdapter.text.aafdc6fb'));
      return;
    }
    setSelectedNodeIds([id]);
    touchProject();
  },
  listReferenceCandidates(id) {
    return referenceCandidates(id);
  },
  async insertReferenceMention(id, sourceId, draft, start, end) {
    const candidate = referenceCandidates(id).find((item: WorkflowReferenceCandidate) => item.id === sourceId);
    const target = store.project.nodes.find((item: any) => item.id === id);
    const source: any = await referenceSourceNode(id, sourceId);
    if (!candidate || !target || !source) return null;
    const validation = validateAgentInputRole(store.project, source, target, 'auto');
    if (!validation.valid) {
      showToast(validation.error || t('ui.canvasAdapter.text.a9e581d5'));
      return null;
    }
    const referenceId = String(source.id);
    const modes = getGenerationInputModes(String(target.model || ''));
    const currentMode = modes.find((item) => item.value === target.inputMode);
    const referenceMode = modes.find((item) => item.value === 'reference' && item.maxImages > 0);
    const mode = referenceMode || currentMode || modes[0];
    if (!mode) return null;
    const occupied = (store.project.edges || [])
      .filter((edge: WorkflowEdge) => edge.target === id && edge.data?.skipTaskInput !== true)
      .map((edge: WorkflowEdge) => edge.data?.inputSlot)
      .filter(Boolean);
    const existing = (store.project.edges || []).find(
      (edge: WorkflowEdge) => edge.target === id && edge.source === referenceId,
    );
    const existingSlot = String(existing?.data?.inputSlot || '') as GenerationInputSlot;
    const slot =
      existingSlot && isSlotValidForMode(mode.value, existingSlot, validation.role)
        ? existingSlot
        : defaultInputSlot(mode.value, validation.role, occupied);
    const currentRefs = Array.isArray(target.promptReferences) ? target.promptReferences : [];
    const previous = currentRefs.find((ref: any) => ref.nodeId === referenceId);
    const baseAlias =
      String(candidate.name || t('ui.canvasAdapter.text.75e00c77'))
        .replace(/[@\s]+/g, '-')
        .replace(/[()（）\[\]{}]/g, '')
        .slice(0, 48) || t('ui.canvasAdapter.text.75e00c77');
    let alias = String(previous?.alias || baseAlias);
    if (!previous) {
      let suffix = 2;
      while (currentRefs.some((ref: any) => ref.alias === alias)) alias = `${baseAlias}-${suffix++}`;
    }
    const safeStart = Math.max(0, Math.min(start, draft.length));
    const safeEnd = Math.max(safeStart, Math.min(end, draft.length));
    const inserted = `@${alias} `;
    const prompt = `${draft.slice(0, safeStart)}${inserted}${draft.slice(safeEnd)}`;
    if (referenceId === sourceId) recordCanvasHistory(t('ui.canvasAdapter.text.51d6e89f'));
    const entityAsset = entityCardForNode(source);
    const entityCard = entityAsset
      ? { entityCardId: String(entityAsset.id), entityCardVersion: Number(entityAsset.entityCard?.version || 1) }
      : {};
    const result = addCanvasEdge(store.project, referenceId, id, {
      touch: false,
      updateExisting: true,
      edge: {
        kind: 'typed-input',
        data: { inputRole: validation.role, inputSlot: slot, required: true, ...entityCard },
      },
    });
    if (!result.ok) {
      showToast(result.error || t('ui.canvasAdapter.text.34f1740b'));
      return null;
    }
    target.inputMode = mode.value;
    if (referenceMode && currentMode?.value !== mode.value) {
      const incoming = (store.project.edges || []).filter((edge: WorkflowEdge) => edge.target === id);
      store.project.edges = [
        ...(store.project.edges || []).filter((edge: WorkflowEdge) => edge.target !== id),
        ...reconcileGenerationInputEdges(incoming, mode),
      ];
    }
    target.prompt = prompt;
    if (!previous) target.promptReferences = [...currentRefs, { alias, nodeId: referenceId }];
    setSelectedNodeIds([id]);
    touchProject();
    return { prompt, caret: safeStart + inserted.length };
  },
  setInputMode(id, value) {
    const target: WorkflowNodeData = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    const mode = getGenerationInputModes(String(target?.model || '')).find((item) => item.value === value);
    if (!target || !mode) return;
    recordCanvasHistory(t('ui.canvasAdapter.text.860272e2'));
    target.inputMode = mode.value;
    const incoming = (store.project.edges || []).filter((edge: WorkflowEdge) => edge.target === id);
    const reconciled = reconcileGenerationInputEdges(incoming, mode);
    store.project.edges = [
      ...(store.project.edges || []).filter((edge: WorkflowEdge) => edge.target !== id),
      ...reconciled,
    ];
    touchProject();
  },
  removeIncomingEdge(id, edgeId) {
    const edge = (store.project.edges || []).find((item: WorkflowNodeData) => item.id === edgeId && item.target === id);
    if (!edge) return;
    const target = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    const remove = () => {
      recordCanvasHistory(t('ui.canvasAdapter.text.806747d8'));
      store.project.edges = store.project.edges.filter((item: WorkflowNodeData) => item.id !== edgeId);
      store.selectedEdgeId = null;
      touchProject();
    };
    if (target?.type === 'clipStudio') {
      void confirmAction({
        title: t('ui.canvasAdapter.text.03eb83ea', { value0: edge.data?.clipIds?.length || 0 }),
        danger: true,
      }).then((confirmed) => {
        if (confirmed) remove();
      });
      return;
    }
    remove();
  },
  run(id) {
    const node = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    if (node) runNode(node);
  },
  useResource(id) {
    const target = (store.project.nodes || []).find(
      (node: WorkflowNodeData) =>
        node.id !== id && (store.selectedNodeIds || []).includes(node.id) && /Generation$/.test(node.type),
    );
    if (!target) return showToast(t('ui.canvasAdapter.text.bce01e8d'));
    recordCanvasHistory(t('ui.canvasAdapter.text.4d5a67ae'));
    const result = connectResourceToNode(store.project, id, target.id);
    showToast(result.ok ? t('ui.canvasAdapter.text.19863255') : result.error || t('ui.canvasAdapter.text.2c056f18'));
  },
  saveToAssets,
  cropImage,
  createAnnotationNode,
  createWatermarkNode,
  splitImageGrid,
  captureVideoFrame,
  extractAudio,
  applyImageRecipe,
  applyMaskEdit,
  applyEmotionEdit,
  createReversePromptNode: createImageReversePromptNode,
  async replaceResource(id) {
    const picked = await desktopApi.file.pickResource();
    if (!picked) return;
    const file: any = await copyFileIntoProjectAssets(picked);
    const resourceType = inferFileResourceType(file);
    const registered = file.reusedMaterialId
      ? {
          material: store.project.materials.find((item: WorkflowNodeData) => item.id === file.reusedMaterialId),
        }
      : registerImportedMaterial(file, {
          resourceType,
          source: 'resource-replace',
          sourceType: 'resource-replace',
        });
    if (!registered.material) return showToast(t('ui.canvasAdapter.text.63551caf'));
    recordCanvasHistory(t('ui.canvasAdapter.text.43ccbabf'));
    const result = replaceResourceNode(store.project, id, {
      title: registered.material.name,
      content: registered.material.path || registered.material.name,
      fileName: registered.material.name,
      filePath: registered.material.path,
      materialId: registered.material.id,
      resourceType,
      source: 'resource-replace',
    });
    showToast(result.ok ? t('ui.canvasAdapter.text.4086b257') : result.error || t('ui.canvasAdapter.text.8f1950e0'));
  },
  archiveResource(id) {
    recordCanvasHistory(t('ui.canvasAdapter.text.54265bf6'));
    const result = archiveResourceNode(store.project, id);
    showToast(result.ok ? t('ui.canvasAdapter.text.de659a32') : result.error || t('ui.canvasAdapter.text.29a3cfdc'));
  },
  selectOutput(nodeId, outputId) {
    recordCanvasHistory(t('ui.canvasAdapter.text.34f1b40b'));
    const result = selectGeneratedOutput(store.project, nodeId, outputId);
    if (!result.ok) showToast(result.error || t('ui.canvasAdapter.text.b92418f8'));
  },
  async getDirectorIncomingImages(id) {
    const incomingEdges = (store.project.edges || []).filter(
      (edge: WorkflowEdge) => edge.target === id && edge.data?.skipTaskInput !== true,
    );
    const results: Array<{ edgeId: string; nodeId: string; name: string; url: string }> = [];
    for (const edge of incomingEdges) {
      const sourceId = edge.source;
      const node: WorkflowNodeData = (store.project.nodes || []).find(
        (item: WorkflowNodeData) => item.id === sourceId && !item.archived,
      );
      if (!node) continue;
      const candidate: any = selectedNodeMedia(node, store.project);
      const mediaType = inferFileResourceType(candidate);
      if (mediaType !== 'image' && !(mediaType === 'file' && node.type === 'imageGeneration')) continue;
      const value = String(
        candidate.url ||
          candidate.remoteUrl ||
          candidate.resourceUrl ||
          candidate.previewUrl ||
          candidate.filePath ||
          candidate.path ||
          '',
      );
      if (!value) continue;
      let url = value;
      if (!/^(?:data:|blob:|https?:)/i.test(value)) {
        try {
          const buffer = await desktopApi.file.readArrayBuffer?.(value);
          if (!buffer?.byteLength) continue;
          const bytes = new Uint8Array(buffer);
          let binary = '';
          const chunkSize = 0x8000;
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
          }
          const mimeType = String(candidate.mimeType || candidate.type || 'image/png');
          url = `data:${mimeType};base64,${btoa(binary)}`;
        } catch {
          continue;
        }
      }
      results.push({
        edgeId: String(edge.id || ''),
        nodeId: node.id,
        name: String(
          candidate.title || candidate.name || candidate.fileName || node.title || t('ui.canvasAdapter.text.c8798a29'),
        ),
        url,
      });
    }
    return results;
  },
  removeDirectorIncomingEdge(id, edgeId) {
    const edge = (store.project.edges || []).find((item: WorkflowNodeData) => item.id === edgeId && item.target === id);
    if (!edge) return;
    recordCanvasHistory(t('ui.canvasAdapter.text.ea56bf47'));
    store.project.edges = store.project.edges.filter((item: WorkflowNodeData) => item.id !== edgeId);
    store.selectedEdgeId = null;
    touchProject();
  },
  createDirectorVideo(imageId, title, prompt) {
    const image: WorkflowNodeData = store.project.nodes.find(
      (node: WorkflowNodeData) => node.id === imageId && !node.archived,
    );
    if (!image) throw new Error('截图节点已不存在');
    const output: WorkflowNodeData = addNode('videoGeneration', { select: false });
    output.title = title.replace(/\.[^.]+$/, '');
    output.prompt = prompt;
    output.x = (Number(image.x) || 0) + 430;
    output.y = Number(image.y) || 0;
    addCanvasEdge(store.project, imageId, output.id, { touch: false });
    touchProject();
  },
  async flushDirectorScene(id) {
    if (!store.project.nodes.some((node: WorkflowNodeData) => node.id === id && !node.archived))
      throw new Error('世界引擎节点已不存在');
    if (!(await flushProjectCheckpoint())) throw new Error('世界引擎场景保存失败，请重试');
  },
  exportDirectorPrompt(id, title, prompt) {
    const director: WorkflowNodeData = store.project.nodes.find(
      (node: WorkflowNodeData) => node.id === id && !node.archived,
    );
    if (!director) throw new Error('世界引擎节点已不存在');
    recordCanvasHistory(t('ui.canvasAdapter.text.3dfb5419'));
    const output: WorkflowNodeData = addNode('textGeneration', { select: false });
    output.title = title;
    output.content = prompt;
    output.textContent = prompt;
    output.status = 'completed';
    output.x = (Number(director.x) || 0) + 600;
    output.y = Number(director.y) || 0;
    output.generatedFrom = { nodeId: id, type: '3d-director' };
    addCanvasEdge(store.project, id, output.id, { touch: false });
    touchProject();
  },
  async exportDirectorAsset(id, dataUrl, name, kind, directorContext) {
    if (directorContext?.exportHostProjectId && directorContext.exportHostProjectId !== store.project.id)
      throw Error('导出产物属于其他工程，未创建节点');
    const exportProject = store.project;
    const exportProjectDir = store.projectDir;
    const artifactId = typeof directorContext?.exportArtifactId === 'string' ? directorContext.exportArtifactId : '';
    const existing =
      artifactId &&
      store.project.nodes.find(
        (node: any) => !node.archived && node.directorContext?.exportArtifactId === artifactId && node.materialId,
      );
    if (existing) return { nodeId: existing.id, materialId: existing.materialId, filePath: existing.filePath };
    const director: WorkflowNodeData = (store.project.nodes || []).find(
      (item: WorkflowNodeData) =>
        item.id === id &&
        !item.archived &&
        ['threeDDirector', 'creative', 'imageGeneration', 'videoGeneration', 'audioGeneration'].includes(item.type),
    );
    if ((!director && id) || !dataUrl.startsWith('data:')) {
      showToast(t('ui.canvasAdapter.text.3bcc4e1a'));
      return null;
    }
    recordCanvasHistory(t('ui.canvasAdapter.text.3dfb5419'));
    const fallbackName = kind === 'video' ? '3d-director.webm' : '3d-director.png';
    const preferredName = name.trim() || fallbackName;
    const file: any = await desktopApi.file.saveDataUrlToProject(dataUrl, preferredName);
    if (director && !store.project.nodes.some((item: WorkflowNodeData) => item === director && !item.archived))
      return null;
    const sourceType = director
      ? director.type !== 'threeDDirector'
        ? 'creative'
        : '3d-director'
      : directorContext
        ? '3d-director'
        : 'creative';
    const outputType = kind === 'audio' ? 'audioGeneration' : kind === 'video' ? 'videoGeneration' : 'imageGeneration';
    if (store.project !== exportProject || store.projectDir !== exportProjectDir)
      throw Error('工程已切换，未在新工程创建导出节点；请回到原工程重试入库');
    const path = String(file?.filePath || file?.path || '');
    if (!path) {
      showToast(t('ui.canvasAdapter.text.b95b836a'));
      return null;
    }
    const mimeType = dataUrl.slice(5, dataUrl.indexOf(';')) || (kind === 'video' ? 'video/webm' : 'image/png');
    const registered: any = registerImportedMaterial(
      {
        ...file,
        name: file?.name || preferredName,
        type: mimeType,
        mimeType,
      },
      {
        resourceType: kind,
        source: sourceType,
        sourceType,
        nodeType: outputType,
      },
    );
    if (!registered.material) return null;
    if (directorContext) registered.material.directorContext = directorContext;
    if (director) registered.material.nodeId = id;
    // Keep the source director selected while its iframe finishes the export job.
    // Selecting the new output closes the director detail and destroys that job.
    const output: WorkflowNodeData = addNode(outputType, { select: !director });
    output.title = preferredName;
    output.prompt = '';
    if (directorContext) output.directorContext = directorContext;
    output.x = director
      ? Math.round((Number(director.x) || 0) + 430)
      : Math.round((120 - (store.project.canvasViewport?.x || 0)) / (store.project.canvasViewport?.zoom || 1));
    output.y = director
      ? Math.round(Number(director.y) || 0)
      : Math.round((100 - (store.project.canvasViewport?.y || 0)) / (store.project.canvasViewport?.zoom || 1));
    output.materialId = registered.material.id;
    output.resourceType = kind;
    output.sourceType = sourceType;
    output.filePath = path;
    output.uploadedFile = {
      name: preferredName,
      path,
      type: mimeType,
      size: file?.size || 0,
      materialId: registered.material.id,
      resourceType: kind,
      source: sourceType,
    };
    if (director) output.generatedFrom = { nodeId: id, type: sourceType };
    registered.material.nodeId = output.id;
    registered.material.nodeType = output.type;
    if (director) {
      if (director.type === 'creative' || director.type === 'threeDDirector')
        director.selectedOutputNodeId = `material:${registered.material.id}`;
      director.updatedAt = new Date().toISOString();
      addCanvasEdge(store.project, id, output.id, { touch: false });
    }
    if (!director) setSelectedNodeIds([output.id]);
    touchProject();
    showToast(
      kind === 'audio'
        ? '音频已添加到画布'
        : kind === 'video'
          ? t('ui.canvasAdapter.text.07952638')
          : t('ui.canvasAdapter.text.2b29d01f'),
    );
    return { nodeId: output.id, materialId: registered.material.id, filePath: path };
  },
  notify(message) {
    if (message) showToast(message);
  },
  async applyColoredPencil(id) {
    const node = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    if (!node) return;
    recordCanvasHistory(t('ui.canvasAdapter.text.63764c75'));
    const result = await createColoredPencilImageNode(store.project, node);
    touchProject();
    if (!result.ok) showToast(result.error || t('ui.canvasAdapter.text.0fc25d77'));
    else if (result.node) {
      setSelectedNodeIds([result.node.id]);
      showSuccessToast(
        t('ui.canvasAdapter.text.67880af4', { value0: result.node.title || t('ui.canvasAdapter.text.caaf5b56') }),
      );
    }
  },
  async applyColorGrade(id, options, presetId) {
    const node = store.project.nodes.find((item: WorkflowNodeData) => item.id === id);
    if (!node) return false;
    if (!imageSourcePath(store.project, node)) {
      showToast(t('media.noLocalSource'));
      return false;
    }
    recordCanvasHistory(t('imageColorGrade.history'));
    const result = await createColorGradedImageNode(store.project, node, {
      ...options,
      ...(presetId ? { presetId } : {}),
    });
    touchProject();
    if (!result.ok) {
      showToast(result.error || t('imageColorGrade.failed'));
      return false;
    }
    if (result.node) {
      setSelectedNodeIds([result.node.id]);
      showSuccessToast(t('imageColorGrade.applied'));
    }
    return true;
  },
};

async function editCanvasMarkdown(id: string) {
  const project = store.project;
  const node = project.nodes.find(
    (item: WorkflowNodeData) => item.id === id && item.type === 'textGeneration' && !item.archived,
  );
  if (!node) return;
  const catalog = createNodeMediaCatalog(project);
  const selected = catalog.selected(node);
  const isOutput = catalog.outputs(node).includes(selected);
  const path = mediaSourcePath(selected);
  let content = String((isOutput ? selected.content : undefined) ?? textNodeContent(node));
  if (!content && typeof node.textContent !== 'string' && !isOutput) content = String(selected.content || '');
  if (!content && typeof node.textContent !== 'string' && path) {
    try {
      const bytes = await desktopApi.file.readArrayBuffer(path);
      if (!bytes) throw new Error(t('canvas.assetView.previewError'));
      content = new TextDecoder().decode(bytes);
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
      return;
    }
  }
  if (store.project !== project || !project.nodes.includes(node)) return;
  openMediaViewer({
    src: content,
    kind: 'text',
    title: node.title || t('canvas.assetView.untitledMarkdown'),
    filePath: path,
    onSave: (text) => {
      if (store.project !== project || !project.nodes.includes(node)) return;
      const outputs = isOutput ? createNodeMediaCatalog(project).outputs(node) : [];
      nodeActions.update(id, {
        textContent: text,
        textFormat: 'markdown',
        updatedAt: new Date().toISOString(),
        ...(outputs.some((output) => output.id === selected.id) && {
          generatedOutputs: outputs.map((output) =>
            output.id === selected.id ? { ...output, content: text } : output,
          ),
        }),
      });
    },
    getTextVersions: () => node.textVersions || [],
    onRenameVersion: (versionId, name) => renameTextNodeVersion(id, versionId, name),
    onCopyVersion: (versionId) => copyTextNodeVersion(id, versionId),
  });
}

function canvasInsertPosition(origin: { x: number; y: number }, index: number) {
  return { x: origin.x + (index % 3) * 320, y: origin.y + Math.floor(index / 3) * 360 };
}

export const canvasCommands = {
  undo: undoCanvas,
  redo: redoCanvas,
  editCanvasMarkdown,
  createCanvasMarkdown(position: { x: number; y: number }) {
    recordCanvasHistory(t('canvas.assetView.createMarkdown'));
    const node = addNode('textGeneration');
    Object.assign(node, {
      title: t('canvas.assetView.untitledMarkdown'),
      textFormat: 'markdown',
      textContent: '',
      x: Math.round(position.x),
      y: Math.round(position.y),
    });
    node.canvasSectionId = canvasSectionDropTarget(node, store.project.nodes)?.id ?? null;
    touchProject();
    void editCanvasMarkdown(node.id);
  },
  async uploadCanvasAssets(position: { x: number; y: number }, entries: { file: File; index: number }[]) {
    const project = store.project;
    if (!entries.length) return [];
    const failures: Array<{ file: File; error: string }> = [];
    recordCanvasHistory(t('ui.canvasAdapter.text.d3ac5ec3'));
    // One layout for the whole batch: files are grouped by media type and packed
    // into compact rows so a big drop reads as tidy shelves instead of a diagonal.
    const kinds = entries.map(({ file }) => inferMediaType({ name: file.name, type: file.type }));
    const sizes: BatchUploadItem[] = entries.map((_, index) => {
      const kind = kinds[index];
      const nodeType =
        kind === 'video'
          ? 'videoGeneration'
          : kind === 'audio'
            ? 'audioGeneration'
            : kind === 'text'
              ? 'textGeneration'
              : 'imageGeneration';
      const dimensions = defaultCanvasNodeDimensions(nodeType);
      return {
        kind: kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'text' ? kind : 'image',
        ...dimensions,
      };
    });
    const placements = planBatchUploadLayout(sizes, position);
    const createdIds: string[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      const { file, index } = entries[i]!;
      if (store.project !== project) throw new Error(t('assets.browser.projectChanged'));
      try {
        const source =
          desktopApi.platform === 'browser'
            ? await saveBrowserFile(file, file.name)
            : { path: desktopApi.file.pathForFile(file), name: file.name, size: file.size, mimeType: file.type };
        if (store.project !== project) throw new Error(t('assets.browser.projectChanged'));
        if (!source.path) throw new Error(t('canvas.insert.fileUnavailable'));
        const node = await createUploadedNode(
          source,
          placements[i] ?? canvasInsertPosition(position, index),
          desktopApi.platform !== 'browser',
        );
        if (!node) throw new Error(t('canvas.insert.fileUnavailable'));
        createdIds.push(String((node as { id?: string }).id || ''));
      } catch (error) {
        failures.push({ file, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (createdIds.filter(Boolean).length > 1) setSelectedNodeIds(createdIds.filter(Boolean));
    touchProject();
    return failures;
  },
  fitView() {
    fitViewHandler?.();
  },
  autoLayout(options: { mode?: 'workflow' | 'horizontal' | 'vertical' | 'grid'; includeConnected?: boolean } = {}) {
    const ids = store.selectedNodeIds?.length
      ? [...store.selectedNodeIds]
      : store.selectedNodeId
        ? [store.selectedNodeId]
        : [];
    const before = {
      nodes: JSON.parse(JSON.stringify(store.project.nodes || [])),
      edges: JSON.parse(JSON.stringify(store.project.edges || [])),
      materials: JSON.parse(JSON.stringify(store.project.materials || [])),
      selectedNodeId: store.selectedNodeId,
      selectedNodeIds: [...(store.selectedNodeIds || [])],
    };
    const result = layoutAgentNodes(store.project, ids, {
      scope: ids.length ? 'selection' : 'all',
      mode: options.mode || 'workflow',
      includeConnected: ids.length ? options.includeConnected === true : false,
    });
    if (result.movedCount) {
      recordCanvasHistoryState(t('ui.canvasAdapter.text.7ea05931'), before);
      if (options.includeConnected && ids.length) setSelectedNodeIds(result.nodeIds);
      touchProject();
      showSuccessToast(t('ui.canvasAdapter.text.735cbf79', { value0: result.movedCount }));
      return true;
    } else showToast(t('ui.canvasAdapter.text.8354ee30'));
    return false;
  },
  async applyMaterial(
    item: any,
    scope?: 'library' | 'local' | 'files',
    placement?: { position: { x: number; y: number }; index: number },
  ) {
    const project = store.project;
    if (scope === 'files' && !placement) {
      const target = findMaterialCanvasTarget(store.project, item);
      if (target) {
        if (target.outputId) nodeActions.update(target.nodeId, { selectedOutputNodeId: target.outputId });
        focusCanvasNodes([target.nodeId]);
        return;
      }
    }
    let material = item;
    if (item.storageScope === 'library' && item.localLibraryAssetId) {
      const referenced = await useLocalAssetInProject(item, { copy: true });
      material = { ...referenced.material, assetId: referenced.asset.id };
    }
    if (placement && inferFileResourceType(material) === 'text') {
      const path = mediaSourcePath(material);
      if (path) {
        const bytes = await desktopApi.file.readArrayBuffer(path);
        if (!bytes) throw new Error(t('canvas.insert.fileUnavailable'));
        material = { ...material, content: new TextDecoder().decode(bytes) };
      }
    }
    if (store.project !== project) throw new Error(t('assets.browser.projectChanged'));
    const node = applyMaterialToCanvas(
      material,
      placement && canvasInsertPosition(placement.position, placement.index),
    );
    if (!node) throw new Error(t('assets.browser.insertFailed'));
    if (scope === 'files' && !placement) focusCanvasNodes([node.id]);
    return node;
  },
  openBlankVideoEditor() {
    openWorkspaceVideoEditor();
    return null;
  },
  async exportSelectedAssets() {
    const ids = new Set(
      store.selectedNodeIds?.length ? store.selectedNodeIds : store.selectedNodeId ? [store.selectedNodeId] : [],
    );
    if (!ids.size) return showToast(t('ui.canvasAdapter.text.d0d4eb0b'));
    const paths = new Set<string>();
    for (const node of store.project.nodes || []) {
      if (ids.has(node.id) || ids.has(node.generatedFrom?.nodeId)) {
        [node.filePath, node.localPath, node.uploadedFile?.path, node.uploadedFile?.filePath]
          .filter(Boolean)
          .forEach((value) => paths.add(value));
      }
    }
    for (const material of store.project.materials || []) {
      const referenced = (store.project.nodes || []).some(
        (node: any) =>
          ids.has(node.id) && (node.materialId === material.id || node.uploadedFile?.materialId === material.id),
      );
      if (ids.has(material.nodeId) || referenced) {
        [material.path, material.filePath].filter(Boolean).forEach((value) => paths.add(value));
      }
    }
    if (!paths.size) return showToast(t('ui.canvasAdapter.text.d4efbaae'));
    try {
      const sources = [...paths];
      const result =
        sources.length === 1
          ? await desktopApi.file.exportFile(sources[0])
          : await desktopApi.file.exportFilesPackage(sources, `${store.project.name || 'project'}-selected-assets`);
      if (result?.ok) {
        showToast(
          sources.length === 1
            ? t('ui.canvasAdapter.text.ef2b810b', {
                value0: result.filePath || result.path || t('ui.canvasAdapter.text.67eaece5'),
              })
            : result.direct
              ? t('ui.canvasAdapter.text.bba5d362', { value0: result.count, value1: result.filePath })
              : t('ui.canvasAdapter.text.8023e806', { value0: result.count }),
        );
      }
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t('ui.canvasAdapter.text.219d9bc3'));
    }
  },
  async mergeSelectedVideos() {
    const ids = new Set(
      store.selectedNodeIds?.length ? store.selectedNodeIds : store.selectedNodeId ? [store.selectedNodeId] : [],
    );
    const nodes = (store.project.nodes || [])
      .filter((node: WorkflowNodeData) => ids.has(node.id) && !node.archived)
      .sort(
        (a: WorkflowNodeData, b: WorkflowNodeData) =>
          Number(a.x || 0) - Number(b.x || 0) || Number(a.y || 0) - Number(b.y || 0),
      );
    const sources = canvasVideoSources(nodes.map((node: WorkflowNodeData) => node.id));
    try {
      await mergeCanvasVideos(sources);
      showToast(t('ui.canvasAdapter.text.9174d1eb', { value0: sources.length }));
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t('ui.canvasAdapter.text.3b5e1c5d'));
    }
  },
};
