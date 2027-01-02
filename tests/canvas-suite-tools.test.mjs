import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

let env, tools, projects, normalization, settings, identity, sessions, history;
before(async () => {
  env = await createRendererEnv({ storage: new Map(), withWindow: true });
  projects = await env.load('store/projectStore');
  normalization = await env.load('store/projectNormalization');
  settings = (await env.load('store/settingsStore')).settingsStore;
  identity = await env.load('services/agentProjectIdentity');
  sessions = await env.load('services/harnessSessionStore');
  tools = await env.load('services/harnessProductTools');
  history = await env.load('store/canvasHistoryStore');
});
after(async () => {
  await env?.dispose();
});

function fixture() {
  projects.store.project = normalization.createProject('Canvas suite tools');
  projects.store.projectDir = '/canvas-suite-project';
  projects.store.filePath = '/canvas-suite-project/project.shotloom.json';
  settings.agentApprovalPolicy = 'ask';
  settings.agentCanRunNodes = false;
  const conversation = sessions.createHarnessSession(projects.store.project, { agentId: 'canvas-primary' });
  const binding = {
    sessionId: crypto.randomUUID(),
    projectKey: identity.getAgentProjectKey(),
    conversationId: conversation.id,
    agentId: 'canvas-primary',
  };
  tools.productToolCatalog(binding);
  tools.bindProductSession(binding);
  return binding;
}

function request(binding, toolName, input = {}, extra = {}) {
  return { requestId: crypto.randomUUID(), binding, toolName, input, ...extra };
}

test('画布 Agent 可以创建、读取并更新分镜脚本与批量表节点', async () => {
  const binding = fixture();
  const created = await tools.executeProductRequest(
    request(
      binding,
      'canvas_storyboard',
      {
        action: 'create',
        title: '雨夜',
        source: '女主在便利店门口躲雨',
        shotCount: 3,
        shotDuration: 5,
        shots: [{ plot: '女主站在屋檐下', videoPrompt: '雨丝落下' }],
      },
      { approvedByHarness: true },
    ),
  );
  assert.equal(created.result.success, true);
  const nodeId = created.result.nodeId;
  assert.equal(created.result.rows.length, 1);
  const firstShot = created.result.rows[0];
  const nodeInProject = projects.store.project.nodes.find((node) => node.id === nodeId);
  nodeInProject.storyboardShots[0].imageNodeId = 'existing-image';
  const updated = await tools.executeProductRequest(
    request(
      binding,
      'canvas_storyboard',
      {
        action: 'update',
        nodeId,
        shots: [
          { id: firstShot.id, plot: '屋檐下', videoPrompt: '雨丝落下', dialogue: '等等' },
          { plot: '街角', videoPrompt: '横移', durationSeconds: 6 },
        ],
      },
      { approvedByHarness: true },
    ),
  );
  assert.equal(updated.result.rows[0].imageNodeId, 'existing-image', '整表更新保留已有产出节点');
  assert.equal(updated.result.rows.length, 2);
  assert.equal(updated.result.totalDuration, 10);
  const read = await tools.executeProductRequest(request(binding, 'canvas_get_storyboard', { nodeId }));
  assert.equal(read.result.rows[1].dialogue, '');
  assert.match(read.result.rows[1].videoPrompt, /横移/);
  const batch = await tools.executeProductRequest(
    request(
      binding,
      'canvas_batch_table',
      {
        action: 'create',
        title: '换装批次',
        operation: 'try_on',
        columnCount: 2,
        rows: [{ prompt: '参考图1人物穿参考图2服装' }],
      },
      { approvedByHarness: true },
    ),
  );
  assert.equal(batch.result.success, true);
  assert.equal(batch.result.concurrency, 5);
  assert.equal(batch.result.columns.length, 2);
  const batchId = batch.result.nodeId;
  const batchRead = await tools.executeProductRequest(request(binding, 'canvas_get_batch_table', { nodeId: batchId }));
  assert.equal(batchRead.result.rows.length, 1);
  const batchUpdate = await tools.executeProductRequest(
    request(
      binding,
      'canvas_batch_table',
      {
        action: 'update',
        nodeId: batchId,
        operation: 'creative',
        globalPrompt: '统一冷色',
        rows: [{ prompt: '第二行' }, { prompt: '第三行', enabled: false }],
      },
      { approvedByHarness: true },
    ),
  );
  assert.equal(batchUpdate.result.operation, 'creative');
  assert.equal(batchUpdate.result.rows.length, 2);
  assert.equal(batchUpdate.result.globalPrompt, '统一冷色');
});

test('分镜创建先验证引用、模型和稳定 ID，失败不污染画布、选择或历史', async () => {
  const binding = fixture();
  const beforeProject = JSON.stringify(projects.store.project);
  const beforeSelection = JSON.stringify([projects.store.selectedNodeId, projects.store.selectedNodeIds]);
  const created = await tools.executeProductRequest(
    request(
      binding,
      'canvas_storyboard',
      {
        action: 'create',
        source: '画面',
        shots: [{ plot: '镜头', referenceNodeIds: ['missing-image'] }],
      },
      { approvedByHarness: true },
    ),
  );
  assert.equal(created.result.success, false);
  assert.equal(created.result.applied, false);
  assert.match(created.result.error, /missing-image/);
  for (const input of [{ model: 'unknown-text-model' }, { shots: [{ id: 'same' }, { id: ' same ' }] }]) {
    const invalid = await writeStoryboard(binding, { action: 'create', ...input });
    assert.equal(invalid.success, false);
    assert.equal(invalid.applied, false);
  }
  assert.equal(JSON.stringify(projects.store.project), beforeProject);
  assert.equal(JSON.stringify([projects.store.selectedNodeId, projects.store.selectedNodeIds]), beforeSelection);
});

async function writeStoryboard(binding, input) {
  return (await tools.executeProductRequest(request(binding, 'canvas_storyboard', input, { approvedByHarness: true })))
    .result;
}

async function sourceBackedStoryboard(binding) {
  const project = projects.store.project;
  project.nodes.push(
    { id: 'motion-video', type: 'resource', resourceType: 'video', filePath: '/private/source.mp4' },
    { id: 'prop-image', type: 'imageGeneration', uploadedFile: { path: '/private/prop.png', resourceType: 'image' } },
    { id: 'action-board', type: 'imageGeneration' },
  );
  const created = await writeStoryboard(binding, {
    action: 'create',
    title: '分镜',
    source: '原始剧情',
    shotCount: 2,
    shotDuration: 5,
    extraRequirement: '原始要求',
    shots: [{ id: 'pinned', durationSeconds: 5, plot: ' 已写剧情 ', referenceNodeIds: ['motion-video', 'prop-image'] }],
  });
  assert.equal(created.success, true);
  const nodeId = created.nodeId;
  const node = project.nodes.find((item) => item.id === nodeId);
  const sourceRange = {
    nodeId: 'motion-video',
    outputId: 'output-1',
    materialId: 'material-1',
    startMs: 85,
    endMs: 3280,
  };
  Object.assign(node.storyboardShots[0], {
    sourceRange,
    assetRoles: { 'motion-video': 'motion', 'prop-image': 'prop' },
    actionBoardNodeId: 'action-board',
    imageNodeId: 'kept-image',
    videoNodeId: 'kept-video',
    status: 'failed',
    error: 'kept error',
    sound: '   ',
  });
  return { project, node, nodeId, sourceRange };
}

test('分镜读回执提供真实来源与素材，整表更新先校验再保留同 ID 行的真实数据', async () => {
  const binding = fixture();
  const { project, node, nodeId, sourceRange } = await sourceBackedStoryboard(binding);
  const read = (await tools.executeProductRequest(request(binding, 'canvas_get_storyboard', { nodeId }))).result;
  assert.deepEqual(read.rows[0].sourceRange, sourceRange);
  assert.equal(read.rows[0].durationSeconds, 5);
  assert.deepEqual(read.rows[0].assetRoles, { 'motion-video': 'motion', 'prop-image': 'prop' });
  assert.equal(read.rows[0].actionBoardNodeId, 'action-board');
  assert.doesNotMatch(JSON.stringify(read), /\/private\//);

  const beforeProject = JSON.stringify(project);
  const invalid = await writeStoryboard(binding, {
    action: 'update',
    nodeId,
    title: '不能写入',
    source: '不能写入',
    extraRequirement: '不能写入',
    shotCount: 3,
    shotDuration: 6,
    shots: [{ id: 'pinned', referenceNodeIds: ['missing'] }],
  });
  assert.equal(invalid.applied, false);
  assert.equal(JSON.stringify(project), beforeProject);

  const updated = await writeStoryboard(binding, {
    action: 'update',
    nodeId,
    shots: [{ id: 'pinned', plot: '改写剧情' }],
  });
  assert.equal(updated.applied, true);
  assert.equal(updated.rows[0].plot, '改写剧情');
  assert.deepEqual(updated.rows[0].sourceRange, sourceRange);
  assert.equal(updated.rows[0].durationSeconds, 5);
  assert.deepEqual(updated.rows[0].referenceNodeIds, ['motion-video', 'prop-image']);
  assert.deepEqual(updated.rows[0].assetRoles, { 'motion-video': 'motion', 'prop-image': 'prop' });
  assert.equal(updated.rows[0].actionBoardNodeId, 'action-board');
  assert.equal(updated.rows[0].imageNodeId, 'kept-image');
  assert.equal(updated.rows[0].videoNodeId, 'kept-video');
  assert.equal(updated.rows[0].status, 'failed');
  assert.equal(node.storyboardShots[0].error, 'kept error');

  const changedAssets = await writeStoryboard(binding, {
    action: 'update',
    nodeId,
    shots: [{ id: 'pinned', referenceNodeIds: ['motion-video'], durationSeconds: 7 }],
  });
  assert.equal(changedAssets.applied, true);
  assert.deepEqual(changedAssets.rows[0].referenceNodeIds, ['motion-video']);
  assert.deepEqual(changedAssets.rows[0].assetRoles, { 'motion-video': 'motion' });
  assert.deepEqual(changedAssets.rows[0].sourceRange, sourceRange);
  assert.equal(changedAssets.rows[0].durationSeconds, 7);
});

test('分镜规划可关联尚未生成产物的画布素材节点，但拒绝不存在或归档的节点', async () => {
  const binding = fixture();
  const project = projects.store.project;
  project.nodes.push({ id: 'idle-image', type: 'imageGeneration', title: '待生成设定', x: 0, y: 0, status: 'idle' });
  project.nodes.push({
    id: 'archived-image',
    type: 'imageGeneration',
    title: '已归档设定',
    x: 0,
    y: 0,
    status: 'completed',
    archived: true,
  });
  const created = await tools.executeProductRequest(
    request(
      binding,
      'canvas_storyboard',
      {
        action: 'create',
        title: '规划分镜',
        shots: [{ plot: '等待素材生成', referenceNodeIds: ['idle-image'] }],
      },
      { approvedByHarness: true },
    ),
  );
  assert.equal(created.result.success, true);
  assert.deepEqual(created.result.rows[0].referenceNodeIds, ['idle-image']);
  const rejected = await tools.executeProductRequest(
    request(
      binding,
      'canvas_storyboard',
      {
        action: 'create',
        title: '错误关联',
        shots: [{ plot: '归档素材不可引用', referenceNodeIds: ['archived-image'] }],
      },
      { approvedByHarness: true },
    ),
  );
  assert.equal(rejected.result.success, false);
});

test('分镜补空由真实 Harness 审批，只填文本空白，一次撤销且重试不写入', async () => {
  const binding = fixture();
  const { project, node, nodeId } = await sourceBackedStoryboard(binding);
  project.edges.push({
    id: 'asset-edge',
    source: 'motion-video',
    target: nodeId,
    targetHandle: 'storyboard-in:pinned',
  });
  await tools.executeProductRequest(request(binding, 'canvas_list_nodes'));
  const originalRow = JSON.parse(JSON.stringify(node.storyboardShots[0]));
  const originalEdges = JSON.parse(JSON.stringify(project.edges));
  const input = {
    action: 'fill_missing',
    nodeId,
    patches: [
      { shotId: 'missing', motion: '未定位' },
      { shotId: 'pinned', plot: '不能覆盖', dialogue: ' 原句。 ', sound: '室内声', motion: '  ' },
    ],
  };
  const before = JSON.stringify(project);
  const denied = await tools.executeProductRequest(request(binding, 'canvas_storyboard', input));
  assert.equal(denied.code, 'APPROVAL_REQUIRED');
  assert.equal(JSON.stringify(project), before);

  const historyCount = project.canvasHistory.length;
  const filled = await writeStoryboard(binding, input);
  assert.equal(filled.applied, true);
  assert.deepEqual(filled.updated, [{ shotId: 'pinned', fields: ['dialogue', 'sound'] }]);
  assert.deepEqual(filled.skipped.map((item) => item.reason).sort(), ['empty_value', 'missing_shot', 'not_empty']);
  assert.deepEqual(node.storyboardShots[0], { ...originalRow, dialogue: ' 原句。 ', sound: '室内声' });
  assert.deepEqual(project.edges, originalEdges);
  assert.equal(project.canvasHistory.length, historyCount + 1);

  const afterFill = JSON.stringify(project);
  const retry = await writeStoryboard(binding, input);
  assert.equal(retry.applied, false);
  assert.deepEqual(retry.updated, []);
  assert.equal(JSON.stringify(project), afterFill);

  // Undo after the no-op still restores the pre-fill row and preserves its original edges.
  history.undoCanvas();
  const current = projects.store.project;
  assert.deepEqual(current.nodes.find((item) => item.id === nodeId).storyboardShots[0], originalRow);
  assert.deepEqual(current.edges, originalEdges);

  current.nodes.find((item) => item.id === nodeId).locked = true;
  const locked = await writeStoryboard(binding, input);
  assert.equal(locked.applied, false);
  assert.ok(locked.skipped.every((item) => item.reason === 'locked'));
});

test('批量表拒绝引用不存在的图片节点，生成工具遵守运行节点开关', async () => {
  const binding = fixture();
  const created = await tools.executeProductRequest(
    request(
      binding,
      'canvas_batch_table',
      {
        action: 'create',
        operation: 'creative',
        rows: [{ prompt: '画面', referenceNodeIds: ['missing-image'] }],
      },
      { approvedByHarness: true },
    ),
  );
  assert.equal(created.result.success, false);
  assert.match(created.result.error, /missing-image/);
  assert.equal(
    projects.store.project.nodes.some((node) => node.type === 'batchTable'),
    false,
  );

  const storyboard = await tools.executeProductRequest(
    request(
      binding,
      'canvas_storyboard',
      {
        action: 'create',
        source: '一个镜头',
        shots: [{ plot: '画面' }],
      },
      { approvedByHarness: true },
    ),
  );
  await assert.rejects(
    tools.executeProductRequest(
      request(
        binding,
        'canvas_generate_storyboard',
        { nodeId: storyboard.result.nodeId, kind: 'script' },
        { approvedByHarness: true },
      ),
    ),
    /Unknown or unavailable Agent tool/,
    '关闭允许 Agent 运行节点后生成工具不可用',
  );
  settings.agentCanRunNodes = true;
  const visible = tools.productToolCatalog(binding).filter((tool) => tool.name === 'canvas_generate_storyboard');
  assert.equal(visible.length, 1);
  const denied = await tools.executeProductRequest(
    request(
      binding,
      'canvas_generate_storyboard',
      { nodeId: storyboard.result.nodeId, kind: 'script' },
      { approvedByHarness: true },
    ),
  );
  assert.equal(denied.result.success, false, '没有可用文本模型时不会假装启动任务');
});

test('视频提示词草稿工具返回真实参考标签、时间码、台词与字符预算，并遵守模型类型', async () => {
  const binding = fixture();
  const created = await tools.executeProductRequest(
    request(
      binding,
      'canvas_storyboard',
      {
        action: 'create',
        title: '雨夜门口',
        source: '女主在雨夜门口质问',
        shots: [
          {
            plot: '女主站在门口',
            durationSeconds: 5,
            dialogue: '你为什么不接电话？',
            shotSize: '中景',
            camera: '固定机位',
            videoPrompt: '女主抬手敲门',
          },
          { plot: '男主在门内沉默', durationSeconds: 4, dialogue: '……' },
        ],
      },
      { approvedByHarness: true },
    ),
  );
  assert.equal(created.result.success, true);
  const nodeId = created.result.nodeId;
  const refNode = {
    id: 'hero-ref',
    type: 'imageGeneration',
    title: '女主身份板',
    uploadedFile: { path: '/hero.png', resourceType: 'image' },
  };
  projects.store.project.nodes.push(refNode);
  // 为分镜脚本连线一张真实参考图，素材稿应给出 @图片1 标签
  projects.store.project.edges.push({
    id: 'ctx-edge',
    source: 'hero-ref',
    target: nodeId,
    data: { inputRole: 'referenceImage', required: false, creationSource: 'storyboard-context' },
  });
  const draft = await tools.executeProductRequest(
    request(binding, 'canvas_video_prompt_draft', { nodeId, shotNumber: 1 }),
  );
  assert.equal(draft.result.success, true);
  assert.equal(draft.result.shotNumber, 1);
  assert.match(draft.result.draft, /【00\.00—05\.00秒｜镜头 1｜5秒】/);
  assert.match(draft.result.draft, /台词\/旁白（逐字保留，不得改写）：你为什么不接电话？/);
  assert.equal(typeof draft.result.maxChars, 'number');
  assert.ok(Number(draft.result.maxChars) > 0);

  const second = await tools.executeProductRequest(
    request(binding, 'canvas_video_prompt_draft', { nodeId, shotNumber: 2 }),
  );
  assert.match(second.result.draft, /【上镜段尾承接】/);
  assert.match(second.result.draft, /女主站在门口/);

  const badModel = await tools.executeProductRequest(
    request(binding, 'canvas_video_prompt_draft', { nodeId, shotNumber: 1, model: 'not-a-video-model' }),
  );
  assert.equal(badModel.result.success, false);

  const missing = await tools.executeProductRequest(
    request(binding, 'canvas_video_prompt_draft', { nodeId, shotId: 'missing-shot' }),
  );
  assert.equal(missing.result.success, false);
});

test('视频提示词草稿工具校验已有视频节点的引用越界、台词和篇幅问题', async () => {
  const binding = fixture();
  const nodeId = 'video-check';
  projects.store.project.nodes.push({
    id: nodeId,
    type: 'videoGeneration',
    title: '镜头 1',
    model: 'seedance-2.5',
    prompt: '@图片2 作为主角；画面推进。',
    outputSpec: { duration: 5 },
    config: { duration: 5 },
  });
  const result = await tools.executeProductRequest(request(binding, 'canvas_video_prompt_draft', { nodeId }));
  assert.equal(result.result.success, true);
  assert.equal(result.result.ok, false);
  const codes = result.result.issues.map((issue) => issue.code);
  assert.ok(codes.includes('reference_out_of_range'));
});
