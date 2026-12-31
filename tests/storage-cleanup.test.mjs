import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundled = await build({
  stdin: {
    contents: `export * from './electron/core/storageCleanup';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const moduleRoot = mkdtempSync(join(tmpdir(), 'shotloom-storage-cleanup-module-'));
const moduleFile = join(moduleRoot, 'storage-cleanup.mjs');
writeFileSync(moduleFile, bundled.outputFiles[0].text);
const api = await import(pathToFileURL(moduleFile));
test.after(() => rmSync(moduleRoot, { recursive: true, force: true }));

const HOUR = 60 * 60 * 1000;

function writeAged(file, content, ageMs, now) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, content);
  const stamp = new Date(now - ageMs);
  utimesSync(file, stamp, stamp);
}

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'shotloom-storage-cleanup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('存储统计覆盖顶层目录并标出可清理范围与磁盘空间', async (t) => {
  const root = workspace(t);
  const now = Date.now();
  writeAged(join(root, 'preview-cache', 'old.jpg'), '1234567890', HOUR, now);
  writeAged(join(root, 'tmp', 'nested', 'leftover.txt'), 'abc', HOUR, now);
  writeAged(join(root, 'projects', 'project-a', 'project.shotloom.json'), '{}', HOUR, now);
  writeFileSync(join(root, 'app.sqlite'), 'db');

  const usage = await api.collectStorageUsage(root);
  assert.ok(usage.totalBytes > 0);
  assert.ok(usage.diskFreeBytes === null || usage.diskFreeBytes >= 0);
  const byId = Object.fromEntries(usage.directories.map((item) => [item.id, item]));
  assert.equal(byId['preview-cache'].cleanable, true);
  assert.equal(byId.tmp.cleanable, true);
  assert.equal(byId.projects.cleanable, false);
  assert.equal(byId['app.sqlite'].bytes, 2);
});

test('只读扫描遵守 15 分钟保护窗，清理只删旧的可重建缓存', async (t) => {
  const root = workspace(t);
  const now = Date.now();
  writeAged(join(root, 'preview-cache', 'old.jpg'), '1234567890', HOUR, now);
  writeAged(join(root, 'preview-cache', 'nested', 'old.png'), '12345', HOUR, now);
  writeAged(join(root, 'preview-cache', 'recent.jpg'), 'recent', 60 * 1000, now);
  writeAged(join(root, 'tmp', 'old.tmp'), 'temp', HOUR, now);
  writeAged(join(root, 'projects', 'keep.txt'), 'keep', HOUR, now);

  const preview = await api.storageCleanupPreview(root, now);
  assert.equal(preview.protectionWindowMs, 15 * 60 * 1000);
  const cache = preview.categories.find((item) => item.id === 'preview-cache');
  assert.equal(cache.files, 3);
  assert.equal(cache.deletableFiles, 2);
  assert.equal(cache.protectedFiles, 1);
  assert.equal(cache.deletableBytes, 15);

  const result = await api.runStorageCleanup(root, ['preview-cache', 'projects', 'not-a-category'], now);
  assert.equal(result.removedFiles, 2);
  assert.equal(result.freedBytes, 15);
  assert.equal(result.skippedProtected, 1);
  assert.equal(existsSync(join(root, 'preview-cache', 'old.jpg')), false);
  assert.equal(existsSync(join(root, 'preview-cache', 'nested', 'old.png')), false);
  assert.equal(existsSync(join(root, 'preview-cache', 'recent.jpg')), true);
  assert.equal(existsSync(join(root, 'tmp', 'old.tmp')), true, '未选中的分类不应被清理');
  assert.equal(existsSync(join(root, 'projects', 'keep.txt')), true, '工程目录永远不能被清理');
});

test('符号链接不跟随、不删除链接指向的外部文件', async (t) => {
  const root = workspace(t);
  const outside = mkdtempSync(join(tmpdir(), 'shotloom-storage-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const now = Date.now();
  const target = join(outside, 'secret.txt');
  writeAged(target, 'secret', HOUR, now);
  mkdirSync(join(root, 'preview-cache'), { recursive: true });
  try {
    const { symlinkSync } = await import('node:fs');
    symlinkSync(target, join(root, 'preview-cache', 'link.txt'));
  } catch {
    return; // 平台不支持创建符号链接时跳过该用例。
  }
  const preview = await api.storageCleanupPreview(root, now);
  const cache = preview.categories.find((item) => item.id === 'preview-cache');
  assert.equal(cache.files, 0);
  await api.runStorageCleanup(root, ['preview-cache'], now);
  assert.equal(existsSync(target), true);
  assert.deepEqual(readdirSync(join(root, 'preview-cache')), ['link.txt']);
});
