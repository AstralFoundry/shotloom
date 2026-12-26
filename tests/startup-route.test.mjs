import assert from 'node:assert/strict';
import test from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('启动恢复上次工程时停留在项目库，显式打开工程才进入画布', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  const projectStore = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  const { store } = projectStore;

  const saved = createProject('上次的工程');
  const filePath = '/projects/startup/project.sqlite';
  const original = {
    getWindowProjectDir: desktopApi.project.getWindowProjectDir,
    readFile: desktopApi.project.readFile,
  };
  desktopApi.project.getWindowProjectDir = async () => '/projects/startup';
  desktopApi.project.readFile = async (path) => {
    assert.equal(path, filePath);
    return JSON.parse(JSON.stringify(saved));
  };
  try {
    store.route = 'creation';
    const loaded = await projectStore.loadBoundWindowProject();
    assert.equal(loaded, true);
    assert.equal(store.filePath, filePath);
    assert.equal(store.projectDir, '/projects/startup');
    assert.equal(store.project.name, '上次的工程');
    assert.equal(store.route, 'projects', '启动恢复后停留在项目库，而不是直接回到画布');

    await projectStore.openRecentProject(filePath);
    assert.equal(store.route, 'creation', '用户主动打开工程后进入画布');
  } finally {
    desktopApi.project.getWindowProjectDir = original.getWindowProjectDir;
    desktopApi.project.readFile = original.readFile;
  }
});
