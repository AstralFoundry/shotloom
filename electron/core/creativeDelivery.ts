import { verify, type KeyObject } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';

type Release = { id: string; version: string; name: string; digest: string; bytes: number };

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

export async function fetchCreativeCatalog(source: string, key: KeyObject, signal: AbortSignal): Promise<Release[]> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of download(new URL(source), 1024 * 1024, signal)) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  const payload = raw.subarray(64);
  if (!verify(null, payload, key, raw.subarray(0, 64))) throw new Error('Invalid plugin catalog signature');
  const entries: Release[] = JSON.parse(payload.toString());
  if (!Array.isArray(entries) || entries.some(entry =>
    !/^shotloom\.[a-z][a-z0-9-]{0,63}$/.test(entry.id) || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(entry.version)
    || typeof entry.name !== 'string' || !/^[a-f0-9]{64}$/.test(entry.digest)
    || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || entry.bytes > 98 * 1024 ** 2)
    || new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error('Invalid creative catalog');
  return entries;
}

export async function downloadCreative(source: string, entry: Release, signal: AbortSignal) {
  const url = new URL(`${entry.id}-${entry.version}.slc`, source);
  const root = await mkdtemp(join(tmpdir(), 'shotloom-download-'));
  const path = join(root, 'package.slc');
  const cleanup = () => rm(root, { recursive: true, force: true });
  try {
    const output = createWriteStream(path, { flags: 'wx', mode: 0o600 });
    await pipeline(download(url, entry.bytes, signal), output, { signal });
    if (output.bytesWritten !== entry.bytes) throw new Error('Incomplete plugin download');
    return { path, cleanup, source: url.href };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
