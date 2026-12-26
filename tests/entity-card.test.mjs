import assert from 'node:assert/strict';
import test from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('主体卡编译设定与请求注入，Agent 修改受开关控制', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const entity = await env.load('domain/asset/EntityCard');
  assert.equal(typeof entity.compileEntityCardPrompt, 'function');
  const card = entity.normalizeEntityCard({
    version: 2,
    category: 'character',
    definition: { appearance: '黑色风衣，短黑发', consistencyPrompt: '保持五官一致' },
    references: [
      { materialId: 'mat-a', role: 'primary' },
      { materialId: 'mat-b', role: 'side' },
    ],
    allowAgentEdit: false,
  });
  assert.equal(card.version, 2);
  assert.equal(card.references.length, 2);
  const prompt = entity.compileEntityCardPrompt({ name: '林晚', category: 'characters', entityCard: card }, '林晚');
  assert.match(prompt, /林晚/);
  assert.match(prompt, /黑色风衣/);
  assert.match(prompt, /保持五官一致/);
  assert.equal(entity.isEntityCardEdgeStale(1, 2), true);
  assert.equal(entity.isEntityCardEdgeStale(2, 2), false);
  assert.equal(entity.entityCardCategoryForPurpose('scene'), 'scene');
  assert.equal(entity.entityCardCategoryForPurpose('voice'), null);
});

test('创作设定集归一化并编译为生成请求上下文', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const bible = await env.load('domain/asset/CreativeBible');
  const normalized = bible.normalizeCreativeBible({ style: '  冷峻写实  ', color: '青灰', notes: '' });
  assert.deepEqual(normalized.style, '冷峻写实');
  assert.equal(bible.creativeBibleHasContent(normalized), true);
  const prompt = bible.compileCreativeBiblePrompt(normalized);
  assert.match(prompt, /冷峻写实/);
  assert.match(prompt, /青灰/);
  assert.equal(bible.creativeBibleHasContent({ style: '', color: '', notes: '', updatedAt: '' }), false);
});

test('主体卡存储：保存为卡、升版同步节点、旧引用提示、忽略与复制新造型', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store, touchProject } = await env.load('store/projectStore');
  const { createProject, normalizeProject } = await env.load('store/projectNormalization');
  const storeMod = await env.load('store/entityCardStore');
  store.project = createProject('Entity');
  store.project.materials.push({
    id: 'mat-1',
    path: '/project/assets/role.png',
    name: 'role.png',
    resourceType: 'image',
    mimeType: 'image/png',
  });
  const asset = storeMod.createEntityCard({
    name: '林晚',
    category: 'character',
    materialId: 'mat-1',
    definition: { appearance: '短发' },
  });
  assert.equal(asset.entityCard.version, 1);
  assert.equal(asset.category, 'characters');
  const node = storeMod.ensureEntityCardNode(String(asset.id), { x: 100, y: 100 });
  assert.ok(node);
  assert.equal(node.entityCardId, asset.id);
  assert.equal(node.entityCardVersion, 1);
  const target = { id: 'target', type: 'imageGeneration', title: '镜头', x: 600, y: 100 };
  store.project.nodes.push(target);
  store.project.edges.push({
    id: 'edge-1',
    source: node.id,
    target: 'target',
    data: { inputRole: 'referenceImage', entityCardId: asset.id, entityCardVersion: 1 },
  });

  // 未开启 Agent 修改时拒绝
  assert.throws(
    () => storeMod.updateEntityCard(String(asset.id), { definition: { appearance: '长发' } }, { actor: 'agent' }),
    /主体卡/,
  );
  // 用户修改升版并同步绑定节点
  const updated = storeMod.updateEntityCard(
    String(asset.id),
    { definition: { appearance: '长发' } },
    { actor: 'user' },
  );
  assert.equal(updated.entityCard.version, 2);
  assert.equal(store.project.nodes.find((item) => item.id === node.id).entityCardVersion, 2);
  // 旧连线仍在版本 1 → 提示「主体卡已更新」
  const stale = storeMod.staleEntityCardEdges('target');
  assert.equal(stale.length, 1);
  assert.equal(stale[0].assetId, asset.id);
  storeMod.acknowledgeEntityCardEdges(['edge-1'], new Map([[asset.id, 2]]));
  touchProject();
  assert.equal(storeMod.staleEntityCardEdges('target').length, 0);

  // 复制为新造型不修改原卡
  const copy = storeMod.duplicateEntityCard(String(asset.id));
  assert.notEqual(copy.id, asset.id);
  assert.equal(copy.entityCard.references[0].materialId, 'mat-1');
  assert.equal(copy.entityCard.version, 1);

  // 设定集同步只补空的一致性约束
  const bible = await env.load('domain/asset/CreativeBible');
  store.project.creativeBible = bible.normalizeCreativeBible({ style: '写实电影感', color: '青灰', notes: '' });
  const synced = storeMod.syncCreativeBibleToEntityCards();
  assert.equal(synced, 2);
  const after = storeMod.findEntityCardAsset(String(asset.id));
  assert.match(after.entityCard.definition.consistencyPrompt, /写实电影感/);
  const before = after.entityCard.definition.consistencyPrompt;
  storeMod.syncCreativeBibleToEntityCards();
  assert.equal(storeMod.findEntityCardAsset(String(asset.id)).entityCard.definition.consistencyPrompt, before);

  // 持久化归一化保留主体卡与设定集
  const normalized = normalizeProject(JSON.parse(JSON.stringify(store.project)));
  // 用户修改升到 v2，设定集补写一致性约束后再升到 v3
  assert.equal(normalized.assets.find((item) => item.id === asset.id).entityCard.version, 3);
  assert.equal(normalized.creativeBible.style, '写实电影感');
});

test('生成请求注入主体卡设定与创作设定集，不改写用户提示词', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  const storeMod = await env.load('store/entityCardStore');
  const { buildGenerationPayload } = await env.load('domain/graph/generationPayload');
  const bible = await env.load('domain/asset/CreativeBible');
  store.project = createProject('Payload');
  store.project.creativeBible = bible.normalizeCreativeBible({ style: '胶片质感', color: '暖黄', notes: '' });
  store.project.materials.push({
    id: 'mat-1',
    path: '/project/assets/role.png',
    name: 'role.png',
    resourceType: 'image',
    mimeType: 'image/png',
    size: 100,
  });
  const asset = storeMod.createEntityCard({
    name: '林晚',
    category: 'character',
    materialId: 'mat-1',
    definition: { appearance: '黑色风衣' },
  });
  const cardNode = storeMod.ensureEntityCardNode(String(asset.id), { x: 0, y: 0 });
  const shot = {
    id: 'shot',
    type: 'imageGeneration',
    model: 'gpt-image-2.6-sunburst',
    prompt: '林晚站在雨夜街头 @林晚',
    inputMode: 'reference',
    config: {},
    promptReferences: [{ alias: '林晚', nodeId: cardNode.id }],
    x: 400,
    y: 0,
  };
  store.project.nodes.push(shot);
  store.project.edges.push({
    id: 'edge-1',
    source: cardNode.id,
    target: shot.id,
    data: { inputRole: 'referenceImage', inputSlot: 'reference', entityCardId: asset.id, entityCardVersion: 1 },
  });
  store.project.tasks.push({
    id: 't1',
    nodeId: cardNode.id,
    status: 'completed',
    result: {
      archivedFiles: [{ id: 'f1', filePath: '/project/assets/role.png', name: 'role.png', resourceType: 'image' }],
    },
  });
  const payload = buildGenerationPayload(shot, store.project);
  assert.match(payload.prompt, /角色与参考素材/);
  assert.match(payload.prompt, /黑色风衣/);
  assert.match(payload.prompt, /创作设定集/);
  assert.match(payload.prompt, /胶片质感/);
  assert.match(payload.prompt, /林晚站在雨夜街头/);
  assert.equal(payload.inputs[0].entityCard.name, '林晚');
  assert.equal(shot.prompt, '林晚站在雨夜街头 @林晚');
});
