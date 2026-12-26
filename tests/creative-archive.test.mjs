import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { inspectCreative, packCreative, stageCreative } from '../electron/core/creativeArchive.ts';

const bundle = await build({
  entryPoints: ['electron/core/creativeRegistry.ts'],
  platform: 'node',
  format: 'esm',
  bundle: true,
  write: false,
});
const { CreativeRegistry } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
);
const manifest = {
  id: 'shotloom.demo',
  name: 'Demo',
  version: '1.0.0',
  api: 1,
  schema: 1,
  permissions: [],
  entries: { node: 'index.html' },
};

test('宿主版本不匹配时保留可用插件，降级恢复兼容版本', async (context) => {
  const { root, staging } = await workspace(context);
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'index.html'), 'demo');
  const install = async (registry, version, shotloom) => {
    const path = join(root, `${version}.slc`);
    await packCreative(source, { ...manifest, version, shotloom }, path);
    await registry.install(path, (await inspectCreative(path)).digest);
  };
  const registry = new CreativeRegistry(staging, '1.2.0');
  await registry.restore();
  await install(registry, '1.0.0', '>=1.0.0, <2.0.0');
  await assert.rejects(install(registry, '2.0.0', '>=2.0.0'), /requires Shotloom/);
  assert.equal(registry.list()[0].manifest.version, '1.0.0');
  await install(registry, '1.1.0', '>=1.2.0');
  const older = new CreativeRegistry(staging, '1.0.0');
  await older.restore();
  assert.equal(older.list()[0].manifest.version, '1.0.0');
});

test('画布工具支持左右侧栏、全屏入口和弹窗尺寸，拒绝未知容器', async (context) => {
  const { root } = await workspace(context);
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'index.html'), 'panel');
  const toolbar = ['left', 'right', 'workspace', 'modal'].map((surface) => ({
    target: 'canvas',
    title: surface,
    entry: 'index.html',
    surface,
  }));
  toolbar[3].width = 960;
  toolbar[3].height = 600;
  const panel = { ...manifest, entries: {}, contributes: { toolbar } };
  const output = join(root, 'panels.slc');
  await packCreative(source, panel, output);
  assert.deepEqual((await inspectCreative(output)).manifest.contributes.toolbar, toolbar);
  const menu = {
    ...manifest,
    entries: { task: 'index.html' },
    contributes: {
      contextMenu: [{ target: 'audio', title: 'Mix', entry: 'index.html' }],
    },
  };
  await packCreative(source, menu, join(root, 'menu.slc'));
  menu.contributes.contextMenu[0].target = 'canvas';
  await assert.rejects(packCreative(source, menu, join(root, 'bad-menu.slc')), /contextMenu/);
  toolbar[0].surface = 'unknown';
  await assert.rejects(packCreative(source, panel, join(root, 'invalid.slc')), /toolbar/);
  toolbar[0].surface = 'modal';
  toolbar[3].width = 0;
  await assert.rejects(packCreative(source, panel, join(root, 'invalid-size.slc')), /toolbar/);
  toolbar[3].width = 960;
  toolbar[3].height = 9000;
  await assert.rejects(packCreative(source, panel, join(root, 'invalid-height.slc')), /toolbar/);
});

test('画布节点绑定由清单声明并校验', async (context) => {
  const { root } = await workspace(context);
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'index.html'), 'node');
  for (const [index, canvasNodeTypes] of [['clipStudio'], ['threeDDirector', 'clipStudio']].entries()) {
    const output = join(root, `binding-${index}.slc`);
    await packCreative(source, { ...manifest, canvasNodeTypes }, output);
    assert.deepEqual((await inspectCreative(output)).manifest.canvasNodeTypes, canvasNodeTypes);
  }
  for (const canvasNodeTypes of [
    [],
    ['Clip Studio'],
    ['clipStudio', 'clipStudio'],
    ['clipStudio', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p'],
  ]) {
    await assert.rejects(
      packCreative(source, { ...manifest, canvasNodeTypes }, join(root, 'bad.slc')),
      /canvas node binding/,
    );
  }
  await assert.rejects(
    packCreative(source, { ...manifest, canvasNodeTypes: 'clipStudio' }, join(root, 'bad.slc')),
    /canvas node binding/,
  );
});

test('工作区桥接协议由清单声明并校验', async (context) => {
  const { root } = await workspace(context);
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'index.html'), 'workspace');
  const workspaceBridge = {
    prefix: 'shotloom:previs',
    messages: {
      session: 'init',
      state: 'scene',
      images: 'images',
      ready: 'ready',
      stateChanged: 'scene-changed',
      captures: 'captures',
      addCanvas: 'add-canvas',
      addPrompt: 'add-prompt',
      flush: 'flush',
      close: 'close',
      error: 'error',
      result: 'result',
      agentFrame: 'agent-frame',
      agentFrameResult: 'agent-frame-result',
      card: 'card',
      cardReady: 'card-ready',
    },
  };
  const valid = join(root, 'bridge.slc');
  await packCreative(source, { ...manifest, workspaceBridge }, valid);
  assert.deepEqual((await inspectCreative(valid)).manifest.workspaceBridge, workspaceBridge);
  const invalid = [
    { ...workspaceBridge, prefix: 'previs' },
    { ...workspaceBridge, messages: { ...workspaceBridge.messages, ready: '' } },
    { ...workspaceBridge, messages: { ...workspaceBridge.messages, ready: 'scene' } },
    { ...workspaceBridge, messages: { ...workspaceBridge.messages, extra: 'extra' } },
    { ...workspaceBridge, messages: { ...workspaceBridge.messages, close: undefined } },
  ];
  for (const [index, bridge] of invalid.entries()) {
    await assert.rejects(
      packCreative(source, { ...manifest, workspaceBridge: bridge }, join(root, `invalid-bridge-${index}.slc`)),
      /workspace bridge/,
    );
  }
});

test('Agent 工具目录由清单声明并校验', async (context) => {
  const { root } = await workspace(context);
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'index.html'), 'node');
  const catalog = {
    tools: [
      {
        id: 'demo_read',
        agent: 'editor-primary',
        method: 'demoRead',
        transport: 'session',
        title: '读取演示',
        description: '读取演示状态',
        inputSchema: { type: 'object' },
        effect: 'read',
      },
    ],
  };
  await writeFile(join(source, 'agent-tools.json'), JSON.stringify(catalog));
  const entries = { node: 'index.html', agentTools: 'agent-tools.json' };
  const output = join(root, 'agent-tools.slc');
  await packCreative(source, { ...manifest, permissions: ['agent.tools'], entries }, output);
  assert.deepEqual((await inspectCreative(output)).manifest.entries, entries);
  await assert.rejects(
    packCreative(source, { ...manifest, entries }, join(root, 'missing-permission.slc')),
    /Invalid Agent tool catalog/,
  );
  await assert.rejects(
    packCreative(
      source,
      {
        ...manifest,
        permissions: ['agent.tools'],
        entries: { node: 'index.html', agentTools: 'agent-tools.txt' },
      },
      join(root, 'wrong-entry.slc'),
    ),
    /Invalid Agent tool catalog/,
  );
  for (const [index, invalid] of [
    { tools: [] },
    { tools: [{ ...catalog.tools[0], state: { path: 'directorData.scene' } }] },
    { tools: [{ ...catalog.tools[0], transport: 'frame' }] },
    { tools: [{ ...catalog.tools[0], id: 'Demo.Read' }] },
  ].entries()) {
    await writeFile(join(source, 'agent-tools.json'), JSON.stringify(invalid));
    await assert.rejects(
      packCreative(
        source,
        { ...manifest, permissions: ['agent.tools'], entries },
        join(root, `invalid-agent-tools-${index}.slc`),
      ),
      /Invalid Agent tool catalog/,
    );
  }
});

async function workspace(context) {
  const root = await mkdtemp(join(tmpdir(), 'creative-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  return { root, path: join(root, 'test.slc'), staging: join(root, 'staging') };
}

test('插件包拒绝错误校验和、确认后替换、损坏载荷，取消后不遗留暂存文件', async (context) => {
  const { root, path, staging } = await workspace(context);
  const source = join(root, 'source');
  await mkdir(source);
  await writeFile(join(source, 'index.html'), 'hello');
  await packCreative(source, manifest, path);
  const { digest } = await inspectCreative(path);
  const damaged = await readFile(path);
  damaged[8] ^= 1;
  const alternate = join(root, 'bad.slc');
  await writeFile(alternate, damaged);
  await assert.rejects(inspectCreative(alternate), /checksum/);
  await rm(alternate);
  await assert.rejects(stageCreative(path, staging, 'other'), /changed/);
  await assert.rejects(stageCreative(path, staging, digest, AbortSignal.abort()), /abort/i);
  const archive = await readFile(path);
  archive[archive.length - 1] ^= 1;
  await writeFile(path, archive);
  await assert.rejects(stageCreative(path, staging, digest));
  assert.deepEqual(await readdir(staging), []);
});

test('任务持有版本，重启保留启停和回退信息，资源逐次校验', async (context) => {
  const { root, staging } = await workspace(context);
  const source = join(root, 'source');
  await mkdir(source);
  const registry = new CreativeRegistry(staging);
  await registry.restore();
  const packages = [];
  for (const version of ['1.0.0', '2.0.0']) {
    await writeFile(join(source, 'index.html'), version);
    const path = join(root, version);
    await packCreative(source, { ...manifest, version }, path);
    packages.push([path, (await inspectCreative(path)).digest]);
  }
  const [first, second] = packages;
  const { id } = manifest;
  await registry.install(...first);
  const release = registry.acquire(id, first[1]);
  await assert.rejects(registry.install(...second), /in use/);
  assert.equal(String(await registry.asset(id, first[1], 'index.html')), '1.0.0');
  release();
  await registry.install(...second);
  await registry.change(id, 'disable');
  const restored = new CreativeRegistry(staging);
  assert.deepEqual(await restored.restore(), []);
  assert.deepEqual(restored.list(), registry.list());
  await assert.rejects(restored.asset(id, second[1], 'index.html'), /unavailable/);
  await restored.change(id, 'enable');
  await restored.change(id, 'rollback');
  assert.equal(String(await restored.asset(id, first[1], 'index.html')), '1.0.0');
  await assert.rejects(restored.asset(id, first[1], '../index.html'), /Unknown/);
  await writeFile(join(staging, first[1], 'index.html'), 'rogue');
  await assert.rejects(restored.asset(id, first[1], 'index.html'), /integrity/);
  await restored.change(id, 'uninstall');
  assert.deepEqual(await readdir(staging), []);
});

for (const [folder, node] of [
  ['editor', 'embedded-runtime.js'],
  ['director', 'card.html'],
]) {
  test(`真实资源往返 ${folder}`, { skip: !process.env.CREATIVE_INTEGRATION }, async (context) => {
    const { path, staging } = await workspace(context);
    const source =
      folder === 'editor'
        ? join('creative-plugins/editor/build/openreel')
        : join('creative-plugins/director/build/previs-world-app');
    context.diagnostic(JSON.stringify(await packCreative(source, { ...manifest, entries: { node } }, path)));
    const { digest } = await inspectCreative(path);
    const { stage, index } = await stageCreative(path, staging, digest);
    for (const file of index.files) {
      assert.deepEqual(await readFile(join(stage, file.path)), await readFile(join(source, file.path)));
    }
  });
}
