import { arrangeCanvasSection, canvasSectionBounds, canvasSectionMembers } from './CanvasSections.ts';
import { canvasNodeDimensions } from './CanvasNodeDimensions.ts';
import type { ProjectEdge, ProjectNode } from '../project/ProjectDocument.ts';

/** 结构化克隆只接受普通对象：reactive Proxy 和带原型对象走 JSON 往返。 */
function clonePlain<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

export const GROUP_TEMPLATE_FORMAT = 'shotloom-group-template';
export const GROUP_TEMPLATE_VERSION = 1;
export const GROUP_TEMPLATE_EXTENSION = '.shotloom-group.json';

const GENERATION_TYPES = new Set(['imageGeneration', 'videoGeneration', 'audioGeneration', 'textGeneration']);
const RESOURCE_TYPE_BY_KIND: Record<string, string> = {
  image: 'imageGeneration',
  video: 'videoGeneration',
  audio: 'audioGeneration',
  text: 'textGeneration',
};

export interface CanvasGroupTemplateSlot {
  nodeId: string;
  title: string;
  nodeType: string;
  slotKind: 'media' | 'entity';
  entityCategory?: string;
}

export interface CanvasGroupTemplate {
  id: string;
  title: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  autoLayout: boolean;
  nodes: ProjectNode[];
  edges: ProjectEdge[];
  slots: CanvasGroupTemplateSlot[];
  nodeCount: number;
  connectionCount: number;
}

export interface CanvasGroupTemplateEnvelope {
  format: typeof GROUP_TEMPLATE_FORMAT;
  version: typeof GROUP_TEMPLATE_VERSION;
  exportedAt: string;
  template: CanvasGroupTemplate;
}

interface TemplateSourceNode extends ProjectNode {
  canvasSizeManuallySet?: boolean;
  textContent?: string;
  generatedOutputs?: unknown[];
  uploadedFile?: Record<string, unknown>;
  sourceType?: string;
  entityCardId?: string;
  entityCardVersion?: number;
  prompt?: string;
  model?: string;
  config?: Record<string, unknown>;
  outputSpec?: Record<string, unknown>;
  artifactType?: string;
  [key: string]: unknown;
}

const uploadSourceTypes = new Set(['canvas-upload', 'material-import', 'node-upload', 'resource-replace']);

/**
 * 模板里的“输入槽”：实体卡引用节点、资源节点、以及尚未填写提示词的纯上传素材节点。
 * 它们代表可替换的外部输入，保存模板时清空真实媒体。
 */
function isSlotNode(node: TemplateSourceNode): boolean {
  if (node.type === 'resource') return true;
  if (!GENERATION_TYPES.has(node.type)) return false;
  const prompt = String(node.prompt || '').trim();
  if (node.entityCardId && !prompt) return true;
  if (!prompt && (node.uploadedFile || uploadSourceTypes.has(String(node.sourceType || '')))) return true;
  return false;
}

function slotNodeType(node: TemplateSourceNode): string {
  if (GENERATION_TYPES.has(node.type)) return node.type;
  const kind = String(node.resourceType || node.mimeType || '').toLowerCase();
  for (const [key, type] of Object.entries(RESOURCE_TYPE_BY_KIND)) if (kind.includes(key)) return type;
  if (kind.includes('image')) return 'imageGeneration';
  return 'imageGeneration';
}

function slotKindOf(node: TemplateSourceNode): 'media' | 'entity' {
  return node.entityCardId ? 'entity' : 'media';
}

function sanitizeSlotNode(node: TemplateSourceNode, id: string, title: string): ProjectNode {
  const slotKind = slotKindOf(node);
  const dimensions = canvasNodeDimensions(node);
  return {
    id,
    type: slotNodeType(node),
    title,
    x: Number(node.x) || 0,
    y: Number(node.y) || 0,
    canvasWidth: Number(node.canvasWidth) || dimensions.width,
    canvasHeight: Number(node.canvasHeight) || dimensions.height,
    prompt: '',
    templateSlot: {
      slotKind,
      title,
      ...(slotKind === 'entity'
        ? { entityCategory: String(node.artifactType || node.entityCardRole || 'character') }
        : {}),
    },
  };
}

/** 生成节点只保留提示词、模型参数与结构；媒体产物、任务回执和项目内 ID 一律不带走。 */
function sanitizeGenerationNode(node: TemplateSourceNode, id: string): ProjectNode {
  const dimensions = canvasNodeDimensions(node);
  const result: ProjectNode = {
    id,
    type: node.type,
    title: String(node.title || ''),
    x: Number(node.x) || 0,
    y: Number(node.y) || 0,
    canvasWidth: Number(node.canvasWidth) || dimensions.width,
    canvasHeight: Number(node.canvasHeight) || dimensions.height,
    ...(node.canvasSizeManuallySet ? { canvasSizeManuallySet: true } : {}),
    ...(typeof node.artifactType === 'string' ? { artifactType: node.artifactType } : {}),
    prompt: String(node.prompt || ''),
    ...(typeof node.model === 'string' ? { model: node.model } : {}),
    ...(typeof node.inputMode === 'string' ? { inputMode: node.inputMode } : {}),
    ...(node.config && typeof node.config === 'object' ? { config: clonePlain(node.config) } : {}),
    ...(node.outputSpec && typeof node.outputSpec === 'object' ? { outputSpec: clonePlain(node.outputSpec) } : {}),
  };
  if (node.type === 'textGeneration') {
    if (typeof node.textContent === 'string') result.textContent = node.textContent;
    if (typeof node.textSubtask === 'string') result.textSubtask = node.textSubtask;
    if (typeof node.storyboardShotCount === 'number') result.storyboardShotCount = node.storyboardShotCount;
    if (typeof node.storyboardShotDuration === 'number') result.storyboardShotDuration = node.storyboardShotDuration;
    if (typeof node.storyboardExtraRequirement === 'string')
      result.storyboardExtraRequirement = node.storyboardExtraRequirement;
  }
  if (node.type === 'imageGeneration' && node.config && typeof node.config === 'object') {
    // 进行中的编辑参数属于一次性试探，不随模板复用。
    delete result.config?.imageEdit;
  }
  return result;
}

function cleanEdge(edge: ProjectEdge, source: string, target: string): ProjectEdge {
  const keptData = edge.data
    ? Object.fromEntries(
        Object.entries(edge.data).filter(
          ([key]) =>
            !['skipTaskInput', 'creationSource', 'batchCell', 'clipIds', 'derivation'].includes(key) &&
            !/material|asset|filePath|taskId/i.test(key),
        ),
      )
    : undefined;
  return {
    id: edge.id,
    source,
    target,
    ...(edge.kind ? { kind: edge.kind } : {}),
    ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
    ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
    ...(keptData && Object.keys(keptData).length ? { data: keptData } : {}),
  };
}

export function buildGroupTemplate(input: {
  id: string;
  section: ProjectNode;
  nodes: ProjectNode[];
  edges: ProjectEdge[];
  title?: string;
  description?: string;
  now?: string;
}): CanvasGroupTemplate {
  const { id, section, edges } = input;
  const now = input.now || new Date().toISOString();
  const members = canvasSectionMembers(section, input.nodes) as TemplateSourceNode[];
  const byId = new Map(members.map((node) => [node.id, node]));
  const templateNodes: ProjectNode[] = [];
  const slots: CanvasGroupTemplateSlot[] = [];
  const includedIds = new Set<string>();

  for (const node of members) {
    if (!GENERATION_TYPES.has(node.type) && node.type !== 'resource') continue;
    let clean: ProjectNode;
    let slot: CanvasGroupTemplateSlot | undefined;
    if (isSlotNode(node)) {
      clean = sanitizeSlotNode(node, node.id, node.title ? `[待替换] ${node.title}` : '[待替换]');
      slot = {
        nodeId: node.id,
        title: node.title || '',
        nodeType: clean.type,
        slotKind: slotKindOf(node),
        ...(slotKindOf(node) === 'entity'
          ? { entityCategory: String(node.artifactType || node.entityCardRole || 'character') }
          : {}),
      };
    } else {
      clean = sanitizeGenerationNode(node, node.id);
    }
    templateNodes.push(clean);
    includedIds.add(node.id);
    if (slot) slots.push(slot);
  }

  const templateEdges: ProjectEdge[] = [];
  const externalSlots = new Map<string, ProjectNode>();
  for (const edge of edges) {
    if (!edge?.source || !edge?.target) continue;
    const targetIncluded = includedIds.has(edge.target);
    const sourceIncluded = includedIds.has(edge.source);
    if (targetIncluded && sourceIncluded) {
      if (edge.data?.skipTaskInput === true) continue;
      templateEdges.push(cleanEdge(edge, edge.source, edge.target));
      continue;
    }
    // 组外上游参考保留为替换槽位；组内节点指向组外的连线不进入模板。
    if (!targetIncluded || edge.data?.skipTaskInput === true) continue;
    const externalSource =
      byId.get(edge.source) || (input.nodes as TemplateSourceNode[]).find((n) => n.id === edge.source);
    if (!externalSource) continue;
    const slotId = `slot:${edge.source}`;
    let placeholder = externalSlots.get(slotId);
    if (!placeholder) {
      const targetNode = input.nodes.find((node) => node.id === edge.target);
      const title = String(externalSource.title || externalSource.fileName || '') || '待替换';
      placeholder = {
        ...sanitizeSlotNode(externalSource, slotId, `[待替换] ${title}`),
        x: Number(targetNode?.x || 0) - 340,
        y: Number(targetNode?.y || 0),
        templateSlot: {
          slotKind: 'media',
          title,
        },
      };
      externalSlots.set(slotId, placeholder);
      templateNodes.push(placeholder);
      slots.push({
        nodeId: slotId,
        title,
        nodeType: placeholder.type,
        slotKind: 'media',
      });
    }
    templateEdges.push(
      cleanEdge(
        {
          ...edge,
          targetHandle: edge.targetHandle || '',
        },
        slotId,
        edge.target,
      ),
    );
  }

  return {
    id,
    title: String(input.title ?? section.title ?? ''),
    description: String(input.description ?? ''),
    createdAt: now,
    updatedAt: now,
    autoLayout: false,
    nodes: templateNodes,
    edges: templateEdges,
    slots,
    nodeCount: templateNodes.length,
    connectionCount: templateEdges.length,
  };
}

function validNodeId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 120;
}

export function parseGroupTemplate(value: unknown): CanvasGroupTemplate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid group template');
  const envelope = value as Record<string, unknown>;
  const candidate =
    envelope.format === GROUP_TEMPLATE_FORMAT ? (envelope.template as Record<string, unknown>) : envelope;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate))
    throw new Error('Invalid group template');
  if ('format' in envelope && envelope.format !== GROUP_TEMPLATE_FORMAT)
    throw new Error('Invalid group template format');
  if ('version' in envelope && Number(envelope.version) !== GROUP_TEMPLATE_VERSION)
    throw new Error('Unsupported group template version');
  const nodes = Array.isArray(candidate.nodes) ? (candidate.nodes as ProjectNode[]) : [];
  const edges = Array.isArray(candidate.edges) ? (candidate.edges as ProjectEdge[]) : [];
  if (!nodes.length || nodes.length > 512 || edges.length > 2048) throw new Error('Invalid group template');
  const ids = new Set<string>();
  for (const node of nodes) {
    if (!node || !validNodeId(node.id) || typeof node.type !== 'string' || ids.has(node.id))
      throw new Error('Invalid group template node');
    ids.add(node.id);
    if (!Number.isFinite(Number(node.x)) || !Number.isFinite(Number(node.y)))
      throw new Error('Invalid group template node position');
  }
  for (const edge of edges) {
    if (!edge || !ids.has(edge.source) || !ids.has(edge.target)) throw new Error('Invalid group template edge');
    if (typeof edge.id !== 'string' || !edge.id) throw new Error('Invalid group template edge');
  }
  const slots = Array.isArray(candidate.slots)
    ? (candidate.slots as CanvasGroupTemplateSlot[]).filter(
        (slot) => slot && ids.has(slot.nodeId) && (slot.slotKind === 'media' || slot.slotKind === 'entity'),
      )
    : [];
  return {
    id: typeof candidate.id === 'string' && candidate.id ? candidate.id : 'template',
    title: typeof candidate.title === 'string' ? candidate.title : '',
    description: typeof candidate.description === 'string' ? candidate.description : '',
    createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : '',
    updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : '',
    autoLayout: candidate.autoLayout === true,
    nodes: clonePlain(nodes),
    edges: clonePlain(edges),
    slots,
    nodeCount: nodes.length,
    connectionCount: edges.length,
  };
}

export function groupTemplateEnvelope(template: CanvasGroupTemplate): CanvasGroupTemplateEnvelope {
  return {
    format: GROUP_TEMPLATE_FORMAT,
    version: GROUP_TEMPLATE_VERSION,
    exportedAt: new Date().toISOString(),
    template,
  };
}

/**
 * 把模板实例化到画布：重建节点与连线、生成新的真实 ID，并按相对坐标放回分区。
 * 不复制任何素材、主体卡或旧的节点 ID。
 */
export function instantiateGroupTemplate(
  template: CanvasGroupTemplate,
  position: { x: number; y: number },
  makeId: () => string,
): { section: ProjectNode; nodes: ProjectNode[]; edges: ProjectEdge[] } {
  const minX = Math.min(...template.nodes.map((node) => Number(node.x) || 0));
  const minY = Math.min(...template.nodes.map((node) => Number(node.y) || 0));
  const idMap = new Map<string, string>();
  for (const node of template.nodes) idMap.set(node.id, makeId());
  const sectionId = makeId();
  const nodes: ProjectNode[] = template.nodes.map((node) => {
    const copy = clonePlain(node);
    copy.id = idMap.get(node.id)!;
    copy.x = Math.round(position.x + ((Number(node.x) || 0) - minX));
    copy.y = Math.round(position.y + ((Number(node.y) || 0) - minY));
    copy.canvasSectionId = sectionId;
    if (copy.templateSlot) delete copy.templateSlot;
    return copy;
  });
  const edges: ProjectEdge[] = template.edges.flatMap((edge) => {
    const source = idMap.get(edge.source);
    const target = idMap.get(edge.target);
    if (!source || !target) return [];
    return [
      {
        ...clonePlain(edge),
        id: makeId(),
        source,
        target,
      } as ProjectEdge,
    ];
  });
  const section: ProjectNode = {
    id: sectionId,
    type: 'canvasSection',
    title: template.title || '',
    ...canvasSectionBounds(nodes, position),
    canvasSectionAutoLayout: template.autoLayout === true,
    createdAt: new Date().toISOString(),
  };
  if (template.autoLayout) arrangeCanvasSection(section, [section, ...nodes]);
  return { section, nodes, edges };
}
