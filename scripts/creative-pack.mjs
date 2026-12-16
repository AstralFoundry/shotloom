import { mkdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { stageEditor, stageSdkPlugin } from './prepare-creative-editor.mjs';
import { dirname, join, sep } from 'node:path';
import { inspectCreative, packCreative } from '../electron/core/creativeArchive.ts';

const [manifestPath, source, destination = 'dist/creative'] = process.argv.slice(2);
if (!manifestPath || !source) {
  throw new Error('Usage: npm run creative:pack -- manifest.json source-directory [output-directory]');
}
const root = await realpath(source);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
if (manifest.icon) {
  if (!/^icon\.(svg|png)$/.test(manifest.icon)) throw new Error('Expected icon.svg or icon.png');
  const bytes = await readFile(join(dirname(manifestPath), manifest.icon));
  if (bytes.length > 32768) throw new Error('Plugin icon exceeds 32 KiB');
  manifest.icon = `data:image/${manifest.icon === 'icon.svg' ? 'svg+xml' : 'png'};base64,${bytes.toString('base64')}`;
}
if (!/^shotloom\.[a-z][a-z0-9-]{0,63}$/.test(manifest.id) || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(manifest.version)) {
  throw new Error('Invalid plugin identity');
}
await mkdir(destination, { recursive: true });
const output = await realpath(destination);
if (output === root || output.startsWith(root + sep)) throw new Error('Output must be outside plugin sources');
const target = join(output, `${manifest.id}-${manifest.version}.slc`);
const staged = manifest.id === 'shotloom.editor' ? await stageEditor(tmpdir(), root)
  : manifest.sdk === 1 ? await stageSdkPlugin(tmpdir(), root) : undefined;
const sizes = await packCreative(staged ?? root, manifest, target).finally(async () => {
  if (staged) await rm(staged, { recursive: true, force: true });
});
const { digest } = await inspectCreative(target);
console.log(JSON.stringify({ target, digest, ...sizes }));
