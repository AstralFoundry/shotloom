import assert from 'node:assert/strict';
import test from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

const editorDescriptor = (overrides) => ({
  id: 'editor_probe',
  agent: 'editor-primary',
  method: 'probeRead',
  transport: 'session',
  title: 'Probe editor',
  description: 'Read the live editor',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  effect: 'read',
  ...overrides,
});

test('插件 Agent 工具目录替代旧工具，调用活工作区并只下发解锁工具', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const projects = await env.load('store/projectStore');
  const normalization = await env.load('store/projectNormalization');
  const sessions = await env.load('services/harnessSessionStore');
  const identity = await env.load('services/agentProjectIdentity');
  const tools = await env.load('services/harnessProductTools');
  const { hasAgentTool } = await env.load('agent/core/toolRegistry');
  const { registerCreativeSessionFrame } = await env.load('services/creativeInvocation');
  const { registerCreativeNodeCapability } = await env.load('services/creativeNodeCapabilities');
  const { settingsStore } = await env.load('store/settingsStore');

  const project = normalization.createProject('Plugin Agent tools');
  projects.store.project = project;
  projects.store.projectDir = '/plugin-project';
  projects.store.filePath = '/plugin-project/project.shotloom.json';
  settingsStore.agentApprovalPolicy = 'ask';
  settingsStore.agentCanRunNodes = false;
  project.nodes = [{ id: 'node-editor', type: 'clipStudio', title: 'Editor' }];
  const conversation = sessions.createHarnessSession(project, {
    agentId: 'editor-primary',
    editorNodeId: 'node-editor',
  });

  creativePlugins.records = [
    {
      enabled: true,
      digest: 'digest',
      manifest: {
        id: 'shotloom.editor',
        permissions: ['agent.tools', 'assets.read'],
        canvasNodeTypes: ['clipStudio'],
        entries: {},
      },
      agentTools: {
        tools: [
          editorDescriptor({ stripBinaryPayloads: true, capabilities: ['media.candidates'] }),
          editorDescriptor({ id: 'editor_locked', method: 'lockedRead', locked: true }),
          editorDescriptor({ id: 'editor_unlock', method: 'unlockTools', unlocksTools: true }),
        ],
      },
    },
  ];

  registerCreativeNodeCapability('node-editor', 'media.candidates', async () => ({
    assets: [{ id: 'asset-a' }],
  }));
  const calls = [];
  const frame = {
    src: 'shotloom-plugin://digest/editor.html',
    contentWindow: {
      postMessage(message, origin, ports) {
        if (message?.type !== 'creative:invoke') return;
        const port = ports[0];
        const request = message.args?.[1] || {};
        calls.push({ method: message.method, toolId: request.toolId, nodeId: request.nodeId, origin });
        if (message.method === 'probeRead') {
          port.onmessage = ({ data }) => {
            if (data?.type !== 'host-result') return;
            port.postMessage({
              ok: true,
              result: {
                success: true,
                assetCount: data.result?.assets?.length,
                binary: 'data:image/png;base64,AAAA',
              },
            });
          };
          port.postMessage({ type: 'host-call', id: 1, method: 'media.candidates', args: {} });
        } else if (message.method === 'unlockTools') {
          port.postMessage({
            ok: true,
            result: {
              success: true,
              tools: [{ name: 'openreel_locked' }],
              unlockedTools: ['editor_locked'],
              unlockedCount: 1,
            },
          });
        } else if (message.method === 'lockedRead') {
          port.postMessage({ ok: true, result: { success: true, locked: true } });
        } else {
          port.postMessage({ ok: false, error: `Unexpected method: ${message.method}` });
        }
      },
    },
  };
  const unregisterFrame = registerCreativeSessionFrame('shotloom.editor', 'node-editor', frame);
  context.after(() => unregisterFrame());

  const binding = {
    sessionId: crypto.randomUUID(),
    projectKey: identity.getAgentProjectKey(),
    conversationId: conversation.id,
    agentId: 'editor-primary',
    nodeId: 'node-editor',
  };
  tools.bindProductSession(binding);
  assert.ok(
    !tools.productToolCatalog(binding).some((tool) => tool.name === 'editor_probe'),
    'a frame is not a ready timeline',
  );
  const { registerActiveVideoEditor } = await env.load('services/videoEditorSession');
  context.after(registerActiveVideoEditor({ projectKey: binding.projectKey, nodeId: binding.nodeId }));
  const catalog = tools.productToolCatalog(binding);
  assert.ok(catalog.some((tool) => tool.name === 'editor_probe'));
  assert.ok(!catalog.some((tool) => tool.name === 'editor_locked'));
  assert.equal(hasAgentTool('editor_probe'), true);
  assert.equal(
    hasAgentTool('video_project_get'),
    false,
    'legacy editor tools should not be registered when the plugin catalog covers the binding',
  );

  const probe = await tools.executeProductRequest({
    requestId: crypto.randomUUID(),
    binding,
    toolName: 'editor_probe',
    input: {},
  });
  assert.equal(probe.result.success, true);
  assert.equal(probe.result.assetCount, 1);
  assert.match(probe.result.binary, /媒体正文已省略/);
  assert.deepEqual(calls[0], {
    method: 'probeRead',
    toolId: 'editor_probe',
    nodeId: 'node-editor',
    origin: 'shotloom-plugin://digest',
  });

  const unlock = await tools.executeProductRequest({
    requestId: crypto.randomUUID(),
    binding,
    toolName: 'editor_unlock',
    input: {},
  });
  assert.equal(unlock.result.unlockedCount, 1);
  assert.equal('unlockedTools' in unlock.result, false);
  assert.ok(tools.productToolCatalog(binding).some((tool) => tool.name === 'editor_locked'));
  const locked = await tools.executeProductRequest({
    requestId: crypto.randomUUID(),
    binding,
    toolName: 'editor_locked',
    input: {},
  });
  assert.equal(locked.result.locked, true);

  creativePlugins.records = [];
  tools.productToolCount();
  assert.equal(hasAgentTool('editor_probe'), false);
  assert.equal(hasAgentTool('editor_unlock'), false);
});

test('插件页面工具写入绑定节点状态，状态被并发修改时返回冲突', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { desktopApi } = await env.load('services/desktopApi');
  desktopApi.creativePlugins.supported = true;
  const { creativePlugins } = await env.load('store/creativePluginStore');
  const projects = await env.load('store/projectStore');
  const normalization = await env.load('store/projectNormalization');
  const sessions = await env.load('services/harnessSessionStore');
  const identity = await env.load('services/agentProjectIdentity');
  const tools = await env.load('services/harnessProductTools');
  const { settingsStore } = await env.load('store/settingsStore');

  const project = normalization.createProject('Plugin page tools');
  projects.store.project = project;
  projects.store.projectDir = '/plugin-project';
  projects.store.filePath = '/plugin-project/project.shotloom.json';
  settingsStore.agentApprovalPolicy = 'ask';
  settingsStore.agentCanRunNodes = false;
  project.nodes = [
    { id: 'world-a', type: 'threeDDirector', title: 'World', directorData: { scene: { id: 's0', title: 'Before' } } },
  ];
  const conversation = sessions.createHarnessSession(project, {
    agentId: 'director-primary',
    directorNodeId: 'world-a',
  });
  creativePlugins.records = [
    {
      enabled: true,
      digest: 'director-digest',
      manifest: {
        id: 'shotloom.director',
        permissions: ['agent.tools'],
        canvasNodeTypes: ['threeDDirector'],
        entries: { agent: 'agent.html' },
      },
      agentTools: {
        tools: [
          {
            id: 'previs_scene_write',
            agent: 'director-primary',
            method: 'writeScene',
            transport: 'page',
            title: 'Write scene',
            description: 'Replace the bound scene',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            effect: 'canvas_write',
            nodeType: 'threeDDirector',
            state: {
              path: 'directorData.scene',
              historyLabel: 'agent.role.director',
              conflictCode: 'PREVIS_REVISION_CONFLICT',
              conflictError: 'Scene changed. Read it again and retry.',
            },
          },
        ],
      },
    },
  ];

  let mutateScene = false;
  let builtFrames = 0;
  globalThis.document = {
    createElement() {
      return {
        hidden: false,
        sandbox: { add() {} },
        src: '',
        onload: null,
        remove() {},
        contentWindow: {
          postMessage(message, _origin, ports) {
            const port = ports[0];
            const node = project.nodes[0];
            if (mutateScene) node.directorData.scene = { id: 'external', title: 'Concurrent edit' };
            port.postMessage({
              ok: true,
              result: { success: true, nodeId: message.args?.[1]?.nodeId },
              state: { id: 's1', title: 'After' },
            });
          },
        },
      };
    },
    body: {
      append(frame) {
        builtFrames += 1;
        queueMicrotask(() => frame.onload?.());
      },
    },
  };
  context.after(() => {
    delete globalThis.document;
  });

  const binding = {
    sessionId: crypto.randomUUID(),
    projectKey: identity.getAgentProjectKey(),
    conversationId: conversation.id,
    agentId: 'director-primary',
    nodeId: 'world-a',
  };
  tools.bindProductSession(binding);
  assert.ok(tools.productToolCatalog(binding).some((tool) => tool.name === 'previs_scene_write'));

  const first = await tools.executeProductRequest({
    requestId: crypto.randomUUID(),
    binding,
    toolName: 'previs_scene_write',
    input: {},
    approvedByHarness: true,
  });
  assert.equal(first.result.success, true);
  assert.equal(project.nodes[0].directorData.scene.title, 'After');
  assert.equal(builtFrames, 1);

  mutateScene = true;
  const stale = await tools.executeProductRequest({
    requestId: crypto.randomUUID(),
    binding,
    toolName: 'previs_scene_write',
    input: {},
    approvedByHarness: true,
  });
  assert.equal(stale.result.success, false);
  assert.equal(stale.result.applied, false);
  assert.equal(stale.result.code, 'PREVIS_REVISION_CONFLICT');
  assert.equal(stale.result.error, 'Scene changed. Read it again and retry.');
  assert.equal(project.nodes[0].directorData.scene.title, 'Concurrent edit');
});
