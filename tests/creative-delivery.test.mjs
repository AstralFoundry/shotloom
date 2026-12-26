import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { downloadCreative, fetchCreativeCatalog } from '../electron/core/creativeDelivery.ts';

const source = 'https://plugins.example.invalid/releases/catalog.bin';

test('分页发现第三方包，拒绝跨作用域声明并绑定下载源', async (context) => {
  const signal = AbortSignal.timeout(2000);
  const paths = [];
  context.mock.method(globalThis, 'fetch', async (url) => {
    paths.push(url.href);
    if (url.pathname === '/-/v1/search') {
      const scope = url.searchParams.get('from') === '0' ? 'studio' : 'other';
      return Response.json({ total: 2, objects: [{ package: { name: `@${scope}/shotloom-creative-notes` } }] });
    }
    if (url.pathname.endsWith('.tgz')) return new Response('bad');
    return Response.json({
      name: decodeURIComponent(url.pathname.slice(1, -7)),
      version: '1.0.0',
      description: 'Notes',
      shotloomCreative: { id: 'studio.notes', entry: 'plugin.slc', digest: 'b'.repeat(64) },
      dist: { integrity: `sha512-${'A'.repeat(86)}==`, unpackedSize: 100 },
    });
  });
  const releases = await fetchCreativeCatalog('', signal, true);
  assert.deepEqual(
    releases.map((item) => item.id),
    ['studio.notes'],
  );
  await assert.rejects(downloadCreative('', releases[0], signal), /integrity/);
  assert.equal(
    paths.at(-1),
    'https://registry.npmmirror.com/@studio/shotloom-creative-notes/-/shotloom-creative-notes-1.0.0.tgz',
  );
});

test('未配置目录时读取 npm，跳过占位包并拒绝损坏的下载', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url) => {
    if (url.pathname === '/-/v1/search')
      return Response.json({
        total: 2,
        objects: [
          { package: { name: '@shotloom/shotloom-creative-color' } },
          { package: { name: '@studio/shotloom-creative-preview' } },
        ],
      });
    if (url.pathname.endsWith('.tgz')) return new Response('bad');
    if (!url.pathname.includes('creative-color')) return Response.json({ version: '0.0.0-stage' });
    return Response.json({
      name: '@shotloom/shotloom-creative-color',
      version: '1.1.0',
      description: 'Color',
      shotloomCreative: { id: 'shotloom.color', entry: 'plugin.slc', digest: 'a'.repeat(64) },
      dist: { integrity: `sha512-${'A'.repeat(86)}==`, unpackedSize: 100 },
    });
  });
  const signal = AbortSignal.timeout(2000);
  const releases = await fetchCreativeCatalog('', signal);
  assert.deepEqual(
    releases.map((item) => item.id),
    ['shotloom.color'],
  );
  await assert.rejects(downloadCreative('', releases[0], signal), /integrity/);
});
const entry = { id: 'shotloom.layers', version: '1.0.0', name: 'Layers', bytes: 3, digest: 'a'.repeat(64) };

test('在线目录校验完整性且禁止明文来源', async (context) => {
  const payload = Buffer.from(JSON.stringify([entry]));
  const data = Buffer.concat([createHash('sha512').update(payload).digest(), payload]);
  context.mock.method(globalThis, 'fetch', async () => new Response(data));
  assert.deepEqual(await fetchCreativeCatalog(source), [entry]);
  data[0] ^= 1;
  await assert.rejects(fetchCreativeCatalog(source), /checksum/);
  await assert.rejects(fetchCreativeCatalog('http://example.invalid'), /HTTPS/);
});

test('下载固定到发布目录并校验长度，支持取消和清理', async (context) => {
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
