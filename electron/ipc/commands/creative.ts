import { app, BrowserWindow, dialog, protocol } from 'electron';
import { join } from 'node:path';
import { hasCanvasBindings } from '../../../shared/creativeBindings';
import { watchFile, unwatchFile } from 'node:fs';
import { inspectCreative } from '../../core/creativeArchive';
import { CreativeRegistry } from '../../core/creativeRegistry';
import { downloadCreative, fetchCreativeCatalog } from '../../core/creativeDelivery';
import { defineCommand, emitEvent, isTrustedPage } from '../registry';

declare const CREATIVE_CATALOG: string;

export async function registerCreativePlugins(mimeType: (path: string) => string) {
  const registry = new CreativeRegistry(join(app.getPath('userData'), 'creative-plugins'), app.getVersion());
  const failures = await registry.restore();
  const preview = !app.isPackaged && process.env.SHOTLOOM_CREATIVE_PREVIEW;
  if (preview && process.env.SHOTLOOM_USER_DATA && process.env.SHOTLOOM_APPDATA_DIR) {
    const reload = async () => {
      const { digest, manifest } = await inspectCreative(preview);
      await registry.install(preview, digest);
      console.log(`Creative preview loaded: ${manifest.id} ${digest}`);
      for (const window of BrowserWindow.getAllWindows())
        emitEvent(window.webContents, 'creative-plugins-changed', null);
    };
    watchFile(
      preview,
      { interval: 300 },
      () => void reload().catch((error) => console.error('Creative preview:', error)),
    );
    app.once('will-quit', () => unwatchFile(preview));
    await reload();
  }
  if (failures?.length) console.warn('Unavailable creative plugins:', failures);
  let installing: AbortController | undefined;
  const catalog = typeof CREATIVE_CATALOG === 'string' ? CREATIVE_CATALOG : '';
  let releases: Awaited<ReturnType<typeof fetchCreativeCatalog>> = [];
  const leases = new Map<string, () => void>();
  defineCommand('creative_plugins', async ({ operation, id }, sender) => {
    if (operation === 'taskAcquire' || operation === 'taskRelease') {
      if (typeof id !== 'string') throw new Error('Missing task identity');
      const key = `${sender.id}:${id}`;
      if (operation === 'taskRelease') {
        leases.get(key)?.();
        return;
      }
      const [digest, taskId] = id.split(':');
      const record = registry.list().find((item) => item.digest === digest);
      if (
        !taskId ||
        !record?.manifest.entries.task ||
        !record.manifest.permissions.includes('assets.create') ||
        leases.has(key)
      )
        throw new Error('Invalid plugin task');
      const release = registry.acquire(record.manifest.id, record.digest);
      const cleanup = () => {
        leases.delete(key);
        sender.off('destroyed', cleanup);
        sender.off('render-process-gone', cleanup);
        sender.off('did-navigate', cleanup);
        release();
      };
      leases.set(key, cleanup);
      sender.once('destroyed', cleanup);
      sender.once('render-process-gone', cleanup);
      sender.once('did-navigate', cleanup);
      return;
    }
    if (operation === 'list') return registry.list();
    if (operation === 'agentTools') {
      const record = registry.list().find((item) => item.enabled && item.digest === id);
      const entry = record?.manifest.entries.agentTools;
      if (!record || !entry || !record.manifest.permissions.includes('agent.tools'))
        throw new Error('Missing plugin Agent tool catalog');
      const data = await registry.asset(record.manifest.id, record.digest, entry);
      return JSON.parse(data.toString('utf8'));
    }
    if (operation === 'layout') {
      const record = registry.list().find((item) => item.enabled && item.manifest.id === id);
      if (!record?.manifest.entries.layout) throw new Error('Missing plugin layout');
      if (!record.manifest.entries.styles || !hasCanvasBindings(record.manifest)) {
        throw new Error('Unsupported native layout');
      }
      const [data, styles] = await Promise.all(
        [record.manifest.entries.layout, record.manifest.entries.styles].map((path) =>
          registry.asset(record.manifest.id, record.digest, path),
        ),
      );
      return { templates: JSON.parse(data!.toString('utf8')), styles: styles!.toString('utf8') };
    }
    if (operation === 'catalog') {
      releases = await fetchCreativeCatalog(catalog, AbortSignal.timeout(15000), id === 'npmmirror');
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
        const release = releases.find((item) => item.id === id);
        if (operation === 'download') {
          if (!release) throw new Error('Refresh the plugin catalog first');
          downloaded = await downloadCreative(
            catalog,
            release,
            AbortSignal.any([installing.signal, AbortSignal.timeout(180000)]),
          );
          path = downloaded.path;
        } else {
          const selection = await dialog.showOpenDialog({
            properties: ['openFile'],
            filters: [{ name: 'Shotloom', extensions: ['slc'] }],
          });
          const [picked] = selection.filePaths;
          if (selection.canceled || !picked) return registry.list();
          path = picked;
        }
        const { manifest, digest, expanded } = await inspectCreative(path);
        registry.assertCompatible({ manifest });
        if (downloaded && (release?.digest !== digest || release.version !== manifest.version))
          throw new Error('Plugin catalog mismatch');
        if (id && manifest.id !== id) throw new Error(`Expected ${id}, selected ${manifest.id}`);
        installing.signal.throwIfAborted();
        const answer = await dialog.showMessageBox({
          message: `${manifest.name} · ${manifest.version}`,
          detail: `${app.getLocale().startsWith('zh') ? '未验证发布者，请仅安装可信来源的插件。' : 'Publisher not verified. Install only from a trusted source.'}\n${manifest.id}\n${downloaded?.source ?? path}\n${(expanded / 1024 ** 2).toFixed(1)} MiB\n${manifest.permissions.join(', ')}`,
          buttons: app.getLocale().startsWith('zh') ? ['取消', '安装插件'] : ['Cancel', 'Install plugin'],
          defaultId: 0,
          cancelId: 0,
        });
        if (answer.response !== 1) return registry.list();
        await registry.install(path, digest, installing.signal);
      } finally {
        installing = undefined;
        await downloaded?.cleanup();
      }
    } else if (
      typeof id === 'string' &&
      (operation === 'enable' || operation === 'disable' || operation === 'uninstall' || operation === 'rollback')
    ) {
      await registry.change(id, operation);
    } else throw new Error('Unsupported plugin operation');
    for (const window of BrowserWindow.getAllWindows()) emitEvent(window.webContents, 'creative-plugins-changed', null);
    return registry.list();
  });
  protocol.handle('shotloom-plugin', async (request) => {
    const url = new URL(request.url);
    const digest = url.hostname;
    const record = registry.list().find((entry) => entry.enabled && entry.digest === digest);
    if (!registry || !record || request.method !== 'GET') return new Response(null, { status: 404 });
    try {
      const path = url.pathname.slice(1);
      const bytes = await registry.asset(record.manifest.id, digest, path);
      // Pet posters/clips are sampled on a canvas; only the app page may read plugin assets cross-origin.
      const origin = request.headers.get('origin');
      const cors = origin && isTrustedPage(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
      const headers: Record<string, string> = {
        'Content-Type': mimeType(path),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Accept-Ranges': 'bytes',
        ...cors,
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'",
      };
      const range = request.headers.get('range');
      const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
      if (match) {
        const size = bytes.byteLength;
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        if (!Number.isFinite(start) || start < 0 || start > end || start >= size) {
          return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
        }
        const chunk = bytes.subarray(start, end + 1);
        return new Response(new Uint8Array(chunk), {
          status: 206,
          headers: {
            ...headers,
            'Content-Length': String(chunk.byteLength),
            'Content-Range': `bytes ${start}-${end}/${size}`,
          },
        });
      }
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { ...headers, 'Content-Length': String(bytes.byteLength) },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
