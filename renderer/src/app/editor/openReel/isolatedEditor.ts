import type {
  ClipStudioRuntimeController,
  ClipStudioRuntimeOptions,
  OpenReelActionCatalog,
  OpenReelBridgeState,
} from './runtimeTypes';
import { postCreativeFrame } from '../../canvas/creativeFrameChannel';

export function isolatedEditor(
  entry: string,
  options: ClipStudioRuntimeOptions,
  invoke?: (method: string, payload: Record<string, unknown>) => Promise<unknown>,
  onFrame?: (frame: HTMLIFrameElement) => () => void,
): ClipStudioRuntimeController {
  const { host, events, root } = options;
  const frame = document.createElement('iframe');
  frame.title = 'OpenReel';
  frame.sandbox.add('allow-scripts', 'allow-same-origin');
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0';
  root.style.cssText = 'width:100%;height:100%';
  const unregisterFrame = onFrame?.(frame);
  const { port1, port2 } = new MessageChannel();
  const sdk = new MessageChannel();
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let sequence = 0;
  let closed = false;
  let catalog: OpenReelActionCatalog;
  let snapshot: OpenReelBridgeState | undefined;
  const request = <Result>(method: string, ...args: unknown[]) =>
    new Promise<Result>((resolve, reject) => {
      if (closed || !frame.isConnected) return reject(new Error('Editor session closed'));
      const id = ++sequence;
      port1.postMessage({ id, method, args });
      pending.set(id, { resolve: (value) => resolve(value as Result), reject });
    });
  const notify = (method: string, ...args: unknown[]) => {
    void request(method, ...args).catch(events.onError);
  };
  const methods = new Map<string, CallableFunction>();
  const expose = (prefix: string, group: object, names: string[]) => {
    for (const name of names) {
      const handler = Reflect.get(group, name);
      if (typeof handler === 'function') methods.set(`${prefix}.${name}`, handler.bind(group));
    }
  };
  const ui = [
    'saveAgentFile',
    'notify',
    'requestImport',
    'requestExport',
    'dismissExportMenu',
    'requestExpand',
    'requestActivate',
    'requestClose',
    'requestRelink',
    'ingestFiles',
    'exitFullscreen',
  ];
  expose('ui', host.ui, ui);
  expose('media', host.media, ['fetchAgentMedia', 'listIncoming', 'read', 'removeOwned']);
  expose('storage', host.storage, ['get', 'set', 'delete']);
  expose('project', host.project, ['changed']);
  expose('events', events, ['onState', 'onStatus', 'onError', 'onExportProgress']);
  methods.set('events.onState', (state: OpenReelBridgeState) => {
    if (state.native) snapshot = state;
    events.onState(state);
  });
  if (host.nativeExport) expose('nativeExport', host.nativeExport, ['start', 'write', 'finish', 'cancel']);
  port1.onmessage = async ({ data }) => {
    const { id, method, args, result, error } = data;
    if (!method) {
      const job = pending.get(id);
      pending.delete(id);
      if (error) job?.reject(new Error(error));
      else job?.resolve(result);
      return;
    }
    try {
      const handler = methods.get(method);
      if (!handler || closed || !Array.isArray(args)) throw new Error('Invalid editor request');
      port1.postMessage({ id, result: await handler(...args) });
    } catch (cause) {
      port1.postMessage({ id, error: String(cause) });
    }
  };
  sdk.port1.onmessage = async ({ data }) => {
    const { id, method, payload } = data ?? {};
    try {
      if (!invoke || typeof method !== 'string' || !payload || typeof payload !== 'object')
        throw new Error('Unsupported SDK method');
      sdk.port1.postMessage({ id, result: await invoke(method, payload) });
    } catch (error) {
      sdk.port1.postMessage({ id, error: String(error) });
    }
  };
  const ready = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('OpenReel startup timeout')), 30000);
    pending.set(0, {
      resolve(value) {
        clearTimeout(timeout);
        catalog = value as OpenReelActionCatalog;
        resolve();
      },
      reject(error) {
        clearTimeout(timeout);
        reject(error);
      },
    });
    frame.onload = () => {
      frame.onload = null;
      postCreativeFrame(
        frame,
        {
          type: 'shotloom:editor',
          options: {
            persistenceKey: host.persistenceKey,
            app: { locale: host.app.locale, theme: host.app.theme },
            ui: ui.filter((name) => methods.has(`ui.${name}`)),
            nativeExport: Boolean(host.nativeExport),
            presentation: options.presentation,
            layout: options.layout,
            active: options.active,
          },
        },
        [port2],
      );
      if (invoke) postCreativeFrame(frame, { type: 'shotloom:connect', api: 1, surface: 'node' }, [sdk.port2]);
    };
    frame.src = entry;
    root.append(frame);
  });
  const unbind = host.project.bindFlush(() => request<void>('flush'));
  const unsubscribe = host.app.onChange?.((value) => notify('theme', value));
  const observer = new MutationObserver(() => {
    if (frame.isConnected) return;
    observer.disconnect();
    for (const job of pending.values()) job.reject(new Error('Editor frame detached'));
    pending.clear();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return {
    ready,
    getActionCatalog: () => catalog,
    executeNativeTool: (...args) => request('executeNativeTool', ...args),
    load: (payload) => request('load', payload),
    async getState() {
      if (!frame.isConnected && snapshot) return snapshot;
      const state = await request<OpenReelBridgeState>('getState');
      if (state.native) snapshot = state;
      return state;
    },
    importAssets: (assets) => request('importAssets', assets),
    relinkMedia: (...args) => request('relinkMedia', ...args),
    executeActions: (...args) => request('executeActions', ...args),
    undo: () => request('undo'),
    redo: () => request('redo'),
    seek: (time) => request('seek', time),
    togglePlayback: () => request('togglePlayback'),
    setPresentation: (...args) => notify('setPresentation', ...args),
    setActive: (value) => notify('setActive', value),
    export: (settings) => request('export', settings),
    cancelExport: () => notify('cancelExport'),
    async dispose() {
      if (closed) return;
      unbind();
      unsubscribe?.();
      try {
        if (catalog && frame.isConnected)
          await Promise.race([request('dispose'), new Promise((resolve) => setTimeout(resolve, 2000))]);
      } finally {
        closed = true;
        observer.disconnect();
        for (const job of pending.values()) job.reject(new Error('Editor session closed'));
        pending.clear();
        port1.close();
        sdk.port1.close();
        sdk.port2.close();
        unregisterFrame?.();
        frame.remove();
      }
    },
  };
}
