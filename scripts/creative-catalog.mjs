import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectCreative } from '../electron/core/creativeArchive.ts';

const directory = process.argv[2] || 'dist/creative';
const key = createPrivateKey(await readFile(process.env.SHOTLOOM_CREATIVE_SIGNING_KEY_FILE));
const entries = [];
for (const file of (await readdir(directory)).sort()) {
  if (!file.endsWith('.slc')) continue;
  const path = join(directory, file);
  const { manifest: { id, version, name }, digest } = await inspectCreative(path, createPublicKey(key));
  if (file !== `${id}-${version}.slc` || entries.some(item => item.id === id)) throw new Error(`Invalid release: ${file}`);
  entries.push({ id, version, name, digest, bytes: (await stat(path)).size });
}
if (!entries.length) throw new Error('No creative packages found');
const payload = Buffer.from(JSON.stringify(entries));
await writeFile(join(directory, 'catalog.bin'), Buffer.concat([sign(null, payload, key), payload]));
console.log(`Signed ${entries.length} releases`);
