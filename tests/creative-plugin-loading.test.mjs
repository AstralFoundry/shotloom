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
