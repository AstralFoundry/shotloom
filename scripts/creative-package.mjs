import { mkdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { stageCreativeAssets, stageSdkPlugin } from './prepare-creative-assets.mjs';
import { dirname, join, sep } from 'node:path';
import { inspectCreative, packCreative } from '../electron/core/creativeArchive.ts';
import { missingCreativeCapabilities } from '../shared/creativeCapabilities.ts';

export async function packageCreative(manifestPath, source, destination, sdkPath) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const assets = manifest.buildAssets;
  if (assets !== undefined && (typeof assets !== 'string' || !/^[a-z][a-z0-9-]+$/.test(assets)))
    throw new Error('Invalid buildAssets');
  const ui = join(dirname(manifestPath), 'ui');
  const root = await realpath(
    source === '--auto' ? (assets ? join(dirname(manifestPath), 'build', assets) : ui) : source,
  );
  if (manifest.icon) {
    if (!/^icon\.(svg|png)$/.test(manifest.icon)) throw new Error('Expected icon.svg or icon.png');
    const bytes = await readFile(join(dirname(manifestPath), manifest.icon));
    if (bytes.length > 32768) throw new Error('Plugin icon exceeds 32 KiB');
    manifest.icon = `data:image/${manifest.icon === 'icon.svg' ? 'svg+xml' : 'png'};base64,${bytes.toString('base64')}`;
  }
  if (
    !/^[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/.test(manifest.id) ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(manifest.version)
  ) {
    throw new Error('Invalid plugin identity');
  }
  await mkdir(destination, { recursive: true });
  const output = await realpath(destination);
  if (output === root || output.startsWith(root + sep)) throw new Error('Output must be outside plugin sources');
  const target = join(output, `${manifest.id}-${manifest.version}.slc`);
  const staged = assets
    ? await stageCreativeAssets(tmpdir(), root, ui, manifest.sdk === 1, sdkPath)
    : manifest.sdk === 1
      ? await stageSdkPlugin(tmpdir(), root, sdkPath)
      : undefined;
  const sizes = await packCreative(staged ?? root, manifest, target, (candidate) => {
    const missing = missingCreativeCapabilities(candidate);
    if (missing.length)
      throw new Error(`Required capabilities unavailable in this SDK or missing permissions: ${missing.join(', ')}`);
  }).finally(async () => {
    if (staged) await rm(staged, { recursive: true, force: true });
  });
  const { digest } = await inspectCreative(target);
  return { target, digest, ...sizes };
}
