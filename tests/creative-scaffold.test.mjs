import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createPublicKey } from 'node:crypto';
import { inspectCreative } from '../electron/core/creativeArchive.ts';

test('生成三种创作插件并独立签名验签，不覆盖已有目录', async context => {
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
    const key = createPublicKey(await readFile(join(cwd, 'tmp/creative-dev/public.pem')));
    const { manifest } = await inspectCreative(target, key);
    assert.equal(manifest.id, `shotloom.${name}`);
    assert.equal(manifest.sdk, 1);
    assert.ok(template === 'toolbar' ? manifest.contributes.toolbar.length : manifest.entries[template]);
  }
});
