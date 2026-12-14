import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('本地抽帧命令返回按时间排序的真实 JPEG，拒绝缺失素材', async (context) => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  } catch {
    context.skip('FFmpeg 不在 PATH');
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), 'shotloom-video-reverse-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, 'motion.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24', '-t', '2', '-c:v', 'mpeg4', source]);
  const outfile = join(directory, 'media.cjs');
  await build({
    stdin: { contents: `import './electron/ipc/commands/media'; export { registerCommandChannel } from './electron/ipc/registry'; export { ipcMain } from 'electron';`, resolveDir: process.cwd() },
    bundle: true, platform: 'node', outfile,
    plugins: [{ name: 'media-ipc', setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
      builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `
        export const ipcMain = { handle(_channel, handler) { this.invoke = handler; } };
        export const BrowserWindow = { fromWebContents: () => ({}) };
        export const app = { isPackaged: false };
      ` }));
    } }],
  });
  const { registerCommandChannel, ipcMain } = createRequire(import.meta.url)(outfile);
  registerCommandChannel();
  const senderFrame = { url: process.env.SHOTLOOM_DEV_URL || 'shotloom://app/index.html' };
  const invoke = (path) => ipcMain.invoke({ senderFrame, sender: { mainFrame: senderFrame } }, 'file_sample_video_frames', { source: path });
  const result = await invoke(source);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.value.duration, 2);
  assert.deepEqual(result.value.frames.map(({ seconds }) => seconds), [0, 0.5, 1, 1.5]);
  const images = result.value.frames.map(({ dataUrl }) => {
    assert.match(dataUrl, /^data:image\/jpeg;base64,/);
    const bytes = Buffer.from(dataUrl.split(',')[1], 'base64');
    assert.equal(bytes.readUInt16BE(), 0xffd8);
    return dataUrl;
  });
  assert.equal(new Set(images).size, images.length);
  assert.equal((await invoke(join(directory, 'missing.mp4'))).ok, false);
});

test('反推在画布保留证据，仅将采样图接为模型输入，不自动提交', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { desktopApi } = await env.load('services/desktopApi');
  const { addNode } = await env.load('store/nodeStore');
  const { createVideoReversePromptNode } = await env.load('app/adapters/canvas/videoReversePromptActions');
  const { buildGenerationPayload, generationUpstreamReadiness } = await env.load('domain/graph/generationPayload');
  const videoPath = '/sample-project/assets/reference.mp4';
  const sheetPath = '/sample-project/assets/evidence.jpg';
  const jpeg = 'data:image/jpeg;base64,/9g=';
  const labels = [];
  const drawn = [];
  const canvas = {
    getContext: () => ({
      fillRect() {}, drawImage(image) { drawn.push(image.src); },
      measureText: () => ({ width: 16 }), fillText(label) { labels.push(label); },
    }),
    toDataURL: () => jpeg,
  };
  context.mock.method(desktopApi.file, 'sampleVideoFrames', async (path) => {
    assert.equal(path, videoPath);
    return { duration: 2, frames: [{ seconds: 0, dataUrl: jpeg }, { seconds: 1, dataUrl: jpeg }] };
  });
  context.mock.method(desktopApi.file, 'saveDataUrlToProject', async (dataUrl, name) => {
    assert.equal(dataUrl, jpeg);
    assert.match(name, /^video-frames-.*\.jpg$/);
    return { path: sheetPath, name: 'evidence.jpg', size: 2 };
  });
  globalThis.document = { createElement: () => canvas };
  globalThis.Image = class {
    naturalWidth = 160;
    naturalHeight = 90;
    set src(value) { this.url = value; queueMicrotask(() => this.onload()); }
    get src() { return this.url; }
  };
  context.after(() => { delete globalThis.document; delete globalThis.Image; });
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
  assert.deepEqual(modelInputs.images.map(({ filePath }) => filePath), [sheetPath]);
  assert.deepEqual(modelInputs.videos, []);
});
