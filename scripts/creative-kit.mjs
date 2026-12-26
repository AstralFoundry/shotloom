import { build } from 'esbuild';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function buildCreativeKit(output) {
  const path = (relative) => new URL(`../${relative}`, import.meta.url);
  await mkdir(output, { recursive: true });
  await build({
    entryPoints: [fileURLToPath(path('scripts/creative-kit-cli.mjs'))],
    outfile: join(output, 'cli.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    banner: { js: '#!/usr/bin/env node' },
  });
  await cp(path('creative-plugins/sdk'), output, { recursive: true, filter: (file) => !file.endsWith('package.json') });
  await cp(path('scripts/creative-kit-template'), join(output, 'contact-sheet'), { recursive: true });
  await writeFile(
    join(output, 'package.json'),
    JSON.stringify(
      {
        name: '@shotloom/plugin-sdk',
        version: '1.1.0',
        type: 'module',
        bin: { 'shotloom-plugin': './cli.mjs' },
        exports: { '.': { types: './index.d.ts', default: './index.js' } },
        engines: { node: '>=24' },
        files: ['cli.mjs', 'index.js', 'index.d.ts', 'contact-sheet'],
      },
      null,
      2,
    ) + '\n',
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await buildCreativeKit(resolve(process.argv[2] ?? 'dist/creative-kit'));
}
