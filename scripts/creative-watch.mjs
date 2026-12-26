import { watch } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function watchCreative(source, directory) {
  const pack = fileURLToPath(new URL('creative-pack.mjs', import.meta.url));
  const archive = join(directory, 'preview.slc');
  async function rebuild() {
    const temp = await mkdtemp(join(directory, 'build-'));
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [
        pack,
        join(source, 'manifest.json'),
        '--auto',
        temp,
      ]);
      const { target, digest } = JSON.parse(stdout);
      await rename(target, archive);
      console.log(`Creative preview: ${digest}`);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  await rebuild();
  let timer;
  let queue = Promise.resolve();
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      queue = queue.then(rebuild).catch((error) => console.error('Creative build failed:', error.message));
    }, 200);
  };
  const watchers = [source, fileURLToPath(new URL('../creative-plugins/sdk/', import.meta.url))].map((path) =>
    watch(path, { recursive: true }, schedule),
  );
  return {
    archive,
    close: async () => {
      for (const watcher of watchers) watcher.close();
      clearTimeout(timer);
      await queue;
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Usage: npm run creative:watch -- <plugin-directory>');
  const source = resolve(process.argv[2]);
  const root = resolve('tmp/creative-dev');
  if (root === source || root.startsWith(`${source}/`))
    throw new Error('Plugin source cannot contain the preview directory');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'watch-'));
  const preview = await watchCreative(source, directory);
  const { startElectronDev } = await import('./electron-dev.mjs');
  await startElectronDev({
    env: {
      SHOTLOOM_CREATIVE_PREVIEW: preview.archive,
      SHOTLOOM_USER_DATA: join(directory, 'userdata'),
      SHOTLOOM_APPDATA_DIR: join(directory, 'appdata'),
    },
  });
}
