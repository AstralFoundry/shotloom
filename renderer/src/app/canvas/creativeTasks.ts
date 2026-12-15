import { creativeEntry, type CreativePlugin } from '../../store/creativePluginStore';
import { subscribeDomain } from '../../store/domainReactivity';
import { store } from '../../store/projectStore';
import { publishCreativeMedia } from './creativeMedia';
import type { WorkflowNodeActions } from './WorkflowCanvas';

type Job = {
  id: string; progress: number; status: string; error?: string; output?: string;
  project: typeof store.project; digest: string; nodeId: string; cancel: () => void;
};
const jobs = new Map<string, Job>();

export function creativeTask(plugin: CreativePlugin, actions: WorkflowNodeActions, nodeId: string,
  method: string, payload: Record<string, unknown>) {
  const { digest, manifest } = plugin;
  const entry = creativeEntry(manifest.id, 'task');
  if (!entry || !manifest.permissions.includes('assets.create')) throw new Error('Task entry or assets.create missing');
  const project = store.project;
  const owned = [...jobs.values()].filter(job => job.project === project && job.digest === digest && job.nodeId === nodeId);
  if (method === 'tasks.list') return owned.map(({ id, progress, status, error, output }) => ({ id, progress, status, error, output }));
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
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.sandbox.add('allow-scripts', 'allow-same-origin');
  frame.src = entry;
  const { port1, port2 } = new MessageChannel();
  const id = crypto.randomUUID();
  const job: Job = { id, project, digest, nodeId, progress: 0, status: 'running', cancel: () => finish('cancelled') };
  jobs.set(id, job);
  const unsubscribe = subscribeDomain(() => { if (!valid()) job.cancel(); });
  const timeout = setTimeout(() => finish('failed', '任务超时'), 30 * 60_000);
  function finish(status: string, reason?: string) {
    if (job.status !== 'running') return;
    job.status = status;
    clearTimeout(timeout);
    unsubscribe();
    frame.remove();
    port1.close();
    port2.close();
    if (reason) {
      job.error = reason;
      if (valid()) actions.notify(`${manifest.name}: ${reason}`);
    }
    if (status !== 'saving') setTimeout(() => jobs.delete(id), 300_000);
  }
  frame.onerror = () => finish('failed', '任务页面加载失败');
  frame.onload = () => {
    if (!valid() || !frame.contentWindow) return job.cancel();
    try {
      frame.contentWindow.postMessage({ type: 'shotloom:connect', api: 1, task: { id, input: payload.input } },
        `shotloom-plugin://${digest}`, [port2]);
    } catch (error) { finish('failed', String(error)); }
  };
  port1.onmessage = async ({ data }) => {
    if (job.status !== 'running') return;
    if (!valid()) return job.cancel();
    if (data?.method === 'progress' && Number.isFinite(data.value)) {
      job.progress = Math.max(0, Math.min(1, data.value));
    } else if (data?.method === 'complete') {
      finish('saving');
      try {
        const receipt = await publishCreativeMedia(actions, nodeId, data.dataUrl);
        job.output = receipt.nodeId;
        job.progress = 1;
        job.status = 'completed';
      } catch (error) {
        job.status = 'failed';
        job.error = String(error);
        if (valid()) actions.notify(`${manifest.name}: ${job.error}`);
      } finally { setTimeout(() => jobs.delete(id), 300_000); }
    } else finish('failed', String(data?.error || '无效任务消息').slice(0, 256));
  };
  document.body.append(frame);
  return id;
}
