import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';

type Release = {
  id: string;
  version: string;
  name: string;
  icon?: string;
  digest: string;
  bytes: number;
  integrity?: string;
  mirror?: boolean;
};
function registryUrl(mirror?: boolean) {
  return mirror ? 'https://registry.npmmirror.com' : 'https://registry.npmjs.org';
}
const maxBytes = 98 * 1024 ** 2;

const npmPattern = /^@([a-z][a-z0-9-]{0,63})\/shotloom-creative-([a-z][a-z0-9-]{0,63})$/;

async function discover(signal: AbortSignal) {
  const names = new Set<string>();
  for (let offset = 0; ; ) {
    const url = new URL('/-/v1/search', registryUrl());
    url.search = new URLSearchParams({
      text: 'keywords:shotloom-creative',
      size: '50',
      from: String(offset),
    }).toString();
    const chunks: Uint8Array[] = [];
    for await (const chunk of download(url, 2 * 1024 ** 2, signal)) chunks.push(chunk);
    const page = JSON.parse(Buffer.concat(chunks).toString());
    if (!Array.isArray(page.objects) || !Number.isSafeInteger(page.total))
      throw new Error('Invalid npm search response');
    for (const result of page.objects) {
      const name = result?.package?.name;
      if (typeof name === 'string' && npmPattern.test(name)) names.add(name);
    }
    offset += page.objects.length;
    if (!page.objects.length || offset >= page.total) return [...names];
  }
}

async function npmRelease(name: string, signal: AbortSignal, mirror: boolean): Promise<Release> {
  const registry = registryUrl(mirror);
  const [, scope, slug] = npmPattern.exec(name)!;
  const chunks: Uint8Array[] = [];
  for await (const chunk of download(new URL(`${registry}/${name.replace('/', '%2f')}/latest`), 1024 ** 2, signal))
    chunks.push(chunk);
  const metadata = JSON.parse(Buffer.concat(chunks).toString());
  const { version, description, shotloomCreative: plugin, dist } = metadata;
  if (
    metadata.name !== name ||
    plugin?.id !== `${scope}.${slug}` ||
    plugin.entry !== 'plugin.slc' ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ||
    !/^[a-f0-9]{64}$/.test(plugin.digest) ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dist?.integrity) ||
    typeof description !== 'string' ||
    !Number.isSafeInteger(dist.unpackedSize) ||
    dist.unpackedSize <= 0 ||
    dist.unpackedSize > maxBytes
  )
    throw new Error(`Invalid npm release: ${name}`);
  return {
    id: plugin.id,
    version,
    name: description,
    icon: plugin.icon,
    bytes: dist.unpackedSize,
    digest: plugin.digest,
    integrity: dist.integrity,
    mirror,
  };
}

async function npmArchive(url: URL, entry: Release, signal: AbortSignal) {
  const chunks: Uint8Array[] = [];
  for await (const chunk of download(url, maxBytes, signal)) chunks.push(chunk);
  const archive = Buffer.concat(chunks);
  if (`sha512-${createHash('sha512').update(archive).digest('base64')}` !== entry.integrity)
    throw new Error('Invalid npm package integrity');
  const tar = await promisify(gunzip)(archive, { maxOutputLength: entry.bytes + 65536 });
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const name = tar.toString('utf8', offset, offset + 100).split('\0')[0];
    const size = Number.parseInt(tar.toString('ascii', offset + 124, offset + 136), 8);
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) break;
    if (name === 'package/plugin.slc' && tar[offset + 156] === 48 && size <= entry.bytes)
      return tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error('Missing plugin.slc in npm package');
}

async function* download(url: URL, limit: number, signal: AbortSignal) {
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('HTTPS required');
  const response = await fetch(url, { redirect: 'error', signal });
  if (!response.ok || !response.body) throw new Error(`Plugin download failed (${response.status})`);
  let total = 0;
  for await (const bytes of response.body) {
    total += bytes.length;
    if (total > limit) throw new Error('Download exceeds size limit');
    yield bytes;
  }
}

export async function fetchCreativeCatalog(source: string, signal: AbortSignal, mirror = false): Promise<Release[]> {
  if (!source) {
    const names = await discover(signal);
    if (!names.length) return [];
    const results = await Promise.allSettled(names.map((name) => npmRelease(name, signal, mirror)));
    const releases = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    if (!releases.length) throw results.find((result) => result.status === 'rejected')?.reason;
    return releases;
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of download(new URL(source), 1024 * 1024, signal)) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  const payload = raw.subarray(64);
  if (!createHash('sha512').update(payload).digest().equals(raw.subarray(0, 64)))
    throw new Error('Invalid plugin catalog checksum');
  const entries: Release[] = JSON.parse(payload.toString());
  if (
    !Array.isArray(entries) ||
    entries.some(
      (entry) =>
        !/^[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/.test(entry.id) ||
        !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(entry.version) ||
        typeof entry.name !== 'string' ||
        !/^[a-f0-9]{64}$/.test(entry.digest) ||
        !Number.isSafeInteger(entry.bytes) ||
        entry.bytes <= 0 ||
        entry.bytes > 98 * 1024 ** 2,
    ) ||
    new Set(entries.map((entry) => entry.id)).size !== entries.length
  )
    throw new Error('Invalid creative catalog');
  return entries;
}

export async function downloadCreative(source: string, entry: Release, signal: AbortSignal) {
  const [scope, slug] = entry.id.split('.');
  const name = `shotloom-creative-${slug}`;
  const url = source
    ? new URL(`${entry.id}-${entry.version}.slc`, source)
    : new URL(`${registryUrl(entry.mirror)}/@${scope}/${name}/-/${name}-${entry.version}.tgz`);
  const root = await mkdtemp(join(tmpdir(), 'shotloom-download-'));
  const path = join(root, 'package.slc');
  const cleanup = () => rm(root, { recursive: true, force: true });
  try {
    if (!source) {
      await writeFile(path, await npmArchive(url, entry, signal), { flag: 'wx', mode: 0o600, signal });
      return { path, cleanup, source: url.href };
    }
    const output = createWriteStream(path, { flags: 'wx', mode: 0o600 });
    await pipeline(download(url, entry.bytes, signal), output, { signal });
    if (output.bytesWritten !== entry.bytes) throw new Error('Incomplete plugin download');
    return { path, cleanup, source: url.href };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
