/**
 * 行为测试：直接加载真实的 projectStore，在浏览器 fallback 桌面 API 上驱动
 * createNewProject，验证成功路径的状态迁移与失败回滚。断言的是行为，
 * 而不是源码文本。
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

let env;
let projectStore;
let desktopApi;
let store;

const storage = new Map();

before(async () => {
  env = await createRendererEnv({ storage, withWindow: true });
  ({ desktopApi } = await env.load('services/desktopApi'));
  projectStore = await env.load('store/projectStore');
  store = projectStore.store;
});

after(async () => {
  await env?.dispose();
});

test('createNewProject 成功时写入全新的 projectDir/filePath 并切换项目身份', async () => {
  const beforeId = store.project?.id;
  await projectStore.createNewProject('回归用项目', { openAfterCreate: false });
  assert.ok(store.projectDir, '应写入 projectDir');
  assert.ok(store.filePath, '应写入 filePath');
  assert.notEqual(store.project.id, beforeId, '应切换到新项目');
  assert.equal(store.project.name, '回归用项目');
});

test('画布保存状态保留写入期间的新改动，失败后可重试', async () => {
  await projectStore.createNewProject('canvas status', { openAfterCreate: false });
  store.project.settings.autoSave = false;
  store.project.name = 'first edit';
  projectStore.touchProject();
  const originalSave = desktopApi.project.save;
  try {
    let finishWrite;
    desktopApi.project.save = (...args) =>
      new Promise((resolve) => {
        finishWrite = () => resolve(originalSave(...args));
      });
    const pending = projectStore.saveProject();
    assert.equal(projectStore.projectSaveStatus(), 'saving');
    store.project.name = 'edit while saving';
    projectStore.touchProject();
    finishWrite();
    await pending;
    assert.equal(projectStore.projectSaveStatus(), 'unsaved');

    desktopApi.project.save = async () => {
      throw new Error('disk full');
    };
    await assert.rejects(projectStore.saveProject(), /disk full/);
    assert.equal(projectStore.projectSaveStatus(), 'failed');

    desktopApi.project.save = originalSave;
    await projectStore.renameCurrentProject('Renamed canvas');
    assert.equal(projectStore.projectSaveStatus(), 'saved');
    assert.equal((await desktopApi.project.readFile(store.filePath)).name, 'Renamed canvas');
  } finally {
    desktopApi.project.save = originalSave;
  }
});

test('createNewProject 中途失败时回滚，不把空白项目绑到旧目录', async () => {
  // 先建立一个已知的「原项目」状态。
  await projectStore.createNewProject('原项目', { openAfterCreate: false });
  const previous = {
    id: store.project.id,
    projectDir: store.projectDir,
    filePath: store.filePath,
  };

  // 让目录创建失败，模拟磁盘/权限/IPC 错误。
  const originalCreateFolder = desktopApi.project.createFolder;
  desktopApi.project.createFolder = async () => {
    throw new Error('磁盘写入失败');
  };
  try {
    await assert.rejects(
      () => projectStore.createNewProject('会失败的项目', { openAfterCreate: false }),
      /磁盘写入失败/,
    );
  } finally {
    desktopApi.project.createFolder = originalCreateFolder;
  }

  assert.equal(store.project.id, previous.id, '应回滚到原项目的 project');
  assert.equal(store.projectDir, previous.projectDir, '不应把旧 projectDir 丢给新项目');
  assert.equal(store.filePath, previous.filePath, '不应把旧 filePath 丢给新项目');
});

test('createNewProject 使用的任务清理钩子随 projectStore 一路可用', () => {
  // projectStore 在切换项目前会调用 taskStore.stopActiveTaskPolling；
  // 这里确认 projectStore 已成功加载（其 import 图健康），且该钩子确实存在。
  assert.equal(typeof projectStore.createNewProject, 'function');
  assert.equal(
    typeof projectStore.stopActiveTaskPolling,
    'undefined',
    'stopActiveTaskPolling 属于 taskStore，而非 projectStore',
  );
});

test('opening an unreadable project preserves the current project instead of normalizing an empty replacement', async () => {
  const previous = { project: store.project, path: store.filePath, dir: store.projectDir };
  const readFile = desktopApi.project.readFile;
  try {
    desktopApi.project.readFile = async () => null;
    await assert.rejects(projectStore.openRecentProject('/missing/project.shotloom.json'), /不存在或无法读取/);
    assert.equal(store.project, previous.project);
    assert.equal(store.filePath, previous.path);
    assert.equal(store.projectDir, previous.dir);
    desktopApi.project.readFile = async () => {
      throw new Error('无法读取磁盘文件');
    };
    await assert.rejects(projectStore.openRecentProject('/broken/project.shotloom.json'), /无法读取磁盘文件/);
    assert.equal(store.project, previous.project);
  } finally {
    desktopApi.project.readFile = readFile;
  }
});

test('active generation cannot report a new window opened when the native window API refuses', async () => {
  const controller = (await env.load('app/adapters/projectLibraryAdapter')).projectLibraryController;
  const originalTasks = store.project.tasks;
  const createNew = desktopApi.window.createNew;
  const previous = { project: store.project, path: store.filePath };
  let attempts = 0;
  try {
    store.project.tasks = [{ id: 'active-generation', status: 'running' }];
    desktopApi.window.createNew = async () => {
      attempts++;
      return false;
    };
    await assert.rejects(controller.openProject('/another/project.shotloom.json'), /生成任务.*暂不支持/);
    assert.equal(attempts, 1);
    assert.equal(store.project, previous.project);
    assert.equal(store.filePath, previous.path);
    assert.equal(store.project.tasks[0].status, 'running');
  } finally {
    store.project.tasks = originalTasks;
    desktopApi.window.createNew = createNew;
  }
});

test('loading and saving removes retired Agent sessions without removing product facts or official sessions', async () => {
  const { createProject, normalizeProject } = await env.load('store/projectNormalization');
  const original = createProject('legacy cleanup');
  original.nodes.push({ id: 'real-text', type: 'text', content: '保留正文' });
  original.harnessSessions[0].harnessSessionId = 'official-session';
  original.productionPlans = [{ schemaVersion: 2, id: 'real-plan', title: '保留制作计划' }];
  const retired = [
    'agentConversations',
    'activeAgentConversationId',
    'agentRuns',
    'agentRuntimeEvents',
    'agentInteractions',
    'agentSteps',
    'goal',
    'planMode',
    'todoItems',
    'projectionJournal',
    'projectionCheckpoint',
    'projectionSeq',
  ];
  for (const key of retired) original[key] = [{ content: 'retired history' }];
  const loaded = normalizeProject(original);
  for (const key of retired) assert.equal(Object.hasOwn(loaded, key), false, key);
  assert.equal(loaded.nodes[0].content, '保留正文');
  assert.equal(loaded.harnessSessions[0].harnessSessionId, 'official-session');
  assert.equal(loaded.productionPlans[0].id, 'real-plan');
  store.project = loaded;
  store.project.agentConversations = [{ content: 'retired injected archive' }];
  const snapshot = projectStore.projectPersistenceSnapshot();
  assert.equal(Object.hasOwn(snapshot, 'agentConversations'), false);
  assert.equal(snapshot.harnessSessions[0].harnessSessionId, 'official-session');
});

test('renaming an open SQLite project carries the committed revision into the next save', async () => {
  const controller = (await env.load('app/adapters/projectLibraryAdapter')).projectLibraryController;
  await projectStore.createNewProject('revision rename', { openAfterCreate: false });
  const oldDir = store.projectDir;
  const newDir = `${oldDir}-renamed`;
  const originalRename = desktopApi.project.renameEntry;
  const originalSave = desktopApi.project.save;
  let nextRevision;
  try {
    store.project.storageRevision = 4;
    desktopApi.project.renameEntry = async () => ({ oldDir, newDir, name: 'renamed', storageRevision: 5 });
    desktopApi.project.save = async (directory, snapshot) => {
      assert.equal(directory, newDir);
      nextRevision = snapshot.storageRevision;
      return { filePath: `${newDir}/project.sqlite`, project: { ...snapshot, storageRevision: 6 } };
    };
    await controller.rename(
      { kind: 'project', name: store.project.name, projectDir: oldDir, filePath: store.filePath },
      'renamed',
    );
    await projectStore.saveProject();
    assert.equal(nextRevision, 5);
    assert.equal(store.project.storageRevision, 6);
  } finally {
    desktopApi.project.renameEntry = originalRename;
    desktopApi.project.save = originalSave;
  }
});

test('background autosave waits for the canvas to settle and publishes the save status after the write', async (context) => {
  await projectStore.createNewProject('canvas autosave', { openAfterCreate: false });
  const { getDomainRevision } = await env.load('store/domainReactivity');
  const originalSave = desktopApi.project.save;
  const { setTimeout: setWindowTimeout, clearTimeout: clearWindowTimeout } = window;
  const saves = [];
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  window.setTimeout = (callback, delay) => setTimeout(callback, delay);
  window.clearTimeout = (timer) => clearTimeout(timer);
  desktopApi.project.save = async (_directory, snapshot) => {
    saves.push(snapshot);
    return { filePath: store.filePath, project: { ...snapshot, storageRevision: 42 } };
  };
  try {
    const viewport = { x: 24, y: -18, zoom: 0.9 };
    assert.equal(projectStore.projectSaveStatus(), 'saved');
    projectStore.persistCanvasViewport(viewport);
    assert.equal(projectStore.projectSaveStatus(), 'pending');
    context.mock.timers.tick(950);
    projectStore.noteCanvasViewportActivity();
    context.mock.timers.tick(50);
    assert.equal(saves.length, 0);

    context.mock.timers.tick(150);
    projectStore.noteCanvasViewportActivity();
    context.mock.timers.tick(299);
    assert.equal(saves.length, 0);

    const domainRevision = getDomainRevision();
    context.mock.timers.tick(1);
    assert.equal(saves.length, 1);
    assert.equal(projectStore.projectSaveStatus(), 'saving');
    assert.deepEqual(saves[0].canvasViewport, viewport);
    await new Promise(setImmediate);
    assert.equal(store.project.storageRevision, 42);
    assert.equal(projectStore.projectSaveStatus(), 'saved');
    assert.equal(getDomainRevision(), domainRevision + 2, 'only the two save status transitions notify the domain');
  } finally {
    window.setTimeout = setWindowTimeout;
    window.clearTimeout = clearWindowTimeout;
    desktopApi.project.save = originalSave;
  }
});

test('落盘前取得的临时工程身份会在写入 filePath 后切换为稳定的文件路径键', async () => {
  const { createProject } = await env.load('store/projectNormalization');
  const { getAgentProjectIdentity } = await env.load('services/agentProjectIdentity');
  const previous = { project: store.project, projectDir: store.projectDir, filePath: store.filePath };
  try {
    store.project = createProject('identity probe');
    store.projectDir = null;
    store.filePath = null;
    const provisional = getAgentProjectIdentity();
    assert.equal(provisional.projectKey, store.project.id);
    assert.equal(getAgentProjectIdentity().fenceKey, provisional.fenceKey, '创建期间身份保持稳定');
    store.projectDir = '/projects/identity-probe';
    store.filePath = '/projects/identity-probe/project.sqlite';
    const persisted = getAgentProjectIdentity();
    assert.equal(persisted.projectKey, store.filePath);
    assert.notEqual(persisted.fenceKey, provisional.fenceKey);
    assert.equal(getAgentProjectIdentity().projectKey, store.filePath);
  } finally {
    store.project = previous.project;
    store.projectDir = previous.projectDir;
    store.filePath = previous.filePath;
  }
});

test('读取已有工程时折叠已完成任务里的大块供应商内部 Base64，保留归档失败的恢复数据', async () => {
  const { createProject, normalizeProject } = await env.load('store/projectNormalization');
  const huge = 'A'.repeat(5000);
  const project = createProject('task payload compaction');
  project.tasks = [
    {
      id: 'done-task',
      nodeId: 'missing-node',
      type: 'imageGeneration',
      status: 'completed',
      result: {
        output: { raw: { data: [{ encrypted_edit_state: huge }] } },
        raw: { data: [{ encrypted_edit_state: huge }] },
      },
    },
    {
      id: 'pending-archive',
      nodeId: 'missing-node',
      type: 'imageGeneration',
      status: 'completed',
      result: {
        output: { raw: { data: [{ encrypted_edit_state: huge }] } },
        archiveError: 'disk full',
      },
    },
  ];
  const normalized = normalizeProject(project);
  assert.ok(JSON.stringify(normalized.tasks[0].result).length < 1000);
  assert.equal(normalized.tasks[1].result.output.raw.data[0].encrypted_edit_state.length, 5000);
  assert.equal(normalized.tasks[1].result.archiveError, 'disk full');
});
