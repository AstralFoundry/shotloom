import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRendererEnv } from '../../tests/helpers/rendererSsr.mjs';

async function setup(t) {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  t.after(() => env.dispose());
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  creativePlugins.records = [{ enabled: true, digest: 'a'.repeat(64), bytes: 0, manifest }];
  const previous = globalThis.window;
  const listeners = new Set();
  let messages = [];
  const peer = { postMessage: (data, origin) => messages.push({ data, origin }) };
  const origin = `shotloom-plugin://${'a'.repeat(64)}`;
  const frame = { src: `${origin}/index.html`, contentWindow: peer };
  const window = {
    ...previous,
    location: { origin: 'https://shotloom.test' },
    parent: peer,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  globalThis.window = window;
  t.after(() => {
    globalThis.window = previous;
  });
  const receive = (data, source = peer, eventOrigin = origin) => {
    for (const listener of listeners) listener({ data, source, origin: eventOrigin });
  };
  const bridge = await env.load('app/adapters/previsBridge');
  return { env, bridge, creativePlugins, manifest, frame, origin, peer, receive, messages, listeners };
}

test('导演台按插件清单声明协议，地址使用插件入口且不保留内置兜底', async (t) => {
  const context = await setup(t);
  const { previsWorldFrameSrc, previsCardSrc, sendPrevisScene } = context.bridge;
  const origin = context.origin;
  assert.equal(
    previsWorldFrameSrc('a&b', 'light', `${origin}/index.html`),
    `${origin}/index.html?instanceId=a%26b&theme=light`,
  );
  assert.equal(
    previsCardSrc('a&b', 'en-US', `${origin}/card.html`),
    `${origin}/card.html?instanceId=a%26b&locale=en-US`,
  );
  const scene = { id: 'scene', objects: [], shots: [], cameras: [], lights: [] };
  sendPrevisScene(context.frame, scene);
  assert.equal(context.messages[0].origin, origin);
  assert.equal(context.messages[0].data.type, 'shotloom:previs-scene');
  const source = readFileSync(new URL('../../renderer/src/app/adapters/previsBridge.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /previs-world-app|legacyWorkspaceProtocol/);
  assert.match(source, /creativeBindingPlugin\('threeDDirector'\)\?\.manifest\.workspaceBridge/);
  assert.match(source, /entry: string/);
});

test('插件声明协议缺失时不发送导演台消息', async (t) => {
  const context = await setup(t);
  context.creativePlugins.records = [
    { enabled: true, digest: 'a'.repeat(64), bytes: 0, manifest: { ...context.manifest, workspaceBridge: undefined } },
  ];
  context.bridge.sendPrevisScene(context.frame, { id: 'scene', objects: [], shots: [], cameras: [], lights: [] });
  assert.equal(context.messages.length, 0);
});

test('export receipts wait for the real canvas result and return failures', async (t) => {
  const context = await setup(t);
  let finish;
  const completed = new Promise((resolve) => {
    finish = resolve;
  });
  const dispose = context.bridge.subscribePrevisWorld(() => context.frame, {
    onReady() {},
    onSceneChanged() {},
    onAddPrompt() {},
    onAddToCanvas() {},
    onFlush() {},
    onCaptures: () => completed,
  });
  t.after(dispose);
  context.receive({
    type: 'shotloom:previs-captures',
    payload: {
      requestId: 'export-1',
      captures: [{ dataUrl: 'data:image/png;base64,AA==', fileName: 'frame.png' }],
    },
  });
  await Promise.resolve();
  assert.equal(context.messages.length, 0);
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(context.messages[0].data.payload, { requestId: 'export-1', ok: true });
  context.receive({ type: 'shotloom:previs-add-canvas', payload: { requestId: 'invalid' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(context.messages[1].data.payload.ok, false);
  assert.equal(context.messages[1].data.payload.requestId, 'invalid');
});

test('a project save failure is returned to the workbench instead of confirming saved', async (t) => {
  const context = await setup(t);
  const dispose = context.bridge.subscribePrevisWorld(() => context.frame, {
    onReady() {},
    onSceneChanged() {},
    onAddPrompt() {},
    onAddToCanvas() {},
    onCaptures() {},
    onFlush: async () => {
      throw new Error('project save failed');
    },
  });
  t.after(dispose);
  context.receive({ type: 'shotloom:previs-flush', payload: { requestId: 'save-1' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(context.messages[0].data.payload, {
    requestId: 'save-1',
    ok: false,
    error: 'project save failed',
  });
});

test('domain proxies are serialized before crossing the iframe boundary', async (t) => {
  const context = await setup(t);
  const scene = new Proxy({ id: 'scene', objects: [] }, {});
  context.bridge.sendPrevisScene(context.frame, scene);
  assert.deepEqual(structuredClone(context.messages[0].data).payload.scene, { id: 'scene', objects: [] });
});
