import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pluginCapabilityErrors, modelProcessingCapabilities } from '../shared/pluginCapabilities.ts';
import { submit, poll } from '../plugin-packages/defaults/vendor.fal/runtime/index.mjs';
import { submit as submitStarRouter } from '../plugin-packages/vendor.starrouter/runtime/index.mjs';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

const manifest = JSON.parse(readFileSync('plugin-packages/defaults/vendor.fal/manifest.json', 'utf8'));
const starRouter = JSON.parse(readFileSync('plugin-packages/vendor.starrouter/manifest.json', 'utf8'));

test('StarRouter 网络错误保留阶段和错误码，不泄露凭据或重发', async (context) => {
  const capability = modelProcessingCapabilities(starRouter).find((item) => item.id === 'seedream-pro-layers');
  const processingContract = {
    capability,
    operation: starRouter.protocols.find((item) => item.id === capability.operation),
    inputs: { source: [{ type: 'image', url: 'https://example.com/input.png' }] },
    parameters: {},
  };
  const invoke = () =>
    submitStarRouter(
      { processingContract },
      { config: { baseUrl: 'https://starrouter.io/v1', apiKey: 'private-key' } },
    );
  const network = context.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error('private-key'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
    });
  });
  await assert.rejects(invoke(), (error) => {
    assert.match(error.message, /未收到 HTTP 响应.*UND_ERR_CONNECT_TIMEOUT.*重复计费/);
    assert.doesNotMatch(error.message, /private-key/);
    return true;
  });
  assert.equal(network.mock.callCount(), 1);
  network.mock.mockImplementation(async () => ({
    status: 200,
    text: async () => {
      throw new Error('terminated');
    },
  }));
  await assert.rejects(invoke(), /HTTP 200 响应读取中断/);
  assert.equal(network.mock.callCount(), 2);
});

for (const capability of modelProcessingCapabilities(starRouter).filter(
  (item) => item.capability === 'image.layerDecomposition',
)) {
  test(`StarRouter ${capability.name} 单图拆层、保留坐标并拒绝普通生图`, async (context) => {
    const local = capability.id === 'seedream-pro-layers';
    const source = local
      ? { filePath: 'plugin-packages/vendor.starrouter/icon.png' }
      : { url: 'https://example.com/input.png' };
    const contract = {
      capability,
      operation: starRouter.protocols.find((item) => item.id === capability.operation),
      inputs: { source: [{ type: 'image', ...source }] },
      parameters: local ? { prompt: '拆出文字', size: '1.5K' } : {},
    };
    const config = { baseUrl: 'https://starrouter.io/v1', apiKey: 'fixture' };
    const request = () => submitStarRouter({ processingContract: contract }, { config });
    const fetchMock = context.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(String(url), 'https://starrouter.io/volcengine/doubao/images/generations');
      assert.equal(options.headers.Authorization, 'Bearer fixture');
      const body = JSON.parse(options.body);
      assert.equal(body.layer_decomposition, true);
      assert.equal(body.model, capability.modelId);
      assert.equal(body.size, local ? '1.5K' : 'auto');
      assert.equal(body.prompt, contract.parameters.prompt);
      if (local) assert.match(body.image, /^data:image\/png;base64,/);
      else assert.equal(body.image, source.url);
      return Response.json({
        data: [
          { url: 'https://example.com/base.png', z_index: 0, size: '1024x768' },
          {
            url: 'https://example.com/text.png',
            z_index: 1,
            name: '标题',
            bounding_box: { absolute: [0, 1, 120, 80] },
          },
        ],
      });
    });
    const { result } = await request();
    assert.equal(result.outputs.layers[0].metadata.layer.zIndex, 0);
    assert.deepEqual(result.outputs.layers[1].metadata.layer.bounds, [0, 1, 120, 80]);
    fetchMock.mock.mockImplementation(async () => Response.json({ data: [{ url: 'https://example.com/single.png' }] }));
    await assert.rejects(request(), /base image/);
    contract.inputs.source = [];
    await assert.rejects(request(), /one source image/);
    assert.equal(fetchMock.mock.callCount(), 2);
  });
}

test('拆层要求明确的模型标识、单图输入、命名多图输出', () => {
  assert.deepEqual(pluginCapabilityErrors(manifest), []);
  const invalid = structuredClone(manifest);
  const model = invalid.defaultConnections[0].models.find(
    (item) => item.processingModes?.[0]?.capability === 'image.layerDecomposition',
  );
  const capability = model.processingModes[0];
  delete model.upstreamModel;
  delete model.id;
  capability.inputs[0].multiple = true;
  capability.outputs[0].multiple = false;
  assert.equal(pluginCapabilityErrors(invalid).length, 3);
});

test('模型开关按连接控制拆层，拆层入口由创作工具而非模型插件提供', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true, includeStarrouter: true });
  context.after(() => env.dispose());
  const registry = await env.load('domain/provider/plugins/ProviderPlugins');
  const actions = await env.load('domain/provider/plugins/PluginCapabilities');
  const state = structuredClone(registry.providerPluginSnapshot());
  const layers = () =>
    actions.registeredCapabilities().filter((entry) => entry.capability.capability === 'image.layerDecomposition');
  assert.equal(layers().length, 4);
  assert.equal(starRouter.processingViews?.image?.layerDecomposition, undefined);
  assert.equal(manifest.processingViews?.image?.layerDecomposition, undefined);
  for (const plugin of [starRouter, manifest]) {
    for (const connection of plugin.defaultConnections) {
      for (const model of connection.models) {
        for (const mode of model.processingModes || []) {
          if (mode.capability === 'image.layerDecomposition') assert.deepEqual(mode.surfaces, []);
        }
      }
    }
  }
  const toolbar = await env.load('utils/canvasNodeToolbar');
  const keys = new Set(layers().map(actions.actionKey));
  assert.equal(keys.size, 4);
  for (const key of keys)
    assert.equal(
      toolbar.nodeToolbarTools('image').some((tool) => tool.id === key),
      false,
    );
  const models = registry.registeredModels();
  assert.ok(!models.some((model) => model.upstreamModel === 'fal-ai/qwen-image-layered'));
  const pro = 'doubao-seedream-5-0-pro-260628';
  assert.deepEqual(
    models.find((model) => model.upstreamModel === pro).modes.map((mode) => mode.id),
    ['text-to-image', 'image-to-image'],
  );
  const connection = state.connections.find((item) => item.id === 'starrouter');
  const second = structuredClone(connection);
  second.id = 'connection.second';
  state.connections.push(second);
  connection.models.find((model) => model.upstreamModel === pro).enabled = false;
  registry.setProviderPluginSnapshot(state);
  assert.deepEqual(
    actions.capabilityConnections('vendor.starrouter', pro).map((item) => item.id),
    [second.id],
  );
  const key = layers().find((entry) => entry.modelId === pro).key;
  const project = { nodes: [{ id: 'image', type: 'imageGeneration', filePath: '/image.png' }] };
  const prepare = (connectionId) =>
    actions.preparePluginAction({ key, connectionId, inputs: { source: ['image'] } }, project);
  assert.equal(prepare(connection.id).ready, false);
  assert.equal(prepare(second.id).ready, true);
  second.enabled = false;
  registry.setProviderPluginSnapshot(state);
  assert.ok(!layers().some((entry) => entry.modelId === pro));
  for (const plugin of state.plugins) plugin.enabled = false;
  registry.setProviderPluginSnapshot(state);
  assert.equal(layers().length, 0);
  for (const key of keys)
    assert.equal(
      toolbar.nodeToolbarTools('image').some((tool) => tool.id === key),
      false,
    );
});

for (const capability of modelProcessingCapabilities(manifest).filter(
  (item) => item.capability === 'image.layerDecomposition',
))
  test(`${capability.name} 按提交模型轮询并独立归档`, async (context) => {
    const env = await createRendererEnv({ storage: new Map(), withWindow: true });
    context.after(() => env.dispose());
    const { store } = await env.load('store/projectStore');
    const { desktopApi } = await env.load('services/desktopApi');
    const { archiveGeneratedOutput } = await env.load('services/generatedResultArchive');
    const source = { id: 'source', type: 'imageGeneration', x: 0, y: 0 };
    store.project.nodes = [source];
    store.project.edges = [];
    const contract = {
      capability,
      reference: { id: manifest.id, version: manifest.version },
      operation: manifest.protocols.find((item) => item.id === capability.operation),
      inputs: { source: [{ nodeId: source.id, url: 'https://example.com/input.png' }] },
      parameters: Object.fromEntries(
        capability.parameters.filter((item) => item.default !== undefined).map((item) => [item.id, item.default]),
      ),
    };
    const images = ['base', 'subject'].map((name) => ({ url: `https://example.com/${name}.png` }));
    const detailed = capability.id === 'seedream-layerize';
    const response = detailed
      ? {
          images,
          layers: [
            { image: images[0], z_index: 0 },
            { image: images[1], z_index: 1, name: '蜗牛', bounding_box: { absolute: [1, 2, 3, 4] } },
          ],
        }
      : { images };
    const config = { baseUrl: 'https://queue.fal.run', apiKey: 'test' };
    context.mock.method(globalThis, 'fetch', async (url, options) => {
      if (options.method === 'POST') {
        assert.equal(url, `${config.baseUrl}/${capability.modelId}`);
        assert.deepEqual(JSON.parse(options.body), {
          ...contract.parameters,
          image_url: contract.inputs.source[0].url,
          output_format: 'png',
        });
        return Response.json({ request_id: 'test-id' });
      }
      const endpoint = detailed ? 'bytedance/seedream' : 'fal-ai/qwen-image-layered';
      const resultUrl = `${config.baseUrl}/${endpoint}/requests/test-id`;
      if (url === `${resultUrl}/status`) return Response.json({ status: 'COMPLETED' });
      assert.equal(url, resultUrl);
      return Response.json(response);
    });
    const { remoteTaskId } = await submit({ processingContract: contract }, { config });
    const result = await poll({ processingContract: contract, remoteTaskId }, { config });
    assert.equal(result.result.outputs.layers.length, 2);
    context.mock.method(desktopApi.file, 'downloadUrlToProject', async (url) => ({
      path: `/sample/${url.split('/').at(-1)}`,
    }));
    const section = { id: 'section', type: 'canvasSection', x: 1800, y: 300, canvasWidth: 1536, canvasHeight: 493 };
    store.project.nodes.push(section);
    const task = { id: 'task', layerSectionId: section.id, requestPayload: { processingContract: contract } };
    const { resultNodes } = await archiveGeneratedOutput({
      project: store.project,
      task,
      node: { id: 'processing', type: 'pluginProcessing', title: capability.name },
      output: { files: result.result.outputs.layers },
    });
    assert.equal(resultNodes.length, 2);
    assert.ok(resultNodes.every((node) => node.canvasSectionId === section.id));
    assert.equal(resultNodes[0].x, section.x + 32);
    assert.equal(resultNodes[0].y, section.y + 56);
    assert.ok(resultNodes[1].x > resultNodes[0].x);
    assert.ok(store.project.edges.every((edge) => edge.data.skipTaskInput));
    assert.equal(resultNodes[1].imageLayer.modelId, capability.modelId);
    assert.equal(resultNodes[0].imageLayer.zIndex, detailed ? 0 : undefined);
    assert.deepEqual(resultNodes[1].imageLayer.bounds, detailed ? [1, 2, 3, 4] : undefined);
    if (detailed) assert.equal(resultNodes[1].title, '蜗牛');
  });
