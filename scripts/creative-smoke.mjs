import { build } from 'esbuild';
import electron from 'electron';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'shotloom-creative-'));
try {
  const outfile = join(root, 'smoke.cjs');
  await build({
    entryPoints: ['renderer/src/app/editor/openReel/isolatedEditor.ts'],
    bundle: true, format: 'iife', globalName: 'editorHost', outfile: join(root, 'controller.js'),
  });
  await build({
    entryPoints: ['scripts/creative-smoke.ts'], bundle: true, outfile,
    platform: 'node', external: ['electron'], define: { CREATIVE_PUBLIC_KEY: '""' },
  });
  const result = spawnSync(electron, [outfile], { stdio: 'inherit', timeout: 60000 });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(root, { recursive: true, force: true });
}
