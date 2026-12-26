import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspectCreative } from '../electron/core/creativeArchive.ts';

const [source = 'dist/creative'] = process.argv.slice(2);
const archives = (await readdir(source, { withFileTypes: true })).filter(
  (file) => file.isFile() && file.name.endsWith('.slc'),
);
if (!archives.length) throw new Error(`No creative packages in ${source}`);
const destination = resolve('dist/npm-plugins');
await mkdir(destination, { recursive: true });
const output = await mkdtemp(join(destination, 'release-'));

function pack(cwd) {
  const result = execFileSync(
    process.execPath,
    [process.env.npm_execpath, 'pack', '--ignore-scripts', '--json', '--pack-destination', output],
    { cwd, encoding: 'utf8' },
  );
  const [info] = JSON.parse(result);
  console.log(`${info.name}@${info.version} → ${info.filename}`);
}

const seen = new Set();
for (const archive of archives) {
  const staging = await mkdtemp(join(tmpdir(), 'shotloom-npm-'));
  try {
    const target = join(staging, 'plugin.slc');
    await copyFile(join(source, archive.name), target);
    const {
      manifest: { id, version, name, icon },
      digest,
    } = await inspectCreative(target);
    if (seen.has(id) || archive.name !== `${id}-${version}.slc`) throw new Error(`Invalid release: ${archive.name}`);
    seen.add(id);
    const [scope, slug] = id.split('.');
    await writeFile(
      join(staging, 'package.json'),
      JSON.stringify(
        {
          name: `@${scope}/shotloom-creative-${slug}`,
          version,
          description: name,
          files: ['plugin.slc'],
          keywords: ['shotloom-creative'],
          shotloomCreative: { id, entry: 'plugin.slc', digest, icon },
          publishConfig: { access: 'public' },
        },
        null,
        2,
      ),
    );
    pack(staging);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
for (const base of ['plugin-packages/defaults', 'plugin-packages']) {
  for (const item of await readdir(base, { withFileTypes: true })) {
    if (!item.isDirectory() || ['defaults', 'examples'].includes(item.name) || item.name.startsWith('.')) continue;
    const root = join(base, item.name);
    const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    if (
      metadata.private ||
      metadata.shotloomPlugin !== 'manifest.json' ||
      metadata.version !== manifest.version ||
      manifest.id !== item.name
    )
      throw new Error(`Invalid provider package: ${root}`);
    pack(root);
  }
}
console.log(`Local npm archives: ${output}`);
