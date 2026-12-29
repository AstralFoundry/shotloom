import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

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
  const invoke = (path, command = 'file_sample_video_frames', args = {}) =>
    ipcMain.invoke({ senderFrame, sender: { mainFrame: senderFrame } }, command, { source: path, ...args });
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

  await context.test('检测合成短片的真实切点，区分无切点、截断和失败', async () => {
    const detect = (path) => invoke(path, 'file_detect_video_scene_cuts');
    const synthesize = (name, filter) => {
      const path = join(directory, name);
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', filter, '-c:v', 'mpeg4', path]);
      return path;
    };
    const still = synthesize('still.mp4', 'color=black:s=64x64:r=30:d=1');
    assert.deepEqual(await detect(still), { ok: true, value: { durationMs: 1000, cutPointsMs: [], truncated: false } });
    assert.deepEqual(await invoke(still, 'file_detect_video_scene_cuts', { localOnly: true }), await detect(still));
    for (const command of ['file_detect_video_scene_cuts', 'file_probe_media']) {
      assert.equal((await invoke('http://127.0.0.1:1/not-local.mp4', command, { localOnly: true })).ok, false);
      assert.equal((await invoke(`file://${still}`, command, { localOnly: true })).ok, false);
      const playlist = join(directory, 'playlist.m3u8');
      writeFileSync(playlist, `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${still}\n#EXT-X-ENDLIST\n`);
      assert.equal((await invoke(playlist, command, { localOnly: true })).ok, false);
    }
    const fastCuts = synthesize(
      'fast-cuts.mp4',
      "nullsrc=s=64x64:r=30:d=1,geq=lum='if(mod(floor(N/3),2),235,16)':cb=128:cr=128",
    );
    assert.deepEqual(await detect(fastCuts), {
      ok: true,
      value: { durationMs: 1000, cutPointsMs: [100, 200, 300, 400, 500, 600, 700, 800, 900], truncated: false },
    });
    const sampled = await invoke(fastCuts);
    assert.equal(sampled.ok, true, sampled.error);
    assert.equal(sampled.value.sceneCuts, 0);
    assert.deepEqual(
      sampled.value.frames.map(({ seconds }) => seconds),
      [0, 0.5],
    );
    const manyCuts = synthesize(
      'many-cuts.mp4',
      "nullsrc=s=64x64:r=60:d=13,geq=lum='if(mod(floor(N/3),2),235,16)':cb=128:cr=128",
    );
    assert.deepEqual(await detect(manyCuts), {
      ok: true,
      value: {
        durationMs: 13000,
        cutPointsMs: Array.from({ length: 240 }, (_, index) => (index + 1) * 50),
        truncated: true,
      },
    });
    const missing = await detect(join(directory, 'missing.mp4'));
    assert.equal(missing.ok, false);
    const corrupt = join(directory, 'broken.mp4');
    writeFileSync(corrupt, 'not a media file');
    assert.equal((await detect(corrupt)).ok, false);
    const coverOnly = join(directory, 'cover-only.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=1',
      '-f',
      'lavfi',
      '-i',
      'color=black:s=64x64',
      '-map',
      '0:a',
      '-map',
      '1:v',
      '-c:a',
      'aac',
      '-c:v',
      'mjpeg',
      '-frames:v',
      '1',
      '-disposition:v:0',
      'attached_pic',
      coverOnly,
    ]);
    // Positive duration and video dimensions from the cover alone, but no decodable motion stream.
    assert.equal((await invoke(coverOnly, 'file_probe_media')).ok, true);
    const noMotion = await detect(coverOnly);
    assert.equal(noMotion.ok, false);
    assert.match(noMotion.error, /2cb490f7af/);
  });

  await context.test('切片回执顺序稳定，重名不覆盖，编码或发布失败不留下本批文件', async () => {
    const output = join(directory, 'assets');
    mkdirSync(output);
    const occupied = join(output, 'part.mp4');
    writeFileSync(occupied, 'existing asset');
    const ranges = [
      { startMs: 0, endMs: 1000 },
      { startMs: 1000, endMs: 2000 },
    ];
    const split = (args) => invoke(withAudio, 'file_split_video', args);
    const args = { directory: output, names: ['part.mp4', 'part.mp4'], ranges };
    const first = await split(args);
    assert.equal(first.ok, true, first.error);
    assert.equal(first.value.hasAudio, true);
    assert.deepEqual(
      first.value.segments.map(({ name }) => name),
      ['part-2.mp4', 'part-3.mp4'],
    );
    for (const [index, segment] of first.value.segments.entries()) {
      assert.deepEqual({ startMs: segment.startMs, endMs: segment.endMs }, ranges[index]);
      assert.equal(segment.filePath, join(output, segment.name));
      assert.ok(segment.size > 0);
      assert.equal((await invoke(segment.filePath, 'file_has_audio')).value, true);
    }
    const before = readdirSync(output).sort();
    const failedEncode = await split({ ...args, ranges: [ranges[0], { startMs: 3000, endMs: 4000 }] });
    assert.equal(failedEncode.ok, false);
    assert.deepEqual(readdirSync(output).sort(), before);

    const failedPublish = await split({ ranges, targets: [join(output, 'rolled-back.mp4'), occupied] });
    assert.equal(failedPublish.ok, false);
    assert.deepEqual(readdirSync(output).sort(), before);
    assert.equal(readFileSync(occupied, 'utf8'), 'existing asset');

    const [left, right] = await Promise.all([split(args), split(args)]);
    assert.equal(left.ok, true, left.error);
    assert.equal(right.ok, true, right.error);
    assert.equal(new Set([...left.value.segments, ...right.value.segments].map(({ path }) => path)).size, 4);
    assert.equal(readFileSync(occupied, 'utf8'), 'existing asset');
  });
});

test('反推在画布保留证据，仅将采样图接为模型输入，不自动提交', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { desktopApi } = await env.load('services/desktopApi');
  const { addNode } = await env.load('store/nodeStore');
  const { createVideoReversePromptNode, videoReviewSource } = await env.load(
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
  const { settingsStore } = await env.load('store/settingsStore');
  settingsStore.providerConfigs.google = { apiKey: 'test-key' };
  const video = addNode('videoGeneration');
  video.filePath = videoPath;
  await createVideoReversePromptNode(video.id);
  const [evidence, analysis] = store.project.nodes.slice(-2);
  assert.equal(evidence.type, 'imageGeneration');
  assert.equal(analysis.type, 'textGeneration');
  assert.equal(store.project.tasks.length, 1);
  assert.equal(store.project.tasks[0].nodeId, analysis.id);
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
  video.archived = true;
  assert.equal(videoReviewSource(analysis.id), null);
  assert.equal(store.project.tasks.length, 1);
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
  assert.equal(store.project.tasks.length, 1);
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
    schema: 'shotloom.video-facts.v2',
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
  assert.equal(submit.mock.callCount(), 1);
});
