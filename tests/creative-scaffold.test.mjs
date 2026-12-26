import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, appendFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { watchCreative } from '../scripts/creative-watch.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspectCreative } from '../electron/core/creativeArchive.ts';
import { CreativeRegistry } from '../electron/core/creativeRegistry.ts';
import { buildCreativeKit } from '../scripts/creative-kit.mjs';

test('开发预览监听插件源码，版本不变时也刷新摘要', async (context) => {
  const cwd = await mkdtemp(join(tmpdir(), 'creative-watch-'));
  context.after(() => rm(cwd, { recursive: true, force: true }));
  execFileSync(process.execPath, [resolve('scripts/creative-new.mjs'), 'preview', 'node'], { cwd });
  const source = join(cwd, 'creative-plugins/preview');
  const watcher = await watchCreative(source, cwd);
  try {
    const before = await inspectCreative(watcher.archive);
    await appendFile(join(source, 'ui/index.js'), '\nconsole.log("reloaded");');
    for (let attempt = 0; attempt < 100; attempt++) {
      await delay(100);
      const after = await inspectCreative(watcher.archive);
      if (after.digest !== before.digest) {
        assert.equal(after.manifest.version, before.manifest.version);
        return;
      }
    }
    assert.fail('Preview was not updated');
  } finally {
    await watcher.close();
  }
});

test('生成三种创作插件并独立打包校验，不覆盖已有目录', async (context) => {
  const cwd = await mkdtemp(join(tmpdir(), 'creative-scaffold-'));
  context.after(() => rm(cwd, { recursive: true, force: true }));
  const create = (...args) =>
    execFileSync(process.execPath, [resolve('scripts/creative-new.mjs'), ...args], { cwd, stdio: 'pipe' });
  assert.throws(() => create('../outside'));
  assert.throws(() => create('demo', 'unknown'));
  for (const template of ['toolbar', 'node', 'task']) {
    const name = `demo-${template}`;
    create(name, template);
    assert.throws(() => create(name));
    const root = join(cwd, 'creative-plugins', name);
    const output = execFileSync(process.execPath, [resolve('scripts/creative-dev.mjs'), '--single', root], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
    });
    const { target } = JSON.parse(output.split('\n')[0]);
    const { manifest } = await inspectCreative(target);
    assert.equal(manifest.id, `shotloom.${name}`);
    assert.equal(manifest.sdk, 1);
    assert.ok(template === 'toolbar' ? manifest.contributes.toolbar.length : manifest.entries[template]);
  }
  const batch = execFileSync(process.execPath, [resolve('scripts/creative-dev.mjs')], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  const packages = batch
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line).target);
  const identities = await Promise.all(packages.map(async (path) => (await inspectCreative(path)).manifest.id));
  assert.deepEqual(identities.sort(), ['shotloom.demo-node', 'shotloom.demo-task', 'shotloom.demo-toolbar']);
});

test('独立 SDK npm 包可在仓库外创建、校验并升级插件', async (context) => {
  const cwd = await mkdtemp(join(tmpdir(), 'shotloom-external-author-'));
  context.after(() => rm(cwd, { recursive: true, force: true }));
  const kit = join(cwd, 'kit');
  await buildCreativeKit(kit);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const run = (file, args, workdir = cwd) =>
    execFileSync(file, args, {
      cwd: workdir,
      // 只打包和安装本地产物：用独立缓存，不依赖开发者本机 ~/.npm 的权限与内容。
      env: { ...process.env, npm_config_cache: join(cwd, 'npm-cache') },
      encoding: 'utf8',
      stdio: 'pipe',
      shell: process.platform === 'win32' && file === npm,
    });
  const [archive] = JSON.parse(run(npm, ['pack', '--json', '--offline', '--pack-destination', cwd], kit));
  run(npm, ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', join(cwd, archive.filename)]);
  await rm(kit, { recursive: true });
  const cli = (...args) => run(process.execPath, [join(cwd, 'node_modules/@shotloom/plugin-sdk/cli.mjs'), ...args]);
  cli('init', 'studio.contact-sheet');
  const manifest = 'studio.contact-sheet/manifest.json';
  assert.equal(JSON.parse(cli('check', manifest)).valid, true);
  const firstTarget = JSON.parse(cli('pack', manifest)).target;
  const first = await inspectCreative(firstTarget);
  assert.equal(first.manifest.api, 2);
  assert.equal(first.manifest.id, 'studio.contact-sheet');
  assert.ok(first.files.some((file) => file.path === 'sdk.js'));
  const host = new CreativeRegistry(join(cwd, 'installed'));
  await host.install(firstTarget, first.digest);
  await appendFile(join(cwd, 'studio.contact-sheet/ui/index.js'), '\nconsole.log("updated");\n');
  const nextManifest = { ...first.manifest, version: '1.0.1' };
  const manifestPath = join(cwd, manifest);
  await writeFile(manifestPath, JSON.stringify({ ...nextManifest, api: 1 }));
  assert.throws(() => cli('check', manifest), /Required capabilities need creative API 2/);
  await writeFile(manifestPath, JSON.stringify(nextManifest));
  const secondTarget = JSON.parse(cli('pack', manifest, 'updated')).target;
  const second = await inspectCreative(secondTarget);
  assert.notEqual(first.digest, second.digest);
  await host.install(secondTarget, second.digest);
  assert.equal(host.list()[0].manifest.version, '1.0.1');
  assert.equal(host.list()[0].previousVersion, '1.0.0');
});
