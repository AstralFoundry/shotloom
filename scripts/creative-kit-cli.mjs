import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageCreative } from './creative-package.mjs';

const [command, arg, output] = process.argv.slice(2);
const sdk = fileURLToPath(new URL('./index.js', import.meta.url));
try {
  if (command === 'init' && arg && /^[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/.test(arg)) {
    const root = resolve(arg);
    await mkdir(root);
    await cp(new URL('./contact-sheet/', import.meta.url), root, { recursive: true });
    const path = join(root, 'manifest.json');
    const template = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, JSON.stringify({ ...template, id: arg }, null, 2) + '\n');
    await cp(new URL('./index.d.ts', import.meta.url), join(root, 'ui', 'sdk.d.ts'));
    console.log(root);
  } else if (command === 'pack' || command === 'check') {
    const manifest = resolve(arg ?? 'manifest.json');
    const temp = command === 'check' ? await mkdtemp(join(tmpdir(), 'shotloom-check-')) : undefined;
    try {
      const result = await packageCreative(manifest, '--auto', temp ?? resolve(output ?? 'dist'), sdk);
      console.log(JSON.stringify(temp ? { valid: true, digest: result.digest } : result));
    } finally {
      if (temp) await rm(temp, { recursive: true, force: true });
    }
  } else {
    console.error('Usage: shotloom-plugin init <scope.name> | check [manifest] | pack [manifest] [output-directory]');
    process.exitCode = command === '--help' ? 0 : 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
