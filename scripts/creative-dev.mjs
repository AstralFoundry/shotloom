import { mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const single = process.argv[2] === '--single';
if (single && process.argv.length !== 4) throw new Error('Usage: npm run creative:local -- <plugin-directory>');
const directory = resolve('tmp/creative-dev');
await mkdir(directory, { recursive: true, mode: 0o700 });
const output = await mkdtemp(join(directory, 'packages-'));
const roots = single
  ? [process.argv[3]]
  : (await readdir('creative-plugins', { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => join('creative-plugins', entry.name))
      .sort();
let count = 0;
for (const root of roots) {
  const files = await readdir(root);
  if (!single && !files.includes('manifest.json')) continue;
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./creative-pack.mjs', import.meta.url)), resolve(root, 'manifest.json'), '--auto', output],
    {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      stdio: 'inherit',
    },
  );
  count++;
}
if (!count) throw new Error('No creative plugin manifests found');
console.log(`Development packages: ${output}`);
