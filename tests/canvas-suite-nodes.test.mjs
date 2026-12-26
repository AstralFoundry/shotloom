import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRendererEnv } from './helpers/rendererSsr.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const env = await createRendererEnv({ storage: new Map(), withWindow: true });
after(() => env.dispose());

test('插件批量输出全部落盘后才归组，失败和切换工程不会写入节点', async (context) => {
  const { desktopApi } = await env.load('services/desktopApi');
  const { nodeActions } = await env.load('app/adapters/canvasAdapter');
  const { publishCreativeGroup } = await env.load('app/canvas/creativeMedia');
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  store.project = createProject('Group');
  const owner = store.project;
  owner.nodes.push({ id: 'source', type: 'imageGeneration', x: 0, y: 0 });
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const publish = () =>
    publishCreativeGroup(nodeActions, 'source', { title: 'Output', items: [image, image] }, () => {});
  let writes = 0;
  context.mock.method(desktopApi.file, 'saveDataUrlToProject', async (_, name) => {
    writes++;
    if (writes === 2) throw new Error('disk full');
    if (writes === 3) store.project = createProject('Other');
    return { filePath: `/tmp/${name}`, name };
  });
  await assert.rejects(publish(), /disk full/);
  assert.equal(owner.nodes.length, 1);
  assert.equal(owner.materials.length, 0);
  await assert.rejects(publish(), /source unavailable/);
  assert.equal(store.project.nodes.length, 0);
  assert.equal(owner.nodes.length, 1);
  store.project = owner;
  const result = await publish();
  assert.equal(result.nodeIds.length, 2);
  assert.equal(owner.nodes.filter((node) => node.canvasSectionId === result.sectionId).length, 2);
  assert.equal(owner.materials.length, 2);
  assert.equal(owner.edges.filter((edge) => edge.source === 'source').length, 2);
});

test('图层组按层级落盘并保留 imageLayer 元数据，失败不创建节点', async (context) => {
  const { desktopApi } = await env.load('services/desktopApi');
  const { nodeActions } = await env.load('app/adapters/canvasAdapter');
  const { publishCreativeLayers } = await env.load('app/canvas/creativeMedia');
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  store.project = createProject('Layer group');
  const owner = store.project;
  owner.nodes.push({ id: 'source', type: 'imageGeneration', x: 0, y: 0 });
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const payload = () => ({
    title: 'Split',
    layers: [
      { dataUrl: image, name: 'top', zIndex: 2, description: 'upper', metadata: { bounds: [10, 20, 100, 120] } },
      { dataUrl: image, name: 'bottom', zIndex: 1, metadata: { bounds: [0, 0, 100, 100] } },
    ],
  });
  let writes = 0;
  let fail = true;
  context.mock.method(desktopApi.file, 'saveDataUrlToProject', async (_, name) => {
    writes++;
    if (fail && writes === 2) throw new Error('disk full');
    return { filePath: `/tmp/${name}`, name };
  });
  await assert.rejects(
    publishCreativeLayers(nodeActions, 'source', payload(), () => {}),
    /disk full/,
  );
  assert.equal(owner.nodes.length, 1);
  assert.equal(owner.materials.length, 0);
  fail = false;
  const result = await publishCreativeLayers(nodeActions, 'source', payload(), () => {});
  const members = result.nodeIds.map((id) => owner.nodes.find((node) => node.id === id));
  assert.deepEqual(
    members.map((node) => node.title),
    ['bottom', 'top'],
  );
  assert.deepEqual(
    members.map((node) => node.imageLayer.index),
    [0, 1],
  );
  assert.ok(members.every((node) => node.imageLayer.group === result.sectionId));
  assert.equal(members[1].imageLayer.description, 'upper');
  assert.deepEqual(members[1].imageLayer.bounds, [10, 20, 100, 120]);
  assert.equal(members[0].imageLayer.width, undefined);
  assert.equal(owner.materials.length, 2);
  assert.equal(
    owner.edges.filter((edge) => edge.source === 'source' && edge.data?.derivation === 'image-layer').length,
    2,
  );
});

test('AI 拆图层任务启动时先创建加载分区，完成后在同一分区内落位图层', async (context) => {
  const { desktopApi } = await env.load('services/desktopApi');
  const { nodeActions } = await env.load('app/adapters/canvasAdapter');
  const { publishCreativeLayers } = await env.load('app/canvas/creativeMedia');
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  store.project = createProject('Layer loading group');
  const owner = store.project;
  owner.nodes.push({ id: 'source', type: 'imageGeneration', x: 100, y: 40 });
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const payload = () => ({
    title: 'AI 拆图层 · source',
    layers: [
      { dataUrl: image, name: 'top', zIndex: 2 },
      { dataUrl: image, name: 'bottom', zIndex: 1 },
    ],
  });
  const begin = () =>
    nodeActions.beginCreativeSection('source', {
      taskId: 'task-layer',
      title: 'AI 拆图层 · source',
      label: 'AI 正在拆分',
      focus: false,
    });
  const sectionId = begin();
  const section = owner.nodes.find((node) => node.id === sectionId);
  assert.equal(section.type, 'canvasSection');
  assert.equal(section.title, 'AI 拆图层 · source');
  assert.equal(section.x, 100 + 360 + 96);
  assert.equal(section.y, 40);
  assert.equal(section.canvasWidth, 900);
  assert.equal(section.canvasHeight, 420);
  assert.equal(section.canvasSectionAutoLayout, true);
  assert.deepEqual(section.creativeTask, { taskId: 'task-layer', label: 'AI 正在拆分', status: 'running' });
  assert.equal(begin(), sectionId);
  assert.equal(owner.nodes.filter((node) => node.type === 'canvasSection').length, 1);
  section.creativeTask = { taskId: 'task-layer', label: 'AI 拆分失败', status: 'failed', error: '中断' };
  assert.equal(begin(), sectionId);
  assert.deepEqual(section.creativeTask, { taskId: 'task-layer', label: 'AI 正在拆分', status: 'running' });

  let writes = 0;
  let fail = true;
  context.mock.method(desktopApi.file, 'saveDataUrlToProject', async (_, name) => {
    writes++;
    if (fail && writes === 2) throw new Error('disk full');
    return { filePath: `/tmp/${name}`, name };
  });
  await assert.rejects(
    publishCreativeLayers(nodeActions, 'source', payload(), () => {}, { sectionId }),
    /disk full/,
  );
  assert.equal(owner.nodes.filter((node) => node.type === 'canvasSection').length, 1);
  assert.equal(owner.materials.length, 0);
  assert.deepEqual(section.creativeTask, { taskId: 'task-layer', label: 'AI 正在拆分', status: 'running' });

  fail = false;
  const result = await publishCreativeLayers(nodeActions, 'source', payload(), () => {}, { sectionId });
  assert.equal(result.sectionId, sectionId);
  assert.equal(owner.nodes.filter((node) => node.type === 'canvasSection').length, 1);
  assert.equal(section.creativeTask, undefined);
  assert.equal(section.title, 'AI 拆图层 · source');
  assert.equal(result.nodeIds.length, 2);
  assert.ok(result.nodeIds.every((id) => owner.nodes.find((node) => node.id === id).canvasSectionId === sectionId));
  assert.equal(owner.materials.length, 2);
  assert.equal(
    owner.edges.filter((edge) => edge.source === 'source' && edge.data?.derivation === 'image-layer').length,
    2,
  );
});

test('任务占位按 ID 回填，整批输出按实际数量增减', async (context) => {
  const { desktopApi } = await env.load('services/desktopApi');
  const { nodeActions } = await env.load('app/adapters/canvasAdapter');
  const { publishCreativeLayers } = await env.load('app/canvas/creativeMedia');
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  store.project = createProject('Output slots');
  const project = store.project;
  project.nodes.push({ id: 'source', type: 'imageGeneration', x: 0, y: 0 });
  context.mock.method(desktopApi.file, 'saveDataUrlToProject', async (_, name) => ({ filePath: `/tmp/${name}` }));
  const layer = (name, zIndex) => ({ name, zIndex, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' });
  const begin = (taskId, names, details) => {
    const sectionId = nodeActions.beginCreativeSection('source', { taskId, title: taskId, focus: false });
    const slots = nodeActions.reserveCreativeImageOutputs(sectionId, taskId, names, details);
    return { sectionId, taskId, slots };
  };
  const find = (id) => project.nodes.find((node) => node.id === id && !node.archived);
  const single = begin('individual', ['background', 'foreground'], { prompts: ['湿润背景', '蜗牛前景'] });
  const first = find(single.slots[0]);
  assert.equal(first.prompt, '湿润背景');
  assert.equal(first.status, 'running');
  assert.equal(first.progress, 0);
  const originalPosition = [first.x, first.y];
  const write = () =>
    publishCreativeLayers(nodeActions, 'source', { title: 'individual', layers: [layer('background', 0)] }, () => {}, {
      ...single,
      slot: 0,
    });
  assert.deepEqual((await write()).nodeIds, [first.id]);
  assert.equal(first.creativeOutput, undefined);
  assert.equal(first.prompt, '湿润背景');
  assert.equal(first.status, 'completed');
  assert.equal(first.progress, 100);
  assert.equal(first.error, '');
  assert.deepEqual([first.x, first.y], originalPosition);
  assert.equal(find(single.slots[1]).creativeOutput.taskId, 'individual');
  await assert.rejects(write(), /Task output unavailable/);

  const catalog = await env.load('domain/catalog/ModelCatalog');
  const model = catalog.getModelIdsByType('imageGeneration').find((id) => id !== first.model);
  const modeled = begin('modeled', ['layer'], { prompts: ['模型提示词'], model });
  const modelNode = find(modeled.slots[0]);
  assert.equal(modelNode.model, model);
  assert.equal(modelNode.inputMode, catalog.getGenerationInputModes(model)[0]?.value);
  assert.equal(modelNode.prompt, '模型提示词');

  for (const [names, outputCount] of [
    [['one', 'two', 'three'], 2],
    [['one'], 2],
  ]) {
    const batch = begin(`batch-${names.length}`, names);
    const result = await publishCreativeLayers(
      nodeActions,
      'source',
      {
        title: 'batch',
        layers: Array.from({ length: outputCount }, (_, slot) => layer(`actual-${slot}`, slot)),
      },
      () => {},
      batch,
    );
    assert.equal(result.sectionId, batch.sectionId);
    assert.equal(result.nodeIds.length, outputCount);
    assert.deepEqual(result.nodeIds.slice(0, names.length), batch.slots.slice(0, outputCount));
    assert.ok(result.nodeIds.every((id) => find(id).canvasSectionId === batch.sectionId && !find(id).creativeOutput));
    assert.ok(batch.slots.slice(outputCount).every((id) => !find(id)));
  }
});

test('第三方插件多节点独立注册，停用后不允许继续创建', async () => {
  const { creativePlugins, creativeNodePlugins } = await env.load('store/creativePluginStore');
  const { canvasController } = await env.load('app/adapters/canvasAdapter');
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  store.project = createProject('Multiple nodes');
  creativePlugins.records = [
    {
      enabled: true,
      digest: 'demo',
      manifest: {
        id: 'studio.notes',
        version: '1.0.0',
        schema: 1,
        entries: {},
        contributes: {
          nodes: [
            { id: 'note', title: 'Note', entry: 'note.html', width: 480 },
            { id: 'board', title: 'Board', entry: 'board.html', height: 320 },
          ],
        },
      },
    },
  ];
  const nodes = creativeNodePlugins();
  assert.deepEqual(
    nodes.map((item) => item.url),
    ['shotloom-plugin://demo/note.html', 'shotloom-plugin://demo/board.html'],
  );
  for (const item of nodes) await canvasController.createNodeAt(item.key, { x: 0, y: 0 });
  assert.deepEqual(store.project.nodes.map((item) => item.creative.nodeType).sort(), ['board', 'note']);
  assert.equal(store.project.nodes.find((item) => item.title === 'Note').canvasWidth, 480);
  creativePlugins.records[0].enabled = false;
  await canvasController.createNodeAt(nodes[0].key, { x: 0, y: 0 });
  assert.equal(store.project.nodes.length, 2);
  creativePlugins.records = [];
});

test('纯工具条插件按素材类型挂载，停用后移除且不生成节点入口', async () => {
  const { creativePlugins, creativeToolbar, creativeNodePlugins } = await env.load('store/creativePluginStore');
  creativePlugins.records = [
    {
      enabled: true,
      digest: 'demo',
      manifest: {
        id: 'shotloom.demo',
        entries: {},
        contributes: {
          toolbar: [{ target: 'image', title: 'Color', entry: 'panel.html' }],
          contextMenu: [{ target: 'audio', title: 'Mix', entry: 'mix.html' }],
        },
      },
    },
  ];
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

test('创作工具条入口注册到节点工具条，停用后移除', async () => {
  const { creativePlugins, syncCreativeToolbarTools } = await env.load('store/creativePluginStore');
  const { nodeToolbarTools } = await env.load('utils/canvasNodeToolbar');
  const id = 'plugin:shotloom.layers:creative-toolbar-0';
  creativePlugins.records = [
    {
      enabled: true,
      digest: 'layers-digest',
      manifest: {
        id: 'shotloom.layers',
        version: '2.0.0',
        schema: 1,
        entries: {},
        contributes: {
          toolbar: [
            { target: 'image', title: 'AI 拆图层', entry: 'panel.html', icon: 'layers.svg', shortcut: 'Mod+Alt+L' },
            { target: 'canvas', title: '顶栏工具', entry: 'top.html' },
          ],
        },
      },
    },
  ];
  try {
    syncCreativeToolbarTools();
    const tool = nodeToolbarTools('image').find((item) => item.id === id);
    assert.ok(tool);
    assert.equal(tool.label, 'AI 拆图层');
    assert.equal(tool.interaction, 'opens_panel');
    assert.equal(tool.panelKey, 'toolbar:layers-digest:0');
    assert.equal(tool.iconUrl, 'shotloom-plugin://layers-digest/layers.svg');
    assert.equal(tool.shortcut, 'Mod+Alt+L');
    assert.equal(tool.autoPin, true);
    assert.equal(
      nodeToolbarTools('image').some((item) => item.id === 'plugin:shotloom.layers:creative-toolbar-1'),
      false,
    );
    creativePlugins.records[0].enabled = false;
    syncCreativeToolbarTools();
    assert.equal(
      nodeToolbarTools('image').some((item) => item.id === id),
      false,
    );
  } finally {
    creativePlugins.records = [];
    syncCreativeToolbarTools();
  }
});

test('创作节点接收多图并将合成图登记为关联素材', async (context) => {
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
  creativePlugins.records = [
    {
      enabled: true,
      manifest: { id: 'shotloom.layers', entries: { node: 'index.html' }, name: 'Layers', version: '1.0.0', schema: 1 },
    },
  ];
  await canvasController.createNodeAt('creative:shotloom.layers', { x: 200, y: 100 });
  const target = store.project.nodes[0];
  assert.equal(target.type, 'creative');
  const url =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  for (const id of ['top', 'bottom']) {
    store.project.nodes.push({
      id,
      type: 'imageGeneration',
      resourceType: 'image',
      uploadedFile: { name: `${id}.png`, type: 'image/png', url, path: url },
    });
    assert.equal(
      canvasController.connect({
        source: id,
        target: target.id,
        sourceHandle: 'port-right',
        targetHandle: 'port-left',
      }),
      true,
    );
  }
  const inputs = await nodeActions.getDirectorIncomingImages(target.id);
  assert.equal(inputs.length, 2);
  const receipt = await nodeActions.exportDirectorAsset(target.id, url, 'combined.png', 'image');
  const output = store.project.nodes.find((node) => node.id === receipt.nodeId);
  assert.equal(output.generatedFrom.type, 'creative');
  assert.ok(output.materialId);
  assert.ok(store.project.edges.some((edge) => edge.source === target.id && edge.target === output.id));
  const { publishCreativeMedia } = await env.load('app/canvas/creativeMedia');
  await assert.rejects(publishCreativeMedia(nodeActions, target.id, url.replace('image/png', 'video/mp4')), /Invalid/);
  for (const [mime, signature, type] of [
    ['audio/wav', 'RIFF0000WAVE', 'audioGeneration'],
    ['video/mp4', '0000ftyp', 'videoGeneration'],
  ]) {
    const result = await publishCreativeMedia(
      nodeActions,
      target.id,
      `data:${mime};base64,${Buffer.from(signature).toString('base64')}`,
    );
    const media = store.project.nodes.find((node) => node.id === result.nodeId);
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

test('旧版创意占位加载时把 creativeOutput.error 提升为普通图片节点的失败态', async () => {
  const { createProject, normalizeProject } = await env.load('store/projectNormalization');
  const project = createProject('旧占位');
  project.nodes.push({
    id: 'legacy-placeholder',
    type: 'imageGeneration',
    title: '旧图层',
    status: 'idle',
    prompt: '',
    creativeOutput: { taskId: 'task-1', index: 0, error: 'Error: 连接超时' },
  });
  const normalized = normalizeProject(JSON.parse(JSON.stringify(project)));
  const node = normalized.nodes.find((item) => item.id === 'legacy-placeholder');
  assert.equal(node.error, 'Error: 连接超时');
  assert.equal(node.status, 'failed');
});
