import { creativeEntry, creativePlugins, type CreativePlugin } from '../../store/creativePluginStore';
import { forgetTask, lockTask, pendingIds, readTask, saveTask, type PendingTask } from './creativeTaskJournal';
import { subscribeDomain } from '../../store/domainReactivity';
import { store } from '../../store/projectStore';
import { desktopApi } from '../../services/desktopApi';
import { createCreativeHostSession } from '../../services/creativePluginHost';
import { publishCreativeMedia, publishCreativeGroup, publishCreativeLayers } from './creativeMedia';
import { readCreativeInputs } from './creativeInputs';
import { creativeError, creativeSessionCapabilities } from '../../../../shared/creativeCapabilities';
import { t } from '@/i18n';
import type { WorkflowNodeActions, WorkflowNodeData } from './WorkflowCanvas';

type Job = {
  group?: { sectionId: string; nodeIds: string[] };
  id: string;
  progress: number;
  status: string;
  error?: string;
  output?: string;
  project: typeof store.project;
  digest: string;
  nodeId: string;
  sectionId?: string;
  cancel: () => void;
};
type PendingSection = { title: string; label: string; failureLabel?: string };
const jobs = new Map<string, Job>();
const projectKey = () => JSON.stringify([store.project.id, store.projectDir]);

function pendingSection(input: unknown): PendingSection | null {
  const section = input && typeof input === 'object' ? (input as { section?: unknown }).section : undefined;
  if (!section || typeof section !== 'object' || Array.isArray(section)) return null;
  const title =
    typeof (section as { title?: unknown }).title === 'string'
      ? (section as { title: string }).title.trim().replace(/\s+/g, ' ').slice(0, 120)
      : '';
  if (!title) return null;
  const rawLabel = (section as { label?: unknown }).label;
  const label =
    typeof rawLabel === 'string' && rawLabel.trim() ? rawLabel.trim().replace(/\s+/g, ' ').slice(0, 40) : '任务运行中';
  const rawFailure = (section as { failureLabel?: unknown }).failureLabel;
  const failureLabel = typeof rawFailure === 'string' ? rawFailure.trim().replace(/\s+/g, ' ').slice(0, 40) : '';
  return { title, label, ...(failureLabel ? { failureLabel } : {}) };
}

function creativeSection(taskId: string, project: typeof store.project = store.project) {
  return project.nodes.find(
    (node: { type?: string; archived?: boolean; creativeTask?: { taskId?: string } }) =>
      node.type === 'canvasSection' && !node.archived && node.creativeTask?.taskId === taskId,
  ) as WorkflowNodeData | undefined;
}

function pendingOutputs(taskId: string, project: typeof store.project): WorkflowNodeData[] {
  return project.nodes.filter((node: WorkflowNodeData) => !node.archived && node.creativeOutput?.taskId === taskId);
}

function failCreativeSection(
  actions: WorkflowNodeActions,
  taskId: string,
  reason: string,
  project: typeof store.project = store.project,
) {
  if (store.project !== project) return;
  const error = String(reason || '任务失败').slice(0, 200);
  for (const output of pendingOutputs(taskId, project)) {
    if (output.creativeOutput && !output.creativeOutput.error)
      actions.update(output.id, { creativeOutput: { ...output.creativeOutput, error }, error, status: 'failed' });
  }
  const section = creativeSection(taskId, project);
  if (!section) return;
  actions.update(section.id, {
    creativeTask: {
      ...section.creativeTask,
      taskId,
      label: section.creativeTask?.failureLabel || '任务失败',
      status: 'failed',
      error,
    },
  });
}

function removeCreativeSection(
  actions: WorkflowNodeActions,
  taskId: string,
  project: typeof store.project = store.project,
) {
  if (store.project !== project) return;
  const section = creativeSection(taskId, project);
  for (const output of pendingOutputs(taskId, project)) actions.delete(output.id);
  if (section && project.nodes.some((node: WorkflowNodeData) => !node.archived && node.canvasSectionId === section.id))
    actions.update(section.id, { creativeTask: undefined });
  else if (section) actions.delete(section.id);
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
      const plugin = creativePlugins.records.find((item) => item.digest === task.digest && item.enabled);
      if (!plugin) {
        failCreativeSection(actions, id, '插件不可用', project);
        continue;
      }
      if (task.modelStarted || (!task.modelReplayGuard && plugin.manifest.permissions.includes('models.invoke'))) {
        await forgetTask(id);
        const reason = '模型可能已提交。为避免重复计费，未自动重试；请确认后重新运行。';
        failCreativeSection(actions, id, reason, project);
        if (store.project === project) actions.notify(reason);
        continue;
      }
      if (
        task.attempts >= 3 ||
        (task.nodeId &&
          !project.nodes.some((node: { id: string; archived?: boolean }) => node.id === task.nodeId && !node.archived))
      ) {
        await forgetTask(id);
        failCreativeSection(actions, id, '源节点不可用或任务多次中断，请重新提交', project);
        actions.notify(t('canvas.creative.taskSourceUnavailable', { name: plugin.manifest.name }));
        continue;
      }
      await creativeTask(
        plugin,
        actions,
        task.nodeId,
        'tasks.start',
        { input: task.input },
        { task: { ...task, attempts: task.attempts + 1 }, unlock },
      );
      started = true;
    } catch (error) {
      if (creativeSection(id, project)?.creativeTask?.status === 'running')
        failCreativeSection(actions, id, `后台任务恢复失败：${String(error)}`, project);
      actions.notify(t('canvas.creative.taskRestoreFailed', { error: String(error) }));
    } finally {
      if (!started) unlock();
    }
  }
  if (store.project !== project || projectKey() !== key) return;
  const active = new Set([...jobs.keys(), ...pendingSet]);
  for (const node of project.nodes as WorkflowNodeData[]) {
    if (node.type !== 'canvasSection' || node.creativeTask?.status !== 'running') continue;
    if (active.has(node.creativeTask.taskId)) continue;
    failCreativeSection(actions, node.creativeTask.taskId, '任务已中断', project);
  }
}

export async function creativeTask(
  plugin: CreativePlugin,
  actions: WorkflowNodeActions,
  nodeId: string,
  method: string,
  payload: Record<string, unknown>,
  recovery?: { task: PendingTask; unlock: () => void },
  sources?: string[],
) {
  const { digest, manifest } = plugin;
  const entry = creativeEntry(manifest.id, 'task');
  if (!entry || !manifest.permissions.includes('assets.create')) throw new Error('Task entry or assets.create missing');
  const project = store.project;
  const owned = [...jobs.values()].filter(
    (job) => job.project === project && job.digest === digest && job.nodeId === nodeId,
  );
  if (method === 'tasks.list')
    return owned.map(({ id, progress, status, error, output, group }) => ({
      id,
      progress,
      status,
      error,
      output,
      group,
    }));
  if (method === 'tasks.cancel') {
    const job = owned.find((item) => item.id === payload.id);
    if (!job || job.status !== 'running') throw new Error('Task no longer cancellable');
    job.cancel();
    return job.id;
  }
  if (method !== 'tasks.start') throw new Error('Unknown task method');
  if ([...jobs.values()].filter((job) => job.status === 'running' || job.status === 'saving').length >= 8)
    throw new Error('Too many active tasks');
  const source = project.nodes.find((item: { id: string }) => item.id === nodeId);
  const valid = () =>
    project === store.project &&
    creativeEntry(manifest.id, 'task') === entry &&
    (!nodeId || (source && !source.archived && project.nodes.includes(source)));
  if (!valid()) throw new Error('Task source unavailable');
  const sectionInput = pendingSection(payload.input);
  const id = recovery?.task.id ?? crypto.randomUUID();
  const task: PendingTask = recovery?.task ?? {
    id,
    projectKey: projectKey(),
    digest,
    nodeId,
    input: payload.input,
    attempts: 0,
    created: Date.now(),
    modelReplayGuard: true,
    ...(sources ? { sourceIds: sources } : {}),
  };
  const unlock = recovery?.unlock ?? (await lockTask(id));
  if (!unlock) throw new Error('Task already running');
  if (!valid() || [...jobs.values()].filter((job) => ['running', 'saving'].includes(job.status)).length >= 8) {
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
  const unsubscribe = subscribeDomain(() => {
    if (!valid()) job.cancel();
  });
  const timeout = setTimeout(() => finish('failed', '任务超时'), 30 * 60_000);
  let session: ReturnType<typeof createCreativeHostSession> | null = null;
  let cleanup: Promise<void> = Promise.resolve();
  let modelBarrier: Promise<unknown> | undefined;
  let receiptId: string | undefined;
  let receiptTimeout: ReturnType<typeof setTimeout> | undefined;
  let slots: string[] = [];
  const written = new Map<number, string>();
  const writing = new Set<number>();
  const checkRunning = () => {
    if (!valid() || job.status !== 'running') throw new Error('Task source unavailable');
  };
  function closeTransport() {
    clearTimeout(receiptTimeout);
    frame.remove();
    port1.close();
    port2.close();
  }
  function finish(status: string, reason?: string) {
    if (job.status !== 'running') return;
    job.status = status;
    clearTimeout(timeout);
    unsubscribe();
    if (!receiptId) closeTransport();
    void session?.dispose();
    session = null;
    cleanup = Promise.resolve(modelBarrier)
      .catch(() => {})
      .then(() => forgetTask(id))
      .then(() => {})
      .finally(unlock);
    void cleanup.catch((error) => actions.notify(t('canvas.creative.taskCleanupFailed', { error: String(error) })));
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
        assertActive: () => {
          if (!valid()) throw new Error('Task source unavailable');
        },
      });
      frame.contentWindow.postMessage(
        {
          type: 'shotloom:connect',
          api: manifest.api ?? 1,
          capabilities: creativeSessionCapabilities(manifest, 'task', {
            selection: task.sourceIds !== undefined,
            imageOutputs: Boolean(
              job.sectionId && actions.reserveCreativeImageOutputs && actions.publishCreativeLayers,
            ),
          }),
          task: { id, input: payload.input, attempt: task.attempts },
        },
        `shotloom-plugin://${digest}`,
        [port2],
      );
    } catch (error) {
      finish('failed', String(error));
    }
  };
  async function handleRequest(method: string, request: Record<string, any>) {
    checkRunning();
    if (method === 'task.reserveImageOutputs' || method === 'task.writeLayer' || method === 'task.failImageOutput') {
      if (!manifest.permissions.includes('assets.create')) throw new Error('Missing plugin permission: assets.create');
      if (!job.sectionId || !actions.reserveCreativeImageOutputs || !actions.publishCreativeLayers)
        throw new Error('Unsupported task operation');
      if (method === 'task.reserveImageOutputs') {
        const names: unknown = request.titles;
        if (
          slots.length ||
          !Array.isArray(names) ||
          !names.length ||
          names.length > 64 ||
          names.some((name) => typeof name !== 'string' || !name.trim())
        )
          throw new Error('Invalid task output titles');
        const prompts: unknown = request.prompts;
        if (
          prompts !== undefined &&
          (!Array.isArray(prompts) ||
            prompts.length !== names.length ||
            prompts.some((prompt) => typeof prompt !== 'string'))
        )
          throw new Error('Invalid task output prompts');
        const taskInput =
          payload.input && typeof payload.input === 'object' ? (payload.input as { imageModel?: unknown }) : undefined;
        const imageModel = typeof taskInput?.imageModel === 'string' ? taskInput.imageModel : undefined;
        slots = actions.reserveCreativeImageOutputs(
          job.sectionId,
          id,
          names.map((name) => name.trim().slice(0, 120)),
          {
            prompts: Array.isArray(prompts) ? prompts.map((prompt) => String(prompt).slice(0, 4000)) : [],
            ...(imageModel ? { model: imageModel } : {}),
          },
        );
        return { sectionId: job.sectionId, nodeIds: slots };
      }
      const index: unknown = request.index;
      if (
        typeof index !== 'number' ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= slots.length ||
        written.has(index) ||
        writing.has(index)
      )
        throw new Error('Task output unavailable');
      if (method === 'task.failImageOutput') {
        const output = pendingOutputs(id, project).find(
          (node) => node.id === slots[index] && node.canvasSectionId === job.sectionId,
        );
        if (!output?.creativeOutput) throw new Error('Task output unavailable');
        const error = String(request.error || '任务失败').slice(0, 200);
        actions.update(output.id, { creativeOutput: { ...output.creativeOutput, error }, error, status: 'failed' });
        return { nodeId: output.id };
      }
      writing.add(index);
      try {
        const receipt = await publishCreativeLayers(
          actions,
          nodeId,
          { title: sectionInput?.title, layers: [request.layer] },
          checkRunning,
          { sectionId: job.sectionId, taskId: id, slot: index, slots },
        );
        const output = receipt.nodeIds[0];
        if (!output) throw new Error('Output registration failed');
        written.set(index, output);
        return { nodeId: output };
      } finally {
        writing.delete(index);
      }
    }
    if (method.startsWith('models.') || method.startsWith('storage.')) {
      if (method.startsWith('models.'))
        console.info('[creative-task] model request', method, id, request.model || request.key || '');
      if (!session) throw new Error('Task session unavailable');
      if (
        ['models.text', 'models.image', 'models.layerDecompose'].includes(method) &&
        manifest.permissions.includes('models.invoke')
      ) {
        modelBarrier ??= saveTask({ ...task, modelStarted: true }).catch(() => undefined);
        if (!valid() || job.status !== 'running' || !session) throw new Error('Task session unavailable');
      }
      const result = await session.invoke(method, request);
      if (method.startsWith('models.')) console.info('[creative-task] model response', method, id);
      return result;
    }
    if (method === 'assets.inputs' || (method === 'assets.selection' && task.sourceIds)) {
      if (!manifest.permissions.includes('assets.read')) throw new Error('Missing plugin permission: assets.read');
      return readCreativeInputs(project, method === 'assets.selection' ? (task.sourceIds ?? []) : [nodeId], () => {
        if (!valid() || job.status !== 'running') throw new Error('Task source unavailable');
      });
    }
    if (method === 'assets.publishLayers') {
      if (slots.length) throw new Error('Use the reserved task outputs');
      if (!manifest.permissions.includes('assets.create')) throw new Error('Missing plugin permission: assets.create');
      return publishCreativeLayers(
        actions,
        nodeId,
        request,
        () => {
          if (!valid()) throw new Error('Task source unavailable');
        },
        { sectionId: job.sectionId },
      );
    }
    throw new Error('Unsupported task operation');
  }
  async function complete(method: string, data: Record<string, unknown>, requestId?: string) {
    receiptId = requestId;
    finish('saving');
    const check = () => {
      if (!valid()) throw new Error('Task source unavailable');
    };
    const options = { sectionId: job.sectionId };
    try {
      await cleanup;
      check();
      if (method === 'task.finishImageOutputs') {
        if (!job.sectionId || !slots.length) throw new Error('No reserved task outputs');
        const section = creativeSection(id, project);
        if (!section || section.id !== job.sectionId) throw new Error('Task section unavailable');
        const nodeIds = [...written.entries()]
          .sort(([first], [second]) => first - second)
          .map(([, output]) => output)
          .filter((output) =>
            project.nodes.some(
              (node: WorkflowNodeData) =>
                node.id === output &&
                !node.archived &&
                node.canvasSectionId === job.sectionId &&
                Boolean(node.materialId),
            ),
          );
        if (!nodeIds.length) throw new Error('No task outputs saved');
        job.group = { sectionId: job.sectionId, nodeIds };
        if (nodeIds.length < slots.length)
          failCreativeSection(actions, id, `部分输出未完成（${nodeIds.length}/${slots.length}）`, project);
        else actions.update(section.id, { creativeTask: undefined });
      } else if (method === 'completeGroup') {
        job.group = await publishCreativeGroup(actions, nodeId, data, check, options);
      } else if (method === 'completeLayers') {
        job.group = await publishCreativeLayers(
          actions,
          nodeId,
          data,
          check,
          slots.length ? { ...options, taskId: id, slots } : options,
        );
      } else if (job.sectionId && sectionInput) {
        job.group = await publishCreativeGroup(
          actions,
          nodeId,
          { title: sectionInput.title, items: [data.dataUrl] },
          check,
          options,
        );
        const output = job.group.nodeIds[0];
        if (output) job.output = output;
      } else {
        const receipt = await publishCreativeMedia(actions, nodeId, data.dataUrl);
        check();
        job.output = receipt.nodeId;
      }
      job.progress = 1;
      job.status = 'completed';
      if (requestId)
        port1.postMessage({
          id: requestId,
          result: {
            taskId: id,
            output: job.output,
            group: job.group,
            ...(method === 'task.finishImageOutputs' && job.group && job.group.nodeIds.length < slots.length
              ? { partial: true }
              : {}),
          },
        });
    } catch (error) {
      job.status = 'failed';
      job.error = String(error);
      failCreativeSection(actions, id, job.error, project);
      if (valid()) actions.notify(`${manifest.name}: ${job.error}`);
      if (requestId) port1.postMessage({ id: requestId, ...creativeError(error) });
    } finally {
      release();
      if (requestId) receiptTimeout = setTimeout(closeTransport, 5000);
      setTimeout(() => jobs.delete(id), 300_000);
    }
  }
  port1.onmessage = async ({ data }) => {
    if (
      data?.method === 'task.receiptAck' &&
      receiptId &&
      data.receiptId === receiptId &&
      (job.status === 'completed' || job.status === 'failed')
    )
      return closeTransport();
    if (['complete', 'completeGroup', 'completeLayers', 'task.finishImageOutputs'].includes(data?.method)) {
      if (
        job.status !== 'running' ||
        !valid() ||
        writing.size ||
        (slots.length && !['completeLayers', 'task.finishImageOutputs'].includes(data.method)) ||
        (written.size && data.method === 'completeLayers')
      ) {
        if (data.id) port1.postMessage({ id: data.id, ...creativeError(new Error('Task session unavailable')) });
        if (!valid() && job.status === 'running') job.cancel();
        return;
      }
      await complete(data.method, data.id ? (data.payload ?? {}) : data, data.id);
      return;
    }
    if (data?.id && data?.method) {
      try {
        const result = await handleRequest(data.method, data.payload ?? {});
        port1.postMessage({ id: data.id, result });
      } catch (error) {
        port1.postMessage({ id: data.id, ...creativeError(error) });
      }
      return;
    }
    if (job.status !== 'running') return;
    if (!valid()) return job.cancel();
    if (data?.method === 'progress' && Number.isFinite(data.value)) {
      job.progress = Math.max(0, Math.min(1, data.value));
    } else if (data?.method === 'report' && typeof data.message === 'string') {
      const section = creativeSection(id, project);
      if (section)
        actions.update(section.id, { creativeTask: { ...section.creativeTask, label: data.message.slice(0, 120) } });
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
          taskId: id,
          ...sectionInput,
          focus: !recovery,
        });
      } catch (error) {
        actions.notify(t('canvas.creative.taskSectionFailed', { error: String(error) }));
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
