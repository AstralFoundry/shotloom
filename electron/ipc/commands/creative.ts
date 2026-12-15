import { app, BrowserWindow, dialog, protocol } from 'electron';
import { createPublicKey } from 'node:crypto';
import { join } from 'node:path';
import { inspectCreative } from '../../core/creativeArchive';
import { CreativeRegistry } from '../../core/creativeRegistry';
import { downloadCreative, fetchCreativeCatalog } from '../../core/creativeDelivery';
import { defineCommand, emitEvent } from '../registry';

declare const CREATIVE_PUBLIC_KEY: string;
declare const CREATIVE_CATALOG: string;

export async function registerCreativePlugins(mimeType: (path: string) => string) {
  const pem = CREATIVE_PUBLIC_KEY || (!app.isPackaged && process.env.SHOTLOOM_DEV_CREATIVE_PUBLIC_KEY);
  const key = pem ? createPublicKey(pem) : null;
  const registry = key ? new CreativeRegistry(join(app.getPath('userData'), 'creative-plugins'), key) : null;
  const failures = await registry?.restore();
  if (failures?.length) console.warn('Unavailable creative plugins:', failures);
  let installing: AbortController | undefined;
  const catalog = typeof CREATIVE_CATALOG === 'string' ? CREATIVE_CATALOG : '';
  let releases: Awaited<ReturnType<typeof fetchCreativeCatalog>> = [];
  defineCommand('creative_plugins', async ({ operation, id }) => {
    if (operation === 'list') return registry?.list() ?? [];
    if (!registry || !key) throw new Error('Creative plugin verification key not configured');
    if (operation === 'layout') {
      const record = registry.list().find(item => item.enabled && item.manifest.id === id);
      if (!record?.manifest.entries.layout) throw new Error('Missing plugin layout');
      if (!record.manifest.entries.styles || !['shotloom.editor', 'shotloom.director'].includes(record.manifest.id)) {
        throw new Error('Unsupported native layout');
      }
      const [data, styles] = await Promise.all([record.manifest.entries.layout, record.manifest.entries.styles]
        .map(path => registry.asset(record.manifest.id, record.digest, path)));
      return { templates: JSON.parse(data.toString('utf8')), styles: styles.toString('utf8') };
    }
    if (operation === 'catalog') {
      if (!catalog) throw new Error('Creative plugin catalog not configured');
      releases = await fetchCreativeCatalog(catalog, key, AbortSignal.timeout(15000));
      return releases;
    }
    if (operation === 'cancel') {
      installing?.abort();
      return;
    }
    if (operation === 'install' || operation === 'download') {
      if (installing) throw new Error('Another installation is in progress');
      installing = new AbortController();
      let downloaded: Awaited<ReturnType<typeof downloadCreative>> | undefined;
      try {
        let path: string;
        const release = releases.find(item => item.id === id);
        if (operation === 'download') {
          if (!release) throw new Error('Refresh the plugin catalog first');
          downloaded = await downloadCreative(catalog, release, AbortSignal.any([installing.signal, AbortSignal.timeout(180000)]));
          path = downloaded.path;
        } else {
          const selection = await dialog.showOpenDialog({
            properties: ['openFile'], filters: [{ name: 'Shotloom', extensions: ['slc'] }],
          });
          if (selection.canceled) return registry.list();
          path = selection.filePaths[0];
        }
        const { manifest, digest, expanded } = await inspectCreative(path, key);
        if (downloaded && (release?.digest !== digest || release.version !== manifest.version)) throw new Error('Plugin catalog mismatch');
        if (id && manifest.id !== id) throw new Error(`Expected ${id}, selected ${manifest.id}`);
        installing.signal.throwIfAborted();
        const answer = await dialog.showMessageBox({
          message: `${manifest.name} · ${manifest.version}`,
          detail: `${manifest.id}\n${downloaded?.source ?? path}\n${(expanded / 1024 ** 2).toFixed(1)} MiB\n${manifest.permissions.join(', ')}`,
          buttons: app.getLocale().startsWith('zh') ? ['取消', '安装插件'] : ['Cancel', 'Install plugin'],
          defaultId: 0, cancelId: 0,
        });
        if (answer.response !== 1) return registry.list();
        await registry.install(path, digest, installing.signal);
      } finally { installing = undefined; await downloaded?.cleanup(); }
    } else if (typeof id === 'string' && (operation === 'enable' || operation === 'disable'
      || operation === 'uninstall' || operation === 'rollback')) {
      await registry.change(id, operation);
    } else throw new Error('Unsupported plugin operation');
    for (const window of BrowserWindow.getAllWindows()) emitEvent(window.webContents, 'creative-plugins-changed', null);
    return registry.list();
  });
  protocol.handle('shotloom-plugin', async request => {
    const url = new URL(request.url);
    const digest = url.hostname;
    const record = registry?.list().find(entry => entry.enabled && entry.digest === digest);
    if (!registry || !record || request.method !== 'GET') return new Response(null, { status: 404 });
    try {
      const path = url.pathname.slice(1);
      const bytes = await registry.asset(record.manifest.id, digest, path);
      return new Response(new Uint8Array(bytes), { headers: {
        'Content-Type': mimeType(path),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'",
      } });
    } catch { return new Response(null, { status: 404 }); }
  });
}
