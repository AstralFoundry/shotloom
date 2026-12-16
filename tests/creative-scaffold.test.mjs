import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { watchCreative } from '../scripts/creative-watch.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspectCreative } from '../electron/core/creativeArchive.ts';

test('开发预览监听插件源码，版本不变时也刷新摘要', async context => {
  const cwd = await mkdtemp(join(tmpdir(), 'creative-watch-'));
  context.after(() => rm(cwd, { recursive: true, force: true }));
  execFileSync(process.execPath, [resolve('scripts/creative-new.mjs'), 'preview', 'node'], { cwd });
  const source = join(cwd, 'creative-plugins/preview');
  const watcher = await watchCreative(source, cwd);
  try {
    const before = await inspectCreative(watcher.archive);
    await appendFile(join(source, 'ui/index.js'), '\nconsole.log("reloaded");');
    for (let attempt = 0; attempt < 100; attempt++) {
      await delay(100);
      const after = await inspectCreative(watcher.archive);
      if (after.digest !== before.digest) {
        assert.equal(after.manifest.version, before.manifest.version);
        return;
      }
    }
    assert.fail('Preview was not updated');
  } finally { await watcher.close(); }
});

test('生成三种创作插件并独立打包校验，不覆盖已有目录', async context => {
  const cwd = await mkdtemp(join(tmpdir(), 'creative-scaffold-'));
  context.after(() => rm(cwd, { recursive: true, force: true }));
  const create = (...args) => execFileSync(process.execPath, [resolve('scripts/creative-new.mjs'), ...args],
    { cwd, stdio: 'pipe' });
  assert.throws(() => create('../outside'));
  assert.throws(() => create('demo', 'unknown'));
  for (const template of ['toolbar', 'node', 'task']) {
    const name = `demo-${template}`;
    create(name, template);
    assert.throws(() => create(name));
    const root = join(cwd, 'creative-plugins', name);
    const output = execFileSync(process.execPath, [resolve('scripts/creative-dev.mjs'), '--single', root],
      { cwd, encoding: 'utf8', stdio: 'pipe' });
    const { target } = JSON.parse(output.split('\n')[0]);
    const { manifest } = await inspectCreative(target);
    assert.equal(manifest.id, `shotloom.${name}`);
    assert.equal(manifest.sdk, 1);
    assert.ok(template === 'toolbar' ? manifest.contributes.toolbar.length : manifest.entries[template]);
  }
  const batch = execFileSync(process.execPath, [resolve('scripts/creative-dev.mjs')],
    { cwd, encoding: 'utf8', stdio: 'pipe' });
  const packages = batch.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line).target);
  const identities = await Promise.all(packages.map(async path => (await inspectCreative(path)).manifest.id));
  assert.deepEqual(identities.sort(), ['shotloom.demo-node', 'shotloom.demo-task', 'shotloom.demo-toolbar']);
});
