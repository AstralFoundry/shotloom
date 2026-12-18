import { isActiveTaskStatus } from './TaskStatus.ts';

function taskTimestamp(task: any) {
  return Date.parse(task?.startedAt || task?.createdAt || task?.completedAt || 0) || 0;
}

/**
 * 节点运行态必须有活跃任务作为事实依据。异步保存或页面恢复可能留下孤立的
 * running 状态，此时用当前模型最近的终态任务还原节点，而不是继续展示假进度。
 */
export function reconcileOrphanedNodeTaskState(node: any, tasks: any[] = []) {
  if (!node || !isActiveTaskStatus(node.status)) return false;
  // AI 拆图层占位节点由插件任务驱动，任务不写 project.tasks；不能用普通任务的
  // 清理逻辑把它在处理中的运行态改回 idle，否则会被误判为可再次提交。
  if (node.creativeOutput?.taskId) return false;
  const nodeTasks = tasks.filter((task) => task?.nodeId === node.id);
  if (nodeTasks.some((task) => isActiveTaskStatus(task.status))) return false;

  const latestCurrentModelTask = nodeTasks
    .filter((task) => !task?.model || !node.model || task.model === node.model)
    .sort((a: any, b: any) => taskTimestamp(b) - taskTimestamp(a))[0];

  if (!latestCurrentModelTask) {
    node.status = 'idle';
    node.progress = 0;
    node.error = '';
    return true;
  }

  node.status = latestCurrentModelTask.status || 'idle';
  node.progress = Math.max(0, Math.min(100, Number(latestCurrentModelTask.progress) || 0));
  node.error = latestCurrentModelTask.error || '';
  return true;
}
