import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collapsedCanvasSectionIds,
  canvasSectionMembers,
  nodeHiddenByCollapsedSection,
  retainCanvasSectionMembership,
} from '../renderer/src/domain/graph/CanvasSections.ts';
import { canvasNodeDimensions as dimensionsOf } from '../renderer/src/domain/graph/CanvasNodeDimensions.ts';
import {
  buildGroupTemplate,
  groupTemplateEnvelope,
  GROUP_TEMPLATE_EXTENSION,
  instantiateGroupTemplate,
  parseGroupTemplate,
} from '../renderer/src/domain/graph/GroupTemplate.ts';
import {
  executeSectionRunWaves,
  planSectionRun,
  templateSlotFilled,
} from '../renderer/src/domain/graph/SectionRunner.ts';
import { buildCanvasOutline, outlineItemCount } from '../renderer/src/domain/graph/CanvasOutline.ts';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('折叠分区隐藏成员并保留原坐标，折叠尺寸固定', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  const { nodeActions } = await env.load('app/adapters/canvasAdapter');
  store.project = createProject('Sections');
  const section = {
    id: 'frame',
    type: 'canvasSection',
    title: '雨夜',
    x: 0,
    y: 0,
    canvasWidth: 800,
    canvasHeight: 560,
    canvasSectionAutoLayout: false,
  };
  const member = { id: 'a', type: 'imageGeneration', x: 100, y: 100, canvasWidth: 360, canvasHeight: 240 };
  store.project.nodes = [section, member];
  retainCanvasSectionMembership(store.project.nodes);
  assert.equal(canvasSectionMembers(section, store.project.nodes).length, 1);
  const collapsed = collapsedCanvasSectionIds(store.project.nodes);
  assert.equal(collapsed.size, 0);
  nodeActions.update('frame', { canvasSectionCollapsed: true });
  assert.deepEqual([...collapsedCanvasSectionIds(store.project.nodes)], ['frame']);
  assert.equal(nodeHiddenByCollapsedSection(member, collapsedCanvasSectionIds(store.project.nodes)), true);
  assert.equal(nodeHiddenByCollapsedSection(section, collapsedCanvasSectionIds(store.project.nodes)), false);
  assert.deepEqual(dimensionsOf(section), { width: 280, height: 180 });
  // 展开后恢复原尺寸
  nodeActions.update('frame', { canvasSectionCollapsed: false });
  assert.deepEqual(dimensionsOf({ ...section, canvasSectionCollapsed: false }), { width: 800, height: 560 });
  assert.equal(nodeHiddenByCollapsedSection(member, collapsedCanvasSectionIds(store.project.nodes)), false);
  assert.equal(dimensionsOf(member).width, 360);
});

test('分组模板保存时清空成品与主体卡，保留提示词、模型和连线骨架，运行前必须替换槽位', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  store.project = createProject('Templates');
  const section = {
    id: 'frame',
    type: 'canvasSection',
    title: '人物替换',
    x: 0,
    y: 0,
    canvasWidth: 1400,
    canvasHeight: 800,
  };
  store.project.nodes = [
    section,
    {
      id: 'character',
      type: 'imageGeneration',
      title: '角色参考',
      x: 20,
      y: 80,
      canvasWidth: 360,
      canvasHeight: 240,
      prompt: '',
      entityCardId: 'asset-1',
      entityCardVersion: 2,
      artifactType: 'character',
      uploadedFile: { path: '/project/assets/role.png', materialId: 'mat-1' },
    },
    {
      id: 'motion',
      type: 'videoGeneration',
      title: '动作视频',
      x: 20,
      y: 400,
      canvasWidth: 360,
      canvasHeight: 240,
      prompt: '',
      uploadedFile: { path: '/project/assets/motion.mp4', materialId: 'mat-2' },
    },
    {
      id: 'shot',
      type: 'videoGeneration',
      title: '生成镜头',
      x: 400,
      y: 80,
      canvasWidth: 720,
      canvasHeight: 405,
      prompt: '角色替换动作视频，保持动作一致',
      model: 'seedance-2.5',
      config: { duration: 5, aspectRatio: '9:16' },
      uploadedFile: { path: '/project/assets/out.mp4' },
      generatedOutputs: [{ id: 'out-1', filePath: '/project/assets/out.mp4' }],
    },
    {
      id: 'external-ref',
      type: 'imageGeneration',
      title: '外部场景',
      x: -400,
      y: 80,
      canvasWidth: 360,
      canvasHeight: 240,
      prompt: '',
      uploadedFile: { path: '/project/assets/scene.png' },
    },
  ];
  store.project.edges = [
    {
      id: 'edge-1',
      source: 'character',
      target: 'shot',
      data: { inputRole: 'referenceImage', inputSlot: 'reference', entityCardId: 'asset-1', entityCardVersion: 2 },
    },
    { id: 'edge-2', source: 'motion', target: 'shot', data: { inputRole: 'inputVideo', inputSlot: 'reference' } },
    {
      id: 'edge-3',
      source: 'external-ref',
      target: 'shot',
      data: { inputRole: 'referenceImage', inputSlot: 'reference' },
    },
  ];
  retainCanvasSectionMembership(store.project.nodes);
  const template = buildGroupTemplate({
    id: 'tpl-1',
    section,
    nodes: store.project.nodes,
    edges: store.project.edges,
    now: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(template.title, '人物替换');
  assert.equal(template.nodeCount, 4); // character, motion, shot + external slot
  assert.equal(template.edges.length, 3);
  assert.equal(template.slots.length, 3);
  const slotTitles = template.slots.map((slot) => slot.nodeId).sort();
  assert.deepEqual(slotTitles, ['character', 'motion', 'slot:external-ref']);
  // 主体卡引用与上传素材清空，但生成节点保留提示词、模型和参数
  const shot = template.nodes.find((node) => node.id === 'shot');
  assert.equal(shot.prompt, '角色替换动作视频，保持动作一致');
  assert.equal(shot.model, 'seedance-2.5');
  assert.deepEqual(shot.config, { duration: 5, aspectRatio: '9:16' });
  assert.equal(shot.uploadedFile, undefined);
  assert.equal(shot.generatedOutputs, undefined);
  const character = template.nodes.find((node) => node.id === 'character');
  assert.equal(character.uploadedFile, undefined);
  assert.equal(character.entityCardId, undefined);
  assert.equal(character.prompt, '');
  assert.ok(character.templateSlot);
  const slotEdges = template.edges.filter((edge) => edge.source.startsWith('slot:'));
  assert.equal(slotEdges.length, 1);
  // 槽位未替换时运行计划阻止
  const planSectionNode = { id: 'frame', type: 'canvasSection', title: '人物替换', x: 0, y: 0 };
  const withSection = (member) => ({ ...member, canvasSectionId: 'frame' });
  const plan = planSectionRun({
    targetId: 'frame',
    sectionId: 'frame',
    nodes: [
      planSectionNode,
      withSection({ ...character, templateSlot: { slotKind: 'entity' }, uploadedFile: undefined }),
      withSection(shot),
    ],
    edges: [],
  });
  assert.equal(plan.runnableNodeIds.length, 1);
  assert.equal(plan.totalCount, 1);
  const slotOnly = planSectionRun({
    targetId: 'frame',
    sectionId: 'frame',
    nodes: [planSectionNode, withSection({ ...character, id: 'character' })],
    edges: [],
  });
  assert.ok(slotOnly.blockedSlots.length >= 1);
  assert.equal(templateSlotFilled({ templateSlot: { slotKind: 'media' }, uploadedFile: { path: '/a.png' } }), true);
  assert.equal(templateSlotFilled({ templateSlot: { slotKind: 'media' } }), false);

  // 导出/解析和实例化：新 ID、新分区，不复制主体卡和素材
  const envelope = groupTemplateEnvelope(template);
  const parsed = parseGroupTemplate(JSON.parse(JSON.stringify(envelope)));
  assert.equal(parsed.title, template.title);
  let counter = 0;
  const {
    section: newSection,
    nodes,
    edges,
  } = instantiateGroupTemplate(parsed, { x: 1000, y: 500 }, () => `id-${++counter}`);
  assert.equal(newSection.type, 'canvasSection');
  assert.equal(newSection.canvasSectionAutoLayout, false);
  assert.ok(nodes.every((node) => node.canvasSectionId === newSection.id));
  assert.ok(nodes.every((node) => node.id !== 'character' && node.id !== 'shot'));
  assert.ok(nodes.every((node) => node.uploadedFile === undefined));
  assert.ok(nodes.every((node) => node.entityCardId === undefined));
  assert.equal(edges.length, parsed.edges.length);
  assert.ok(
    edges.every(
      (edge) => nodes.some((node) => node.id === edge.source) && nodes.some((node) => node.id === edge.target),
    ),
  );
  assert.equal(GROUP_TEMPLATE_EXTENSION, '.shotloom-group.json');
  // 损坏模板被拒绝
  assert.throws(
    () =>
      parseGroupTemplate({
        nodes: [{ id: 'x', type: 'imageGeneration', x: 0, y: 0 }],
        edges: [{ id: 'e', source: 'x', target: 'missing' }],
      }),
    /Invalid group template/,
  );
  assert.throws(() => parseGroupTemplate({ format: 'other' }), /Invalid group template format/);
});

test('波次运行按连线拓扑分层，同波次并行，前波失败停止后续，未填槽位拦截', async () => {
  const nodes = [
    { id: 'section', type: 'canvasSection', canvasSectionId: undefined },
    { id: 'a', type: 'imageGeneration', canvasSectionId: 'section' },
    { id: 'b', type: 'videoGeneration', canvasSectionId: 'section' },
    { id: 'c', type: 'textGeneration', canvasSectionId: 'section' },
    { id: 'd', type: 'imageGeneration', canvasSectionId: 'section' },
  ];
  const edges = [
    { id: 'e1', source: 'a', target: 'b' },
    { id: 'e2', source: 'a', target: 'c' },
    { id: 'e3', source: 'b', target: 'd' },
  ];
  const plan = planSectionRun({ targetId: 'section', sectionId: 'section', nodes, edges });
  assert.deepEqual(plan.waves, [['a'], ['b', 'c'], ['d']]);
  assert.equal(plan.totalCount, 4);

  const state = new Map(plan.runnableNodeIds.map((id) => [id, 'idle']));
  const started = [];
  const waveLog = [];
  const result = await executeSectionRunWaves(plan, {
    run: (nodeId) => {
      started.push(nodeId);
      state.set(nodeId, 'running');
    },
    isActive: (nodeId) => state.get(nodeId) === 'running',
    isFailed: (nodeId) => state.get(nodeId) === 'failed',
    sleep: async () => {
      for (const [id, value] of state) if (value === 'running') state.set(id, 'completed');
      await Promise.resolve();
    },
    pollIntervalMs: 0,
    maxWaitMs: 1000,
    onWave: (wave, index) => waveLog.push(`w${index}:${wave.join(',')}`),
  });
  assert.equal(result.started, 4);
  assert.equal(result.failedWaves, 0);
  assert.equal(result.stoppedEarly, false);
  assert.deepEqual(waveLog, ['w0:a', 'w1:b,c', 'w2:d']);
  assert.deepEqual(started, ['a', 'b', 'c', 'd']);

  // 前一波失败时停止后续波次
  const failState = new Map(plan.runnableNodeIds.map((id) => [id, 'idle']));
  const failStarted = [];
  const failed = await executeSectionRunWaves(plan, {
    run: (nodeId) => {
      failStarted.push(nodeId);
      failState.set(nodeId, 'running');
    },
    isActive: (nodeId) => failState.get(nodeId) === 'running',
    isFailed: (nodeId) => failState.get(nodeId) === 'failed',
    sleep: async () => {
      failState.set('a', 'failed');
      for (const [id, value] of failState) if (value === 'running') failState.set(id, 'completed');
      await Promise.resolve();
    },
    pollIntervalMs: 0,
    maxWaitMs: 1000,
  });
  assert.equal(failed.failedWaves, 1);
  assert.equal(failed.stoppedEarly, true);
  assert.deepEqual(failStarted, ['a']);

  // 未填写的模板槽位被拦截
  const blocked = planSectionRun({
    targetId: 'selection',
    nodeIds: ['a'],
    nodes: [{ id: 'a', type: 'imageGeneration', templateSlot: { slotKind: 'media' } }],
  });
  assert.equal(blocked.totalCount, 0);
  assert.equal(blocked.blockedSlots.length, 1);
});

test('节点大纲支持按分组与按类型聚合、筛选、缩略图与未分组', () => {
  const nodes = [
    { id: 'section', type: 'canvasSection', title: '第一幕', x: 0, y: 0, canvasWidth: 900, canvasHeight: 600 },
    {
      id: 'a',
      type: 'imageGeneration',
      title: '角色定妆',
      prompt: '林晚',
      canvasSectionId: 'section',
      uploadedFile: { filePath: '/project/assets/role.png', resourceType: 'image' },
    },
    {
      id: 'b',
      type: 'videoGeneration',
      title: '雨夜镜头',
      canvasSectionId: 'section',
      generatedOutputs: [{ id: 'out-1', filePath: '/project/assets/clip.mp4', previewUrl: '' }],
      selectedOutputNodeId: 'out-1',
      status: 'completed',
    },
    { id: 'c', type: 'textGeneration', title: '旁白', content: '文字', canvasSectionId: null, x: 2000, y: 2000 },
    { id: 'd', type: 'audioGeneration', title: '配乐', archived: false, canvasSectionId: null, x: 2000, y: 2400 },
  ];
  const byGroup = buildCanvasOutline(nodes, {
    mode: 'group',
    sectionTitleById: new Map([['section', '第一幕']]),
  });
  assert.deepEqual(
    byGroup.map((group) => [group.id, group.count]),
    [
      ['section:section', 2],
      ['ungrouped', 2],
    ],
  );
  const first = byGroup[0].items.find((item) => item.nodeId === 'a');
  assert.equal(first.kind, 'image');
  assert.equal(first.thumbnail.path, '/project/assets/role.png');
  const video = byGroup[0].items.find((item) => item.nodeId === 'b');
  assert.equal(video.kind, 'video');
  assert.equal(video.thumbnail.path, '/project/assets/clip.mp4');
  assert.match(video.subtitle, /已完成/);

  const filtered = buildCanvasOutline(nodes, {
    mode: 'group',
    query: '雨夜',
    sectionTitleById: new Map([['section', '第一幕']]),
  });
  assert.equal(outlineItemCount(filtered), 1);
  assert.equal(filtered[0].items[0].nodeId, 'b');

  const byType = buildCanvasOutline(nodes, { mode: 'type' });
  assert.deepEqual(
    byType.map((group) => group.id),
    [
      'type:videoGeneration',
      'type:imageGeneration',
      'type:audioGeneration',
      'type:textGeneration',
      'type:canvasSection',
    ],
  );
  // archived 节点不进入大纲
  const withArchived = buildCanvasOutline([...nodes, { ...nodes[1], id: 'arch', archived: true }], { mode: 'type' });
  assert.equal(outlineItemCount(withArchived), 5);
});
