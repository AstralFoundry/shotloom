import { creativeEntry, creativePlugins, type CreativePlugin } from '../../store/creativePluginStore';
import { forgetTask, lockTask, pendingIds, readTask, saveTask, type PendingTask } from './creativeTaskJournal';
import { subscribeDomain } from '../../store/domainReactivity';
import { store } from '../../store/projectStore';
import { desktopApi } from '../../services/desktopApi';
import { createCreativeHostSession } from '../../services/creativePluginHost';
import { publishCreativeMedia, publishCreativeGroup, publishCreativeLayers } from './creativeMedia';
import { nodeToolbarScope } from '../../utils/canvasNodeToolbar';
import { localMediaPath, selectedNodeMedia } from '../../utils/nodeMedia';
import type { WorkflowNodeActions, WorkflowNodeData } from './WorkflowCanvas';

type Job = {
  group?: { sectionId: string; nodeIds: string[] };
  id: string; progress: number; status: string; error?: string; output?: string;
  project: typeof store.project; digest: string; nodeId: string; sectionId?: string; cancel: () => void;
};
type PendingSection = { title: string; label: string };
const jobs = new Map<string, Job>();
const projectKey = () => JSON.stringify([store.project.id, store.projectDir]);

function pendingSection(input: unknown): PendingSection | null {
  const section = input && typeof input === 'object'
    ? (input as { section?: unknown }).section : undefined;
  if (!section || typeof section !== 'object' || Array.isArray(section)) return null;
  const title = typeof (section as { title?: unknown }).title === 'string'
    ? (section as { title: string }).title.trim().replace(/\s+/g, ' ').slice(0, 120) : '';
  if (!title) return null;
  const rawLabel = (section as { label?: unknown }).label;
  const label = typeof rawLabel === 'string' && rawLabel.trim()
    ? rawLabel.trim().replace(/\s+/g, ' ').slice(0, 40) : '任务运行中';
  return { title, label };
}

function creativeSection(taskId: string, project: typeof store.project = store.project) {
  return project.nodes.find((node: { type?: string; archived?: boolean; creativeTask?: { taskId?: string } }) =>
    node.type === 'canvasSection' && !node.archived && node.creativeTask?.taskId === taskId) as WorkflowNodeData | undefined;
}

function failCreativeSection(actions: WorkflowNodeActions, taskId: string, reason: string,
  project: typeof store.project = store.project) {
  if (store.project !== project) return;
  const section = creativeSection(taskId, project);
  if (!section) return;
  actions.update(section.id, { creativeTask: {
    taskId, label: 'AI 拆分失败', status: 'failed', error: String(reason || '任务失败').slice(0, 200),
  } });
}

function removeCreativeSection(actions: WorkflowNodeActions, taskId: string,
  project: typeof store.project = store.project) {
  if (store.project !== project) return;
  const section = creativeSection(taskId, project);
  if (section) actions.delete(section.id);
}

export async function restoreCreativeTasks(actions: WorkflowNodeActions) {
  const project = store.project;
  const key = projectKey();
  const pending = (await pendingIds(key)).map(String);
  const pendingSet = new Set(pending);
  for (const id of pending) {
    if (jobs.has(id)) continue;
    const unlock = await lockTask(id);
    if (!unlock) continue;
    let started = false;
    try {
      const task = await readTask(id);
      if (store.project !== project || projectKey() !== key) return;
      if (!task || task.projectKey !== key || task.created <= Date.now() - 7 * 86400_000) {
        removeCreativeSection(actions, id, project);
        continue;
      }
      const plugin = creativePlugins.records.find(item => item.digest === task.digest && item.enabled);
      if (!plugin) {
        failCreativeSection(actions, id, '插件不可用', project);
        continue;
      }
      if (task.attempts >= 3 || (task.nodeId && !project.nodes.some(
        (node: { id: string; archived?: boolean }) => node.id === task.nodeId && !node.archived))) {
        await forgetTask(id);
        failCreativeSection(actions, id, '源节点不可用或任务多次中断，请重新提交', project);
        actions.notify(`${plugin.manifest.name}：源节点不可用或任务多次中断，请重新提交`);
        continue;
      }
      await creativeTask(plugin, actions, task.nodeId, 'tasks.start', { input: task.input },
        { task: { ...task, attempts: task.attempts + 1 }, unlock });
      started = true;
    } catch (error) {
      if (creativeSection(id, project)?.creativeTask?.status === 'running')
        failCreativeSection(actions, id, `后台任务恢复失败：${String(error)}`, project);
      actions.notify(`后台任务恢复失败：${String(error)}`);
    } finally {
      if (!started) unlock();
    }
  }
  if (store.project !== project || projectKey() !== key) return;
  const active = new Set([...jobs.keys(), ...pendingSet]);
  for (const node of project.nodes as WorkflowNodeData[]) {
    if (node.type !== 'canvasSection' || node.creativeTask?.status !== 'running') continue;
    if (active.has(node.creativeTask.taskId)) continue;
    actions.update(node.id, { creativeTask: {
      ...node.creativeTask, label: 'AI 拆分失败', status: 'failed', error: '任务已中断',
    } });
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
  const sectionInput = pendingSection(payload.input);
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
  let session: ReturnType<typeof createCreativeHostSession> | null = null;
  let cleanup: Promise<void> = Promise.resolve();
  function finish(status: string, reason?: string) {
    if (job.status !== 'running') return;
    job.status = status;
    clearTimeout(timeout);
    unsubscribe();
    frame.remove();
    port1.close();
    port2.close();
    void session?.dispose();
    session = null;
    cleanup = forgetTask(id).then(() => {}).finally(unlock);
    void cleanup.catch(error => actions.notify(`任务记录清理失败：${String(error)}`));
    if (reason) {
      job.error = reason;
      if (valid()) actions.notify(`${manifest.name}: ${reason}`);
    }
    if (status === 'failed') failCreativeSection(actions, id, reason || '任务失败', job.project);
    else if (status === 'cancelled') removeCreativeSection(actions, id, job.project);
    if (status !== 'saving') {
      release();
      setTimeout(() => jobs.delete(id), 300_000);
    }
  }
  frame.onerror = () => finish('failed', '任务页面加载失败');
  frame.onload = () => {
    if (!valid() || !frame.contentWindow) return job.cancel();
    try {
      session = createCreativeHostSession({
        nodeId,
        permissions: manifest.permissions,
        projectDirectory: () => store.projectDir ?? '',
        assertActive: () => { if (!valid()) throw new Error('Task source unavailable'); },
      });
      frame.contentWindow.postMessage({ type: 'shotloom:connect', api: 1, task: { id, input: payload.input, attempt: task.attempts } },
        `shotloom-plugin://${digest}`, [port2]);
    } catch (error) { finish('failed', String(error)); }
  };
  async function handleRequest(method: string, request: Record<string, any>) {
    if (!valid()) throw new Error('Task source unavailable');
    if (method.startsWith('models.') || method.startsWith('storage.')) {
      if (!session) throw new Error('Task session unavailable');
      return session.invoke(method, request);
    }
    if (method === 'assets.inputs') {
      if (!manifest.permissions.includes('assets.read')) throw new Error('Missing plugin permission: assets.read');
      const node = project.nodes.find((item: { id: string }) => item.id === nodeId);
      const media = selectedNodeMedia(node);
      const mediaPath = localMediaPath(media);
      if (!mediaPath) return [];
      const bytes = await desktopApi.file.readArrayBuffer(mediaPath);
      const mime = String(media?.mimeType || media?.type || '');
      const type = nodeToolbarScope(node?.type) ?? 'image';
      return [{ id: nodeId, type, bytes, mime: mime.startsWith(`${type}/`) ? mime : '', name: String(node?.title || type) }];
    }
    if (method === 'assets.publishLayers') {
      if (!manifest.permissions.includes('assets.create')) throw new Error('Missing plugin permission: assets.create');
      return publishCreativeLayers(actions, nodeId, request, () => {
        if (!valid()) throw new Error('Task source unavailable');
      }, { sectionId: job.sectionId });
    }
    throw new Error('Unsupported task operation');
  }
  port1.onmessage = async ({ data }) => {
    if (data?.id && data?.method) {
      try {
        const result = await handleRequest(data.method, data.payload ?? {});
        port1.postMessage({ id: data.id, result });
      } catch (error) {
        port1.postMessage({ id: data.id, error: String(error) });
      }
      return;
    }
    if (job.status !== 'running') return;
    if (!valid()) return job.cancel();
    if (data?.method === 'progress' && Number.isFinite(data.value)) {
      job.progress = Math.max(0, Math.min(1, data.value));
    } else if (data?.method === 'complete' || data?.method === 'completeGroup' || data?.method === 'completeLayers') {
      finish('saving');
      try {
        await cleanup;
        if (!valid()) throw new Error('Task source unavailable');
        if (data.method === 'completeGroup') {
          job.group = await publishCreativeGroup(actions, nodeId, data, () => {
            if (!valid()) throw new Error('Task source unavailable');
          }, { sectionId: job.sectionId });
        } else if (data.method === 'completeLayers') {
          job.group = await publishCreativeLayers(actions, nodeId, data, () => {
            if (!valid()) throw new Error('Task source unavailable');
          }, { sectionId: job.sectionId });
        } else {
          const receipt = await publishCreativeMedia(actions, nodeId, data.dataUrl);
          job.output = receipt.nodeId;
          removeCreativeSection(actions, id, project);
        }
        job.progress = 1;
        job.status = 'completed';
      } catch (error) {
        job.status = 'failed';
        job.error = String(error);
        failCreativeSection(actions, id, job.error, project);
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
    if (sectionInput && actions.beginCreativeSection) {
      try {
        job.sectionId = actions.beginCreativeSection(nodeId, {
          taskId: id, title: sectionInput.title, label: sectionInput.label, focus: !recovery,
        });
      } catch (error) {
        actions.notify(`无法在画布上显示任务分组：${String(error)}`);
      }
    }
    document.body.append(frame);
  } catch (cause) {
    if (job.status === 'running') finish('failed', String(cause));
    else release();
    jobs.delete(id);
    throw cause;
  }
  return id;
}
