import test from 'node:test';
import assert from 'node:assert/strict';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('宿主能力按清单权限开放，未知能力与失活会话被拒绝', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { createCreativeHostSession } = await env.load('services/creativePluginHost');
  let active = true;
  const session = createCreativeHostSession({
    nodeId: 'node-1',
    permissions: [],
    assertActive: () => {
      if (!active) throw new Error('inactive');
    },
    projectDirectory: () => '/tmp/project',
  });
  await assert.rejects(session.invoke('storage.get', { key: 'k' }), /Missing plugin permission: project.storage/);
  await assert.rejects(session.invoke('media.listIncoming', {}), /Missing plugin permission: assets.read/);
  await assert.rejects(
    session.invoke('media.fetch', { url: 'https://example.com/a.png' }),
    /Missing plugin permission: assets.create/,
  );
  await assert.rejects(
    session.invoke('nativeExport.start', { settings: {} }),
    /Missing plugin permission: native.export/,
  );
  await assert.rejects(session.invoke('models.list', {}), /Missing plugin permission: models.read/);
  await assert.rejects(
    session.invoke('models.text', { model: 'm', prompt: 'p' }),
    /Missing plugin permission: models.invoke/,
  );
  await assert.rejects(session.invoke('unknown.method', {}), /Unsupported SDK method/);
  const allowed = createCreativeHostSession({
    nodeId: 'node-1',
    permissions: ['project.storage'],
    assertActive: () => {
      if (!active) throw new Error('inactive');
    },
    projectDirectory: () => '/tmp/project',
  });
  active = false;
  await assert.rejects(allowed.invoke('storage.get', { key: 'k' }), /inactive/);
  await allowed.dispose();
  await session.dispose();
});
