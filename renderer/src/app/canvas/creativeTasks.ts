import { creativeEntry, creativePlugins, type CreativePlugin } from '../../store/creativePluginStore';
import { forgetTask, lockTask, pendingIds, readTask, saveTask, type PendingTask } from './creativeTaskJournal';
import { subscribeDomain } from '../../store/domainReactivity';
import { store } from '../../store/projectStore';
import { desktopApi } from '../../services/desktopApi';
import { publishCreativeMedia, publishCreativeGroup } from './creativeMedia';
import type { WorkflowNodeActions } from './WorkflowCanvas';

type Job = {
  group?: { sectionId: string; nodeIds: string[] };
  id: string; progress: number; status: string; error?: string; output?: string;
  project: typeof store.project; digest: string; nodeId: string; cancel: () => void;
};
const jobs = new Map<string, Job>();
const projectKey = () => JSON.stringify([store.project.id, store.projectDir]);

export async function restoreCreativeTasks(actions: WorkflowNodeActions) {
  const project = store.project;
  const key = projectKey();
  for (const identity of await pendingIds(key)) {
    const id = String(identity);
    if (jobs.has(id)) continue;
    const unlock = await lockTask(id);
    if (!unlock) continue;
    let started = false;
    try {
      const task = await readTask(id);
      if (store.project !== project || projectKey() !== key) return;
      if (!task || task.projectKey !== key || task.created <= Date.now() - 7 * 86400_000) continue;
      const plugin = creativePlugins.records.find(item => item.digest === task.digest && item.enabled);
      if (!plugin) continue;
      if (task.attempts >= 3 || (task.nodeId && !project.nodes.some(
        (node: { id: string; archived?: boolean }) => node.id === task.nodeId && !node.archived))) {
        await forgetTask(id);
        actions.notify(`${plugin.manifest.name}：源节点不可用或任务多次中断，请重新提交`);
        continue;
      }
      await creativeTask(plugin, actions, task.nodeId, 'tasks.start', { input: task.input },
        { task: { ...task, attempts: task.attempts + 1 }, unlock });
      started = true;
    } catch (error) {
      actions.notify(`后台任务恢复失败：${String(error)}`);
    } finally {
      if (!started) unlock();
    }
  }
}

export async function creativeTask(plugin: CreativePlugin, actions: WorkflowNodeActions, nodeId: string,
  method: string, payload: Record<string, unknown>, recovery?: { task: PendingTask; unlock: () => void }) {
  const { digest, manifest } = plugin;
  const entry = creativeEntry(manifest.id, 'task');
  if (!entry || !manifest.permissions.includes('assets.create')) throw new Error('Task entry or assets.create missing');
  const project = store.project;
  const owned = [...jobs.values()].filter(job => job.project === project && job.digest === digest && job.nodeId === nodeId);
  if (method === 'tasks.list') return owned.map(({ id, progress, status, error, output, group }) => ({ id, progress, status, error, output, group }));
  if (method === 'tasks.cancel') {
    const job = owned.find(item => item.id === payload.id);
    if (!job || job.status !== 'running') throw new Error('Task no longer cancellable');
    job.cancel();
    return job.id;
  }
  if (method !== 'tasks.start') throw new Error('Unknown task method');
  if ([...jobs.values()].filter(job => job.status === 'running' || job.status === 'saving').length >= 8)
    throw new Error('Too many active tasks');
  const source = project.nodes.find((item: { id: string }) => item.id === nodeId);
  const valid = () => project === store.project && creativeEntry(manifest.id, 'task') === entry &&
    (!nodeId || (source && !source.archived && project.nodes.includes(source)));
  if (!valid()) throw new Error('Task source unavailable');
  const id = recovery?.task.id ?? crypto.randomUUID();
  const task = recovery?.task ?? { id, projectKey: projectKey(), digest, nodeId, input: payload.input, attempts: 0, created: Date.now() };
  const unlock = recovery?.unlock ?? await lockTask(id);
  if (!unlock) throw new Error('Task already running');
  if (!valid() || [...jobs.values()].filter(job => ['running', 'saving'].includes(job.status)).length >= 8) {
    unlock();
    throw new Error('Task source unavailable or queue full');
  }
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.sandbox.add('allow-scripts', 'allow-same-origin');
  frame.src = entry;
  const { port1, port2 } = new MessageChannel();
  const lease = `${digest}:${id}`;
  const release = () => void desktopApi.creativePlugins.manage('taskRelease', lease).catch(console.error);
  const job: Job = { id, project, digest, nodeId, progress: 0, status: 'running', cancel: () => finish('cancelled') };
  jobs.set(id, job);
  const unsubscribe = subscribeDomain(() => { if (!valid()) job.cancel(); });
  const timeout = setTimeout(() => finish('failed', '任务超时'), 30 * 60_000);
  let cleanup: Promise<void> = Promise.resolve();
  function finish(status: string, reason?: string) {
    if (job.status !== 'running') return;
    job.status = status;
    clearTimeout(timeout);
    unsubscribe();
    frame.remove();
    port1.close();
    port2.close();
    cleanup = forgetTask(id).then(() => {}).finally(unlock);
    void cleanup.catch(error => actions.notify(`任务记录清理失败：${String(error)}`));
    if (reason) {
      job.error = reason;
      if (valid()) actions.notify(`${manifest.name}: ${reason}`);
    }
    if (status !== 'saving') {
      release();
      setTimeout(() => jobs.delete(id), 300_000);
    }
  }
  frame.onerror = () => finish('failed', '任务页面加载失败');
  frame.onload = () => {
    if (!valid() || !frame.contentWindow) return job.cancel();
    try {
      frame.contentWindow.postMessage({ type: 'shotloom:connect', api: 1, task: { id, input: payload.input, attempt: task.attempts } },
        `shotloom-plugin://${digest}`, [port2]);
    } catch (error) { finish('failed', String(error)); }
  };
  port1.onmessage = async ({ data }) => {
    if (job.status !== 'running') return;
    if (!valid()) return job.cancel();
    if (data?.method === 'progress' && Number.isFinite(data.value)) {
      job.progress = Math.max(0, Math.min(1, data.value));
    } else if (data?.method === 'complete' || data?.method === 'completeGroup') {
      finish('saving');
      try {
        await cleanup;
        if (!valid()) throw new Error('Task source unavailable');
        if (data.method === 'completeGroup') {
          job.group = await publishCreativeGroup(actions, nodeId, data, () => {
            if (!valid()) throw new Error('Task source unavailable');
          });
        } else {
          const receipt = await publishCreativeMedia(actions, nodeId, data.dataUrl);
          job.output = receipt.nodeId;
        }
        job.progress = 1;
        job.status = 'completed';
      } catch (error) {
        job.status = 'failed';
        job.error = String(error);
        if (valid()) actions.notify(`${manifest.name}: ${job.error}`);
      } finally {
        release();
        setTimeout(() => jobs.delete(id), 300_000);
      }
    } else finish('failed', String(data?.error || '无效任务消息').slice(0, 256));
  };
  try {
    await desktopApi.creativePlugins.manage('taskAcquire', lease);
    if (job.status !== 'running' || !valid()) throw new Error('Task source unavailable');
    await saveTask(task);
    if (job.status !== 'running' || !valid()) throw new Error('Task source unavailable');
    document.body.append(frame);
  } catch (cause) {
    if (job.status === 'running') finish('failed', String(cause));
    else release();
    jobs.delete(id);
    throw cause;
  }
  return id;
}
