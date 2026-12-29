import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

let env, store, settings, desktop, tools, createProject, getAgentProjectKey, createHarnessSession, undoCanvas;
const localPath = '/fixtures/owned-reference.mp4';
let originalFile;

before(async () => {
  env = await createRendererEnv({ storage: new Map(), withWindow: true });
  ({ store } = await env.load('store/projectStore'));
  ({ settingsStore: settings } = await env.load('store/settingsStore'));
  ({ desktopApi: desktop } = await env.load('services/desktopApi'));
  ({ createProject } = await env.load('store/projectNormalization'));
  ({ getAgentProjectKey } = await env.load('services/agentProjectIdentity'));
  ({ createHarnessSession } = await env.load('services/harnessSessionStore'));
  ({ undoCanvas } = await env.load('store/canvasHistoryStore'));
  tools = await env.load('services/harnessProductTools');
  originalFile = { ...desktop.file };
});
after(async () => env?.dispose());

function fixture() {
  Object.assign(desktop.file, originalFile, {
    checksum: async (path, options) => {
      assert.equal(path, localPath);
      assert.deepEqual(options, { localOnly: true });
      return { checksum: 'b'.repeat(64), checksumAlgorithm: 'sha256', size: 100 };
    },
    probeMedia: async (path, options) => {
      assert.equal(path, localPath);
      assert.deepEqual(options, { localOnly: true });
      return { duration: 4, width: 320, height: 240 };
    },
    detectVideoSceneCuts: async (path, options) => {
      assert.equal(path, localPath);
      assert.deepEqual(options, { localOnly: true });
      return { durationMs: 4000, cutPointsMs: [1201, 2457], truncated: false };
    },
    splitVideoToProject: () => assert.fail('building a storyboard must not encode video clips'),
  });
  store.project = createProject('Local video storyboard');
  store.projectDir = '/video-storyboard';
  store.filePath = '/video-storyboard/project.shotloom.json';
  settings.agentApprovalPolicy = 'ask';
  settings.agentCanRunNodes = false;
  const node = {
    id: 'original',
    type: 'videoGeneration',
    title: 'Reference',
    generatedOutputs: [{ id: 'output-a', filePath: localPath, resourceType: 'video', materialId: 'material-a' }],
    selectedOutputNodeId: 'output-a',
  };
  store.project.nodes.push(node);
  store.project.materials.push({ id: 'material-a', path: localPath, resourceType: 'video' });
  return { binding: bind('canvas-primary'), node };
}

function bind(agentId) {
  const conversation = createHarnessSession(store.project, { agentId });
  const binding = {
    sessionId: crypto.randomUUID(),
    projectKey: getAgentProjectKey(),
    conversationId: conversation.id,
    agentId,
  };
  tools.productToolCatalog(binding);
  tools.bindProductSession(binding);
  return binding;
}

const scanName = 'canvas_detect_video_shots';
const buildName = 'canvas_storyboard_from_video';
const fillName = 'canvas_storyboard_fill_cached_facts';

function call(binding, toolName, input, extra = {}) {
  return tools.executeProductRequest({ requestId: crypto.randomUUID(), binding, toolName, input, ...extra });
}

function buildPayload(scan, pointsMs = scan.pointsMs) {
  return { nodeId: 'original', pointsMs, sourceToken: scan.sourceToken };
}

const approved = { approvedByHarness: true };

test('画布助手本地检测、经审批按采用的切点建表、读取精确溯源并可撤销', async () => {
  const { binding } = fixture();
  const visible = tools.productToolCatalog(binding).map(({ name }) => name);
  for (const name of [scanName, buildName, fillName]) assert.ok(visible.includes(name));
  const { result: scan } = await call(binding, scanName, { nodeId: 'original' });
  assert.deepEqual(scan.pointsMs, [1201, 2457]);
  assert.equal(scan.durationMs, 4000);
  assert.doesNotMatch(JSON.stringify(scan), /fixtures|owned-reference/);
  assert.equal(store.project.nodes.length, 1);
  const input = buildPayload(scan, [1205, 2457]);
  assert.equal((await call(binding, buildName, input, { phase: 'authorize' })).approvalRequired, true);
  assert.equal((await call(binding, buildName, input)).code, 'APPROVAL_REQUIRED');
  assert.equal(store.project.nodes.length, 1);
  const write = await call(binding, buildName, input, approved);
  assert.equal(write.result.success, true);
  assert.deepEqual(write.references.nodeIds, [write.result.nodeId]);
  const { result: read } = await call(binding, 'canvas_get_storyboard', { nodeId: write.result.nodeId });
  assert.deepEqual(
    read.rows.map(({ sourceRange }) => sourceRange),
    [
      { nodeId: 'original', outputId: 'output-a', materialId: 'material-a', startMs: 0, endMs: 1205 },
      { nodeId: 'original', outputId: 'output-a', materialId: 'material-a', startMs: 1205, endMs: 2457 },
      { nodeId: 'original', outputId: 'output-a', materialId: 'material-a', startMs: 2457, endMs: 4000 },
    ],
  );
  assert.equal(store.project.tasks.length, 0);
  assert.equal(store.project.materials.length, 1);
  assert.ok(read.rows.every((row) => !row.plot && !row.videoNodeId));
  undoCanvas();
  assert.equal(store.project.nodes.length, 1);
});

test('同源缓存只按时码补空，不串镜或覆盖手改，二次调用不保存且一次可撤销', async () => {
  const { binding } = fixture();
  const cached = await env.load('domain/graph/VideoReverseFacts');
  const { result: scan } = await call(binding, scanName, { nodeId: 'original' });
  const { result: built } = await call(binding, buildName, buildPayload(scan), approved);
  const table = store.project.nodes.find((node) => node.id === built.nodeId);
  table.storyboardShots[0].plot = '保留手改的画面说明';
  const facts = cached.parseVideoReverseFacts(
    JSON.stringify({
      schema: cached.VIDEO_REVERSE_SCHEMA,
      shots: [
        { start: 0, end: 1.2, visual: '打开纸盒', camera: '俯拍' },
        { start: 2.46, end: 4, visual: '合上盒盖', videoPrompt: '不能当作观察事实' },
        { visual: '无时码不能按镜号填入' },
      ],
    }),
  );
  assert.ok(facts);
  store.project.nodes.push({
    id: 'review',
    type: 'textGeneration',
    status: 'completed',
    videoReversePrompt: { sourceNodeId: 'original', facts },
  });
  store.project.edges.push({
    id: 'review-source',
    source: 'original',
    target: 'review',
    data: { derivation: 'video-review-source', skipTaskInput: true, sourceMediaPath: localPath },
  });
  const fresh = bind('canvas-primary');
  const { result: filled } = await call(fresh, fillName, { nodeId: built.nodeId }, approved);
  assert.equal(filled.applied, true);
  assert.doesNotMatch(JSON.stringify(filled), /fixtures|俯拍|合上盒盖/);
  assert.equal(table.storyboardShots[0].plot, '保留手改的画面说明');
  assert.equal(table.storyboardShots[0].camera, '俯拍');
  assert.equal(table.storyboardShots[1].plot, '');
  assert.equal(table.storyboardShots[2].plot, '合上盒盖');
  assert.equal(table.storyboardShots[2].videoPrompt, '');
  assert.equal(store.project.edges.length, 1);
  store.project.updatedAt = 'unchanged';
  const { result: again } = await call(fresh, fillName, { nodeId: built.nodeId }, approved);
  assert.equal(again.applied, false);
  assert.equal(store.project.updatedAt, 'unchanged');
  undoCanvas();
  const restored = store.project.nodes.find((node) => node.id === built.nodeId);
  assert.equal(restored.storyboardShots[0].camera, '');
  assert.equal(restored.storyboardShots[0].plot, '保留手改的画面说明');
  assert.equal(store.project.tasks.length, 0);
});

test('候选来源变更、非法切点、远程原片和切工程均不会误建表', async () => {
  let current = fixture();
  const { result: scan } = await call(current.binding, scanName, { nodeId: 'original' });
  assert.equal(
    (await call(current.binding, buildName, buildPayload(scan, [1200, 1100]), approved)).result.code,
    'INVALID_SHOT_CUTS',
  );
  current.node.generatedOutputs.push({ id: 'output-b', filePath: localPath, materialId: 'material-b' });
  current.node.selectedOutputNodeId = 'output-b';
  assert.equal(
    (await call(current.binding, buildName, buildPayload(scan), approved)).result.code,
    'VIDEO_SOURCE_CHANGED',
  );
  assert.equal(store.project.nodes.length, 1);

  current = fixture();
  current.node.generatedOutputs[0].filePath = 'https://example.invalid/reference.mp4';
  desktop.file.detectVideoSceneCuts = () => assert.fail('remote video must not reach detection');
  assert.equal((await call(current.binding, scanName, { nodeId: 'original' })).result.code, 'LOCAL_VIDEO_REQUIRED');

  current = fixture();
  desktop.file.detectVideoSceneCuts = async () => {
    store.project = createProject('Other project');
    store.projectDir = '/other';
    return { durationMs: 4000, cutPointsMs: [], truncated: false };
  };
  await assert.rejects(call(current.binding, scanName, { nodeId: 'original' }));
  assert.equal(store.project.nodes.length, 0);
});

test('非画布角色无拆镜工具；零候选可建一镜，缓存缺失不启动模型', async () => {
  const { binding } = fixture();
  const text = bind('text-primary');
  assert.ok(tools.productToolCatalog(text).every((tool) => ![scanName, buildName, fillName].includes(tool.name)));
  await assert.rejects(call(text, scanName, { nodeId: 'original' }));
  desktop.file.detectVideoSceneCuts = async () => ({ durationMs: 4000, cutPointsMs: [], truncated: false });
  const { result: scan } = await call(binding, scanName, { nodeId: 'original' });
  assert.deepEqual(scan.pointsMs, []);
  const { result: built } = await call(binding, buildName, buildPayload(scan), approved);
  assert.equal(built.shotCount, 1);
  assert.deepEqual(
    built.rows.map(({ sourceRange }) => [sourceRange.startMs, sourceRange.endMs]),
    [[0, 4000]],
  );
  store.project.updatedAt = 'unchanged';
  const { result: fill } = await call(binding, fillName, { nodeId: built.nodeId }, approved);
  assert.equal(fill.applied, false);
  assert.equal(fill.reason, 'no_matching_analysis');
  assert.equal(store.project.updatedAt, 'unchanged');
  assert.equal(store.project.tasks.length, 0);
});
