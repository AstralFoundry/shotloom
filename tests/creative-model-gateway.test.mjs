import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('创作工具模型网关列出可用模型并复用规划、生图和原生拆层契约', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true, includeStarrouter: true });
  context.after(() => env.dispose());
  const { settingsStore } = await env.load('store/settingsStore');
  settingsStore.providerConfigs = {
    starrouter: { apiKey: 'fixture', baseUrl: 'https://starrouter.io/v1' },
    fal: { apiKey: 'fixture' },
  };
  const { desktopApi } = await env.load('services/desktopApi');
  const png = readFileSync('plugin-packages/vendor.starrouter/icon.png');
  const bytes = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength);
  const base64 = png.toString('base64');
  context.mock.method(desktopApi.file, 'readArrayBuffer', async () => bytes);
  const chatCalls = [];
  const imageCalls = [];
  context.mock.method(desktopApi.model, 'chatCompletion', async (body) => {
    chatCalls.push(body);
    return { choices: [{ message: { content: '{"layers":[]}' } }] };
  });
  context.mock.method(desktopApi.model, 'imageGeneration', async (body) => {
    imageCalls.push(body);
    return { data: [{ b64_json: base64 }] };
  });
  const providerCalls = [];
  context.mock.method(desktopApi.providerPlugins, 'call', async ({ method, input, timeoutMs }) => {
    assert.equal(method, 'submit');
    assert.equal(timeoutMs, 600_000);
    providerCalls.push(input);
    return {
      status: 'completed',
      result: {
        outputs: {
          layers: [
            {
              b64Json: base64,
              name: 'foreground.png',
              mimeType: 'image/png',
              metadata: { layer: { name: '前景', zIndex: 1, width: 16, height: 16, bounds: [0, 0, 16, 16] } },
            },
          ],
        },
      },
    };
  });
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  store.project = createProject('Gateway');
  store.project.nodes.push({
    id: 'source',
    type: 'imageGeneration',
    x: 0,
    y: 0,
    title: 'source',
    filePath: '/tmp/source.png',
    mimeType: 'image/png',
  });
  const { createCreativeHostSession } = await env.load('services/creativePluginHost');
  const session = createCreativeHostSession({
    nodeId: 'source',
    permissions: ['models.read', 'models.invoke'],
    assertActive: () => {},
    projectDirectory: () => '/tmp/project',
  });
  context.after(() => session.dispose());

  const catalog = await session.invoke('models.list', {});
  assert.ok(catalog.planners.some((model) => model.id === 'starrouter-deepseek-flash'));
  assert.ok(catalog.images.some((model) => model.id === 'starrouter-seedream-5-0-pro'));
  assert.ok(
    catalog.layers.some(
      (layer) => layer.key === 'plugin:vendor.starrouter:seedream-pro-layers' && layer.connectionId === 'starrouter',
    ),
  );
  assert.ok(
    catalog.layers.some((layer) => layer.key === 'plugin:vendor.fal:qwen-layered' && layer.connectionId === 'fal'),
  );

  const text = await session.invoke('models.text', {
    model: 'starrouter-deepseek-flash',
    prompt: 'plan this',
    requestId: 'plan-1',
  });
  assert.equal(text.text, '{"layers":[]}');
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].model, 'deepseek-flash');

  const generated = await session.invoke('models.image', {
    model: 'starrouter-seedream-5-0-pro',
    prompt: 'split this',
  });
  assert.equal(generated.files.length, 1);
  assert.match(generated.files[0].dataUrl, /^data:image\/png;base64,/);
  assert.equal(imageCalls.length, 1);
  assert.equal(imageCalls[0].model, 'doubao-seedream-5-0-pro-260628');

  const layers = await session.invoke('models.layerDecompose', {
    key: 'plugin:vendor.starrouter:seedream-pro-layers',
    connectionId: 'starrouter',
    prompt: '拆出前景',
    requestId: 'layer-request-1',
  });
  assert.equal(providerCalls[0].submissionId, 'layer-request-1');
  assert.equal(layers.files.length, 1);
  assert.match(layers.files[0].dataUrl, /^data:image\/png;base64,/);
  assert.equal(layers.files[0].metadata.layer.name, '前景');
  assert.equal(layers.files[0].metadata.layer.zIndex, 1);
});
