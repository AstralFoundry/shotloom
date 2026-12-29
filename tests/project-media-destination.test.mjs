import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';
import { installDesktopBridge } from './helpers/desktopBridge.mjs';

let env, store, api;
const calls = [];
before(async () => {
  env = await createRendererEnv({ storage: new Map(), withWindow: true });
  ({ store } = await env.load('store/projectStore'));
  const { createElectronApi } = await env.load('services/electronApi');
  installDesktopBridge({
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === 'file_resolve_unique_path') return `${args.directory}/${args.name}`;
      if (command === 'generation_download') return { filePath: args.request.target };
      if (command === 'file_split_video') {
        store.projectDir = '/different-project';
        await Promise.resolve();
        return { segments: [], hasAudio: false };
      }
      if (command === 'file_detect_video_scene_cuts')
        return { durationMs: 2000, cutPointsMs: [1000], truncated: false };
      return null;
    },
  });
  api = createElectronApi({});
});
after(async () => env?.dispose());

test('媒体落盘只读取当前公共项目对象，切换后不使用旧会话目录', async () => {
  localStorage.setItem('shotloom-session', JSON.stringify({ projectDir: '/old-project', project: {} }));
  store.projectDir = '/current-project';
  store.project = {};
  const first = await api.file.downloadUrlToProject('https://cdn.example.com/clip.mp4', 'clip.mp4');
  assert.equal(first.filePath, '/current-project/assets/clip.mp4');
  store.projectDir = '/next-project';
  store.project = { library: { assetRootDir: '/shared-assets' } };
  const next = await api.file.downloadUrlToProject('https://cdn.example.com/frame.png', 'frame.png');
  assert.equal(next.filePath, '/next-project/assets/frame.png');
  assert.equal(
    calls.some((call) => JSON.stringify(call).includes('/old-project')),
    false,
  );
});

test('没有当前工程目录时拒绝落盘，不能退回旧会话', async () => {
  store.projectDir = null;
  store.project = {};
  const count = calls.length;
  await assert.rejects(api.file.downloadUrlToProject('https://cdn.example.com/a.png', 'a.png'), /保存|项目|目录/);
  assert.equal(calls.length, count);
});

test('拆镜读取无需项目，切片批次只提交一个固定工程目录', async () => {
  store.projectDir = null;
  const source = '/source.mp4';
  const ranges = [
    { startMs: 0, endMs: 1000 },
    { startMs: 1000, endMs: 2000 },
  ];
  const names = ['clip.mp4', 'clip.mp4'];
  assert.deepEqual(await api.file.detectVideoSceneCuts(source), {
    durationMs: 2000,
    cutPointsMs: [1000],
    truncated: false,
  });
  assert.deepEqual(calls.at(-1), { command: 'file_detect_video_scene_cuts', args: { source } });
  await assert.rejects(api.file.splitVideoToProject(source, ranges, names), /保存|项目|目录/);

  store.projectDir = '/split-project';
  const count = calls.length;
  await api.file.splitVideoToProject(source, ranges, names);
  assert.deepEqual(calls.slice(count), [
    { command: 'file_split_video', args: { source, ranges, directory: '/split-project/assets', names } },
  ]);
  assert.equal(store.projectDir, '/different-project');
});
