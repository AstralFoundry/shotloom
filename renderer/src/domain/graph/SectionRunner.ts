import { isGenerationNodeType } from './NodeType.ts';
import { canvasSectionMembers } from './CanvasSections.ts';

export interface SectionRunNode {
  id: string;
  type?: string;
  archived?: boolean;
  canvasSectionId?: string | null;
  templateSlot?: { slotKind?: string } | undefined;
  uploadedFile?: unknown;
  filePath?: string;
  path?: string;
  url?: string;
  previewUrl?: string;
  content?: string;
  textContent?: string;
  [key: string]: unknown;
}

export interface SectionRunEdge {
  id?: string;
  source?: string;
  target?: string;
  data?: { skipTaskInput?: boolean; [key: string]: unknown };
}

export interface SectionRunPlan {
  targetId: string;
  runnableNodeIds: string[];
  waves: string[][];
  blockedSlots: Array<{ nodeId: string; title: string }>;
  totalCount: number;
}

export function templateSlotFilled(node: SectionRunNode): boolean {
  if (!node.templateSlot) return true;
  return Boolean(
    node.uploadedFile ||
      node.filePath ||
      node.path ||
      node.url ||
      node.previewUrl ||
      String(node.content || '').trim() ||
      String(node.textContent || '').trim(),
  );
}

/** 波次执行前的静态检查与拓扑分层；每层节点只依赖更早波次。 */
export function planSectionRun(input: {
  targetId: string;
  sectionId?: string;
  nodeIds?: string[];
  nodes: SectionRunNode[];
  edges?: SectionRunEdge[];
}): SectionRunPlan {
  const { targetId, nodes, edges = [] } = input;
  const live = nodes.filter((node) => node && !node.archived);
  let scoped: SectionRunNode[];
  if (input.sectionId) {
    const section = live.find((node) => node.id === input.sectionId && node.type === 'canvasSection');
    scoped = section ? (canvasSectionMembers(section as never, live as never) as SectionRunNode[]) : [];
  } else {
    const ids = new Set(input.nodeIds || []);
    scoped = live.filter((node) => ids.has(node.id));
  }
  const runnable = scoped.filter((node) => isGenerationNodeType(node.type) && !node.templateSlot);
  const runnableIds = new Set(runnable.map((node) => node.id));
  const blockedSlots = scoped
    .filter((node) => Boolean(node.templateSlot) && !templateSlotFilled(node) && node.id !== input.sectionId)
    .map((node) => ({ nodeId: node.id, title: String(node.title || node.templateSlot?.slotKind || node.id) }));
  if (!runnable.length) {
    return { targetId, runnableNodeIds: [], waves: [], blockedSlots, totalCount: 0 };
  }
  const indegree = new Map<string, number>(runnable.map((node) => [node.id, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge || edge.data?.skipTaskInput === true) continue;
    const source = String(edge.source || '');
    const target = String(edge.target || '');
    if (!runnableIds.has(source) || !runnableIds.has(target) || source === target) continue;
    const next = outgoing.get(source) || [];
    if (next.includes(target)) continue;
    next.push(target);
    outgoing.set(source, next);
    indegree.set(target, (indegree.get(target) || 0) + 1);
  }
  const waves: string[][] = [];
  const placed = new Set<string>();
  let pending = runnable.map((node) => node.id).filter((id) => (indegree.get(id) || 0) === 0);
  while (pending.length) {
    waves.push(pending);
    for (const id of pending) placed.add(id);
    const next: string[] = [];
    for (const id of pending) {
      for (const target of outgoing.get(id) || []) {
        if (placed.has(target)) continue;
        const remaining = (indegree.get(target) || 0) - 1;
        indegree.set(target, remaining);
        if (remaining === 0) next.push(target);
      }
    }
    pending = [...new Set(next)].sort((a, b) => runnableIdsOrder(runnable, a) - runnableIdsOrder(runnable, b));
  }
  const cyclic = runnable.map((node) => node.id).filter((id) => !placed.has(id));
  if (cyclic.length) waves.push(cyclic);
  return { targetId, runnableNodeIds: [...runnableIds], waves, blockedSlots, totalCount: runnableIds.size };
}

function runnableIdsOrder(runnable: SectionRunNode[], id: string) {
  return runnable.findIndex((node) => node.id === id);
}

/**
 * 按波次执行：同波次节点并行启动，全部进入终态后进入下一波。
 * 执行器与状态来源可注入，测试不依赖真实模型请求。
 */
export async function executeSectionRunWaves(
  plan: SectionRunPlan,
  deps: {
    run: (nodeId: string) => unknown;
    isActive: (nodeId: string) => boolean;
    isFailed?: (nodeId: string) => boolean;
    sleep?: (ms: number) => Promise<void>;
    pollIntervalMs?: number;
    maxWaitMs?: number;
    onWave?: (wave: string[], index: number) => void;
    onWaveDone?: (wave: string[], index: number) => void;
  },
): Promise<{ started: number; failedWaves: number; stoppedEarly: boolean }> {
  const sleep = deps.sleep || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const interval = deps.pollIntervalMs ?? 400;
  const maxWait = deps.maxWaitMs ?? 30 * 60 * 1000;
  let started = 0;
  let failedWaves = 0;
  let stoppedEarly = false;
  for (let index = 0; index < plan.waves.length; index++) {
    const wave = plan.waves[index]!;
    deps.onWave?.(wave, index);
    for (const nodeId of wave) {
      deps.run(nodeId);
      started++;
    }
    const deadline = Date.now() + maxWait;
    while (wave.some((nodeId) => deps.isActive(nodeId)) && Date.now() < deadline) await sleep(interval);
    if (wave.some((nodeId) => deps.isActive(nodeId))) {
      stoppedEarly = true;
      failedWaves++;
      break;
    }
    deps.onWaveDone?.(wave, index);
    if (wave.some((nodeId) => deps.isFailed?.(nodeId))) {
      failedWaves++;
      stoppedEarly = index < plan.waves.length - 1;
      break;
    }
  }
  return { started, failedWaves, stoppedEarly };
}
