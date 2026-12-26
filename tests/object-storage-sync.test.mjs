import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer as createHttpServer } from 'node:http';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

const root = mkdtempSync(join(tmpdir(), 'shotloom-object-sync-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

const bundledCore = await build({
  stdin: {
    contents: `export * from './electron/core/remoteMedia'; export * from './electron/core/projectStorage'; export * from './electron/core/db'; export * from './electron/core/storage'; export * from './electron/core/files';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const coreFile = join(root, 'core.cjs');
writeFileSync(coreFile, bundledCore.outputFiles[0].text);
const core = createRequire(import.meta.url)(coreFile);

test('盘点本地媒体：工程项目素材、节点上传、生成产物、剪辑工程、备注图与全局素材库，跳过远端地址', async () => {
  const { collectObjectStorageCandidates } = await import('../renderer/src/domain/asset/ObjectStorageSync.ts');
  const project = {
    materials: [
      { id: 'm1', path: '/project/assets/a.png', name: 'a.png', mimeType: 'image/png', resourceType: 'image' },
      { id: 'm2', path: '/project/assets/b.mp4', name: 'b.mp4', mimeType: 'video/mp4', resourceType: 'video' },
      { id: 'm3', path: '/project/assets/a.png', name: 'duplicate.png' },
      { id: 'm4', path: 'https://cdn.example.com/already.png', name: 'remote.png' },
    ],
    nodes: [
      {
        id: 'n1',
        type: 'imageGeneration',
        uploadedFile: {
          path: '/project/assets/upload.png',
          name: 'upload.png',
          type: 'image/png',
          resourceType: 'image',
        },
        generatedOutputs: [
          { id: 'o1', filePath: '/project/assets/out.mp4', resourceType: 'video', mimeType: 'video/mp4' },
        ],
        annotationImagePath: '/project/assets/note.png',
      },
      {
        id: 'clip',
        type: 'clipStudio',
        videoEditProject: {
          assets: [{ id: 'a1', type: 'audio', name: 'voice.wav', sourceFile: '/project/assets/voice.wav' }],
        },
      },
    ],
    videoEditorSession: {
      project: {
        assets: [{ id: 'w1', type: 'video', name: 'workspace.mp4', sourceFile: '/project/assets/workspace.mp4' }],
      },
    },
    canvasHistory: [
      {
        materials: [{ id: 'old', path: '/project/assets/history-only.png', name: 'history-only.png' }],
        nodes: [],
      },
    ],
  };
  const library = [
    { id: 'lm1', path: '/library/hero.png', name: 'hero.png', mimeType: 'image/png', resourceType: 'image' },
    { id: 'lm2', path: '/project/assets/a.png', name: 'a.png' },
  ];
  const candidates = collectObjectStorageCandidates(project, library);
  const byPath = new Map(candidates.map((item) => [item.path, item]));
  assert.deepEqual([...byPath.keys()].sort(), [
    '/library/hero.png',
    '/project/assets/a.png',
    '/project/assets/b.mp4',
    '/project/assets/history-only.png',
    '/project/assets/note.png',
    '/project/assets/out.mp4',
    '/project/assets/upload.png',
    '/project/assets/voice.wav',
    '/project/assets/workspace.mp4',
  ]);
  assert.equal(byPath.get('/project/assets/a.png').name, 'a.png', '重复路径只保留第一条真实记录');
  assert.equal(byPath.get('/project/assets/out.mp4').resourceType, 'video');
  assert.equal(byPath.get('/project/assets/voice.wav').resourceType, 'audio');
  assert.equal(byPath.get('/project/assets/note.png').mimeType, 'image/png');
});

test('路径替换只改写完全匹配的本地路径字符串，并给素材补对象键与来源', async () => {
  const { replaceMediaPathInDocuments, markLocalResourceRemoved } = await import(
    '../renderer/src/domain/asset/ObjectStorageSync.ts'
  );
  const oldPath = '/project/assets/a.png';
  const url = 'https://media.s3.example.com/shotloom/references/hash.png';
  const project = {
    materials: [
      { id: 'm1', path: oldPath, filePath: oldPath, name: 'a.png', checksum: 'abc' },
      { id: 'm2', path: '/project/assets/keep.png', name: 'keep.png' },
    ],
    nodes: [
      {
        id: 'n1',
        filePath: oldPath,
        uploadedFile: { path: oldPath, filePath: oldPath, name: 'a.png' },
        generatedOutputs: [{ id: 'o1', filePath: oldPath }],
        prompt: `参考 ${url} 与 ${oldPath}`,
      },
      {
        id: 'clip',
        videoEditProject: { assets: [{ id: 'a1', sourceFile: oldPath, sourceUrl: oldPath }] },
      },
    ],
    edges: [{ id: 'e1', data: { sourceMediaPath: oldPath } }],
    canvasHistory: [
      { nodes: [{ id: 'n1', uploadedFile: { path: oldPath } }], materials: [{ id: 'm1', path: oldPath }] },
    ],
    tasks: [{ id: 't1', result: { archivedFiles: [{ id: 'm1', path: oldPath }] } }],
  };
  const library = [{ id: 'lm1', path: oldPath, filePath: oldPath, name: 'a.png' }];
  const count = replaceMediaPathInDocuments(project, library, oldPath, url, 'shotloom/references/hash.png');
  assert.ok(count > 0);
  // 素材记录保留名称、checksum 等原字段，只替换路径并补来源
  const material = project.materials[0];
  assert.equal(material.path, url);
  assert.equal(material.filePath, url);
  assert.equal(material.name, 'a.png');
  assert.equal(material.checksum, 'abc');
  assert.equal(material.objectKey, 'shotloom/references/hash.png');
  assert.equal(material.remoteUrl, url);
  assert.equal(material.storageProvider, 'object-storage');
  // 其他路径不受影响
  assert.equal(project.materials[1].path, '/project/assets/keep.png');
  assert.equal(project.nodes[0].filePath, url);
  assert.equal(project.nodes[0].uploadedFile.path, url);
  assert.equal(project.nodes[0].generatedOutputs[0].filePath, url);
  assert.equal(project.nodes[1].videoEditProject.assets[0].sourceFile, url);
  assert.equal(project.edges[0].data.sourceMediaPath, url);
  assert.equal(project.canvasHistory[0].nodes[0].uploadedFile.path, url);
  assert.equal(project.canvasHistory[0].materials[0].path, url);
  assert.equal(project.tasks[0].result.archivedFiles[0].path, url);
  assert.equal(library[0].path, url);
  assert.equal(library[0].objectKey, 'shotloom/references/hash.png');
  // 只替换完整匹配的路径字符串，提示词里内嵌的文字不做猜测性改写
  assert.equal(project.nodes[0].prompt, `参考 ${url} 与 ${oldPath}`);
  markLocalResourceRemoved(project.materials, url);
  assert.equal(project.materials[0].localPathRemoved, true);
  assert.equal(project.materials[1].localPathRemoved, undefined);
  // 无匹配时返回 0 且不改动
  const untouched = { materials: [{ id: 'x', path: '/other.png' }] };
  const before = JSON.stringify(untouched);
  assert.equal(replaceMediaPathInDocuments(untouched, [], oldPath, url, 'k'), 0);
  assert.equal(JSON.stringify(untouched), before);
});

test('原生历史快照路径替换：项目快照、剪辑快照与记录中的旧路径同步更新', () => {
  const database = join(root, 'project.sqlite');
  core.createProjectSnapshot(database, {
    id: 's1',
    createdAt: '2026-01-01T00:00:00.000Z',
    reason: 'manual',
    contentHash: 'hash',
    payloadBytes: 10,
    mediaRefs: ['m1'],
    payload: { materials: [{ id: 'm1', path: '/old/a.png' }], untouched: '/old/a.png.bak' },
  });
  core.saveEditorSnapshot(database, 'clip-1', {
    assets: [{ sourceFile: '/old/a.png', sourceUrl: `shotloom://asset/${encodeURIComponent('/old/a.png')}` }],
  });
  core.setEditorRecord(database, 'clip-1', 'undo', { sourceFile: '/old/a.png', preview: 'file:///old/a.png' });
  const updated = core.replaceProjectMediaPath(database, '/old/a.png', 'https://cdn.example.com/a.png');
  assert.equal(updated, 3);
  const snapshot = core.readProjectSnapshot(database, 's1');
  assert.equal(snapshot.materials[0].path, 'https://cdn.example.com/a.png');
  assert.equal(snapshot.untouched, '/old/a.png.bak');
  const editorSnapshot = core.editorSnapshot(database, 'clip-1');
  assert.equal(editorSnapshot.assets[0].sourceFile, 'https://cdn.example.com/a.png');
  assert.equal(editorSnapshot.assets[0].sourceUrl, 'https://cdn.example.com/a.png');
  const record = core.editorRecord(database, 'clip-1', 'undo');
  assert.equal(record.sourceFile, 'https://cdn.example.com/a.png');
  assert.equal(record.preview, 'https://cdn.example.com/a.png');
  // 已替换过的路径不再命中
  assert.equal(core.replaceProjectMediaPath(database, '/old/a.png', 'https://cdn.example.com/other.png'), 0);
});

test('远端媒体解析：按 URL 缓存到本机、并发共享一次下载、保留原后缀并拒绝非 http', async (context) => {
  const contents = Buffer.from('fake-remote-media-bytes');
  let hits = 0;
  const server = createHttpServer((req, res) => {
    if (req.url === '/media/hero.png') {
      hits += 1;
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(contents);
      return;
    }
    res.writeHead(404);
    res.end('missing');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(
    () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  const appData = realpathSync(mkdtempSync(join(tmpdir(), 'shotloom-remote-')));
  context.after(() => rmSync(appData, { recursive: true, force: true }));

  assert.equal(await core.resolveMediaSource('/local/file.png', appData), '/local/file.png');
  assert.equal(await core.resolveMediaSource('data:image/png;base64,AA==', appData), 'data:image/png;base64,AA==');
  await assert.rejects(
    () => core.resolveMediaSource('ftp://example.com/a.png', appData),
    /native\.remoteMedia\.invalidUrl/,
  );

  const [first, second] = await Promise.all([
    core.resolveMediaSource(`${base}/media/hero.png`, appData),
    core.resolveMediaSource(`${base}/media/hero.png`, appData),
  ]);
  assert.equal(first, second);
  assert.ok(first.endsWith('.png'));
  assert.equal(hits, 1, '并发解析同一 URL 只下载一次');
  assert.deepEqual(readFileSync(first), contents);
  const third = await core.resolveMediaSource(`${base}/media/hero.png`, appData);
  assert.equal(third, first);
  assert.equal(hits, 1, '缓存命中不再下载');

  // 无后缀 URL 依据响应头保存为对应扩展名
  const noExtServer = createHttpServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'video/mp4' });
    res.end(Buffer.from('video'));
  });
  await new Promise((resolve) => noExtServer.listen(0, '127.0.0.1', resolve));
  context.after(
    () =>
      new Promise((done) => {
        noExtServer.close(done);
        noExtServer.closeAllConnections();
      }),
  );
  const resolved = await core.resolveMediaSource(
    `http://127.0.0.1:${noExtServer.address().port}/download?id=1`,
    appData,
  );
  assert.ok(resolved.endsWith('.bin'), '无后缀 URL 使用 .bin，内容类型交给探测工具识别');
  await assert.rejects(() => core.resolveMediaSource(`${base}/missing.png`, appData), /native\.remoteMedia\.status/);
});

test('本地副本清理只允许素材根目录内的普通文件，拒绝路径穿越、目录和符号链接越界', async (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shotloom-delete-local-')));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const assets = join(root, 'project', 'assets');
  const library = join(root, 'library');
  const outside = join(root, 'outside');
  for (const directory of [assets, library, outside]) mkdirSync(directory, { recursive: true });
  writeFileSync(join(assets, 'a.png'), 'a');
  writeFileSync(join(assets, 'b.png'), 'b');
  writeFileSync(join(library, 'lib.png'), 'lib');
  writeFileSync(join(outside, 'secret.txt'), 'secret');
  const roots = [assets, library];

  // 根目录内文件可以删除
  const firstPath = realpathSync(join(assets, 'a.png'));
  assert.deepEqual(await core.deleteLocalFileWithinRoots(join(assets, 'a.png'), roots), {
    deleted: true,
    path: firstPath,
  });
  assert.equal(existsSync(join(assets, 'a.png')), false);
  assert.equal((await core.deleteLocalFileWithinRoots(join(library, 'lib.png'), roots)).deleted, true);

  // 根目录外文件、路径穿越、目录、缺失文件与空根列表都不删
  assert.equal((await core.deleteLocalFileWithinRoots(join(outside, 'secret.txt'), roots)).deleted, false);
  assert.equal(existsSync(join(outside, 'secret.txt')), true);
  assert.equal(
    (await core.deleteLocalFileWithinRoots(join(assets, '..', '..', 'outside', 'secret.txt'), roots)).deleted,
    false,
  );
  assert.equal(existsSync(join(outside, 'secret.txt')), true);
  assert.equal((await core.deleteLocalFileWithinRoots(assets, roots)).deleted, false);
  assert.equal((await core.deleteLocalFileWithinRoots(join(assets, 'missing.png'), roots)).deleted, false);
  assert.equal((await core.deleteLocalFileWithinRoots(join(assets, 'b.png'), [])).deleted, false);
  assert.equal(existsSync(join(assets, 'b.png')), true);

  // 指向根目录外的符号链接按真实路径判断，不删除目标文件
  const link = join(assets, 'escape.png');
  symlinkSync(join(outside, 'secret.txt'), link);
  assert.equal((await core.deleteLocalFileWithinRoots(link, roots)).deleted, false);
  assert.equal(existsSync(join(outside, 'secret.txt')), true);
  assert.equal(
    (await core.deleteLocalFileWithinRoots(join(root, 'project', 'assets', '..', 'assets', 'b.png'), roots)).deleted,
    true,
  );
});

test('同步服务：上传、改写工程与素材库路径、保存后删除本地副本；失败保留本地并记录错误', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { createProject } = await env.load('store/projectNormalization');
  const { settingsStore } = await env.load('store/settingsStore');
  const { desktopApi } = await env.load('services/desktopApi');
  const { localAssetLibrary } = await env.load('store/localAssetLibraryStore');
  const { objectStorageSyncStore, resetObjectStorageSyncState } = await env.load('store/objectStorageSyncStore');
  const syncService = await env.load('services/objectStorageSyncService');

  store.project = createProject('Sync');
  store.projectDir = '/sync-project';
  store.project.materials.push(
    { id: 'm1', path: '/sync-project/assets/a.png', name: 'a.png', mimeType: 'image/png', resourceType: 'image' },
    { id: 'm2', path: '/sync-project/assets/b.mp4', name: 'b.mp4', mimeType: 'video/mp4', resourceType: 'video' },
  );
  store.project.nodes.push({
    id: 'n1',
    type: 'imageGeneration',
    title: '镜头',
    filePath: '/sync-project/assets/a.png',
    uploadedFile: { path: '/sync-project/assets/a.png', filePath: '/sync-project/assets/a.png', name: 'a.png' },
  });
  localAssetLibrary.catalog.materials = [
    { id: 'lm1', path: '/sync-project/assets/a.png', name: 'a.png', mimeType: 'image/png' },
  ];
  localAssetLibrary.loaded = true;
  settingsStore.objectStorage = {
    endpoint: 'https://s3.example.com',
    bucket: 'media',
    region: 'auto',
    accessKeyId: 'ak',
    secretAccessKey: 'sk',
    publicBaseUrl: '',
  };

  const uploads = [];
  const deleted = [];
  const replaced = [];
  const savedSnapshots = [];
  const original = {
    upload: desktopApi.objectStorage.upload,
    deleteLocal: desktopApi.objectStorage.deleteLocal,
    replaceMediaPath: desktopApi.objectStorage.replaceMediaPath,
    save: desktopApi.project.save,
    globalRoot: desktopApi.file.getGlobalAssetRoot,
    localGet: desktopApi.localAssets.getCatalog,
    localSet: desktopApi.localAssets.setCatalog,
  };
  desktopApi.localAssets.getCatalog = async () => JSON.parse(JSON.stringify(localAssetLibrary.catalog));
  desktopApi.localAssets.setCatalog = async (catalog) => catalog;
  desktopApi.file.getGlobalAssetRoot = async () => '/global-library';
  desktopApi.project.save = async (_directory, project) => {
    savedSnapshots.push(JSON.parse(JSON.stringify(project)));
    return {
      filePath: '/sync-project/project.sqlite',
      projectDir: '/sync-project',
      project: { ...project, storageRevision: 1 },
    };
  };
  desktopApi.objectStorage.upload = async (input) => {
    uploads.push(input);
    const key = `shotloom/references/${uploads.length}.${input.fileName.split('.').pop()}`;
    return { url: `https://media.s3.example.com/${key}`, key };
  };
  desktopApi.objectStorage.replaceMediaPath = async (directory, oldPath, newUrl) => {
    replaced.push({ directory, oldPath, newUrl });
    return 1;
  };
  desktopApi.objectStorage.deleteLocal = async (path, roots) => {
    deleted.push({ path, roots });
    return { deleted: true, path };
  };
  try {
    await syncService.startObjectStorageSync();
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].filePath, '/sync-project/assets/a.png');
    assert.equal(uploads[1].filePath, '/sync-project/assets/b.mp4');
    assert.equal(objectStorageSyncStore.phase, 'completed');
    assert.equal(objectStorageSyncStore.uploaded, 2);
    assert.equal(objectStorageSyncStore.failed, 0);
    // 工程内路径已替换为公网地址
    assert.match(store.project.materials[0].path, /^https:\/\/media\.s3\.example\.com\/shotloom\/references\//);
    assert.equal(store.project.nodes[0].filePath, store.project.materials[0].path);
    assert.equal(store.project.nodes[0].uploadedFile.path, store.project.materials[0].path);
    assert.equal(localAssetLibrary.catalog.materials[0].path, store.project.materials[0].path);
    // 先保存工程，再删除本地副本；删除只需在项目与全局素材目录内
    assert.equal(savedSnapshots.length, 2);
    assert.match(savedSnapshots[0].materials[0].path, /^https:\/\/media\.s3\.example\.com\//);
    assert.equal(replaced.length, 2);
    assert.equal(deleted.length, 2);
    assert.ok(deleted[0].roots.includes('/sync-project/assets'));
    assert.ok(deleted[0].roots.includes('/global-library'));
    assert.equal(store.project.materials[0].localPathRemoved, true, '删除成功后标记本地副本已清理');
    // 已迁移资源不会被再次盘点
    uploads.length = 0;
    resetObjectStorageSyncState();
    await syncService.startObjectStorageSync();
    assert.equal(uploads.length, 0);

    // 上传失败的资源保留本地路径和本地文件，状态如实报告 failed
    store.project.materials.push({
      id: 'm3',
      path: '/sync-project/assets/broken.png',
      name: 'broken.png',
      mimeType: 'image/png',
      resourceType: 'image',
    });
    let attempts = 0;
    desktopApi.objectStorage.upload = async () => {
      attempts += 1;
      throw new Error('对象存储拒绝访问（HTTP 403，AccessDenied）');
    };
    syncService.resetObjectStorageSyncFailures();
    resetObjectStorageSyncState();
    await syncService.startObjectStorageSync();
    assert.equal(objectStorageSyncStore.phase, 'failed');
    assert.equal(objectStorageSyncStore.failed, 1);
    assert.equal(store.project.materials.find((item) => item.id === 'm3').path, '/sync-project/assets/broken.png');
    assert.equal(objectStorageSyncStore.error.includes('AccessDenied'), true);
    assert.equal(attempts, 1);
    // 再次调度不会在没有重试指令时反复请求同一个失败项，也不会清掉失败状态
    await syncService.startObjectStorageSync();
    assert.equal(attempts, 1);
    assert.equal(objectStorageSyncStore.phase, 'failed');
    // 用户重试成功后，失败的本地资源被补齐上传并清理
    desktopApi.objectStorage.upload = async (input) => {
      uploads.push(input);
      return {
        url: 'https://media.s3.example.com/shotloom/references/fixed.png',
        key: 'shotloom/references/fixed.png',
      };
    };
    deleted.length = 0;
    await syncService.retryObjectStorageSync();
    assert.equal(objectStorageSyncStore.phase, 'completed');
    assert.equal(objectStorageSyncStore.failed, 0);
    assert.equal(objectStorageSyncStore.uploaded, 1);
    assert.equal(
      store.project.materials.find((item) => item.id === 'm3').path,
      'https://media.s3.example.com/shotloom/references/fixed.png',
    );
    assert.deepEqual(
      deleted.map((item) => item.path),
      ['/sync-project/assets/broken.png'],
    );
    // 清空配置后不再就绪；只填了部分字段也不算就绪
    settingsStore.objectStorage = {
      endpoint: '',
      bucket: '',
      region: 'auto',
      accessKeyId: '',
      secretAccessKey: '',
      publicBaseUrl: '',
    };
    assert.equal(syncService.objectStorageSyncReady(), false);
    settingsStore.objectStorage = { ...settingsStore.objectStorage, endpoint: 'https://s3.example.com' };
    assert.equal(syncService.objectStorageSyncReady(), false);
  } finally {
    desktopApi.objectStorage.upload = original.upload;
    desktopApi.objectStorage.deleteLocal = original.deleteLocal;
    desktopApi.objectStorage.replaceMediaPath = original.replaceMediaPath;
    desktopApi.project.save = original.save;
    desktopApi.file.getGlobalAssetRoot = original.globalRoot;
    desktopApi.localAssets.getCatalog = original.localGet;
    desktopApi.localAssets.setCatalog = original.localSet;
  }
});
