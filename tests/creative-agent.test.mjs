import test from 'node:test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('剪辑和导演台仅在插件完整提供节点入口时开放，不重复注册', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { creativePlugins, nativeNodeAvailable, creativeNodePlugins, creativeBindingEntry } =
    await env.load('store/creativePluginStore');
  for (const [folder, type] of [
    ['editor', 'clipStudio'],
    ['director', 'threeDDirector'],
  ]) {
    const manifest = JSON.parse(
      await readFile(new URL(`../creative-plugins/${folder}/manifest.json`, import.meta.url), 'utf8'),
    );
    creativePlugins.records = [{ manifest, enabled: false }];
    assert.equal(nativeNodeAvailable(type), false);
    creativePlugins.records = [{ manifest, enabled: true, digest: 'abc' }];
    assert.equal(nativeNodeAvailable(type), true);
    assert.equal(creativeNodePlugins().length, 0);
    assert.equal(creativeBindingEntry(type, 'node'), `shotloom-plugin://abc/${manifest.entries.node}`);
    creativePlugins.records = [{ manifest: { ...manifest, canvasNodeTypes: [] }, enabled: true }];
    assert.equal(creativeBindingEntry(type, 'node'), null);
    for (const key of ['node', 'workspace', 'layout', 'styles']) {
      const entries = { ...manifest.entries };
      delete entries[key];
      creativePlugins.records = [{ manifest: { ...manifest, entries }, enabled: true }];
      assert.equal(nativeNodeAvailable(type), false, key);
    }
  }
});

test('同一插件不同节点只允许各自声明的 Agent 操作', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const { store } = await env.load('store/projectStore');
  const { getAgentProjectIdentity } = await env.load('services/agentProjectIdentity');
  const { registerCreativeTools } = await env.load('agent/tools/creativeTools');
  const { allAgentTools } = await env.load('agent/core/toolRegistry');
  const id = 'studio.notes';
  creativePlugins.records = [
    {
      enabled: true,
      manifest: {
        id,
        schema: 1,
        entries: { node: 'default.html' },
        permissions: ['agent.tools', 'project.storage'],
        agent: { skill: 'Notes', tools: { rename: 'Rename', move: 'Move' } },
        contributes: { nodes: [{ id: 'note', agentTools: ['rename'] }, { id: 'board' }] },
      },
    },
  ];
  store.project.nodes = ['note', 'board', ''].map((nodeType) => ({
    id: nodeType || 'default',
    type: 'creative',
    creative: { id, nodeType, schema: 1, revision: 0, state: {} },
  }));
  const { projectKey, instanceId, generation } = getAgentProjectIdentity();
  const session = { projectKey, projectInstanceId: instanceId, projectGeneration: generation };
  registerCreativeTools();
  const inspect = allAgentTools().find((tool) => tool.id === 'creative_inspect');
  const edit = allAgentTools().find((tool) => tool.id === 'creative_edit');
  assert.deepEqual((await inspect.execute({ nodeId: 'note' }, session)).tools, { rename: 'Rename' });
  await assert.rejects(
    edit.execute({ nodeId: 'note', method: 'move', revision: 0 }, session),
    /Unknown plugin operation/,
  );
  await assert.rejects(inspect.execute({ nodeId: 'board' }, session), /No Agent operations/);
  assert.deepEqual(Object.keys((await inspect.execute({ nodeId: 'default' }, session)).tools), ['rename', 'move']);
});

test('桌面 Agent 工具随官方插件和授权启停，恢复不重复注册', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const { productToolCount } = await env.load('services/harnessProductTools');
  const { hasAgentTool } = await env.load('agent/core/toolRegistry');
  const manifest = async (folder) =>
    JSON.parse(await readFile(new URL(`../creative-plugins/${folder}/manifest.json`, import.meta.url), 'utf8'));
  const catalog = async (folder) =>
    JSON.parse(await readFile(new URL(`../creative-plugins/${folder}/ui/agent-tools.json`, import.meta.url), 'utf8'));
  const [editorManifest, directorManifest, editorCatalog, directorCatalog] = await Promise.all([
    manifest('editor'),
    manifest('director'),
    catalog('editor'),
    catalog('director'),
  ]);
  const base = productToolCount();
  assert.equal(hasAgentTool('canvas_prepare_editor'), false);
  assert.equal(hasAgentTool('previs_scene_read'), false);
  creativePlugins.records = [
    { enabled: true, digest: 'editor-digest', bytes: 0, manifest: editorManifest, agentTools: editorCatalog },
    { enabled: true, digest: 'director-digest', bytes: 0, manifest: directorManifest, agentTools: directorCatalog },
  ];
  const active = productToolCount();
  assert.ok(active > base + 300);
  assert.equal(hasAgentTool('canvas_prepare_editor'), true);
  assert.equal(hasAgentTool('previs_scene_read'), true);
  assert.equal(hasAgentTool('video_project_export'), true);
  creativePlugins.records[0].enabled = false;
  creativePlugins.records[1].manifest.permissions = [];
  assert.equal(productToolCount(), base);
  creativePlugins.records[0].enabled = true;
  creativePlugins.records[1].manifest.permissions = ['agent.tools'];
  assert.equal(productToolCount(), active);
  assert.equal(productToolCount(), active);
  creativePlugins.records.push({
    enabled: true,
    digest: 'layers-digest',
    bytes: 0,
    manifest: {
      id: 'shotloom.layers',
      schema: 1,
      permissions: ['agent.tools', 'project.storage'],
      agent: { skill: 'Edit layers', tools: { transform: 'Move' } },
    },
  });
  assert.equal(productToolCount(), active + 2);
  assert.equal(hasAgentTool('creative_inspect'), true);
  assert.equal(hasAgentTool('creative_edit'), true);
  creativePlugins.records.pop();
  assert.equal(productToolCount(), active);
  assert.equal(hasAgentTool('creative_edit'), false);
});
