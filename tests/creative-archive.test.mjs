import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { inspectCreative, packCreative, stageCreative } from '../electron/core/creativeArchive.ts';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const bundle = await build({ entryPoints: ['electron/core/creativeRegistry.ts'], platform: 'node', format: 'esm', bundle: true, write: false });
const { CreativeRegistry } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const manifest = { id: 'shotloom.demo', name: 'Demo', version: '1.0.0', api: 1, schema: 1, permissions: [], entries: { node: 'index.html' } };

async function workspace(context) {
  const root = await mkdtemp(join(tmpdir(), 'creative-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  return { root, path: join(root, 'test.slc'), staging: join(root, 'staging') };
}

test('签名包拒绝未知密钥、确认后替换、损坏载荷，取消后不遗留暂存文件', async context => {
  const { root, path, staging } = await workspace(context);
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'index.html'), 'hello');
  await packCreative(source, manifest, path, privateKey);
  const { digest } = await inspectCreative(path, publicKey);
  await assert.rejects(inspectCreative(path, generateKeyPairSync('ed25519').publicKey), /signature/);
  await assert.rejects(stageCreative(path, staging, publicKey, 'other'), /changed/);
  await assert.rejects(stageCreative(path, staging, publicKey, digest, AbortSignal.abort()), /abort/i);
  const archive = await readFile(path);
  archive[archive.length - 1] ^= 1;
  await writeFile(path, archive);
  await assert.rejects(stageCreative(path, staging, publicKey, digest));
  assert.deepEqual(await readdir(staging), []);
});

test('任务持有版本，重启保留启停和回退信息，资源逐次校验', async context => {
  const { root, staging } = await workspace(context);
  const source = join(root, 'source');
  await mkdir(source);
  const registry = new CreativeRegistry(staging, publicKey);
  await registry.restore();
  const packages = [];
  for (const version of ['1.0.0', '2.0.0']) {
    await writeFile(join(source, 'index.html'), version);
    const path = join(root, version);
    await packCreative(source, { ...manifest, version }, path, privateKey);
    packages.push([path, (await inspectCreative(path, publicKey)).digest]);
  }
  const [first, second] = packages;
  const { id } = manifest;
  await registry.install(...first);
  const release = registry.acquire(id, first[1]);
  await assert.rejects(registry.install(...second), /in use/);
  assert.equal(String(await registry.asset(id, first[1], 'index.html')), '1.0.0');
  release();
  await registry.install(...second);
  await registry.change(id, 'disable');
  const restored = new CreativeRegistry(staging, publicKey);
  assert.deepEqual(await restored.restore(), []);
  assert.deepEqual(restored.list(), registry.list());
  await assert.rejects(restored.asset(id, second[1], 'index.html'), /unavailable/);
  await restored.change(id, 'enable');
  await restored.change(id, 'rollback');
  assert.equal(String(await restored.asset(id, first[1], 'index.html')), '1.0.0');
  await assert.rejects(restored.asset(id, first[1], '../index.html'), /Unknown/);
  await writeFile(join(staging, first[1], 'index.html'), 'rogue');
  await assert.rejects(restored.asset(id, first[1], 'index.html'), /integrity/);
  await restored.change(id, 'uninstall');
  assert.deepEqual(await readdir(staging), []);
});

for (const [folder, node] of [['openreel', 'embedded-runtime.js'], ['previs-world-app', 'card.html']]) {
  test(`真实资源往返 ${folder}`, { skip: !process.env.CREATIVE_INTEGRATION }, async context => {
    const { path, staging } = await workspace(context);
    const source = join('renderer/public', folder);
    context.diagnostic(JSON.stringify(await packCreative(source, { ...manifest, entries: { node } }, path, privateKey)));
    const { digest } = await inspectCreative(path, publicKey);
    const { stage, index } = await stageCreative(path, staging, publicKey, digest);
    for (const file of index.files) {
      assert.deepEqual(await readFile(join(stage, file.path)), await readFile(join(source, file.path)));
    }
  });
}
