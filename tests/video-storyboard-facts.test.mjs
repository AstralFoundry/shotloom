import assert from 'node:assert/strict';
import test from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

const path = '/project/first.mp4';
const otherPath = '/project/second.mp4';
const facts = (shots) => ({
  schema: 'shotloom.video-facts.v2',
  shots,
  audio: { dialogue: 'full transcript', music: 'score' },
});
const fact = (start, end, visual) => ({
  start,
  end,
  visual,
  framing: 'wide',
  camera: 'fixed',
  motion: 'walk',
  subjects: 'actor',
  dialogue: 'quoted lines',
  sound: 'score',
  imagePrompt: 'image draft',
  videoPrompt: 'video draft',
});
const row = (id, startMs, endMs, pin = { outputId: 'material:asset-a', materialId: 'asset-a' }) => ({
  id,
  sourceRange: { nodeId: 'video', startMs, endMs, ...pin },
});

async function fixture(context) {
  const env = await createRendererEnv();
  context.after(() => env.dispose());
  const { planVideoStoryboardFacts, videoReviewSourceIdentity } = await env.load('services/videoStoryboardFacts');
  const video = { id: 'video', type: 'videoGeneration', selectedOutputNodeId: 'material:asset-b' };
  const analysis = {
    id: 'review',
    type: 'textGeneration',
    title: 'Analysis',
    status: 'completed',
    videoReversePrompt: { sourceNodeId: 'video', facts: facts([fact(0.02, 1.08, 'first'), fact(1.08, 2, 'second')]) },
  };
  const edge = {
    source: video.id,
    target: analysis.id,
    data: { derivation: 'video-review-source', skipTaskInput: true, sourceMediaPath: path },
  };
  const project = {
    nodes: [video, analysis],
    materials: [
      {
        id: 'asset-a',
        nodeId: 'video',
        path,
        resourceType: 'video',
        checksum: 'first-revision',
        checksumAlgorithm: 'sha256',
      },
      { id: 'asset-b', nodeId: 'video', path: otherPath, resourceType: 'video' },
    ],
    edges: [edge],
    tasks: [],
  };
  return {
    plan: (shots, id) => planVideoStoryboardFacts(project, { storyboardShots: shots }, id),
    videoReviewSourceIdentity,
    project,
    video,
    analysis,
    edge,
  };
}

test('plans only empty visual fields on clearly timed shots, leaving project and rows unchanged', async (context) => {
  const { plan, project } = await fixture(context);
  const rows = [
    { ...row('a', 0, 1000), plot: '  user prose  ', durationSeconds: 4, referenceNodeIds: ['kept'] },
    row('b', 1000, 2000),
    { id: 'no-range' },
    row('no-overlap', 3000, 4000),
  ];
  const snapshot = structuredClone({ project, rows });
  assert.deepEqual(plan(rows), {
    status: 'ready',
    analysisNodeId: 'review',
    candidates: [{ analysisNodeId: 'review', title: 'Analysis' }],
    patches: [
      { shotId: 'a', patch: { shotSize: 'wide', camera: 'fixed', motion: 'walk', characters: 'actor' } },
      {
        shotId: 'b',
        patch: { plot: 'second', shotSize: 'wide', camera: 'fixed', motion: 'walk', characters: 'actor' },
      },
    ],
    unmatched: [
      { shotId: 'no-range', reason: 'missing_source_range' },
      { shotId: 'no-overlap', reason: 'no_timed_match' },
    ],
  });
  assert.deepEqual({ project, rows }, snapshot);
  const second = plan(rows.slice(0, 2).map((shot, i) => ({ ...shot, ...plan(rows).patches[i].patch })));
  assert.deepEqual(second.patches, []);
  assert.deepEqual(
    second.unmatched.map(({ reason }) => reason),
    ['no_empty_fields', 'no_empty_fields'],
  );
});

test('does not infer a match from position, a full-film span, ambiguous timing or absent times', async (context) => {
  const { plan, analysis } = await fixture(context);
  const rows = [row('a', 0, 1000), row('b', 1000, 2000)];
  analysis.videoReversePrompt.facts = facts([
    fact(0, 2, 'global'),
    fact(1, 2, 'second'),
    fact(0.99, 2.01, 'competing'),
  ]);
  const result = plan(rows);
  assert.deepEqual(result.patches, []);
  assert.deepEqual(result.unmatched, [
    { shotId: 'a', reason: 'no_timed_match' },
    { shotId: 'b', reason: 'ambiguous_timed_match' },
  ]);
  analysis.videoReversePrompt.facts = facts([fact(null, 2, 'unknown'), fact(1, 1, 'point'), fact(2, 1, 'reversed')]);
  assert.equal(plan(rows).reason, 'missing_timed_facts');
});

test('legacy review needs a correctly bound, uniquely identifiable output, never a current selection or editable text', async (context) => {
  const { plan, project, video, analysis, edge } = await fixture(context);
  const original = row('a', 0, 1000);
  assert.equal(video.selectedOutputNodeId, 'material:asset-b');
  assert.equal(plan([original]).status, 'ready');
  assert.equal(plan([row('b', 0, 1000, { outputId: 'material:asset-b' })], 'review').reason, 'source_mismatch');
  assert.equal(plan([row('a', 0, 1000, {})]).unmatched[0].reason, 'unverified_source');
  assert.equal(
    plan([row('a', 0, 1000, { outputId: 'material:asset-b', materialId: 'asset-a' })]).unmatched[0].reason,
    'unverified_source',
  );
  edge.source = 'different-node';
  assert.equal(plan([original], 'review').reason, 'source_mismatch');
  edge.source = 'video';
  project.materials[1].path = path;
  assert.equal(plan([original], 'review').reason, 'source_mismatch');
  project.materials[1].path = otherPath;
  analysis.textContent = JSON.stringify(analysis.videoReversePrompt.facts);
  delete analysis.videoReversePrompt.facts;
  assert.equal(plan([original], 'review').reason, 'missing_facts');
});

test('legacy completed receipt requires actual bound evidence and does not adopt ambiguous reruns', async (context) => {
  const { plan, project, analysis } = await fixture(context);
  const rows = [row('a', 0, 1000)];
  const task = {
    id: 'legacy-task',
    nodeId: analysis.id,
    status: 'completed',
    requestPayload: { modelInputs: { videos: [], images: [{ nodeId: 'evidence' }] } },
    result: { text: JSON.stringify(facts([fact(0, 1, 'receipt evidence')])) },
  };
  project.tasks.push(task);
  assert.equal(plan(rows, 'review').reason, 'source_mismatch');
  project.edges.push({
    source: 'video',
    target: 'evidence',
    data: { derivation: 'video-reverse-prompt', skipTaskInput: true },
  });
  assert.equal(plan(rows).patches[0].patch.plot, 'receipt evidence');
  project.tasks.push({ ...task, id: 'unbound-rerun' });
  assert.equal(plan(rows, 'review').reason, 'missing_facts');
});

test('new review checks its original submission and project-recorded asset revision', async (context) => {
  const { plan, project, video, analysis, videoReviewSourceIdentity } = await fixture(context);
  const original = row('a', 0, 1000);
  const source = videoReviewSourceIdentity(project, video, {
    id: 'material:asset-a',
    materialId: 'asset-a',
    filePath: path,
  });
  assert.deepEqual(source, {
    outputId: 'material:asset-a',
    materialId: 'asset-a',
    checksum: 'first-revision',
    checksumAlgorithm: 'sha256',
  });
  analysis.videoReversePrompt.source = {
    ...source,
    taskId: 'original-run',
    evidenceNodeId: 'evidence',
    evidenceMaterialId: 'sheet',
  };
  const task = {
    id: 'original-run',
    nodeId: analysis.id,
    status: 'completed',
    requestPayload: { modelInputs: { images: [{ nodeId: 'evidence', materialId: 'sheet' }], videos: [] } },
    result: { text: JSON.stringify(facts([fact(0, 1, 'from receipt')])) },
  };
  project.tasks.push(task, {
    ...task,
    id: 'rerun',
    result: { text: JSON.stringify(facts([fact(0, 1, 'from later rerun')])) },
  });
  assert.equal(plan([original]).patches[0].patch.plot, 'from receipt');
  task.requestPayload.modelInputs.videos.push({ nodeId: 'video', filePath: otherPath, materialId: 'asset-b' });
  assert.equal(plan([original], 'review').reason, 'source_mismatch');
  task.requestPayload.modelInputs.videos.length = 0;
  task.requestPayload.modelInputs.images[0].materialId = 'different-sheet';
  assert.equal(plan([original], 'review').reason, 'source_mismatch');
  task.requestPayload.modelInputs.images[0].materialId = 'sheet';
  project.materials[0].checksum = 'changed-while-retaining-id-and-path';
  assert.equal(plan([original], 'review').reason, 'source_mismatch');
});

test('a newly created reverse result records the frozen evidence from its real submission', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { settingsStore } = await env.load('store/settingsStore');
  const { addNode } = await env.load('store/nodeStore');
  const { desktopApi } = await env.load('services/desktopApi');
  const { createVideoReversePromptNode } = await env.load('app/adapters/canvas/videoReversePromptActions');
  const { planVideoStoryboardFacts } = await env.load('services/videoStoryboardFacts');
  store.projectDir = '/project';
  settingsStore.providerConfigs.google = { apiKey: 'test-key' };
  const video = addNode('videoGeneration');
  store.project.materials.push({
    id: 'asset-a',
    nodeId: video.id,
    path,
    resourceType: 'video',
    checksum: 'a',
    checksumAlgorithm: 'sha256',
  });
  video.selectedOutputNodeId = 'material:asset-a';
  const jpeg = 'data:image/jpeg;base64,/9g=';
  const ctx = { fillRect() {}, drawImage() {}, measureText: () => ({ width: 16 }), fillText() {} };
  globalThis.document = { createElement: () => ({ getContext: () => ctx, toDataURL: () => jpeg }) };
  globalThis.Image = class {
    naturalWidth = 160;
    naturalHeight = 90;
    set src(_value) {
      queueMicrotask(() => this.onload());
    }
  };
  context.after(() => {
    delete globalThis.document;
    delete globalThis.Image;
  });
  context.mock.method(desktopApi.file, 'sampleVideoFrames', async (source) => {
    assert.equal(source, path);
    return { duration: 1, frames: [{ seconds: 0, dataUrl: jpeg }] };
  });
  context.mock.method(desktopApi.file, 'extractAnalysisAudio', async () => '');
  context.mock.method(desktopApi.file, 'saveDataUrlToProject', async () => ({ path: '/project/evidence.jpg' }));
  context.mock.method(desktopApi.file, 'readArrayBuffer', async () => Uint8Array.from([255, 216]).buffer);
  const response = JSON.stringify(facts([fact(0, 1, 'from generated evidence')]));
  context.mock.method(desktopApi.model, 'chatCompletion', async () => ({
    candidates: [{ content: { parts: [{ text: response }] } }],
  }));
  await createVideoReversePromptNode(video.id);
  const review = store.project.nodes.find((node) => node.videoReversePrompt);
  const task = store.project.tasks.find((item) => item.nodeId === review.id);
  assert.equal(review.videoReversePrompt.source.taskId, task.id);
  assert.equal(
    review.videoReversePrompt.source.evidenceMaterialId,
    task.requestPayload.modelInputs.images[0].materialId,
  );
  assert.deepEqual(task.requestPayload.modelInputs.videos, []);
  // Complete the captured request with a simulated response. No external provider is contacted.
  task.status = 'completed';
  task.result = { text: response };
  const storyboardShots = [row('a', 0, 1000, { nodeId: video.id, outputId: 'material:asset-a' })];
  assert.equal(
    planVideoStoryboardFacts(store.project, { storyboardShots }).patches[0].patch.plot,
    'from generated evidence',
  );
});

test('reports multiple analyses rather than silently merging or choosing between them', async (context) => {
  const { plan, project, analysis, edge } = await fixture(context);
  project.nodes.push({ ...analysis, id: 'review-2', title: 'Second review' });
  project.edges.push({ ...edge, target: 'review-2' });
  const rows = [row('a', 0, 1000)];
  const result = plan(rows);
  assert.equal(result.status, 'ambiguous');
  assert.deepEqual(
    result.candidates.map(({ analysisNodeId }) => analysisNodeId),
    ['review', 'review-2'],
  );
  assert.deepEqual(result.patches, []);
  assert.equal(plan(rows, 'review-2').analysisNodeId, 'review-2');
  assert.equal(plan(rows, 'missing').reason, 'analysis_not_found');
});
