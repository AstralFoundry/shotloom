import { t } from '../../../i18n';
import { canvasSectionMembers } from '../../../domain/graph/CanvasSections.ts';
import { executeSectionRunWaves, planSectionRun, type SectionRunPlan } from '../../../domain/graph/SectionRunner.ts';
import { isActiveTaskStatus } from '../../../domain/tasks/TaskStatus.ts';
import { recordCanvasHistory } from '../../../store/canvasHistoryStore.ts';
import { showToast } from '../../../store/notificationStore.ts';
import { store, touchProject } from '../../../store/projectStore.ts';
import { runNode } from '../../../store/taskStore.ts';
import { confirmAction } from '../../ui/confirm/confirmService';

type AnyRecord = Record<string, any>;

function nodeStatus(nodeId: string) {
  const node = (store.project.nodes || []).find((item: AnyRecord) => item.id === nodeId);
  return String(node?.status || 'idle');
}

export function planSection(sectionId: string): SectionRunPlan {
  return planSectionRun({
    targetId: sectionId,
    sectionId,
    nodes: store.project.nodes as never,
    edges: store.project.edges as never,
  });
}

export function planSelection(nodeIds: string[]): SectionRunPlan {
  return planSectionRun({
    targetId: 'selection',
    nodeIds,
    nodes: store.project.nodes as never,
    edges: store.project.edges as never,
  });
}

function blockedMessage(plan: SectionRunPlan): string {
  return t('canvas.run.blockedSlots', {
    names: plan.blockedSlots.map((slot) => slot.title).join('、'),
  });
}

/** 依次提示并执行波次；未填的模板槽位会阻止提交，避免误扣费。 */
export async function runPlan(plan: SectionRunPlan): Promise<{ started: number; failedWaves: number } | null> {
  if (plan.blockedSlots.length) {
    showToast(blockedMessage(plan));
    return null;
  }
  if (!plan.totalCount) {
    showToast(t('canvas.run.nothingToRun'));
    return null;
  }
  const confirmed = await confirmAction({
    title: t('canvas.run.confirmTitle', {
      waves: plan.waves.length,
      count: plan.totalCount,
    }),
  });
  if (!confirmed) return null;
  const result = await executeSectionRunWaves(plan, {
    run: (nodeId) => {
      const node = (store.project.nodes || []).find((item: AnyRecord) => item.id === nodeId);
      if (node) recordCanvasHistory(t('canvas.run.historyItem', { title: String(node.title || node.type) }));
      return runNode(node);
    },
    isActive: (nodeId) => isActiveTaskStatus(nodeStatus(nodeId)),
    isFailed: (nodeId) => nodeStatus(nodeId) === 'failed',
    onWave: (wave, index) => {
      for (const id of wave) {
        const node = (store.project.nodes || []).find((item: AnyRecord) => item.id === id);
        if (node && !isActiveTaskStatus(String(node.status || ''))) node.status = 'running';
      }
      touchProject();
      showToast(t('canvas.run.waveStarted', { index: index + 1, total: plan.waves.length, count: wave.length }));
    },
  });
  if (result.failedWaves) showToast(t('canvas.run.failed'));
  else showToast(t('canvas.run.completed', { count: result.started }));
  return result;
}

export async function runCanvasSection(sectionId: string) {
  return runPlan(planSection(sectionId));
}

export async function runCanvasSelection() {
  const ids = new Set<string>(store.selectedNodeIds || []);
  const selectedIds = (store.project.nodes || [])
    .filter((node: AnyRecord) => ids.has(node.id) && !node.archived)
    .map((node: AnyRecord) => node.id);
  if (!selectedIds.length) {
    showToast(t('canvas.run.nothingToRun'));
    return null;
  }
  const plan = planSelection(selectedIds);
  return runPlan(plan);
}

/** 分区的可运行节点计数，供按钮禁用和文案使用。 */
export function sectionRunnableCount(sectionId: string): number {
  const section = (store.project.nodes || []).find(
    (node: AnyRecord) => node.id === sectionId && node.type === 'canvasSection',
  );
  if (!section) return 0;
  return canvasSectionMembers(section, store.project.nodes as never).filter((node: AnyRecord) =>
    /Generation$/.test(String(node.type || '')),
  ).length;
}
