import test from 'node:test';
import assert from 'node:assert/strict';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('桌面 Agent 工具随官方插件和授权启停，恢复不重复注册', async context => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const { productToolCount } = await env.load('services/harnessProductTools');
  const { hasAgentTool } = await env.load('agent/core/toolRegistry');
  const base = productToolCount();
  assert.equal(hasAgentTool('canvas_prepare_editor'), false);
  assert.equal(hasAgentTool('previs_scene_read'), false);
  creativePlugins.records = ['shotloom.editor', 'shotloom.director'].map(id => ({
    enabled: true, manifest: { id, permissions: ['agent.tools'] },
  }));
  const active = productToolCount();
  assert.ok(active > base);
  assert.equal(hasAgentTool('canvas_prepare_editor'), true);
  assert.equal(hasAgentTool('previs_scene_read'), true);
  creativePlugins.records[0].enabled = false;
  creativePlugins.records[1].manifest.permissions = [];
  assert.equal(productToolCount(), base);
  creativePlugins.records[0].enabled = true;
  creativePlugins.records[1].manifest.permissions = ['agent.tools'];
  assert.equal(productToolCount(), active);
  assert.equal(productToolCount(), active);
  creativePlugins.records.push({ enabled: true, manifest: { id: 'shotloom.layers',
    permissions: ['agent.tools', 'project.storage'], agent: { skill: 'Edit layers', tools: { transform: 'Move' } } } });
  assert.equal(productToolCount(), active + 2);
  assert.equal(hasAgentTool('creative_inspect'), true);
  assert.equal(hasAgentTool('creative_edit'), true);
  creativePlugins.records.pop();
  assert.equal(productToolCount(), active);
  assert.equal(hasAgentTool('creative_edit'), false);
});
