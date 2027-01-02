import { app, BrowserWindow, protocol } from 'electron';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { packCreative, inspectCreative } from '../electron/core/creativeArchive';
import { CreativeRegistry } from '../electron/core/creativeRegistry';
import { registerCreativePlugins } from '../electron/ipc/commands/creative';
import { registerCommandChannel } from '../electron/ipc/registry';
import { stageCreativeAssets, stageSdkPlugin } from './prepare-creative-assets.mjs';

const editorOnly = process.argv.includes('--editor-only');

app.setPath('userData', __dirname);
protocol.registerSchemesAsPrivileged(
  ['shotloom', 'shotloom-plugin'].map((scheme) => ({
    scheme,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  })),
);

async function run() {
  const registry = new CreativeRegistry(join(__dirname, 'creative-plugins'));
  await registry.restore();
  const manifest = JSON.parse(await readFile('creative-plugins/director/manifest.json', 'utf8'));
  const archive = join(__dirname, 'director.slc');
  await packCreative(
    await stageCreativeAssets(
      __dirname,
      join('creative-plugins/director/build', manifest.buildAssets),
      'creative-plugins/director/ui',
      manifest.sdk === 1,
    ),
    manifest,
    archive,
  );
  const { digest } = await inspectCreative(archive);
  await registry.install(archive, digest);
  const editor = JSON.parse(await readFile('creative-plugins/editor/manifest.json', 'utf8'));
  const editorArchive = join(__dirname, 'editor.slc');
  await packCreative(
    await stageCreativeAssets(
      __dirname,
      join('creative-plugins/editor/build', editor.buildAssets),
      'creative-plugins/editor/ui',
      editor.sdk === 1,
    ),
    editor,
    editorArchive,
  );
  const editorIndex = await inspectCreative(editorArchive);
  await registry.install(editorArchive, editorIndex.digest);
  const layers = JSON.parse(await readFile('creative-plugins/layers/manifest.json', 'utf8'));
  const layersArchive = join(__dirname, 'layers.slc');
  await packCreative(await stageSdkPlugin(__dirname, 'creative-plugins/layers/ui'), layers, layersArchive);
  const layersIndex = await inspectCreative(layersArchive);
  await registry.install(layersArchive, layersIndex.digest);
  const color = JSON.parse(await readFile('creative-plugins/color/manifest.json', 'utf8'));
  const colorArchive = join(__dirname, 'color.slc');
  await packCreative(await stageSdkPlugin(__dirname, 'creative-plugins/color/ui'), color, colorArchive);
  const colorIndex = await inspectCreative(colorArchive);
  await registry.install(colorArchive, colorIndex.digest);
  const previewSource = join(__dirname, 'preview-source');
  await mkdir(previewSource);
  const previewPath = join(__dirname, 'preview.slc');
  const buildPreview = async (label: string) => {
    const next = join(__dirname, 'next.slc');
    await writeFile(join(previewSource, 'view.html'), `<body>${label}</body>`);
    await packCreative(
      previewSource,
      {
        id: 'studio.preview',
        version: '1.0.0',
        name: 'Preview',
        api: 1,
        schema: 1,
        permissions: [],
        entries: {},
        contributes: { nodes: [{ id: 'view', entry: 'view.html', title: 'View' }] },
      },
      next,
    );
    const { digest } = await inspectCreative(next);
    await rename(next, previewPath);
    return digest;
  };
  const firstPreview = await buildPreview('before');
  process.env.SHOTLOOM_USER_DATA = __dirname;
  process.env.SHOTLOOM_APPDATA_DIR = __dirname;
  process.env.SHOTLOOM_CREATIVE_PREVIEW = previewPath;
  const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
  await registerCreativePlugins((path) => types[extname(path)] ?? 'application/octet-stream');
  const html = await readFile('renderer/index.html', 'utf8');
  protocol.handle(
    'shotloom',
    () =>
      new Response(`${html.split('</head>')[0]}</head><body></body>`, {
        headers: { 'Content-Type': 'text/html' },
      }),
  );
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: { backgroundThrottling: false },
  });
  const contents = window.webContents;
  contents.on('console-message', (_event, _level, message) => console.log(message.slice(0, 300)));
  await window.loadURL('shotloom://app/index.html');
  registerCommandChannel();
  const preload = join(__dirname, 'lease-preload.cjs');
  await writeFile(
    preload,
    `
    const { contextBridge, ipcRenderer } = require('electron');
    contextBridge.exposeInMainWorld('pluginCommand', (operation, id) =>
      ipcRenderer.invoke('shotloom:command', 'creative_plugins', { operation, id }));
  `,
  );
  const openClient = async () => {
    const client = new BrowserWindow({
      show: false,
      webPreferences: { preload, sandbox: true, contextIsolation: true },
    });
    await client.loadURL('shotloom://app/index.html');
    return client;
  };
  const editorClient = await openClient();
  const tools = await editorClient.webContents.executeJavaScript(
    `window.pluginCommand('agentTools', ${JSON.stringify(editorIndex.digest)})`,
  );
  editorClient.destroy();
  for (const id of ['video_project_import_media', 'video_project_actions', 'video_project_export']) {
    if (!tools.ok || !tools.value?.tools?.some((tool: { id: string }) => tool.id === id))
      throw new Error(`Installed editor catalog did not expose ${id}: ${tools.error || ''}`);
  }
  console.log('Editor: trusted IPC returned the installed write and export catalog');
  if (!editorOnly) {
    const owner = await openClient();
    const peer = await openClient();
    const lease = `${colorIndex.digest}:smoke`;
    const command = async (client: BrowserWindow, operation: string, id: string, blocked = false) => {
      const result = await client.webContents.executeJavaScript(
        `window.pluginCommand(${JSON.stringify(operation)}, ${JSON.stringify(id)})`,
      );
      if (blocked ? result.ok || !String(result.error).includes('in use') : !result.ok)
        throw new Error(`Unexpected lease result: ${operation}: ${result.error}`);
    };
    await command(owner, 'taskAcquire', lease);
    await command(peer, 'taskRelease', lease);
    await command(peer, 'disable', color.id, true);
    await command(owner, 'taskRelease', lease);
    await command(peer, 'disable', color.id);
    await command(peer, 'enable', color.id);
    await command(owner, 'taskAcquire', lease);
    owner.destroy();
    await command(peer, 'disable', color.id);
    await command(peer, 'enable', color.id);
    peer.destroy();
    console.log('Task leases: window isolation, release and owner exit passed');
    const readPreview = (digest: string) =>
      contents
        .executeJavaScript(
          `new Promise(resolve => {
    const frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts', 'allow-same-origin');
    frame.onload = () => resolve(true);
    frame.src = 'shotloom-plugin://${digest}/view.html';
    document.body.append(frame);
  })`,
        )
        .then(async () => {
          const child = contents.mainFrame.frames.find((item) => item.url.includes(digest));
          const label = await child?.executeJavaScript('document.body.textContent');
          await contents.executeJavaScript("document.querySelector('iframe').remove()");
          return label;
        });
    if ((await readPreview(firstPreview)) !== 'before') throw new Error('Preview startup failed');
    const nextPreview = await buildPreview('after');
    for (let attempt = 0; attempt < 50; attempt++) {
      await delay(100);
      const restored = new CreativeRegistry(join(__dirname, 'creative-plugins'));
      await restored.restore();
      if (restored.list().some((item) => item.digest === nextPreview)) break;
    }
    if ((await readPreview(nextPreview)) !== 'after') throw new Error('Preview reload failed');
    console.log('Preview: third-party node hot reload passed');
    const layerOrigin = `shotloom-plugin://${layersIndex.digest}`;
    await contents.executeJavaScript(`new Promise((resolve,reject) => {
    const frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts','allow-same-origin');
    frame.width = '640'; frame.height = '420';
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(new Error('Layer startup timeout')), 8000);
    const assets = ['red','blue'].map(name => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 8;
      const brush = canvas.getContext('2d');
      brush.fillStyle = name;
      brush.fillRect(0,0,8,8);
      return { id:name,name,dataUrl:canvas.toDataURL() };
    });
    channel.port1.onmessage = ({data}) => {
      const {id,method,payload} = data;
      if (method === 'project.load') channel.port1.postMessage({id,result:{revision:0,state:null}});
      if (method === 'assets.inputs') {
        channel.port1.postMessage({id,result:assets});
        clearTimeout(timer);
        resolve(true);
      }
      if (method === 'project.save') {
        window.saved = payload;
        channel.port1.postMessage({id,result:1});
      }
      if (method === 'assets.publish') {
        window.output = payload.image;
        channel.port1.postMessage({id,result:{nodeId:'result'}});
      }
    };
    frame.onload = () => frame.contentWindow.postMessage({type:'shotloom:connect',api:1},'${layerOrigin}',[channel.port2]);
    frame.src = '${layerOrigin}/index.html';
    document.body.append(frame);
  })`);
    const layerFrame = contents.mainFrame.frames.find((child) => child.url.startsWith(layerOrigin));
    if (!layerFrame) throw new Error('Missing layer frame');
    await layerFrame.executeJavaScript(`(async () => {
    for (let attempt=0;attempt<100 && document.querySelector('#publish').disabled;attempt++)
      await new Promise(resolve => setTimeout(resolve,20));
    document.querySelector('#down').click();
    await document.querySelector('#publish').onclick();
  })()`);
    const composed = await contents.executeJavaScript(`(async () => {
    const image = new Image();
    image.src = window.output;
    await image.decode();
    const brush = document.createElement('canvas').getContext('2d');
    brush.drawImage(image,0,0);
    document.querySelector('iframe').remove();
    return window.saved.state.layers[0].id === 'blue' && brush.getImageData(0,0,1,1).data[0] === 255;
  })()`);
    if (!composed) throw new Error('Layer ordering or composition failed');
    console.log('Layers: SDK connection, save and PNG compositing passed');
    await contents.executeJavaScript(`
    window.fixturePlugins = {records:[{
      manifest:${JSON.stringify(layers)}, digest:'${layersIndex.digest}', enabled:true,
      node:{id:''}, url:'${layerOrigin}/index.html'
    }]};
    window.fixtureStore = {project:{nodes:[{id:'test',creative:{
      id:'shotloom.layers',schema:1,revision:0,state:null
    }}]}};
    ${await readFile(join(__dirname, 'workspace.js'), 'utf8')}
    void 0;
  `);
    const layerFrames = () => contents.mainFrame.frames.filter((child) => child.url.startsWith(layerOrigin));
    async function waitForLayer(index: number, opacity: number) {
      for (let attempt = 0; attempt < 150; attempt++) {
        const child = layerFrames()[index];
        if (
          child &&
          (await child.executeJavaScript(`Boolean(document.querySelector('#expand:not([hidden])') &&
        document.querySelector('aside button') && Number(document.querySelector('input').value) === ${opacity})`))
        )
          return child;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      throw new Error(`Layer frame ${index} did not sync opacity ${opacity}`);
    }
    const editAndToggle = (opacity: number) => `{
    const input = document.querySelector('input');
    input.value = ${opacity};
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('change'));
    document.querySelector('#expand').click();
  }`;
    const embedded = await waitForLayer(0, 100);
    await embedded.executeJavaScript(editAndToggle(70));
    const expanded = await waitForLayer(1, 70);
    await expanded.executeJavaScript(editAndToggle(35));
    await waitForLayer(0, 35);
    if (layerFrames().length !== 1) throw new Error('Workspace did not close');
    await embedded.executeJavaScript(`document.querySelector('#expand').click()`);
    await waitForLayer(1, 35);
    await contents.executeJavaScript('workspaceTest.dispose()');
    console.log('Layers: workspace expand, return and reopen passed');
    const colorOrigin = `shotloom-plugin://${colorIndex.digest}`;
    await contents.executeJavaScript(`new Promise((resolve, reject) => {
    const panel = document.createElement('iframe');
    panel.sandbox.add('allow-scripts','allow-same-origin');
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(Error('Color startup timeout')), 8000);
    channel.port1.onmessage = ({data}) => {
      if (data.method === 'assets.inputs') {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const brush = canvas.getContext('2d');
        brush.fillStyle = 'red';
        brush.fillRect(0,0,8,8);
        canvas.toBlob(async blob => {
          channel.port1.postMessage({id:data.id,result:[{mime:blob.type,bytes:await blob.arrayBuffer()}]});
          clearTimeout(timer);
          resolve(true);
        });
      } else if (data.method === 'tasks.start') {
        window.colorInput = data.payload.input;
        channel.port1.postMessage({id:data.id,result:'smoke'});
      }
    };
    panel.onload = () => panel.contentWindow.postMessage({type:'shotloom:connect',api:1},'${colorOrigin}',[channel.port2]);
    panel.src = '${colorOrigin}/panel.html';
    document.body.append(panel);
  })`);
    const colorFrame = contents.mainFrame.frames.find((child) => child.url.startsWith(colorOrigin));
    if (!colorFrame) throw new Error('Missing color panel');
    await colorFrame.executeJavaScript(`(async () => {
    for (let attempt=0;attempt<100 && document.querySelector('#apply').disabled;attempt++)
      await new Promise(resolve => setTimeout(resolve,20));
    const brightness = document.querySelector('input[name=brightness]');
    brightness.value = '50';
    brightness.dispatchEvent(new Event('input'));
    await document.querySelector('#apply').onclick();
  })()`);
    await contents.executeJavaScript(`new Promise((resolve,reject) => {
    document.querySelector('iframe').remove();
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.sandbox.add('allow-scripts','allow-same-origin');
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(Error('Color task timeout')), 8000);
    channel.port1.onmessage = async ({data}) => {
      if (data.method === 'progress') return;
      if (data.method !== 'complete') return reject(Error(data.error));
      const image = new Image();
      image.src = data.dataUrl;
      await image.decode();
      const brush = document.createElement('canvas').getContext('2d');
      brush.drawImage(image,0,0);
      frame.remove();
      clearTimeout(timer);
      if (Math.abs(brush.getImageData(0,0,1,1).data[0]-128)>1) reject(Error('Wrong brightness'));
      else resolve(true);
    };
    frame.onload = () => frame.contentWindow.postMessage({type:'shotloom:connect',api:1,
      task:{id:'smoke',input:window.colorInput}},'${colorOrigin}',[channel.port2]);
    frame.src = '${colorOrigin}/task.html';
    document.body.append(frame);
  })`);
    console.log('Color: declarative controls and detached task output passed');
    await contents.executeJavaScript(`new Promise((resolve, reject) => {
    const panel = document.createElement('iframe');
    panel.id = 'layers-ai-panel';
    panel.sandbox.add('allow-scripts','allow-same-origin');
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(new Error('Layers AI panel timeout')), 8000);
    channel.port1.onmessage = async ({ data }) => {
      const { id, method, payload } = data;
      if (method === 'assets.inputs') {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const brush = canvas.getContext('2d');
        brush.fillStyle = '#58a6ff';
        brush.fillRect(0, 0, 32, 32);
        const blob = await new Promise(accept => canvas.toBlob(accept, 'image/png'));
        const source = { id: 'layers-smoke', name: 'smoke.png', mime: blob.type, bytes: await blob.arrayBuffer() };
        window.layersSmokeSource = source;
        channel.port1.postMessage({ id, result: [source] });
      } else if (method === 'models.list') {
        channel.port1.postMessage({ id, result: {
          planners: [{ id: 'planner-smoke', name: 'Planner Smoke' }],
          images: [{ id: 'image-smoke', name: 'Image Smoke' }],
          layers: [{ key: 'plugin:smoke:layers', connectionId: 'conn-smoke', modelId: 'model-smoke',
            modelName: 'Native Smoke', pluginName: 'Smoke', title: 'AI 拆图层' }],
        } });
        clearTimeout(timer);
        resolve(true);
      } else if (method === 'tasks.start') {
        window.layersSmokeInput = payload.input;
        channel.port1.postMessage({ id, result: 'layers-task-smoke' });
      }
    };
    panel.onload = () => panel.contentWindow.postMessage({ type: 'shotloom:connect', api: 2,
      capabilities: ['assets.inputs', 'models.read', 'tasks.start', 'tasks.section'] },
      '${layerOrigin}', [channel.port2]);
    panel.src = '${layerOrigin}/panel.html';
    document.body.append(panel);
  })`);
    const layersPanel = contents.mainFrame.frames.find(
      (child) => child.url.startsWith(layerOrigin) && child.url.endsWith('/panel.html'),
    );
    if (!layersPanel) throw new Error('Missing Layers AI panel');
    await layersPanel.executeJavaScript(`(async () => {
    for (let attempt = 0; attempt < 150 && document.querySelector('#start').disabled; attempt++)
      await new Promise(resolve => setTimeout(resolve, 20));
    if (document.querySelector('#start').disabled) throw new Error('Layers AI panel did not become ready');
    await document.querySelector('#start').onclick();
  })()`);
    await contents.executeJavaScript(`(async () => {
    for (let attempt = 0; attempt < 100 && !window.layersSmokeInput; attempt++) await new Promise(r => setTimeout(r, 20));
    const input = window.layersSmokeInput;
    if (!input) throw new Error('Layers AI panel did not start a task');
    if (input.layer?.key !== 'plugin:smoke:layers' || input.layer?.connectionId !== 'conn-smoke' ||
        input.sourceId !== 'layers-smoke' || input.source !== undefined || input.plannerModel !== 'planner-smoke' ||
        input.section?.title !== 'AI 拆图层 · smoke.png' || input.section?.label !== 'AI 正在拆分' ||
        input.section?.failureLabel !== 'AI 拆分失败')
      throw new Error('Layers AI panel sent unexpected input');
    document.querySelector('#layers-ai-panel')?.remove();
  })()`);
    await contents.executeJavaScript(`new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.id = 'layers-ai-task';
    frame.hidden = true;
    frame.sandbox.add('allow-scripts','allow-same-origin');
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(new Error('Layers AI task timeout')), 12000);
    channel.port1.onmessage = ({ data }) => {
      const { id, method } = data;
      if (method === 'assets.inputs') {
        channel.port1.postMessage({ id, result: [window.layersSmokeSource] });
      } else if (method === 'storage.get') {
        channel.port1.postMessage({ id, result: window.layersSmokePlan || null });
      } else if (method === 'storage.set') {
        if (data.payload?.key === 'layer-plan') window.layersSmokePlan = data.payload.value;
        channel.port1.postMessage({ id, result: null });
      } else if (method === 'models.text') {
        window.layersSmokeTextCalls = (window.layersSmokeTextCalls || 0) + 1;
        channel.port1.postMessage({ id, result: { text: JSON.stringify({ layout: 'continuous', layers: [
          { name: '背景', description: '原图背景', kind: 'background', extraction: { method: 'source' }, generation: { prompt: '完整背景' } },
          { name: '前景', description: '红色方块', kind: 'object',
            extraction: { method: 'generate', region: { bbox: [200, 200, 800, 800], shape: 'rect' } },
            generation: { prompt: '红色方块' } },
        ] }) } });
      } else if (method === 'models.image') {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const brush = canvas.getContext('2d');
        brush.clearRect(0, 0, 32, 32);
        const backgroundLayer = String(data.payload?.prompt || '').includes('背景层');
        brush.fillStyle = backgroundLayer ? '#00f' : '#f00';
        if (backgroundLayer) brush.fillRect(0, 0, 32, 32);
        else brush.fillRect(8, 8, 16, 16);
        channel.port1.postMessage({ id, result: { files: [{ dataUrl: canvas.toDataURL('image/png'), mime: 'image/png', name: backgroundLayer ? 'background.png' : 'foreground.png' }] } });
      } else if (method === 'completeLayers') {
        window.layersSmokeOutput = data.payload;
        window.layersSmokeReceipt = id;
        channel.port1.postMessage({ id, result: { taskId: 'layers-task-smoke',
          group: { sectionId: 'original-section', nodeIds: ['background', 'foreground'] } } });
      } else if (method === 'task.receiptAck' && data.receiptId === window.layersSmokeReceipt) {
        frame.remove();
        clearTimeout(timer);
        resolve(true);
      } else if (method === 'fail') {
        clearTimeout(timer);
        reject(new Error(data.error));
      }
    };
    frame.onload = () => frame.contentWindow.postMessage({ type: 'shotloom:connect', api: 2,
      capabilities: ['assets.inputs', 'models.invoke', 'project.storage', 'tasks.receipt'],
      task: { id: 'layers-task-smoke', input: { ...window.layersSmokeInput, layer: undefined,
        plannerModel: 'planner-smoke', imageModel: 'image-smoke', prompt: '拆出前景' } } }, '${layerOrigin}', [channel.port2]);
    frame.src = '${layerOrigin}/task.html';
    document.body.append(frame);
  })`);
    const aiLayers = await contents.executeJavaScript(`(() => {
    const output = window.layersSmokeOutput;
    if (!output || !Array.isArray(output.layers) || output.layers.length !== 2) return false;
    const [background, foreground] = output.layers;
    return output.title.startsWith('AI 拆图层') &&
      window.layersSmokeTextCalls === 1 &&
      window.layersSmokePlan?.taskId === 'layers-task-smoke' &&
      window.layersSmokePlan?.text?.includes('"layout"') &&
      background.metadata?.extraction === 'generate' &&
      background.name === '背景' &&
      foreground.metadata?.extraction === 'generate' &&
      Array.isArray(foreground.metadata?.bbox) &&
      foreground.dataUrl.startsWith('data:image/png;base64,');
  })()`);
    if (!aiLayers) throw new Error('Layers AI fallback task output failed');
    await contents.executeJavaScript(`new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.sandbox.add('allow-scripts','allow-same-origin');
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(new Error('Layers AI plan reuse timeout')), 12000);
    channel.port1.onmessage = ({ data }) => {
      const { id, method } = data;
      if (method === 'assets.inputs') {
        channel.port1.postMessage({ id, result: [window.layersSmokeSource] });
      } else if (method === 'storage.get') {
        channel.port1.postMessage({ id, result: window.layersSmokePlan || null });
      } else if (method === 'models.text') {
        window.layersSmokeTextCalls += 1;
        channel.port1.postMessage({ id, error: 'Planner should not be called again' });
      } else if (method === 'models.image') {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const brush = canvas.getContext('2d');
        const backgroundLayer = String(data.payload?.prompt || '').includes('背景层');
        brush.clearRect(0, 0, 32, 32);
        brush.fillStyle = backgroundLayer ? '#00f' : '#f00';
        if (backgroundLayer) brush.fillRect(0, 0, 32, 32);
        else brush.fillRect(8, 8, 16, 16);
        channel.port1.postMessage({ id, result: { files: [{ dataUrl: canvas.toDataURL('image/png'), mime: 'image/png' }] } });
      } else if (method === 'completeLayers') {
        window.layersReuseOutput = data.payload;
        window.layersReuseReceipt = id;
        channel.port1.postMessage({ id, result: { taskId: 'layers-task-smoke',
          group: { sectionId: 'original-section', nodeIds: ['background', 'foreground'] } } });
      } else if (method === 'task.receiptAck' && data.receiptId === window.layersReuseReceipt) {
        frame.remove();
        clearTimeout(timer);
        resolve(true);
      } else if (method === 'fail') {
        clearTimeout(timer);
        reject(new Error(data.error));
      }
    };
    frame.onload = () => frame.contentWindow.postMessage({ type: 'shotloom:connect', api: 2,
      capabilities: ['assets.inputs', 'models.invoke', 'project.storage', 'tasks.receipt'],
      task: { id: 'layers-task-smoke', input: { ...window.layersSmokeInput, layer: undefined,
        plannerModel: 'planner-smoke', imageModel: 'image-smoke', prompt: '拆出前景' } } }, '${layerOrigin}', [channel.port2]);
    frame.src = '${layerOrigin}/task.html';
    document.body.append(frame);
  })`);
    const reused = await contents.executeJavaScript(`(() => {
    const output = window.layersReuseOutput;
    return window.layersSmokeTextCalls === 1 && Array.isArray(output?.layers) && output.layers.length === 2 &&
      output.layers[0]?.metadata?.extraction === 'generate';
  })()`);
    if (!reused) throw new Error('Layers AI plan reuse failed');
    console.log('Layers: AI split panel and fallback task passed');
    await contents.executeJavaScript(`new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.id = 'layers-ai-native-task';
    frame.hidden = true;
    frame.sandbox.add('allow-scripts','allow-same-origin');
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(new Error('Layers AI native task timeout')), 12000);
    const layerImage = opaque => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32;
      const brush = canvas.getContext('2d');
      brush.clearRect(0, 0, 32, 32);
      brush.fillStyle = opaque ? '#00f' : '#f00';
      if (opaque) brush.fillRect(0, 0, 32, 32);
      else brush.fillRect(8, 8, 16, 16);
      return canvas.toDataURL('image/png');
    };
    let planned = false;
    let reserved = false;
    channel.port1.onmessage = ({ data }) => {
      const { id, method } = data;
      if (method === 'assets.inputs') {
        channel.port1.postMessage({ id, result: [window.layersSmokeSource] });
      } else if (method === 'storage.get' || method === 'storage.set') {
        channel.port1.postMessage({ id, result: null });
      } else if (method === 'models.text') {
        if (data.payload?.model !== 'planner-smoke') return reject(new Error('Unexpected native layer planner'));
        planned = true;
        channel.port1.postMessage({ id, result: { text: window.layersSmokePlan.text } });
      } else if (method === 'task.reserveImageOutputs') {
        if (!planned || data.payload?.titles?.join(',') !== '背景,前景')
          return reject(new Error('Planned layer cards did not reserve in order'));
        reserved = true;
        channel.port1.postMessage({ id, result: { sectionId: 'original-section', nodeIds: ['background', 'foreground'] } });
      } else if (method === 'models.layerDecompose') {
        const [instruction, planJson, userRequest] = String(data.payload?.prompt ?? '').split('\\n');
        const plan = JSON.parse(planJson || '[]');
        if (!reserved || !instruction.includes('原图画幅') || userRequest !== '用户要求：拆出前景' ||
          plan[0]?.kind !== 'background' || plan[1]?.generation?.prompt !== '红色方块' ||
          plan[1]?.bbox?.join(',') !== '200,200,800,800') {
          clearTimeout(timer);
          reject(new Error('Native layer model did not receive the vision plan'));
          return;
        }
        channel.port1.postMessage({ id, result: { files: [
          { dataUrl: layerImage(true), mime: 'image/png', name: 'background.png',
            metadata: { layer: { name: '背景', zIndex: 0 } } },
          { dataUrl: layerImage(false), mime: 'image/png', name: 'foreground.png',
            metadata: { layer: { name: '前景', zIndex: 1, bounds: [0, 0, 32, 32], width: 32, height: 32 } } },
        ] } });
      } else if (method === 'completeLayers') {
        window.layersNativeOutput = data.payload;
        window.layersNativeReceipt = id;
        channel.port1.postMessage({ id, result: { taskId: 'layers-native-smoke',
          group: { sectionId: 'original-section', nodeIds: ['background', 'foreground'] } } });
      } else if (method === 'task.receiptAck' && data.receiptId === window.layersNativeReceipt) {
        frame.remove();
        clearTimeout(timer);
        resolve(true);
      } else if (method === 'fail') {
        clearTimeout(timer);
        reject(new Error(data.error));
      }
    };
    frame.onload = () => frame.contentWindow.postMessage({ type: 'shotloom:connect', api: 2,
      capabilities: ['assets.inputs', 'models.invoke', 'project.storage', 'tasks.receipt', 'tasks.imageOutputs'],
      task: { id: 'layers-native-smoke', input: { ...window.layersSmokeInput, prompt: '拆出前景' } } },
      '${layerOrigin}', [channel.port2]);
    frame.src = '${layerOrigin}/task.html';
    document.body.append(frame);
  })`);
    const nativeLayers = await contents.executeJavaScript(`(() => {
    const output = window.layersNativeOutput;
    if (!output || !Array.isArray(output.layers) || output.layers.length !== 2) return false;
    const [background, foreground] = output.layers;
    return output.title.startsWith('AI 拆图层') &&
      background.name === '背景' && background.metadata?.zIndex === 0 &&
      background.metadata?.modelId === 'model-smoke' &&
      foreground.name === '前景' && foreground.metadata?.zIndex === 1 &&
      Array.isArray(foreground.metadata?.bounds) &&
      foreground.dataUrl.startsWith('data:image/png;base64,');
  })()`);
    if (!nativeLayers) throw new Error('Layers AI native task output failed');
    console.log('Layers: AI native task passed');
    const transformed = await contents.executeJavaScript(`new Promise((resolve,reject) => {
    const frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts','allow-same-origin');
    const timeout = setTimeout(() => reject(new Error('Layer Agent timeout')), 8000);
    frame.onload = () => {
      const channel = new MessageChannel();
      channel.port1.onmessage = ({data}) => {
        clearTimeout(timeout);
        frame.remove();
        if (!data.ok) reject(new Error(data.error));
        else resolve(data.result.state.layers);
      };
      frame.contentWindow.postMessage({type:'creative:invoke',method:'transform',
        args:[window.saved.state,{id:'red',left:13,alpha:0.5}]},'${layerOrigin}',[channel.port2]);
    };
    frame.src = '${layerOrigin}/agent.html';
    document.body.append(frame);
  })`);
    if (
      transformed[0].id !== 'blue' ||
      transformed[0].alpha !== 1 ||
      transformed[1].left !== 13 ||
      transformed[1].alpha !== 0.5
    )
      throw new Error('Incorrect layer transform');
    console.log('Layers: Agent transform passed');
  }
  await contents.executeJavaScript(await readFile(join(__dirname, 'controller.js'), 'utf8'));
  const snapshot = await contents.executeJavaScript(`(async () => {
    const root = document.createElement('div');
    root.inert = true;
    root.style.cssText = 'position:fixed;left:-10000px;top:0;width:1280px;height:800px;pointer-events:none';
    document.body.append(root);
    const storage = new Map();
    const noop = () => {};
    const host = {
      persistenceKey:'smoke', app:{ locale:'zh-CN', theme:'light' },
      project:{changed:noop,bindFlush:()=>noop},
      ui:{notify:noop,requestActivate:noop,requestExpand:noop,requestClose:noop},
      media:{listIncoming:()=>[]},
      storage:{get:key=>storage.get(key),set:(key,value)=>storage.set(key,value),delete:key=>storage.delete(key)}
    };
    const sdkCalls = [];
    const invoke = async (method, payload) => {
      sdkCalls.push(method);
      if (method === 'storage.get') return host.storage.get(payload.key);
      if (method === 'storage.set') return host.storage.set(payload.key, payload.value);
      if (method === 'storage.delete') return host.storage.delete(payload.key);
      if (method === 'media.listIncoming') return host.media.listIncoming();
      throw new Error('Unsupported SDK method');
    };
    let editorFrame = null;
    const runtime = editorHost.isolatedEditor('shotloom-plugin://${editorIndex.digest}/editor.html', {
      root, presentation: 'editor', active: false, host,
      events:{onState:noop,onStatus:noop,onExportProgress:noop,onError:console.error}
    }, invoke, frame => { editorFrame = frame; });
    await runtime.ready;
    const projects = await runtime.executeNativeTool('list_projects', {});
    if (!projects.ok) throw new Error('Editor list_projects failed');
    if (!sdkCalls.includes('storage.get')) throw new Error('Editor did not use the SDK storage capability');
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const brush = canvas.getContext('2d');
    brush.fillStyle = '#fb2030';
    brush.fillRect(0,0,640,360);
    const bytes = await (await new Promise(resolve => canvas.toBlob(resolve))).arrayBuffer();
    await runtime.load({name:'Smoke',width:640,height:360,fps:24,duration:1,
      assets:[{key:'fixture',name:'red.png',type:'image',mime:'image/png',bytes,duration:1}],
      tracks:[{id:'v1',name:'Video',type:'video',clips:[{id:'red',mediaKey:'fixture',start:0,duration:1,inPoint:0,outPoint:1}],transitions:[]}]});
    const workspace = document.createElement('div');
    document.body.append(workspace);
    for (const destination of [workspace, document.body]) {
      destination.moveBefore(root, null);
      await Promise.race([runtime.getState(), new Promise((_, reject) =>
        setTimeout(() => reject(Error('Editor session lost after reparenting')), 3000))]);
    }
    workspace.remove();
    const state = await runtime.getState();
    if (!state || !runtime.getActionCatalog()) throw new Error('Editor state unavailable');
    const invokeAgent = (method, context, input = {}) => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Editor Agent tool timeout')), 8000);
      const channel = new MessageChannel();
      channel.port1.onmessage = ({data}) => {
        clearTimeout(timeout);
        if (!data.ok) reject(new Error(data.error || 'Editor Agent tool failed'));
        else resolve(data.result);
      };
      if (!editorFrame) { clearTimeout(timeout); reject(new Error('Missing editor frame')); return; }
      editorFrame.contentWindow.postMessage({type:'creative:invoke',method,args:[input,context]},
        'shotloom-plugin://${editorIndex.digest}', [channel.port2]);
    });
    const snapshot = await invokeAgent('video_project_get',
      {toolId:'video_project_get',nodeId:'smoke',agentId:'editor-primary',requestId:'smoke'});
    if (!snapshot || snapshot.nodeId !== 'smoke' || snapshot.media?.length !== 1 || !snapshot.tracks?.length)
      throw new Error('Editor Agent project snapshot failed');
    const found = await invokeAgent('editor_find_tools', {
      toolId:'editor_find_tools',nodeId:'smoke',agentId:'editor-primary',requestId:'smoke',
    }, {query:'get_editor_state',limit:5});
    if (!found?.success || !found.unlockedTools?.includes('openreel_get_editor_state'))
      throw new Error('Editor Agent tool catalog was not loaded by the workspace');
    const wav = new ArrayBuffer(44 + 48000 * 2);
    const view = new DataView(wav);
    const fourcc = (offset, text) => [...text].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
    fourcc(0, 'RIFF'); view.setUint32(4, wav.byteLength - 8, true); fourcc(8, 'WAVE'); fourcc(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 48000, true); view.setUint32(28, 96000, true); view.setUint16(32, 2, true);
    view.setUint16(34, 16, true); fourcc(36, 'data'); view.setUint32(40, wav.byteLength - 44, true);
    for (let i = 0; i < 48000; i++) view.setInt16(44 + i * 2, 4000 * Math.sin(i * 2 * Math.PI * 440 / 48000), true);
    const [audio] = await runtime.importAssets([{key:'tone', name:'tone.wav', type:'audio', mime:'audio/wav', bytes:wav, duration:1}]);
    const edited = await invokeAgent('video_project_actions', {
      toolId:'video_project_actions', nodeId:'smoke', agentId:'editor-primary', requestId:'sound-edit',
    }, {description:'Attach audio without opening the editor',actions:[
      {type:'track/add',params:{trackId:'test-audio',trackType:'audio'}},
      {type:'clip/add',params:{trackId:'test-audio',mediaId:audio.mediaId,startTime:0,duration:0.8,inPoint:0,outPoint:0.8}},
      {type:'clip/trim',params:{clipId:snapshot.tracks.find(track=>track.type==='video').clips[0].id,duration:0.8,outPoint:0.8}},
    ]});
    if (!edited.success) throw new Error('Background timeline write failed: ' + JSON.stringify(edited));
    const result = await runtime.export({format:'video',settings:{width:640,height:360,fps:24}});
    if (!result.buffer?.byteLength) throw new Error('Empty video export');
    const player = document.createElement('video');
    player.muted = true;
    player.src = URL.createObjectURL(new Blob([result.buffer], {type:result.mime}));
    await new Promise((resolve,reject) => {
      player.onloadeddata = resolve;
      player.onerror = () => reject(new Error(player.error.message));
    });
    await new Promise(resolve => {
      player.onseeked = resolve;
      player.currentTime = 0.5;
    });
    if (player.videoWidth !== 640 || player.videoHeight !== 360 ||
        Math.abs(player.duration - 0.8) > 0.13) throw new Error('Unexpected export dimensions or duration');
    URL.revokeObjectURL(player.src);
    await runtime.dispose();
    root.remove();
    return result.buffer;
  })()`);
  const pixel = execFileSync(
    process.env.FFMPEG_PATH || 'ffmpeg',
    [
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-ss',
      '0.5',
      '-frames:v',
      '1',
      '-vf',
      'scale=1:1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { input: Buffer.from(snapshot) },
  );
  if (pixel.length !== 3 || pixel[0] < 180 || pixel[1] > 100)
    throw new Error(`Unexpected decoded frame: ${[...pixel]}`);
  const audio = execFileSync(
    process.env.FFMPEG_PATH || 'ffmpeg',
    ['-loglevel', 'error', '-i', 'pipe:0', '-map', '0:a:0', '-f', 's16le', 'pipe:1'],
    { input: Buffer.from(snapshot) },
  );
  if (audio.length < 10000 || !audio.some((byte) => byte !== 0))
    throw new Error('Editor export contains no audible test signal');
  console.log('Editor: offscreen timeline write, duration, decoded video and audio verified');
  if (editorOnly) return;
  const origin = `shotloom-plugin://${digest}`;
  await contents.executeJavaScript(`new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts','allow-same-origin');
    const timer = setTimeout(() => reject(new Error('Agent timeout')), 8000);
    frame.onload = () => {
      const channel = new MessageChannel();
      channel.port1.onmessage = ({data}) => {
        clearTimeout(timer);
        frame.remove();
        if (data?.ok && data.result?.success && data.result.revision && data.result.catalog) resolve(true);
        else reject(new Error(data.error || 'Empty catalog'));
      };
      frame.contentWindow.postMessage({
        type: 'creative:invoke',
        method: 'previs_scene_read',
        args: [{ includeCatalog: true }, { toolId: 'previs_scene_read', nodeId: 'smoke', state: null }],
      }, '${origin}', [channel.port2]);
    };
    frame.src = '${origin}/agent.html';
    document.body.append(frame);
  })`);
  console.log('Director: Agent catalog round trip passed');
  await contents.executeJavaScript(`new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.width = '1200'; frame.height = '750';
    const timer = setTimeout(() => reject(new Error('Director startup timeout')), 12000);
    window.addEventListener('message', event => {
      if (event.source !== frame.contentWindow || event.origin !== '${origin}' || event.data?.type !== 'shotloom:previs-ready') return;
      clearTimeout(timer);
      frame.contentWindow.postMessage({type:'shotloom:previs-init',payload:{instanceId:'test',scene:null,imageNodes:[]}}, event.origin);
      resolve(true);
    });
    frame.src = '${origin}/index.html?instanceId=test';
    document.body.append(frame);
  })`);
  const frame = contents.mainFrame.frames.find((child) => child.url.startsWith(origin));
  if (!frame) throw new Error('Missing director frame');
  for (let attempt = 0; attempt < 100; attempt++) {
    const rendered =
      await frame.executeJavaScript(`!window.shotloomDesktop && !!document.querySelector('.previs-desk') &&
      Array.from(document.querySelectorAll('canvas')).some(canvas => canvas.width > 0 && canvas.getContext('webgl2'))`);
    if (rendered) {
      console.log('Director: frame, message handshake, WebGL and desktop bridge isolation passed');
      return;
    }
    await delay(100);
  }
  throw new Error('Director failed to render WebGL');
}

app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
