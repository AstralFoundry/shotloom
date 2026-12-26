import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { zipSync, strToU8 } from 'fflate';
import { createRendererEnv } from './helpers/rendererSsr.mjs';
import test from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'shotloom-plugin-updates-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

const built = await build({
  stdin: {
    contents: `export * from './electron/core/plugins';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const modulePath = join(root, 'native.mjs');
writeFileSync(modulePath, built.outputFiles[0].text);
const native = await import(pathToFileURL(modulePath));

function demoManifest(version = '1.0.0') {
  return {
    apiVersion: 2,
    kind: 'vendor',
    id: 'vendor.demo',
    name: 'Demo',
    version,
    shotloom: '>=0.9.0, <2.0.0',
    engine: 'declarative',
    providers: [],
    protocols: [
      {
        id: 'demo.generate',
        mode: {
          endpoint: { method: 'POST', path: '/generate', scope: 'root' },
          auth: { type: 'bearer' },
          requestTemplate: { model: '{{model}}', prompt: '{{prompt}}' },
        },
      },
    ],
    defaultConnections: [
      {
        id: 'demo',
        name: 'Demo',
        pluginId: 'vendor.demo',
        presetId: 'vendor',
        baseUrl: '',
        models: [
          {
            id: 'demo-model',
            name: 'Demo Model',
            type: 'imageGeneration',
            defaultMode: 'text-to-image',
            protocolModes: { 'text-to-image': 'demo.generate' },
            modes: [{ id: 'text-to-image', label: 'Text to image' }],
          },
        ],
      },
    ],
  };
}

function demoPackage(version = '1.0.0') {
  return zipSync({
    'manifest.json': strToU8(JSON.stringify(demoManifest(version))),
    'package.json': strToU8(
      JSON.stringify({
        name: 'shotloom-plugin-demo',
        version,
        shotloomPlugin: 'manifest.json',
      }),
    ),
  });
}

function environment() {
  const appData = mkdtempSync(join(root, 'data-'));
  const runtime = join(root, 'runtime');
  mkdirSync(runtime, { recursive: true });
  return {
    appData,
    databaseFile: join(appData, 'app.sqlite'),
    distributionDir: null,
    runtimeRoot: runtime,
    appVersion: '0.9.2',
  };
}

test('检查更新比对 npm 最新版本与已安装版本，并隔离网络错误', async () => {
  const env = environment();
  const bytes = demoPackage();
  const file = join(root, 'demo.shotloom-plugin');
  writeFileSync(file, bytes);
  const inspected = await native.inspectProviderPackage(env, file, 'npm');
  await native.installProviderPackage(env, file, inspected.digest, false, 'npm');

  const originalFetch = globalThis.fetch;
  let latest = '1.2.0';
  let fail = false;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    if (fail) throw new Error('network offline');
    return new Response(
      JSON.stringify({
        name: 'shotloom-plugin-demo',
        version: latest,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  try {
    const checked = await native.checkProviderPluginUpdates(env, 'npm');
    assert.equal(requested[0], 'https://registry.npmjs.org/shotloom-plugin-demo/latest');
    assert.deepEqual(checked, {
      updates: [
        {
          id: 'vendor.demo',
          version: '1.2.0',
          currentVersion: '1.0.0',
          packageName: 'shotloom-plugin-demo',
          source: 'npm:shotloom-plugin-demo@1.2.0',
        },
      ],
      errors: [],
    });

    // 已是最新版本时不再提示更新
    latest = '1.0.0';
    assert.deepEqual(await native.checkProviderPluginUpdates(env, 'npm'), { updates: [], errors: [] });

    // 单个插件网络失败按插件记录错误，不抛出整体失败
    fail = true;
    const failed = await native.checkProviderPluginUpdates(env, 'npm');
    assert.deepEqual(failed.updates, []);
    assert.equal(failed.errors[0].id, 'vendor.demo');
    assert.match(failed.errors[0].message, /network offline/);

    // 已卸载的插件不检查更新
    fail = false;
    requested.length = 0;
    await native.mutateProviderPlugin(env, 'remove', { id: 'vendor.demo' });
    assert.deepEqual(await native.checkProviderPluginUpdates(env, 'npm'), { updates: [], errors: [] });
    assert.equal(requested.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('检查更新后已安装卡片显示可更新版本与更新入口', async (context) => {
  const env = await createRendererEnv({ storage: new Map() });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { providerPluginStore, checkProviderPluginUpdates } = await env.load('store/providerPluginStore');
  const registry = await env.load('domain/provider/plugins/ProviderPlugins');
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const { ProviderPluginsPanel } = await env.load('app/views/ProviderPluginsPanel.tsx');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');

  registry.setProviderPluginSnapshot({
    plugins: [
      {
        manifest: {
          apiVersion: 2,
          kind: 'vendor',
          id: 'vendor.demo',
          name: 'Demo',
          version: '1.0.0',
          shotloom: '>=0.9.0, <2.0.0',
          engine: 'declarative',
          providers: [],
          protocols: [],
          defaultConnections: [
            {
              id: 'demo',
              name: 'Demo',
              pluginId: 'vendor.demo',
              presetId: 'vendor',
              baseUrl: '',
              models: [],
            },
          ],
        },
        enabled: true,
        digest: 'd'.repeat(64),
        source: 'npm:shotloom-plugin-demo@1.0.0',
        trustedCode: false,
        installedAt: '',
        history: [],
      },
    ],
    connections: [],
    registryUrl: '',
  });
  creativePlugins.records = [
    {
      manifest: {
        id: 'shotloom.editor',
        name: 'OpenReel',
        version: '1.3.0',
        schema: 1,
        permissions: [],
        entries: {},
      },
      digest: 'digest',
      enabled: true,
      bytes: 1024,
    },
  ];
  creativePlugins.releases = [{ id: 'shotloom.editor', version: '1.4.0', digest: 'd2', bytes: 1024, name: 'OpenReel' }];
  creativePlugins.busy = '';
  creativePlugins.ready = true;

  const originalManage = desktopApi.providerPlugins.manage;
  desktopApi.providerPlugins.manage = async (operation) => {
    if (operation === 'updates') {
      return {
        updates: [
          {
            id: 'vendor.demo',
            version: '1.2.0',
            currentVersion: '1.0.0',
            packageName: 'shotloom-plugin-demo',
            source: 'npm:shotloom-plugin-demo@1.2.0',
          },
        ],
        errors: [],
      };
    }
    return [];
  };
  try {
    const summary = await checkProviderPluginUpdates('npm');
    assert.deepEqual(summary, { updates: 1, errors: 0 });
    assert.equal(providerPluginStore.updates['vendor.demo'].version, '1.2.0');

    const providers = renderToStaticMarkup(createElement(ProviderPluginsPanel, { standalone: true }));
    assert.match(providers, /可更新至 v1\.2\.0/);
    assert.match(providers, /检查更新/);
    assert.match(providers, /更新/);

    const creative = renderToStaticMarkup(
      createElement(ProviderPluginsPanel, { standalone: true, initialAllSection: 'creative' }),
    );
    assert.match(creative, /可更新至 v1\.4\.0/);
    assert.match(creative, /更新/);
  } finally {
    desktopApi.providerPlugins.manage = originalManage;
  }
});
