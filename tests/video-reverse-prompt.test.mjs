import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('拉片制作按镜头绑定原帧，整片支持重绘和纯文本，改编与风格草稿隔离', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { desktopApi } = await env.load('services/desktopApi');
  const { addNode } = await env.load('store/nodeStore');
  const { parseVideoReverseFacts } = await env.load('domain/graph/VideoReverseFacts');
  const { createReviewProduction } = await env.load('app/adapters/canvas/videoReviewProduction');
  const { buildGenerationPayload } = await env.load('domain/graph/generationPayload');
  store.projectDir = '/sample-project';
  const video = addNode('videoGeneration');
  video.filePath = '/sample-project/assets/original.mp4';
  const review = addNode('textGeneration');
  review.textContent = JSON.stringify({
    schema: 'shotloom.video-facts.v1',
    videoPrompt: '全片动作',
    openingFramePrompt: '起始构图',
    shots: [0, 3].map((start) => ({
      start,
      end: start + 3,
      visual: '蜗牛',
      motion: '抬头',
      videoPrompt: `动作${start}`,
      imagePrompt: `静帧${start}`,
    })),
    style: { lighting: '柔和逆光', prompt: '定格动画' },
  });
  store.project.edges.push({
    id: 'source',
    source: video.id,
    target: review.id,
    data: { derivation: 'video-review-source', sourceMediaPath: video.filePath, skipTaskInput: true },
  });
  const facts = parseVideoReverseFacts(review.textContent);
  const original = JSON.stringify(facts);
  const node = (id) => store.project.nodes.find((item) => item.id === id);
  const capture = context.mock.method(desktopApi.file, 'captureVideoFrameToProject', async (path, seconds) => {
    assert.equal(path, video.filePath);
    return { path: `/sample-project/assets/${seconds}.png` };
  });
  const create = (plan) => createReviewProduction(review.id, facts, plan, 6);
  const [scriptId] = await create({ mode: 'recreate', scope: 'shots', frame: 'source' });
  assert.equal(capture.mock.callCount(), 2);
  for (const [index, row] of node(scriptId).storyboardShots.entries()) {
    assert.equal(node(row.imageNodeId).generatedFrom.seconds, index * 3);
    const output = node(row.videoNodeId);
    assert.match(output.prompt, new RegExp(`视频动作：动作${index * 3}`));
    assert.match(output.prompt, new RegExp(`【00\\.00—03\\.00秒｜镜头 ${index + 1}｜3秒】`));
    assert.deepEqual(
      buildGenerationPayload(output, store.project).modelInputs.images.map((item) => item.filePath),
      [`/sample-project/assets/${index * 3}.png`],
    );
    assert.ok(
      store.project.edges.some(
        (edge) => edge.source === row.imageNodeId && edge.target === output.id && edge.data.inputSlot === 'firstFrame',
      ),
    );
  }
  await create({ mode: 'recreate', scope: 'clip', frame: 'redraw' });
  const [image, clip] = store.project.nodes.slice(-2);
  assert.equal(image.prompt, '起始构图');
  assert.equal(clip.prompt, '全片动作');
  assert.ok(
    store.project.edges.some(
      (edge) => edge.source === image.id && edge.target === clip.id && edge.data.inputSlot === 'firstFrame',
    ),
  );
  const [direct] = await create({ mode: 'recreate', scope: 'clip', frame: 'none' });
  assert.equal(buildGenerationPayload(node(direct), store.project).prompt, '全片动作');
  const [adapt] = await create({ mode: 'adapt', idea: '换成刺猬', preserve: ['构图'], references: [] });
  const request = buildGenerationPayload(node(adapt), store.project);
  for (const detail of ['换成刺猬', '蜗牛', '抬头', '柔和逆光', '构图']) assert.ok(request.prompt.includes(detail));
  const [style] = await create({ mode: 'style', idea: '狐狸煮咖啡', preserve: [], references: [] });
  const stylePrompt = buildGenerationPayload(node(style), store.project).prompt;
  assert.match(stylePrompt, /柔和逆光/);
  assert.doesNotMatch(stylePrompt, /蜗牛|全片动作/);
  assert.equal(JSON.stringify(facts), original);
  const count = store.project.nodes.length;
  const trash = context.mock.method(desktopApi.file, 'trash', async () => {});
  capture.mock.mockImplementation(async (_path, seconds) => {
    if (seconds) throw new Error('capture failed');
    return { path: '/sample-project/assets/temp.png' };
  });
  await assert.rejects(create({ mode: 'recreate', scope: 'shots', frame: 'source' }), /capture failed/);
  assert.equal(trash.mock.calls[0].arguments[0], '/sample-project/assets/temp.png');
  assert.equal(store.project.nodes.length, count);
  assert.equal(store.project.tasks.length, 0);
});

test('本地反推证据来自真实视频帧和音轨，拒绝缺失素材', async (context) => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  } catch {
    context.skip('FFmpeg 不在 PATH');
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), 'shotloom-video-reverse-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, 'motion.mp4');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=160x90:rate=24',
    '-t',
    '2',
    '-c:v',
    'mpeg4',
    source,
  ]);
  const withAudio = join(directory, 'motion-with-sound.mp4');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    source,
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440',
    '-shortest',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    withAudio,
  ]);
  const outfile = join(directory, 'media.cjs');
  await build({
    stdin: {
      contents: `import './electron/ipc/commands/media'; export { registerCommandChannel } from './electron/ipc/registry'; export { ipcMain } from 'electron';`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'node',
    outfile,
    plugins: [
      {
        name: 'media-ipc',
        setup(builder) {
          builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
          builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
            contents: `
        export const ipcMain = { handle(_channel, handler) { this.invoke = handler; } };
        export const BrowserWindow = { fromWebContents: () => ({}) };
        export const app = { isPackaged: false };
      `,
          }));
        },
      },
    ],
  });
  const { registerCommandChannel, ipcMain } = createRequire(import.meta.url)(outfile);
  registerCommandChannel();
  const senderFrame = { url: process.env.SHOTLOOM_DEV_URL || 'shotloom://app/index.html' };
  const invoke = (path, command = 'file_sample_video_frames') =>
    ipcMain.invoke({ senderFrame, sender: { mainFrame: senderFrame } }, command, { source: path });
  const result = await invoke(source);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.value.duration, 2);
  assert.deepEqual(
    result.value.frames.map(({ seconds }) => seconds),
    [0, 0.5, 1, 1.5],
  );
  const images = result.value.frames.map(({ dataUrl }) => {
    assert.match(dataUrl, /^data:image\/jpeg;base64,/);
    const bytes = Buffer.from(dataUrl.split(',')[1], 'base64');
    assert.equal(bytes.readUInt16BE(), 0xffd8);
    return dataUrl;
  });
  assert.equal(new Set(images).size, images.length);
  assert.equal((await invoke(join(directory, 'missing.mp4'))).ok, false);
  const sound = await invoke(withAudio, 'file_extract_analysis_audio');
  assert.equal(sound.ok, true, sound.error);
  assert.match(sound.value, /^data:audio\/mpeg;base64,/);
  const bytes = Buffer.from(sound.value.split(',')[1], 'base64');
  assert.ok(bytes.length > 1000);
  assert.deepEqual(await invoke(source, 'file_extract_analysis_audio'), { ok: true, value: '' });
});

test('反推在画布保留证据，仅将采样图接为模型输入，不自动提交', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { desktopApi } = await env.load('services/desktopApi');
  const { addNode } = await env.load('store/nodeStore');
  const { createVideoReversePromptNode, videoReviewSource, captureVideoReviewFrame } = await env.load(
    'app/adapters/canvas/videoReversePromptActions',
  );
  const { buildGenerationPayload, generationUpstreamReadiness } = await env.load('domain/graph/generationPayload');
  const videoPath = '/sample-project/assets/reference.mp4';
  const sheetPath = '/sample-project/assets/evidence.jpg';
  const jpeg = 'data:image/jpeg;base64,/9g=';
  const labels = [];
  const drawn = [];
  const canvas = {
    getContext: () => ({
      fillRect() {},
      drawImage(image) {
        drawn.push(image.src);
      },
      measureText: () => ({ width: 16 }),
      fillText(label) {
        labels.push(label);
      },
    }),
    toDataURL: () => jpeg,
  };
  context.mock.method(desktopApi.file, 'sampleVideoFrames', async (path) => {
    assert.equal(path, videoPath);
    return {
      duration: 2,
      frames: [
        { seconds: 0, dataUrl: jpeg },
        { seconds: 1, dataUrl: jpeg },
      ],
    };
  });
  context.mock.method(desktopApi.file, 'extractAnalysisAudio', async () => '');
  context.mock.method(desktopApi.file, 'saveDataUrlToProject', async (dataUrl, name) => {
    assert.equal(dataUrl, jpeg);
    assert.match(name, /^video-frames-.*\.jpg$/);
    return { path: sheetPath, name: 'evidence.jpg', size: 2 };
  });
  globalThis.document = { createElement: () => canvas };
  globalThis.Image = class {
    naturalWidth = 160;
    naturalHeight = 90;
    set src(value) {
      this.url = value;
      queueMicrotask(() => this.onload());
    }
    get src() {
      return this.url;
    }
  };
  context.after(() => {
    delete globalThis.document;
    delete globalThis.Image;
  });
  store.projectDir = '/sample-project';
  const video = addNode('videoGeneration');
  video.filePath = videoPath;
  await createVideoReversePromptNode(video.id);
  const [evidence, analysis] = store.project.nodes.slice(-2);
  assert.equal(evidence.type, 'imageGeneration');
  assert.equal(analysis.type, 'textGeneration');
  assert.equal(analysis.status, 'idle');
  assert.equal(store.project.tasks.length, 0);
  assert.deepEqual(labels, ['0s', '1s']);
  assert.deepEqual(drawn, [jpeg, jpeg]);
  assert.equal(store.project.edges.find(({ source }) => source === video.id).data.skipTaskInput, true);
  const readiness = generationUpstreamReadiness(analysis, store.project);
  assert.equal(readiness.ready, true, readiness.issues.join('; '));
  const { modelInputs } = buildGenerationPayload(analysis, store.project);
  assert.deepEqual(
    modelInputs.images.map(({ filePath }) => filePath),
    [sheetPath],
  );
  assert.deepEqual(modelInputs.videos, []);
  assert.deepEqual(videoReviewSource(analysis.id), {
    id: video.id,
    title: video.title,
    path: videoPath,
    verified: true,
  });
  const alternatePath = '/sample-project/assets/alternate.mp4';
  video.generatedOutputs = [
    { id: 'original', filePath: videoPath },
    { id: 'alternate', filePath: alternatePath },
  ];
  video.selectedOutputNodeId = 'alternate';
  assert.equal(videoReviewSource(analysis.id).path, videoPath);
  context.mock.method(desktopApi.file, 'captureVideoFrameToProject', async (path, seconds) => {
    assert.equal(path, videoPath);
    assert.equal(seconds, 1);
    return { path: '/sample-project/assets/shot.png', name: 'shot.png' };
  });
  await captureVideoReviewFrame(analysis.id, 1);
  const frame = store.project.nodes.at(-1);
  assert.equal(frame.uploadedFile.filePath, '/sample-project/assets/shot.png');
  assert.equal(frame.generatedFrom.nodeId, video.id);
  assert.ok(
    store.project.edges.some(
      (edge) => edge.source === analysis.id && edge.target === frame.id && edge.data.skipTaskInput,
    ),
  );
  video.archived = true;
  assert.equal(videoReviewSource(analysis.id), null);
  await assert.rejects(captureVideoReviewFrame(analysis.id, 1));
  assert.equal(store.project.tasks.length, 0);
});

test('音画模型发送两种真实附件，结构化结果复用为可编辑分镜与自定义风格', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { settingsStore } = await env.load('store/settingsStore');
  const { desktopApi } = await env.load('services/desktopApi');
  const { addNode } = await env.load('store/nodeStore');
  const actions = await env.load('app/adapters/canvas/videoReversePromptActions');
  const { buildGenerationPayload, generationUpstreamReadiness } = await env.load('domain/graph/generationPayload');
  const { parseVideoReverseFacts } = await env.load('domain/graph/VideoReverseFacts');
  const { DeclarativeAdapter } = await env.load('domain/provider/adapters/declarative');
  const jpeg = 'data:image/jpeg;base64,/9g=';
  const mp3 = 'data:audio/mpeg;base64,SUQz';
  const context2d = { fillRect() {}, drawImage() {}, measureText: () => ({ width: 16 }), fillText() {} };
  globalThis.document = { createElement: () => ({ getContext: () => context2d, toDataURL: () => jpeg }) };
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

  store.projectDir = '/sample-project';
  const video = addNode('videoGeneration');
  video.filePath = '/sample-project/assets/motion.mp4';
  settingsStore.providerConfigs.google = { apiKey: 'test-key' };
  context.mock.method(desktopApi.file, 'sampleVideoFrames', async () => ({
    duration: 2,
    frames: [{ seconds: 0, dataUrl: jpeg }],
  }));
  context.mock.method(desktopApi.file, 'extractAnalysisAudio', async () => mp3);
  context.mock.method(desktopApi.file, 'saveDataUrlToProject', async (data, name) => {
    assert.equal(data, name.endsWith('.mp3') ? mp3 : jpeg);
    return { path: `/sample-project/assets/${name}`, name, size: 3 };
  });
  await actions.createVideoReversePromptNode(video.id);
  const [image, audio, analysis] = store.project.nodes.slice(-3);
  assert.equal(analysis.model, 'gemini-video-reference-analysis');
  assert.equal(store.project.tasks.length, 0);
  const readiness = generationUpstreamReadiness(analysis, store.project);
  assert.equal(readiness.ready, true, readiness.issues.join('; '));
  const { modelInputs, modelContract, prompt } = buildGenerationPayload(analysis, store.project);
  assert.deepEqual(
    modelInputs.images.map(({ filePath }) => filePath),
    [image.filePath],
  );
  assert.deepEqual(
    modelInputs.audios.map(({ filePath }) => filePath),
    [audio.filePath],
  );
  assert.deepEqual(modelInputs.videos, []);

  const sample = JSON.stringify({
    schema: 'shotloom.video-facts.v1',
    videoPrompt: 'Wide dolly shot',
    openingFramePrompt: 'Blue doorway',
    shots: [
      {
        start: 0,
        end: 1.5,
        visual: 'A doorway',
        subjects: 'Visitor',
        setting: 'Hallway',
        camera: 'Dolly',
        dialogue: 'Hello',
        sound: 'Door creak',
      },
    ],
    style: { prompt: 'Cool cyan shadows', palette: 'Cyan' },
    audio: { dialogue: 'Hello' },
  });
  context.mock.method(
    desktopApi.file,
    'readArrayBuffer',
    async (path) => Uint8Array.from(Buffer.from(path.endsWith('.mp3') ? 'SUQz' : '/9g=', 'base64')).buffer,
  );
  const submit = context.mock.method(desktopApi.model, 'chatCompletion', async (body) => {
    assert.match(body.__endpointPath, /:generateContent$/);
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
    assert.match(body.contents[0].parts[0].text, /顶层 videoPrompt 是可独立使用的全片生成稿/);
    assert.deepEqual(
      body.contents[0].parts.map(({ inlineData }) => inlineData?.mimeType),
      [undefined, 'image/jpeg', 'audio/mpeg'],
    );
    return { candidates: [{ content: { parts: [{ text: sample }] } }] };
  });
  const adapter = new DeclarativeAdapter({ id: 'google', name: 'Google' });
  const result = await adapter.submit(
    adapter.compileRequest({ modelContract, taskType: 'textGeneration', modelInputs, prompt }),
  );
  assert.equal(result.status, 'completed');
  assert.equal(submit.mock.callCount(), 1);

  const facts = parseVideoReverseFacts(`\`\`\`json\n${sample}\n\`\`\``);
  assert.equal(facts.audio.dialogue, 'Hello');
  assert.equal(parseVideoReverseFacts('old plaintext result'), null);
  assert.equal(actions.createStoryboardFromVideoReverse(analysis.id, facts), true);
  const storyboard = store.project.nodes.at(-1);
  assert.equal(storyboard.canvasView, 'storyboard-script');
  assert.equal(storyboard.storyboardShots[0].durationSeconds, 1.5);
  assert.equal(storyboard.storyboardShots[0].sound, 'Door creak');
  assert.equal(storyboard.storyboardShots[0].characters, 'Visitor');
  assert.match(storyboard.storyboardShots[0].plot, /Hallway/);
  assert.equal(await actions.saveVideoReverseStyle('Cool light', facts), true);
  assert.equal(settingsStore.imageStyleLibrary.custom.at(-1).prompt, 'Cool cyan shadows');
  assert.equal(submit.mock.callCount(), 1);
});
