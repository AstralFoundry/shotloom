export function registerTools(tools) {
  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent || event.data?.type !== 'creative:invoke') return;
    if (event.origin !== 'shotloom://app' && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(event.origin)) return;
    const port = event.ports[0];
    if (!port) return;
    const { method, args } = event.data;
    try {
      if (!Object.hasOwn(tools, method) || !Array.isArray(args)) throw new Error('Unknown operation');
      const state = await tools[method](...args);
      port.postMessage({ ok: true, result: { state } });
    } catch (error) {
      port.postMessage({ ok: false, error: String(error) });
    } finally {
      port.close();
    }
  });
}

async function mediaUrl(media) {
  if (typeof media === 'string') return media;
  if (!(media instanceof Blob)) throw new Error('Expected Blob or data URL');
  const mime = media.type.split(';')[0];
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(media.slice(0, media.size, mime));
  });
}

function modelsApi(call) {
  return {
    list: () => call('models.list'),
    text: (input) => call('models.text', input),
    image: (input) => call('models.image', input),
    layerDecompose: (input) => call('models.layerDecompose', input),
    cancel: (requestId) => call('models.cancel', { requestId }),
  };
}

async function layerMedia(layer) {
  if (!layer || typeof layer !== 'object') throw new Error('Invalid layer media');
  const value = layer.dataUrl ?? layer.data;
  return {
    dataUrl: await mediaUrl(value),
    name: layer.name ?? '',
    description: layer.description ?? '',
    zIndex: Number.isFinite(Number(layer.zIndex)) ? Number(layer.zIndex) : 0,
    ...(layer.metadata && typeof layer.metadata === 'object' ? { metadata: layer.metadata } : {}),
  };
}

export function renderForm(root, fields, change = () => {}) {
  const controls = new Map();
  const read = () =>
    Object.fromEntries(
      [...controls].map(([name, input]) => [
        name,
        input.type === 'checkbox'
          ? input.checked
          : ['range', 'number'].includes(input.type)
            ? input.valueAsNumber
            : input.value,
      ]),
    );
  const rows = fields.map((field) => {
    if (
      !field.name ||
      controls.has(field.name) ||
      !['text', 'number', 'range', 'checkbox', 'select'].includes(field.type)
    )
      throw new Error('Invalid form field');
    const label = document.createElement('label');
    label.textContent = field.label ?? field.name;
    const input = document.createElement(field.type === 'select' ? 'select' : 'input');
    if (field.type === 'select') {
      for (const option of field.options) input.add(new Option(option.label, option.value));
    } else input.type = field.type;
    for (const key of ['min', 'max', 'step', 'placeholder']) if (field[key] != null) input[key] = field[key];
    if (field.type === 'checkbox') input.defaultChecked = !!field.value;
    else if (field.type === 'select') {
      for (const option of input.options) option.defaultSelected = option.value === String(field.value);
    } else input.defaultValue = field.value ?? '';
    input.name = field.name;
    controls.set(field.name, input);
    label.append(input);
    const output = document.createElement('output');
    if (field.type === 'range') label.append(output);
    const refresh = () => {
      output.textContent = input.value + (field.unit ?? '');
    };
    input.oninput = () => {
      refresh();
      change(read());
    };
    refresh();
    return label;
  });
  root.replaceChildren(...rows);
  return { read };
}

export function connect() {
  return new Promise((resolve, reject) => {
    const connectTimeout = setTimeout(() => {
      window.removeEventListener('message', receive);
      reject(
        Object.assign(new Error('Open this page inside a compatible Shotloom App'), { code: 'SESSION_UNAVAILABLE' }),
      );
    }, 10000);
    function receive(event) {
      if (event.source !== window.parent || event.data?.type !== 'shotloom:connect' || ![1, 2].includes(event.data.api))
        return;
      if (event.origin !== 'shotloom://app' && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(event.origin)) return;
      const port = event.ports[0];
      if (!port) return;
      clearTimeout(connectTimeout);
      window.removeEventListener('message', receive);
      const offered = new Set(event.data.capabilities ?? []);
      const capabilities = { has: (name) => offered.has(name), list: () => [...offered] };
      const pending = new Map();
      const changes = new Set();
      port.onmessage = ({ data }) => {
        if (data.event === 'inputs') return changes.forEach((listener) => listener());
        const request = pending.get(data.id);
        if (!request) return;
        pending.delete(data.id);
        clearTimeout(request.timeout);
        if (request.receipt) port.postMessage({ method: 'task.receiptAck', receiptId: data.id });
        if (data.error) request.reject(Object.assign(new Error(data.error), { code: data.code ?? 'OPERATION_FAILED' }));
        else request.resolve(data.result);
      };
      function call(method, payload = {}, receipt = false) {
        return new Promise((accept, reject) => {
          const id = crypto.randomUUID();
          port.postMessage({ id, method, payload });
          const timeout = setTimeout(() => {
            pending.delete(id);
            reject(Object.assign(new Error(`No reply from Shotloom: ${method}`), { code: 'REQUEST_TIMEOUT' }));
          }, 30 * 60_000);
          pending.set(id, { resolve: accept, reject, timeout, receipt });
        });
      }
      if (event.data.task) {
        const complete = (method, payload) =>
          capabilities.has('tasks.receipt') ? call(method, payload, true) : port.postMessage({ method, ...payload });
        return resolve({
          capabilities,
          task: {
            ...event.data.task,
            progress: (value) => port.postMessage({ method: 'progress', value }),
            report: (message) => port.postMessage({ method: 'report', message: String(message || '').slice(0, 120) }),
            reserveImageOutputs: (titles, prompts) =>
              call('task.reserveImageOutputs', {
                titles,
                ...(Array.isArray(prompts) ? { prompts } : {}),
              }),
            writeLayer: async (index, layer) => call('task.writeLayer', { index, layer: await layerMedia(layer) }),
            failImageOutput: (index, error) => call('task.failImageOutput', { index, error: String(error) }),
            finishImageOutputs: () => call('task.finishImageOutputs', {}, true),
            complete: async (media) => complete('complete', { dataUrl: await mediaUrl(media) }),
            completeGroup: async (title, media) =>
              complete('completeGroup', {
                title,
                items: await Promise.all(media.map(mediaUrl)),
              }),
            completeLayers: async (title, layers) =>
              complete('completeLayers', {
                title,
                layers: await Promise.all(layers.map(layerMedia)),
              }),
            fail: (error) => port.postMessage({ method: 'fail', error: String(error) }),
          },
          models: modelsApi(call),
          storage: {
            get: (key) => call('storage.get', { key }),
            set: (key, value) => call('storage.set', { key, value }),
            delete: (key) => call('storage.delete', { key }),
          },
          assets: {
            inputs: () => call('assets.inputs'),
            selection: () => call('assets.selection'),
            publishLayers: async (title, layers) =>
              call('assets.publishLayers', {
                title,
                layers: await Promise.all(layers.map(layerMedia)),
              }),
          },
        });
      }
      resolve({
        capabilities,
        ui: {
          theme: event.data.theme ?? {},
          form: renderForm,
          surface: event.data.surface ?? 'panel',
          nodeType: event.data.nodeType,
          canExpand: event.data.canExpand === true,
          expand: () => call('ui.expand'),
          close: () => port.postMessage({ method: 'ui.close' }),
        },
        tasks: {
          start: (input) => call('tasks.start', { input }),
          list: () => call('tasks.list'),
          cancel: (id) => call('tasks.cancel', { id }),
        },
        project: {
          load: () => call('project.load'),
          save: (state, revision) => call('project.save', { state, revision }),
        },
        storage: {
          get: (key) => call('storage.get', { key }),
          set: (key, value) => call('storage.set', { key, value }),
          delete: (key) => call('storage.delete', { key }),
        },
        media: {
          listIncoming: () => call('media.listIncoming', {}),
          read: (candidate) => call('media.read', { candidate }),
          fetch: (url) => call('media.fetch', { url }),
          saveFile: (filename, bytes) => call('media.saveFile', { filename, bytes }),
          removeOwned: (key) => call('media.removeOwned', { key }),
        },
        nativeExport: {
          start: (settings) => call('nativeExport.start', { settings }),
          write: (jobId, kind, bytes, position) => call('nativeExport.write', { jobId, kind, bytes, position }),
          finish: (jobId) => call('nativeExport.finish', { jobId }),
          cancel: (jobId) => call('nativeExport.cancel', { jobId }),
        },
        assets: {
          inputs: () => call('assets.inputs'),
          selection: () => call('assets.selection'),
          publish: async (media) => call('assets.publish', { image: await mediaUrl(media) }),
          publishGroup: async (title, media) =>
            call('assets.publishGroup', {
              title,
              items: await Promise.all(media.map(mediaUrl)),
            }),
          publishLayers: async (title, layers) =>
            call('assets.publishLayers', {
              title,
              layers: await Promise.all(layers.map(layerMedia)),
            }),
          onChange(listener) {
            changes.add(listener);
            return () => changes.delete(listener);
          },
        },
        models: modelsApi(call),
      });
    }
    window.addEventListener('message', receive);
  });
}
