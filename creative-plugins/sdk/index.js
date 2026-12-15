export function registerTools(tools) {
  window.addEventListener('message', async event => {
    if (event.source !== window.parent || event.data?.type !== 'creative:invoke') return;
    if (event.origin !== 'shotloom://app' && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(event.origin)) return;
    const port = event.ports[0];
    if (!port) return;
    const { method, args } = event.data;
    try {
      if (!Object.hasOwn(tools, method) || !Array.isArray(args)) throw new Error('Unknown operation');
      const state = await tools[method](...args);
      port.postMessage({ ok: true, result: { state } });
    } catch (error) { port.postMessage({ ok: false, error: String(error) }); }
    finally { port.close(); }
  });
}

export function connect() {
  return new Promise(resolve => {
    function receive(event) {
      if (event.source !== window.parent || event.data?.type !== 'shotloom:connect' || event.data.api !== 1) return;
      if (event.origin !== 'shotloom://app' && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(event.origin)) return;
      const port = event.ports[0];
      if (!port) return;
      window.removeEventListener('message', receive);
      const pending = new Map();
      const changes = new Set();
      port.onmessage = ({ data }) => {
        if (data.event === 'inputs') return changes.forEach(listener => listener());
        const request = pending.get(data.id);
        if (!request) return;
        pending.delete(data.id);
        if (data.error) request.reject(new Error(data.error));
        else request.resolve(data.result);
      };
      function call(method, payload = {}) {
        return new Promise((accept, reject) => {
          const id = crypto.randomUUID();
          port.postMessage({ id, method, payload });
          pending.set(id, { resolve: accept, reject });
        });
      }
      resolve({
        ui: { theme: event.data.theme ?? {}, close: () => port.postMessage({ method: 'ui.close' }) },
        project: {
          load: () => call('project.load'),
          save: (state, revision) => call('project.save', { state, revision }),
        },
        assets: {
          inputs: () => call('assets.inputs'),
          publish: image => call('assets.publish', { image }),
          onChange(listener) { changes.add(listener); return () => changes.delete(listener); },
        },
      });
    }
    window.addEventListener('message', receive);
  });
}
