import assert from 'node:assert/strict';
import test from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('拆图层保持原始像素位置和透明度，背景与主体互补', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { isolateLayer } = await env.load('app/adapters/canvas/imageLayerActions');
  const map = { width: 2, height: 1, labels: Uint16Array.of(1, 0) };
  const pixels = Uint8ClampedArray.of(1, 2, 3, 128, 4, 5, 6, 255, 7, 8, 9, 255, 0, 0, 0, 0);
  const foreground = pixels.slice();
  const background = pixels.slice();
  assert.equal(isolateLayer(foreground, 4, 1, map, 1), true);
  assert.equal(isolateLayer(background, 4, 1, map, 0), true);
  assert.deepEqual(foreground.slice(0, 8), pixels.slice(0, 8));
  assert.deepEqual(foreground.slice(8), new Uint8ClampedArray(8));
  assert.deepEqual(background.slice(0, 8), new Uint8ClampedArray(8));
  assert.deepEqual(background.slice(8), pixels.slice(8));
  assert.equal(isolateLayer(pixels, 4, 1, map, 2), false);
});

test('图层导出只创建所选素材，写入失败清理临时文件，不修改原图', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { saveImageLayers } = await env.load('app/adapters/canvas/imageLayerActions');
  const { desktopApi } = await env.load('services/desktopApi');
  const { store } = await env.load('store/projectStore');
  const { addNode } = await env.load('store/nodeStore');
  store.projectDir = '/sample-project';
  const source = addNode('imageGeneration');
  source.filePath = '/sample-project/assets/original.png';
  const layers = [1, 2, 0].map((id) => ({ id, name: `Layer ${id}`, selected: id !== 2 }));
  const save = () => saveImageLayers(source.id, source.filePath, 640, 360, layers, () => 'data:image/png;base64,AAAA');
  const trash = context.mock.method(desktopApi.file, 'trash', async () => {});
  const write = context.mock.method(desktopApi.file, 'saveDataUrlToProject', async (_, name) => {
    if (name.endsWith('-0.png')) throw new Error('write failed');
    return { path: '/sample-project/assets/temp.png' };
  });
  const count = store.project.nodes.length;
  await assert.rejects(save(), /write failed/);
  assert.equal(trash.mock.calls[0].arguments[0], '/sample-project/assets/temp.png');
  assert.equal(store.project.nodes.length, count);
  write.mock.mockImplementation(async (_, name) => ({ path: `/sample-project/assets/${name}` }));
  const ids = await save();
  assert.equal(ids.length, 2);
  const outputs = store.project.nodes.filter((node) => ids.includes(node.id));
  assert.deepEqual(
    outputs.map((node) => node.title),
    ['Layer 1', 'Layer 0'],
  );
  assert.notEqual(outputs[0].filePath, outputs[1].filePath);
  assert.equal(source.filePath, '/sample-project/assets/original.png');
  assert.equal(
    store.project.edges.filter(
      (edge) => edge.source === source.id && ids.includes(edge.target) && edge.data.skipTaskInput,
    ).length,
    2,
  );
  assert.equal(store.project.tasks.length, 0);
});
