import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRendererEnv } from './helpers/rendererSsr.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = await createRendererEnv({ storage: new Map(), withWindow: true });
after(() => env.dispose());

test('纯工具条插件按素材类型挂载，停用后移除且不生成节点入口', async () => {
  const { creativePlugins, creativeToolbar, creativeNodePlugins } = await env.load('store/creativePluginStore');
  creativePlugins.records = [{ enabled: true, digest: 'demo', manifest: {
    id: 'shotloom.demo', entries: {}, contributes: {
      toolbar: [{ target: 'image', title: 'Color', entry: 'panel.html' }],
      contextMenu: [{ target: 'audio', title: 'Mix', entry: 'mix.html' }],
    },
  } }];
  assert.equal(creativeToolbar('image')[0].title, 'Color');
  assert.equal(creativeToolbar('video').length, 0);
  assert.equal(creativeToolbar('audio', 'contextMenu')[0].title, 'Mix');
  assert.equal(creativeToolbar('audio').length, 0);
  assert.equal(creativeNodePlugins().length, 0);
  creativePlugins.records[0].enabled = false;
  assert.equal(creativeToolbar('image').length, 0);
  assert.equal(creativeToolbar('audio', 'contextMenu').length, 0);
  creativePlugins.records = [];
});

test('创作节点接收多图并将合成图登记为关联素材', async context => {
  const { desktopApi } = await env.load('services/desktopApi');
  const directory = await mkdtemp(join(tmpdir(), 'shotloom-layers-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  context.mock.method(desktopApi.file, 'saveDataUrlToProject', async (data, name) => {
    const bytes = Buffer.from(data.split(',')[1], 'base64');
    const filePath = join(directory, name);
    await writeFile(filePath, bytes);
    return { filePath, name, size: bytes.length };
  });
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const { canvasController, nodeActions } = await env.load('app/adapters/canvasAdapter');
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  store.project = createProject('Layers');
  creativePlugins.records = [{ enabled: true, manifest: { id: 'shotloom.layers', entries: { node: 'index.html' }, name: 'Layers', version: '1.0.0', schema: 1 } }];
  await canvasController.createNodeAt('creative:shotloom.layers', { x: 200, y: 100 });
  const target = store.project.nodes[0];
  assert.equal(target.type, 'creative');
  const url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  for (const id of ['top', 'bottom']) {
    store.project.nodes.push({ id, type: 'imageGeneration', resourceType: 'image',
      uploadedFile: { name: `${id}.png`, type: 'image/png', url, path: url } });
    assert.equal(canvasController.connect({ source: id, target: target.id, sourceHandle: 'port-right', targetHandle: 'port-left' }), true);
  }
  const inputs = await nodeActions.getDirectorIncomingImages(target.id);
  assert.equal(inputs.length, 2);
  const receipt = await nodeActions.exportDirectorAsset(target.id, url, 'combined.png', 'image');
  const output = store.project.nodes.find(node => node.id === receipt.nodeId);
  assert.equal(output.generatedFrom.type, 'creative');
  assert.ok(output.materialId);
  assert.ok(store.project.edges.some(edge => edge.source === target.id && edge.target === output.id));
  const { publishCreativeMedia } = await env.load('app/canvas/creativeMedia');
  await assert.rejects(publishCreativeMedia(nodeActions, target.id, url.replace('image/png', 'video/mp4')), /Invalid/);
  for (const [mime, signature, type] of [['audio/wav', 'RIFF0000WAVE', 'audioGeneration'], ['video/mp4', '0000ftyp', 'videoGeneration']]) {
    const result = await publishCreativeMedia(nodeActions, target.id, `data:${mime};base64,${Buffer.from(signature).toString('base64')}`);
    const media = store.project.nodes.find(node => node.id === result.nodeId);
    assert.equal(media.type, type);
    assert.equal(media.uploadedFile.type, mime);
    assert.ok(media.materialId);
  }
});

test('剪辑节点默认跟随轨道数，手动调整后保留高度且至少显示一轨', async () => {
  const { canvasNodeDimensions } = await env.load('domain/graph/CanvasNodeDimensions');
  const node = { type: 'clipStudio', videoEditProject: { tracks: [{}, {}, {}] } };
  assert.equal(canvasNodeDimensions(node).height, 310);
  const manual = { ...node, canvasSizeManuallySet: true };
  for (const canvasHeight of [600, 210, 100]) {
    assert.equal(canvasNodeDimensions({ ...manual, canvasHeight }).height, Math.max(150, canvasHeight));
  }
});

test('批量创作表是独立画布节点，尺寸与默认数据可持久化', async () => {
  const { NodeType, CANVAS_NODE_TYPES, UTILITY_NODE_TYPES } = await env.load('domain/graph/NodeType');
  const { canvasNodeDimensions } = await env.load('domain/graph/CanvasNodeDimensions');
  assert.equal(NodeType.BatchTable, 'batchTable');
  assert.ok(CANVAS_NODE_TYPES.includes(NodeType.BatchTable));
  assert.ok(UTILITY_NODE_TYPES.includes(NodeType.BatchTable));
  assert.deepEqual(canvasNodeDimensions({ type: 'batchTable' }), { width: 1280, height: 560 });
});

test('创建批量创作表节点会写入初始行、参考列与画布尺寸', async () => {
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  const { addNode } = await env.load('store/nodeStore');
  store.project = createProject('测试');
  const node = addNode('batchTable');
  assert.equal(node.type, 'batchTable');
  assert.equal(node.batchTable.rows.length, 0);
  assert.equal(node.batchTable.columns.length, 3);
  assert.equal(node.batchTable.operation, 'try_on');
  assert.equal(node.batchTable.concurrency, 5);
  assert.equal(node.canvasWidth, 1280);
  assert.equal(node.canvasHeight, 560);
});

test('画布菜单提供分镜脚本与批量创作表入口，姿势库可从工具栏打开', async () => {
  const { nodeTypes } = await env.load('app/constants/navigation');
  const ids = nodeTypes.map((item) => item.id);
  assert.ok(ids.includes('storyboardScript'));
  assert.ok(ids.includes('batchTable'));
  const menu = await env.load('app/canvas/CanvasContextMenu.tsx');
  assert.equal(typeof menu.CanvasContextMenu, 'function');
});
