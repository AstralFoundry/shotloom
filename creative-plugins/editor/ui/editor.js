import { createRuntime } from './embedded-runtime.js';

function connect(event) {
  if (event.source !== parent || event.data?.type !== 'shotloom:editor' || !event.ports[0]) return;
  if (event.origin !== 'shotloom://app' && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(event.origin)) return;
  window.removeEventListener('message', connect);
  const port = event.ports[0];
  const { options } = event.data;
  const listeners = new Set();
  const flushers = new Set();
  const pending = new Map();
  let sequence = 0;
  function call(method, ...args) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      port.postMessage({ method, args, id });
      pending.set(id, { resolve, reject });
    });
  }
  const group = (prefix, methods) => Object.fromEntries(methods.map(name => [
    name, (...args) => call(`${prefix}.${name}`, ...args),
  ]));
  const shadowRoot = document.querySelector('#editor').attachShadow({ mode: 'open' });
  const root = document.createElement('div');
  root.className = 'clip-studio-root';
  shadowRoot.append(root);
  const host = {
    ready: Promise.resolve(),
    persistenceKey: options.persistenceKey,
    app: { ...options.app, onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); } },
    project: {
      changed: () => call('project.changed'),
      bindFlush(flush) { flushers.add(flush); return () => flushers.delete(flush); },
    },
    storage: group('storage', ['get', 'set', 'delete']),
    media: group('media', ['fetchAgentMedia', 'listIncoming', 'read', 'removeOwned']),
    ui: group('ui', options.ui),
    nativeExport: options.nativeExport ? group('nativeExport', ['start', 'write', 'finish', 'cancel']) : undefined,
  };
  const events = group('events', ['onState', 'onError', 'onStatus', 'onExportProgress']);
  let runtime;
  port.onmessage = async ({ data }) => {
    const { id, method, args, error, result } = data;
    if (!method) {
      const request = pending.get(id);
      pending.delete(id);
      if (error) request?.reject(new Error(error));
      else request?.resolve(result);
      return;
    }
    try {
      let value;
      if (method === 'theme') listeners.forEach(listener => listener(args[0]));
      else if (method === 'flush') {
        for (const flush of flushers) await flush();
      } else value = await runtime[method](...args);
      port.postMessage({ id, result: value });
    } catch (cause) { port.postMessage({ id, error: String(cause) }); }
  };
  Promise.resolve().then(async () => {
    runtime = createRuntime({ ...options, host, root, shadowRoot, events });
    await runtime.ready;
    port.postMessage({ id: 0, result: runtime.getActionCatalog() });
  }).catch(error => port.postMessage({ id: 0, error: String(error) }));
}
window.addEventListener('message', connect);
