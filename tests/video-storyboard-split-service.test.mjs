import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

let env, store, desktopApi, service, storyboardShots, storyboardSourceVideo;
const path = '/media/local-clip.mp4';
const checksums = ['a'.repeat(64), 'b'.repeat(64)];

before(async () => {
  env = await createRendererEnv({ storage: new Map(), withWindow: true });
  ({ store } = await env.load('store/projectStore'));
  ({ desktopApi } = await env.load('services/desktopApi'));
  ({ storyboardShots, storyboardSourceVideo } = await env.load('services/storyboardScriptService'));
  service = await env.load('services/videoStoryboardSplitService');
});
after(async () => env?.dispose());

function seed() {
  const node = {
    id: 'source',
    type: 'videoGeneration',
    title: 'Fixture',
    selectedOutputNodeId: 'main',
    generatedOutputs: [
      { id: 'main', path, resourceType: 'video' },
      { id: 'other', path, resourceType: 'video' },
    ],
  };
  store.project = { ...store.project, id: 'p1', nodes: [node], edges: [], materials: [], assets: [], tasks: [] };
  store.projectDir = '/project';
  store.filePath = '/project/project.sqlite';
  let version = 0;
  const original = {
    checksum: async (source, options) => {
      assert.equal(source, path);
      assert.deepEqual(options, { localOnly: true });
      return { checksum: checksums[version], checksumAlgorithm: 'sha256', size: 120 };
    },
    probeMedia: async (source, options) => {
      assert.equal(source, path);
      assert.deepEqual(options, { localOnly: true });
      return { duration: 2.55, width: 1280, height: 720 };
    },
    detectVideoSceneCuts: async (source, options) => {
      assert.equal(source, path);
      assert.deepEqual(options, { localOnly: true });
      return { durationMs: 2550, cutPointsMs: [1660.2, 995, 60, 1010], truncated: true };
    },
    splitVideoToProject: () => assert.fail('draft action must not output clips'),
  };
  Object.assign(desktopApi.file, original);
  return { node, original, replaceBytes: () => (version = 1) };
}

const detect = () => service.detectVideoSceneCandidates('source');
const build = (pointsMs, token, guard) => service.createStoryboardFromVideoCuts('source', pointsMs, token, guard);
const noWrites = () => {
  assert.equal(store.project.nodes.length, 1);
  assert.equal(store.project.edges.length, 0);
  assert.equal(store.project.materials.length, 0);
  assert.equal(store.project.tasks.length, 0);
};

test('detects stable integer candidates and builds source-pinned rows with edited cuts only', async () => {
  const { node } = seed();
  const result = await detect();
  assert.deepEqual(result, {
    durationMs: 2550,
    pointsMs: [995, 1660],
    truncated: true,
    sourceToken: result.sourceToken,
  });
  assert.match(result.sourceToken, /^[0-9a-f]{64}$/);
  assert.equal((await detect()).sourceToken, result.sourceToken);
  noWrites();
  // Rehydration preserves a token for the same project/source/file version.
  store.project = JSON.parse(JSON.stringify(store.project));
  const written = await build([999, 1675], result.sourceToken);
  const table = store.project.nodes.find((item) => item.id === written.storyboardNodeId);
  assert.equal(written.shotCount, 3);
  const shots = storyboardShots(table);
  assert.deepEqual(
    shots.map(({ sourceRange }) => sourceRange),
    [
      { nodeId: node.id, outputId: 'main', startMs: 0, endMs: 999 },
      { nodeId: node.id, outputId: 'main', startMs: 999, endMs: 1675 },
      { nodeId: node.id, outputId: 'main', startMs: 1675, endMs: 2550 },
    ],
  );
  assert.equal(storyboardSourceVideo(shots[0].sourceRange)?.media.path, path);
  assert.ok(shots.every((shot) => !shot.videoNodeId && !shot.videoPrompt && !shot.referenceNodeIds.length));
  assert.equal(store.project.nodes.length, 2);
  assert.equal(store.project.tasks.length, 0);
  assert.equal(store.project.materials.length, 0);
});

test('rejects malformed cuts and forged or repurposed credentials without writing', async () => {
  const { node } = seed();
  const { sourceToken } = await detect();
  for (const points of [
    [0],
    [99],
    [2451],
    [2550],
    [999.1],
    [NaN],
    [Infinity],
    [400, 300],
    [500, 500],
    [500, 599],
    ['500'],
    new Array(1),
    Array.from({ length: 16 }, (_, i) => 100 * (i + 1)),
  ]) {
    await assert.rejects(build(points, sourceToken), { code: 'INVALID_SHOT_CUTS' });
  }
  await assert.rejects(build([], 'z'.repeat(64)), { code: 'VIDEO_SOURCE_CHANGED' });
  await assert.rejects(build([], '0'.repeat(64)), { code: 'VIDEO_SOURCE_CHANGED' });
  node.selectedOutputNodeId = 'other';
  await assert.rejects(build([], sourceToken), { code: 'VIDEO_SOURCE_CHANGED' });
  node.selectedOutputNodeId = 'main';
  store.project.id = 'p2';
  await assert.rejects(build([], sourceToken), { code: 'VIDEO_SOURCE_CHANGED' });
  noWrites();
});

test('rejects nonlocal and unpinned sources before IPC, and never exposes native errors', async () => {
  const { node } = seed();
  desktopApi.file.checksum = () => assert.fail('invalid selection must not reach IPC');
  for (const input of [
    'https://example.invalid/a.mp4',
    'file:///tmp/a.mp4',
    '//server/share/a.mp4',
    '\\\\server\\share\\a.mp4',
    'relative.mp4',
  ]) {
    node.generatedOutputs[0].path = input;
    await assert.rejects(detect(), { code: 'LOCAL_VIDEO_REQUIRED' });
  }
  node.generatedOutputs = [];
  node.uploadedFile = { path };
  await assert.rejects(detect(), { code: 'LOCAL_VIDEO_REQUIRED' });
  const { original } = seed();
  desktopApi.file.checksum = original.checksum;
  desktopApi.file.detectVideoSceneCuts = async () => {
    throw new Error(`native failure: ${path}`);
  };
  await assert.rejects(detect(), (error) => error.code === 'VIDEO_SCAN_FAILED' && !error.message.includes(path));
  noWrites();
});

test('rechecks source and bytes during async reads, then runs the caller fence before mutation', async () => {
  let { node, original, replaceBytes } = seed();
  desktopApi.file.detectVideoSceneCuts = async (...args) => {
    node.selectedOutputNodeId = 'other';
    return original.detectVideoSceneCuts(...args);
  };
  await assert.rejects(detect(), { code: 'VIDEO_SOURCE_CHANGED' });
  ({ original, replaceBytes } = seed());
  desktopApi.file.detectVideoSceneCuts = async (...args) => {
    replaceBytes();
    return original.detectVideoSceneCuts(...args);
  };
  await assert.rejects(detect(), { code: 'VIDEO_SOURCE_CHANGED' });
  ({ original, replaceBytes } = seed());
  let result = await detect();
  desktopApi.file.probeMedia = async (...args) => {
    replaceBytes();
    return original.probeMedia(...args);
  };
  await assert.rejects(build([], result.sourceToken), { code: 'VIDEO_SOURCE_CHANGED' });
  ({ original } = seed());
  result = await detect();
  desktopApi.file.probeMedia = async (...args) => {
    store.project = JSON.parse(JSON.stringify(store.project));
    return original.probeMedia(...args);
  };
  await assert.rejects(build([], result.sourceToken), { code: 'VIDEO_SOURCE_CHANGED' });
  ({ original } = seed());
  result = await detect();
  const order = [];
  desktopApi.file.checksum = async (...args) => {
    await Promise.resolve();
    order.push('checksum');
    return original.checksum(...args);
  };
  const blocked = new Error('write fence refused');
  await assert.rejects(
    build([], result.sourceToken, () => {
      order.push('guard');
      noWrites();
      throw blocked;
    }),
    (error) => error === blocked,
  );
  assert.deepEqual(order, ['checksum', 'checksum', 'guard']);
  noWrites();
  assert.equal((await build([], result.sourceToken)).shotCount, 1);
});
