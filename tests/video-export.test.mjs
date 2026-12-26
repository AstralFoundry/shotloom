import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// 真实打包主进程的导出模块，只替换边界（IPC 命令层不参与），验证解析与校验契约。
const bundled = await build({
  stdin: {
    contents: `export { parseVideoEditorProject, exportVideoEditorProject } from './electron/core/videoExport';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const bundleRoot = mkdtempSync(join(tmpdir(), 'shotloom-video-export-'));
const bundleFile = join(bundleRoot, 'video-export.mjs');
writeFileSync(bundleFile, bundled.outputFiles[0].text);
const { parseVideoEditorProject, exportVideoEditorProject } = await import(pathToFileURL(bundleFile));
test.after(() => rmSync(bundleRoot, { recursive: true, force: true }));

function validProject(overrides = {}) {
  return {
    settings: { width: 1280, height: 720, fps: 30 },
    assets: [],
    tracks: [
      {
        type: 'video',
        clips: [{ id: 'clip-1', type: 'video', assetId: 'asset-1', timelineStart: 0, trimStart: 0, trimEnd: 5 }],
      },
    ],
    ...overrides,
  };
}

function localizedKey(error) {
  assert.ok(error instanceof Error);
  const envelope = JSON.parse(error.message);
  assert.equal(envelope.type, 'shotloom:localized-error');
  return envelope.key;
}

test('parseVideoEditorProject 补齐默认字段并保留显式值', () => {
  const project = parseVideoEditorProject({
    settings: { width: 1920, height: 1080, fps: 60, backgroundColor: '#112233' },
    assets: [{ id: 'asset-1', type: 'video', sourceFile: '/tmp/a.mp4', duration: 12 }],
    tracks: [
      {
        type: 'video',
        muted: true,
        clips: [
          {
            id: 'clip-1',
            type: 'video',
            assetId: 'asset-1',
            timelineStart: 1,
            trimStart: 0,
            trimEnd: 4,
            speed: 2,
            transform: { x: 10, width: 640 },
            style: { fontSize: 48 },
            fromClipId: 'clip-0',
          },
        ],
      },
    ],
  });
  assert.deepEqual(project.settings, {
    width: 1920,
    height: 1080,
    fps: 60,
    backgroundColor: '#112233',
  });
  assert.deepEqual(project.assets, [
    { id: 'asset-1', type: 'video', sourceFile: '/tmp/a.mp4', sourceUrl: '', duration: 12 },
  ]);
  assert.equal(project.tracks[0].hidden, false);
  assert.equal(project.tracks[0].muted, true);
  assert.deepEqual(project.tracks[0].clips[0], {
    id: 'clip-1',
    type: 'video',
    assetId: 'asset-1',
    timelineStart: 1,
    trimStart: 0,
    trimEnd: 4,
    speed: 2,
    duration: 0,
    muted: false,
    volume: 1,
    text: '',
    transform: { x: 10, y: 0, width: 640, height: 0, angle: 0, opacity: 1, fit: 'fit' },
    style: { fontSize: 48, color: '#ffffff' },
    effectKey: '',
    transitionKey: '',
    fromClipId: 'clip-0',
  });
});

test('parseVideoEditorProject 拒绝缺失或类型错误的必填字段', () => {
  assert.throws(() => parseVideoEditorProject(null), /project 必须是对象/);
  assert.throws(() => parseVideoEditorProject({}), /缺少 settings/);
  assert.throws(
    () => parseVideoEditorProject({ settings: { width: '1280', height: 720, fps: 30 } }),
    /settings\.width/,
  );
  assert.throws(
    () =>
      parseVideoEditorProject({
        settings: { width: 1280, height: 720, fps: 30 },
        tracks: [{ type: 'video', clips: [{}] }],
      }),
    /clip\.id/,
  );
});

test('exportVideoEditorProject 先校验工程再做文件操作', async (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'shotloom-export-check-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const cancelled = { cancelled: false };
  const target = join(dir, 'out.mp4');
  const cases = [
    [{ ...validProject(), settings: { width: 8, height: 720, fps: 30 } }, 'native.error.b2f045ec8d'],
    [{ ...validProject(), settings: { width: 1280, height: 720, fps: 0 } }, 'native.error.8361d921ae'],
    [validProject({ tracks: [] }), 'native.error.0dbe5c75b7'],
    [
      validProject({
        tracks: [{ type: 'unknown', clips: [{ id: 'clip-1', type: 'video', assetId: 'asset-1', trimEnd: 5 }] }],
      }),
      'native.error.23733fdfc9',
    ],
    [
      validProject({
        tracks: [
          {
            type: 'video',
            clips: [{ id: 'clip-1', type: 'video', assetId: 'asset-1', timelineStart: -1, trimEnd: 5 }],
          },
        ],
      }),
      'native.error.94bb7de088',
    ],
  ];
  for (const [project, key] of cases) {
    await assert.rejects(
      () => exportVideoEditorProject(target, parseVideoEditorProject(project), cancelled),
      (error) => {
        assert.equal(localizedKey(error), key);
        return true;
      },
    );
  }
});

test('exportVideoEditorProject 拒绝无效目标路径与不存在的素材引用', async (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'shotloom-export-target-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const cancelled = { cancelled: false };
  const project = parseVideoEditorProject(validProject());

  await assert.rejects(
    () => exportVideoEditorProject('', project, cancelled),
    (error) => {
      assert.equal(localizedKey(error), 'native.error.1a39aa5fae');
      return true;
    },
  );
  await assert.rejects(
    () => exportVideoEditorProject(join(dir, 'out.mov'), project, cancelled),
    (error) => {
      assert.equal(localizedKey(error), 'native.error.51267563df');
      return true;
    },
  );
  await assert.rejects(
    () => exportVideoEditorProject(join(dir, 'out.mp4'), project, cancelled),
    (error) => {
      assert.equal(localizedKey(error), 'native.error.fcf7d5f146');
      return true;
    },
  );
});

test('exportVideoEditorProject 拒绝超出边界的时间线与素材时长', async (context) => {
  const dir = mkdtempSync(join(tmpdir(), 'shotloom-export-bounds-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const cancelled = { cancelled: false };
  const project = parseVideoEditorProject({
    ...validProject(),
    assets: [{ id: 'asset-1', type: 'video', sourceFile: '/tmp/a.mp4', duration: -1 }],
  });
  await assert.rejects(
    () => exportVideoEditorProject(join(dir, 'out.mp4'), project, cancelled),
    (error) => {
      assert.equal(localizedKey(error), 'native.error.e921dee5e7');
      return true;
    },
  );
});
