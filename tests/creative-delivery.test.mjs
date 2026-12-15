import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { downloadCreative, fetchCreativeCatalog } from '../electron/core/creativeDelivery.ts';

const source = 'https://plugins.example.invalid/releases/catalog.bin';
const entry = { id: 'shotloom.layers', version: '1.0.0', name: 'Layers', bytes: 3, digest: 'a'.repeat(64) };

test('在线目录只接受签名内容且禁止明文来源', async context => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const payload = Buffer.from(JSON.stringify([entry]));
  const data = Buffer.concat([sign(null, payload, privateKey), payload]);
  context.mock.method(globalThis, 'fetch', async () => new Response(data));
  assert.deepEqual(await fetchCreativeCatalog(source, publicKey), [entry]);
  data[0] ^= 1;
  await assert.rejects(fetchCreativeCatalog(source, publicKey), /signature/);
  await assert.rejects(fetchCreativeCatalog('http://example.invalid', publicKey), /HTTPS/);
});

test('下载固定到发布目录并校验长度，支持取消和清理', async context => {
  let body = 'abc';
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, 'https://plugins.example.invalid/releases/shotloom.layers-1.0.0.slc');
    assert.equal(options.redirect, 'error');
    return new Response(body);
  });
  const controller = new AbortController();
  const result = await downloadCreative(source, entry, controller.signal);
  assert.equal(await readFile(result.path, 'utf8'), body);
  await result.cleanup();
  await assert.rejects(readFile(result.path), { code: 'ENOENT' });
  body = 'abcd';
  await assert.rejects(downloadCreative(source, entry, controller.signal), /size limit/);
  body = 'ab';
  await assert.rejects(downloadCreative(source, entry, controller.signal), /Incomplete/);
  controller.abort();
  await assert.rejects(downloadCreative(source, entry, controller.signal), { name: 'AbortError' });
});
