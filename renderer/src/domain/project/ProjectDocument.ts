/**
 * 一个工程在磁盘上的文档结构：createProject 生成它，normalizeProject 修正它，
 * 整个渲染层都从 `store.project` 读取它。
 *
 * 持久化记录允许历史扩展字段，所以各接口保留索引签名；字段按真实读写的
 * 字段建模，避免用 `any` 让整份文档退出类型检查。
 */

import type { ProcessingContract } from '../provider/plugins/PluginCapabilities';
import type { ModelRuntimeContract } from '../catalog/ModelCatalog';

export interface UploadedFileRecord {
  name?: string;
  path?: string;
  filePath?: string;
  url?: string;
  type?: string;
  size?: number;
  materialId?: string;
  resourceType?: string;
  duration?: number;
  [key: string]: unknown;
}

/** 视频剪辑导出回执，按源节点或工程级剪辑槽位保存。 */
export interface ClipExportDeliveryRecord {
  id: string;
  filePath?: string;
  checksum?: string;
  nodeId?: string;
  materialId?: string;
  error?: string;
  abandonedAt?: string;
  [key: string]: unknown;
}

/** 画布节点来源与派生关系；导出、反推与剪贴板粘贴都沿这条链回溯。 */
export interface NodeGeneratedFrom {
  nodeId?: string;
  deliveryId?: string;
  sourceNodeIds?: string[];
  [key: string]: unknown;
}

/** 画布节点：同时满足画布渲染、区块布局与 Agent 工具对节点字段的读取。 */
export interface ProjectNode {
  id: string;
  type: string;
  title?: string;
  name?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  canvasWidth?: number;
  canvasHeight?: number;
  canvasSectionId?: string | null;
  canvasSectionAutoLayout?: boolean;
  /** 分区折叠后只在画布显示封面卡，成员节点保留原坐标。 */
  canvasSectionCollapsed?: boolean;
  /** 主体卡绑定：节点是该卡主图在画布上的引用。 */
  entityCardId?: string;
  entityCardVersion?: number;
  entityCardRole?: string;
  /** 分组模板里的待替换输入槽；填好媒体后才允许运行分组。 */
  templateSlot?: {
    slotKind: 'media' | 'entity';
    title?: string;
    entityCategory?: string;
    inputRole?: string;
  };
  archived?: boolean;
  selected?: boolean;
  status?: string;
  model?: string;
  prompt?: string;
  inputMode?: string;
  artifactType?: string;
  materialId?: string;
  fileName?: string;
  filePath?: string;
  url?: string;
  previewUrl?: string;
  remoteUrl?: string;
  resourceUrl?: string;
  objectKey?: string;
  content?: string;
  resourceType?: string;
  mimeType?: string;
  size?: number;
  duration?: number;
  error?: string;
  progress?: number;
  retryCount?: number;
  maxRetries?: number;
  timeoutMs?: number;
  selectedOutputNodeId?: string;
  updatedAt?: string;
  createdAt?: string;
  config?: Record<string, unknown>;
  outputSpec?: Record<string, unknown>;
  uploadedFile?: UploadedFileRecord;
  generatedFrom?: NodeGeneratedFrom;
  clipExportDeliveries?: ClipExportDeliveryRecord[];
  directorContext?: Record<string, unknown>;
  directorData?: Record<string, unknown>;
  clipNodeVersion?: number;
  videoEditProject?: unknown;
  videoEdit?: { dirty?: boolean };
  batchTable?: unknown;
  stemTaskId?: string;
  layerTaskId?: string;
  textContent?: string;
  textOutputs?: unknown;
  generatedOutputs?: unknown[];
  creative?: {
    id?: string;
    nodeType?: string;
    version?: string;
    schema?: number;
    revision: number;
    state: unknown;
  };
  creativeOutput?: { taskId: string; index: number; error?: string };
  creativeTask?: {
    failureLabel?: string;
    taskId: string;
    label: string;
    status: 'running' | 'failed';
    error?: string;
  };
  [key: string]: unknown;
}

/** 画布连线：保留历史文档中的扩展字段与边数据。 */
export interface ProjectEdge {
  id: string;
  source: string;
  target: string;
  kind?: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  data?: {
    inputRole?: string;
    inputSlot?: string;
    required?: boolean;
    derivation?: string;
    creationSource?: string;
    sourceMediaPath?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** 任务提交时冻结的请求摘要：模型、提示词、插件处理契约等。 */
export interface TaskRequestPayload {
  model?: string;
  prompt?: string;
  processingContract?: ProcessingContract;
  splitRows?: number;
  splitCols?: number;
  textSubtask?: Record<string, unknown>;
  modelContract?: ModelRuntimeContract;
  [key: string]: unknown;
}

/** 画布任务记录：生成、插件处理与历史任务的公共字段。 */
export interface ProjectTaskRecord {
  id: string;
  status: string;
  type?: string;
  title?: string;
  nodeId?: string;
  model?: string;
  sourceNodeIds?: string[];
  createdAt?: string | number;
  startedAt?: string;
  completedAt?: string;
  progress?: number;
  error?: string;
  remoteTaskId?: string;
  submissionId?: string;
  retryCount?: number;
  maxRetries?: number;
  layerSectionId?: string;
  processingNodeSnapshot?: Record<string, unknown>;
  requestFingerprint?: string;
  attempt?: number;
  submissionUncertain?: boolean;
  failurePhase?: 'submit' | 'poll';
  errorCategory?: string;
  archiveRecoveryCount?: number;
  timeoutMs?: number;
  lastPollError?: string;
  manualRecoveryAt?: string;
  result?: Record<string, unknown>;
  requestPayload?: TaskRequestPayload;
  [key: string]: unknown;
}

/** 工程内素材文件记录；与画布、素材库和导出流程共享的字段。 */
export interface ProjectMaterialRecord {
  id?: string;
  nodeId?: string;
  name?: string;
  path?: string;
  filePath?: string;
  url?: string;
  resourceUrl?: string;
  previewUrl?: string;
  remoteUrl?: string;
  objectKey?: string;
  materialId?: string;
  resourceType?: string;
  mimeType?: string;
  size?: number;
  duration?: number;
  source?: string;
  sourceType?: string;
  checksum?: string;
  storageScope?: string;
  projectAssetOwnerId?: string;
  localLibraryMaterialId?: string;
  localLibraryAssetId?: string;
  importedAt?: string | number;
  [key: string]: unknown;
}

/** 工程与对话的关联记录；与 harnessSessionStore 的 HarnessSession 结构一致。 */
export interface HarnessSessionRecord {
  id?: string;
  title?: string;
  agentId?: string;
  editorNodeId?: string;
  textNodeId?: string;
  directorNodeId?: string;
  harnessSessionId?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface CanvasViewportState {
  x: number;
  y: number;
  zoom: number;
}

/** 工程设置：模型默认值、自动保存以及视频工程默认参数。 */
export interface ProjectSettings {
  autoSave: boolean;
  defaultTextModel: string;
  defaultImageModel: string;
  defaultVideoModel: string;
  width?: number;
  height?: number;
  fps?: number;
  [key: string]: unknown;
}

/** library / series 共享素材目录的边界配置。 */
export interface ProjectLibraryBoundary {
  enabled?: boolean;
  name?: string;
  rootDir?: string;
  assetRootDir?: string;
  libraryFile?: string;
  [key: string]: unknown;
}

/** 工程内素材库条目（project.assets），与素材文件记录 materials 分开保存。 */
export interface ProjectAssetRecord {
  id?: string;
  name?: string;
  materialId?: string;
  category?: string;
  tags?: string[];
  resourceType?: string;
  sourceType?: string;
  nodeType?: string;
  note?: string;
  code?: string;
  phone?: string;
  createdAt?: string;
  updatedAt?: string;
  localLibraryAssetId?: string;
  /** 主体卡（角色 / 场景 / 道具）的设定、参考图与版本。 */
  entityCard?: import('../asset/EntityCard').EntityCard;
  [key: string]: unknown;
}

/** 项目级创作设定集。 */
export interface ProjectCreativeBible {
  style: string;
  color: string;
  notes: string;
  updatedAt: string;
}

/** 画布历史中一次结构性快照（撤销/重做以本条目还原节点、连线与素材）。 */
export interface CanvasSnapshotHistoryEntry {
  kind?: undefined;
  label?: string;
  createdAt?: string;
  nodes?: ProjectNode[];
  edges?: ProjectEdge[];
  materials?: ProjectMaterialRecord[];
  selectedNodeId?: string | null;
  selectedNodeIds?: string[];
  [key: string]: unknown;
}

/** 高频移动只记录受影响节点的坐标，避免整份快照。 */
export interface CanvasPositionHistoryEntry {
  kind: 'node-positions';
  label?: string;
  createdAt?: string;
  positions: Array<{ id: string; x: number; y: number }>;
  [key: string]: unknown;
}

export interface CanvasEntityChangeRecord {
  id: string;
  value: unknown;
}

/** 画布事务条目：只保存被改动实体在前后之间的值，由 canvasTransaction 应用。 */
export interface CanvasTransactionHistoryEntry {
  kind: 'canvas-transaction';
  label?: string;
  createdAt?: string;
  nodes: CanvasEntityChangeRecord[];
  edges: CanvasEntityChangeRecord[];
  selectedNodeId?: string | null;
  selectedNodeIds?: string[];
  [key: string]: unknown;
}

export type CanvasHistoryEntry =
  | CanvasSnapshotHistoryEntry
  | CanvasPositionHistoryEntry
  | CanvasTransactionHistoryEntry;

/** 侧栏「视频剪辑」工作台的工程级槽位。 */
export interface ProjectVideoEditorSession {
  title?: string;
  project?: unknown;
  dirty?: boolean;
  [key: string]: unknown;
}

export interface ProjectDocument {
  id: string;
  schema: string;
  schemaVersion: number;
  name: string;
  assets: ProjectAssetRecord[];
  materials: ProjectMaterialRecord[];
  nodes: ProjectNode[];
  edges: ProjectEdge[];
  tasks: ProjectTaskRecord[];
  harnessSessions: HarnessSessionRecord[];
  trashedHarnessSessions: HarnessSessionRecord[];
  activeHarnessSessionId: string;
  canvasViewport: CanvasViewportState;
  canvasNodeSizeScale: number;
  canvasNodeSizingVersion: number;
  agentBatches: Array<Record<string, unknown>>;
  agentEvaluations: Array<Record<string, unknown>>;
  productionPlans: Array<Record<string, unknown>>;
  canvasHistory: CanvasHistoryEntry[];
  canvasRedoStack: CanvasHistoryEntry[];
  settings: ProjectSettings;
  createdAt: string;
  updatedAt: string;
  library?: ProjectLibraryBoundary;
  series?: ProjectLibraryBoundary;
  videoEditorSession?: ProjectVideoEditorSession;
  sharedLibraryDeletedAssetIds?: string[];
  pendingDirectorSessionDeletes?: Array<{ nodeId: string; conversationId: string }>;
  pendingAssetCleanup?: Array<Record<string, unknown>>;
  clipExportDeliveries?: ClipExportDeliveryRecord[];
  creativeBible?: ProjectCreativeBible;
  storageRevision?: number;
  [key: string]: unknown;
}
