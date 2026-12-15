import { createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { stageEditor, stageSdkPlugin } from './prepare-creative-editor.mjs';
import { join, sep } from 'node:path';
import { inspectCreative, packCreative } from '../electron/core/creativeArchive.ts';

const [manifestPath, source, destination = 'dist/creative'] = process.argv.slice(2);
const keyPath = process.env.SHOTLOOM_CREATIVE_SIGNING_KEY_FILE;
if (!keyPath || !manifestPath || !source) {
  throw new Error('SHOTLOOM_CREATIVE_SIGNING_KEY_FILE is required. Usage: npm run creative:pack -- manifest.json source-directory [output-directory]');
}
const root = await realpath(source);
const signingKey = await realpath(keyPath);
if (signingKey.startsWith(root + sep)) throw new Error('Signing keys must be outside plugin sources');
const key = createPrivateKey(await readFile(signingKey));
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
if (!/^shotloom\.[a-z][a-z0-9-]{0,63}$/.test(manifest.id) || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(manifest.version)) {
  throw new Error('Invalid plugin identity');
}
await mkdir(destination, { recursive: true });
const output = await realpath(destination);
if (output === root || output.startsWith(root + sep)) throw new Error('Output must be outside plugin sources');
const target = join(output, `${manifest.id}-${manifest.version}.slc`);
const staged = manifest.id === 'shotloom.editor' ? await stageEditor(tmpdir(), root)
  : manifest.sdk === 1 ? await stageSdkPlugin(tmpdir(), root) : undefined;
const sizes = await packCreative(staged ?? root, manifest, target, key).finally(async () => {
  if (staged) await rm(staged, { recursive: true, force: true });
});
const { digest } = await inspectCreative(target, createPublicKey(key));
console.log(JSON.stringify({ target, digest, ...sizes }));
