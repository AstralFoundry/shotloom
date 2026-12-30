import { createRuntime } from './embedded-runtime.js';
import { connect as connectSdk } from './sdk.js';

let runtime = null;
let runtimeReady = Promise.resolve();
let hostSequence = 0;

function allowedOrigin(origin) {
  return origin === 'shotloom://app' || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
}

async function loadAgentCatalog() {
  try {
    const response = await fetch(new URL('./agent-tools.json', import.meta.url));
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

// Agent tools run in this same live workspace frame so they share the user's
// document, undo stack and export session. Each invocation has its own port.
window.addEventListener('message', (event) => {
  if (event.source !== parent || event.data?.type !== 'creative:invoke' || !event.ports[0]) return;
  if (!allowedOrigin(event.origin)) return;
  const port = event.ports[0];
  const { method, args } = event.data;
  const pending = new Map();
  const callHost = (name, payload) =>
    new Promise((resolve, reject) => {
      const id = ++hostSequence;
      pending.set(id, { resolve, reject });
      port.postMessage({ type: 'host-call', id, method: name, args: payload });
    });
  port.onmessage = ({ data }) => {
    if (data?.type !== 'host-result') return;
    const request = pending.get(data.id);
    pending.delete(data.id);
    if (data.ok) request?.resolve(data.result);
    else request?.reject(new Error(String(data.error || 'Host capability failed')));
  };
  Promise.resolve()
    .then(async () => {
      await runtimeReady;
      if (!runtime || typeof runtime.invokeAgentTool !== 'function') throw new Error('Editor runtime is not ready');
      return runtime.invokeAgentTool(method, Array.isArray(args) ? args : [], { callHost });
    })
    .then(
      (result) => port.postMessage({ ok: true, result }),
      (error) => port.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) }),
    )
    .finally(() => port.close());
});

function connect(event) {
  if (event.source !== parent || event.data?.type !== 'shotloom:editor' || !event.ports[0]) return;
  if (!allowedOrigin(event.origin)) return;
  window.removeEventListener('message', connect);
  let settleReady;
  runtimeReady = new Promise((resolve) => {
    settleReady = resolve;
  });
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
  const group = (prefix, methods) =>
    Object.fromEntries(methods.map((name) => [name, (...args) => call(`${prefix}.${name}`, ...args)]));
  const shadowRoot = document.querySelector('#editor').attachShadow({ mode: 'open' });
  const root = document.createElement('div');
  root.className = 'clip-studio-root';
  shadowRoot.append(root);
  const app = {
    ...options.app,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const project = {
    changed: () => call('project.changed'),
    bindFlush(flush) {
      flushers.add(flush);
      return () => flushers.delete(flush);
    },
  };
  const base = {
    ready: Promise.resolve(),
    persistenceKey: options.persistenceKey,
    app,
    project,
    ui: group('ui', options.ui),
  };
  // Pointer events in the plugin frame don't bubble to the host dropdown.
  if (base.ui.dismissExportMenu) {
    window.addEventListener('pointerdown', () => void base.ui.dismissExportMenu().catch(() => {}), true);
  }
  const events = group('events', ['onState', 'onError', 'onStatus', 'onExportProgress']);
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
      if (method === 'theme') listeners.forEach((listener) => listener(args[0]));
      else if (method === 'flush') {
        for (const flush of flushers) await flush();
      } else value = await runtime[method](...args);
      port.postMessage({ id, result: value });
    } catch (cause) {
      port.postMessage({ id, error: String(cause) });
    }
  };
  // Hosts before the generic SDK capability channel exposed storage and media on the legacy port.
  function legacyHost() {
    return {
      ...base,
      storage: group('storage', ['get', 'set', 'delete']),
      media: group('media', ['fetchAgentMedia', 'listIncoming', 'read', 'removeOwned']),
      nativeExport: options.nativeExport ? group('nativeExport', ['start', 'write', 'finish', 'cancel']) : undefined,
    };
  }
  function sdkHost(sdk) {
    return {
      ...base,
      storage: sdk.storage,
      media: {
        fetchAgentMedia: sdk.media.fetch,
        listIncoming: sdk.media.listIncoming,
        read: sdk.media.read,
        removeOwned: sdk.media.removeOwned,
      },
      nativeExport: options.nativeExport ? sdk.nativeExport : undefined,
    };
  }
  Promise.resolve()
    .then(async () => {
      const [host, agentTools] = await Promise.all([
        Promise.race([
          connectSdk().then(sdkHost),
          new Promise((resolve) => setTimeout(() => resolve(legacyHost()), 500)),
        ]),
        loadAgentCatalog(),
      ]);
      runtime = createRuntime({ ...options, host, root, shadowRoot, events, agentTools });
      await runtime.ready;
      settleReady();
      port.postMessage({ id: 0, result: runtime.getActionCatalog() });
    })
    .catch((error) => {
      runtime = null;
      settleReady();
      port.postMessage({ id: 0, error: String(error) });
    });
}
window.addEventListener('message', connect);
