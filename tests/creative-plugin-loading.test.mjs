import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('创作工具下载/安装期间记录正在操作的插件并展示加载状态', async (context) => {
  const env = await createRendererEnv({ storage: new Map() });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { creativePlugins, manageCreativePlugin } = await env.load('store/creativePluginStore');
  const { CreativePluginsPanel } = await env.load('app/views/CreativePluginsPanel.tsx');

  creativePlugins.records = [];
  creativePlugins.releases = [
    {
      id: 'shotloom.editor',
      version: '1.0.0',
      digest: 'digest',
      bytes: 80 * 1024 * 1024,
      name: '视频剪辑',
    },
  ];
  creativePlugins.ready = true;

  let resolveDownload;
  const originalManage = desktopApi.creativePlugins.manage;
  desktopApi.creativePlugins.manage = (operation, id) => {
    if (operation === 'download') {
      return new Promise((resolve) => {
        resolveDownload = resolve;
      });
    }
    return Promise.resolve([]);
  };
  try {
    const pending = manageCreativePlugin('download', 'shotloom.editor');
    assert.equal(creativePlugins.busy, 'download');
    assert.equal(creativePlugins.busyId, 'shotloom.editor');
    const markup = renderToStaticMarkup(
      createElement(CreativePluginsPanel, { registry: 'npm', onRegistryChange: () => {} }),
    );
    assert.match(markup, /正在下载并安装 视频剪辑/);
    assert.match(markup, /provider-plugin-marketplace-installing/);
    // 只有正在下载的那张卡片按钮进入 loading，其它按钮保持普通禁用态
    assert.match(markup, /ant-btn-loading/);

    resolveDownload([
      {
        manifest: {
          id: 'shotloom.editor',
          version: '1.0.0',
          name: '视频剪辑',
          schema: 1,
          permissions: [],
          entries: {},
        },
        digest: 'digest',
        enabled: true,
        bytes: 1024,
      },
    ]);
    await pending;
    assert.equal(creativePlugins.busy, '');
    assert.equal(creativePlugins.busyId, '');
  } finally {
    desktopApi.creativePlugins.manage = originalManage;
  }
});

test('插件市场与创作工具在同一个入口内切换，共享顶部搜索', async (context) => {
  const env = await createRendererEnv({ storage: new Map() });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const { PluginMarketplace } = await env.load('app/views/PluginMarketplace.tsx');
  const { ProviderPluginsPanel } = await env.load('app/views/ProviderPluginsPanel.tsx');

  creativePlugins.records = [];
  creativePlugins.releases = [
    { id: 'shotloom.editor', version: '1.0.0', digest: 'd1', bytes: 1024, name: '视频剪辑' },
    { id: 'shotloom.director', version: '1.0.0', digest: 'd2', bytes: 2048, name: '导演台' },
  ];
  creativePlugins.ready = true;

  const nav = renderToStaticMarkup(createElement(ProviderPluginsPanel, { standalone: true })).match(
    /<nav class="provider-plugin-tabs"[\s\S]*?<\/nav>/,
  )?.[0];
  assert.ok(nav, '插件中心保留分类导航');
  assert.match(nav, /插件市场/);
  assert.doesNotMatch(nav, /创作工具/, '创作工具不再是插件中心的独立顶层分页');

  const providers = renderToStaticMarkup(
    createElement(PluginMarketplace, { registry: 'npm', onRegistryChange: () => {}, onInstall: () => {} }),
  );
  // 切换开关同时提供厂商插件与创作工具两个选项
  assert.match(providers, /class="[^"]*ant-segmented[^"]*"/);
  assert.match(providers, /厂商插件/);
  assert.match(providers, /创作工具/);
  // 默认展示厂商插件分区，创作工具卡片不堆在同一页
  assert.match(providers, /从 npm 搜索 shotloom-plugin-/);
  assert.doesNotMatch(providers, /视频剪辑|导演台/);
  assert.doesNotMatch(providers, /搜索创作工具名称或包名/, '合并后共用插件市场顶部搜索框');

  const creative = renderToStaticMarkup(
    createElement(PluginMarketplace, {
      registry: 'npm',
      onRegistryChange: () => {},
      onInstall: () => {},
      initialSection: 'creative',
    }),
  );
  assert.match(creative, /视频剪辑/);
  assert.match(creative, /导演台/);
  assert.match(creative, /从文件安装/);
  assert.doesNotMatch(creative, /从 npm 搜索 shotloom-plugin-/, '切换到创作工具后不再展示厂商插件分区');
});

test('已安装的创作插件出现在「全部插件」列表中，并带有状态、启停与管理入口', async (context) => {
  const env = await createRendererEnv({ storage: new Map() });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const { ProviderPluginsPanel } = await env.load('app/views/ProviderPluginsPanel.tsx');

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
      bytes: 80 * 1024 * 1024,
    },
    {
      manifest: {
        id: 'shotloom.pets',
        name: 'Agent 宠物',
        version: '1.0.0',
        schema: 1,
        permissions: [],
        entries: {},
      },
      digest: 'digest2',
      enabled: false,
      bytes: 1024,
    },
  ];
  creativePlugins.releases = [];
  creativePlugins.busy = '';
  creativePlugins.ready = true;

  const providers = renderToStaticMarkup(createElement(ProviderPluginsPanel, { standalone: true }));
  // 「全部插件」也提供厂商插件 / 创作工具分区切换
  assert.match(providers, /class="[^"]*ant-segmented[^"]*"/);
  assert.match(providers, /厂商插件/);
  assert.match(providers, /创作工具/);
  // 默认厂商插件分区不展示创作工具卡片，但「全部插件」计数同时包含创作插件
  assert.doesNotMatch(providers, /OpenReel|Agent 宠物/);
  const total = providers.match(/全部插件<\/span><small>(\d+)<\/small>/);
  assert.ok(total, '全部插件显示数量');
  assert.ok(Number(total[1]) >= 2, `全部插件计数应包含创作插件，实际为 ${total?.[1]}`);

  const creative = renderToStaticMarkup(
    createElement(ProviderPluginsPanel, { standalone: true, initialAllSection: 'creative' }),
  );
  assert.match(creative, /OpenReel/);
  assert.match(creative, /Agent 宠物/);
  assert.match(creative, /管理/);
  // 已启用与已停用状态分别呈现
  assert.match(creative, /已启用/);
  assert.match(creative, /已停用/);
  assert.match(creative, /2 个插件/);

  // 「管理」打开当前创作工具的详情弹窗，而不是跳转插件市场。
  const { CreativePluginDetails } = await env.load('app/views/CreativePluginDetails.tsx');
  const details = renderToStaticMarkup(
    createElement(CreativePluginDetails, {
      record: {
        ...creativePlugins.records[0],
        previousVersion: '1.2.0',
      },
      update: { id: 'shotloom.editor', version: '1.4.0' },
      busy: false,
    }),
  );
  assert.match(details, /OpenReel/);
  assert.match(details, /shotloom\.editor/);
  assert.match(details, /插件信息/);
  assert.match(details, /v1\.3\.0/);
  assert.match(details, /1\.4\.0/);
  assert.match(details, /回滚版本/);
  assert.match(details, /卸\s*载/);
});

test('插件市场排除已安装的创作工具与厂商插件，避免重复展示', async (context) => {
  const env = await createRendererEnv({ storage: new Map() });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const { PluginMarketplace } = await env.load('app/views/PluginMarketplace.tsx');
  const registry = await env.load('domain/provider/plugins/ProviderPlugins');

  creativePlugins.records = [
    {
      manifest: { id: 'shotloom.editor', name: 'OpenReel', version: '1.3.0', schema: 1, permissions: [], entries: {} },
      digest: 'digest',
      enabled: true,
      bytes: 1024,
    },
  ];
  creativePlugins.releases = [
    { id: 'shotloom.editor', version: '1.3.0', digest: 'd1', bytes: 1024, name: 'OpenReel' },
    { id: 'shotloom.director', version: '1.3.0', digest: 'd2', bytes: 2048, name: '3D Director' },
  ];
  creativePlugins.busy = '';
  creativePlugins.ready = true;

  const creativeMarket = renderToStaticMarkup(
    createElement(PluginMarketplace, {
      registry: 'npm',
      onRegistryChange: () => {},
      onInstall: () => {},
      initialSection: 'creative',
    }),
  );
  assert.match(creativeMarket, /3D Director/, '未安装的创作工具保留在市场中');
  assert.doesNotMatch(creativeMarket, /OpenReel/, '已安装的创作工具不再出现在插件市场');

  registry.setProviderPluginSnapshot({
    plugins: [
      {
        manifest: { id: 'vendor.openai', name: 'OpenAI', version: '1.0.4', providers: [] },
        enabled: true,
        digest: 'd-openai',
        source: 'distribution:vendor.openai@1.0.4',
        trustedCode: true,
        installedAt: '',
        history: [],
      },
      {
        manifest: { id: 'vendor.starrouter', name: 'StarRouter', version: '1.0.1', providers: [] },
        enabled: true,
        digest: 'd-starrouter',
        source: 'npm:@shotloom/shotloom-plugin-starrouter@1.0.1',
        trustedCode: true,
        installedAt: '',
        history: [],
      },
      {
        manifest: { id: 'vendor.deepseek', name: 'DeepSeek', version: '1.0.4', providers: [] },
        enabled: false,
        removed: true,
        digest: 'd-deepseek',
        source: 'distribution:vendor.deepseek@1.0.4',
        trustedCode: true,
        installedAt: '',
        history: [],
      },
    ],
    connections: [],
    registryUrl: '',
  });
  const installed = registry.installedProviderPackageNames();
  assert.equal(registry.isInstalledProviderPackage('@shotloom/shotloom-plugin-openai', installed), true);
  assert.equal(registry.isInstalledProviderPackage('shotloom-plugin-openai', installed), true);
  assert.equal(registry.isInstalledProviderPackage('@shotloom/shotloom-plugin-starrouter', installed), true);
  assert.equal(registry.isInstalledProviderPackage('shotloom-plugin-director', installed), false);
  assert.equal(registry.isInstalledProviderPackage('@shotloom/shotloom-plugin-deepseek', installed), false);
});
