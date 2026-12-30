import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';
import { readSource } from './helpers/sourceContract.mjs';

let env, tools, projects, normalization, settings, identity, sessions, drafts, translate;
before(async () => {
  env = await createRendererEnv({ includeStarrouter: true, storage: new Map(), withWindow: true });
  projects = await env.load('store/projectStore');
  normalization = await env.load('store/projectNormalization');
  settings = (await env.load('store/settingsStore')).settingsStore;
  identity = await env.load('services/agentProjectIdentity');
  sessions = await env.load('services/harnessSessionStore');
  drafts = await env.load('services/textDraftBridge');
  tools = await env.load('services/harnessProductTools');
  translate = (await env.load('i18n/index')).t;
});
after(async () => {
  await env?.dispose();
});
function fixture(agentId = 'canvas-primary', nodeId) {
  projects.store.project = normalization.createProject('Harness product boundary');
  projects.store.projectDir = '/harness-project';
  projects.store.filePath = '/harness-project/project.shotloom.json';
  settings.agentApprovalPolicy = 'ask';
  settings.agentCanRunNodes = false;
  const conversation = sessions.createHarnessSession(projects.store.project, {
    agentId,
    ...(nodeId && agentId === 'text-primary' ? { textNodeId: nodeId } : {}),
    ...(nodeId && agentId === 'editor-primary' ? { editorNodeId: nodeId } : {}),
  });
  const binding = {
    sessionId: crypto.randomUUID(),
    projectKey: identity.getAgentProjectKey(),
    conversationId: conversation.id,
    agentId,
    ...(nodeId ? { nodeId } : {}),
  };
  const catalog = tools.productToolCatalog(binding);
  tools.bindProductSession(binding);
  return { binding, catalog };
}
function request(binding, toolName, input = {}, extra = {}) {
  return { requestId: crypto.randomUUID(), binding, toolName, input, ...extra };
}

test('skill authoring requires approval, persists readback, detects stale edits and protects built-ins', async () => {
  const library = await env.load('store/skillsStore');
  await library.loadGlobalSkills();
  const { binding, catalog } = fixture();
  assert.equal(catalog.find((tool) => tool.name === 'save_skill').approvalRequired, true);
  const input = {
    id: 'test-prop-method',
    name: '道具设定方法',
    description: '用于道具设定',
    instructions: '读取真实素材后创作道具节点。',
    agentIds: ['canvas-primary'],
  };
  const denied = await tools.executeProductRequest(request(binding, 'save_skill', input));
  assert.equal(denied.code, 'APPROVAL_REQUIRED');
  assert.equal(
    library.skillsStore.skills.some((skill) => skill.id === input.id),
    false,
  );
  const fullAccess = await tools.executeProductRequest(
    request(binding, 'save_skill', { ...input, id: 'test-prop-method-full-access' }, { authorizedByFullAccess: true }),
  );
  assert.equal(fullAccess.result.success, true);
  const saved = await tools.executeProductRequest(request(binding, 'save_skill', input, { approvedByHarness: true }));
  assert.equal(saved.result.success, true);
  await library.loadGlobalSkills();
  const read = await tools.executeProductRequest(request(binding, 'inspect_skills', { skillId: input.id }));
  assert.equal(read.result.skills[0].instructions, input.instructions);
  assert.deepEqual(read.result.skills[0].agentIds, input.agentIds);
  const conflict = await tools.executeProductRequest(
    request(binding, 'save_skill', { ...input, instructions: '过期修改' }, { approvedByHarness: true }),
  );
  assert.equal(conflict.result.code, 'SKILL_VERSION_CONFLICT');
  const updated = await tools.executeProductRequest(
    request(
      binding,
      'save_skill',
      { ...input, instructions: '更新后的方法', expectedUpdatedAt: read.result.skills[0].updatedAt },
      { approvedByHarness: true },
    ),
  );
  assert.equal(updated.result.success, true);
  const builtIn = await tools.executeProductRequest(
    request(binding, 'save_skill', { ...input, id: 'skill-creator' }, { approvedByHarness: true }),
  );
  assert.equal(builtIn.result.code, 'BUILT_IN_SKILL');
  const editor = fixture('editor-primary', 'timeline');
  assert.equal(
    editor.catalog.some((tool) => tool.name === 'save_skill'),
    false,
  );
});

test('failed skill storage does not publish an unsaved skill', async () => {
  const library = await env.load('store/skillsStore');
  const api = (await env.load('services/desktopApi')).desktopApi;
  const original = api.skills.setGlobal;
  api.skills.setGlobal = async () => {
    throw new Error('storage unavailable');
  };
  try {
    const { binding } = fixture();
    await assert.rejects(
      tools.executeProductRequest(
        request(
          binding,
          'save_skill',
          {
            id: 'test-unsaved-skill',
            name: '未保存',
            description: '测试失败',
            instructions: '不会保存',
            agentIds: ['canvas-primary'],
          },
          { approvedByHarness: true },
        ),
      ),
      /storage unavailable/,
    );
    assert.equal(
      library.skillsStore.skills.some((skill) => skill.id === 'test-unsaved-skill'),
      false,
    );
  } finally {
    api.skills.setGlobal = original;
  }
});

test('named product catalog covers workbenches and excludes generic forwarding and legacy loop tools', async () => {
  const { catalog } = fixture();
  for (const name of [
    'canvas_list_nodes',
    'canvas_create_node',
    'canvas_start_generation',
    'inspect_assets',
    'inspect_tasks',
    'plan_write',
    'project_save',
    'project_export_package',
  ])
    assert.ok(
      catalog.some((tool) => tool.name === name),
      name,
    );
  for (const name of ['shotloom_tool', 'request_clarification', 'todo_write', 'create_goal', 'exit_plan_mode'])
    assert.ok(!catalog.some((tool) => tool.name === name), name);
  const text = fixture('text-primary', 'text-a').catalog;
  assert.deepEqual(text.map((tool) => tool.name).sort(), ['text_draft_read', 'text_draft_write']);
  const clip = fixture('editor-primary', 'clip-a').catalog;
  assert.ok(clip.some((tool) => tool.name === 'canvas_list_nodes'));
  assert.equal(
    clip.some((tool) => tool.name === 'video_project_actions' || tool.name.startsWith('openreel_')),
    false,
  );
  assert.ok(!clip.some((tool) => tool.name === 'canvas_create_node'));
  const registry = await env.load('agent/core/toolRegistry');
  for (const name of [
    'video_project_get',
    'video_project_actions',
    'openreel_list_tracks',
    'previs_scene_read',
    'canvas_prepare_editor',
  ]) {
    assert.equal(registry.hasAgentTool(name), false, `${name} must not exist without an enabled creative plugin`);
  }
});

test('director harness sessions stay scoped to each world node and canvas snapshots hide director data', async () => {
  const { binding: canvas, catalog } = fixture();
  assert.ok(!catalog.some((tool) => tool.name.startsWith('previs_')));
  const project = projects.store.project;
  const camera = { id: 'private-a', name: 'PRIVATE_WORLD_CONTENT_A' };
  project.nodes = [
    {
      id: 'world-a',
      type: 'threeDDirector',
      title: 'World A',
      directorData: { scene: { id: 'a', title: 'A', cameras: [camera] } },
    },
    { id: 'world-b', type: 'threeDDirector', title: 'World B', directorData: { scene: { id: 'b', title: 'B' } } },
  ];
  const snapshot = await tools.executeProductRequest(request(canvas, 'canvas_get_node', { nodeId: 'world-a' }));
  assert.equal(snapshot.result.nodes[0].id, 'world-a');
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_WORLD_CONTENT_A|directorData/);
  const full = await tools.executeProductRequest(request(canvas, 'canvas_list_nodes', { view: 'full' }));
  assert.doesNotMatch(JSON.stringify(full), /PRIVATE_WORLD_CONTENT_A|directorData/);
  const directorBinding = (nodeId) => {
    const conversation = sessions.directorHarnessSession(project, nodeId);
    const binding = {
      ...canvas,
      agentId: 'director-primary',
      sessionId: crypto.randomUUID(),
      conversationId: conversation.id,
      nodeId,
    };
    tools.bindProductSession(binding);
    return { binding, conversation };
  };
  const a = directorBinding('world-a');
  const b = directorBinding('world-b');
  assert.notEqual(a.conversation.id, b.conversation.id);
  assert.equal(sessions.directorHarnessSession(project, 'world-a').id, a.conversation.id);
  assert.equal(
    sessions.scopedHarnessSessions(project, 'canvas').some((session) => session.agentId === 'director-primary'),
    false,
  );
  await assert.rejects(tools.executeProductRequest(request(a.binding, 'canvas_get_node', { nodeId: 'world-b' })));
  await assert.rejects(tools.executeProductRequest(request(b.binding, 'canvas_get_node', { nodeId: 'world-a' })));
  await assert.rejects(tools.executeProductRequest(request(canvas, 'previs_scene_read')));

  const graph = await env.load('store/canvasGraphStore');
  assert.equal(graph.deleteCanvasNodeData('world-a'), true);
  assert.deepEqual(project.pendingDirectorSessionDeletes, [{ nodeId: 'world-a', conversationId: a.conversation.id }]);
  project.nodes.push({ id: 'world-a', type: 'threeDDirector' });
  sessions.reconcileBoundHarnessSessions(project);
  assert.notEqual(sessions.directorHarnessSession(project, 'world-a').id, a.conversation.id);
});

test('canvas sections support real membership, moving, undo and deletion through product tools', async () => {
  const { binding, catalog } = fixture();
  assert.equal(catalog.find((tool) => tool.name === 'canvas_manage_section').effect, 'write');
  const project = projects.store.project;
  project.nodes = ['a', 'b', 'c'].map((id, i) => ({
    id,
    type: 'imageGeneration',
    x: i * 300,
    y: 0,
    canvasWidth: 180,
    canvasHeight: 120,
    agentSemanticId: `item-${id}`,
  }));
  project.edges = [{ id: 'ab', source: 'a', target: 'b' }];
  const call = async (input) =>
    (await tools.executeProductRequest(request(binding, 'canvas_manage_section', input, { approvedByHarness: true })))
      .result;
  const denied = await tools.executeProductRequest(request(binding, 'canvas_manage_section', { operation: 'create' }));
  assert.equal(denied.code, 'APPROVAL_REQUIRED');
  assert.equal(project.nodes.length, 3);
  const created = await call({ operation: 'create', title: '角色', nodeIds: ['item-a', 'b'], autoLayout: false });
  assert.equal(created.success, true);
  const id = created.sectionId;
  assert.deepEqual(created.section.nodeIds, ['a', 'b']);
  const snapshot = (await tools.executeProductRequest(request(binding, 'canvas_list_nodes', { view: 'summary' })))
    .result;
  assert.equal(snapshot.nodes.find((node) => node.id === 'a').canvasSectionId, id);
  const beforeMove = { x: project.nodes[0].x, y: project.nodes[0].y };
  await call({
    operation: 'update',
    sectionId: snapshot.nodes.find((node) => node.id === id).alias,
    title: '角色设定',
    x: 500,
    y: 400,
  });
  assert.equal(project.nodes[0].x - beforeMove.x, 500 - created.section.x);
  assert.equal(project.nodes[0].y - beforeMove.y, 400 - created.section.y);
  const second = await call({ operation: 'create', title: '场景', nodeIds: ['c'] });
  await call({ operation: 'add_nodes', sectionId: second.sectionId, nodeIds: ['a'] });
  assert.equal(project.nodes.find((node) => node.id === 'a').canvasSectionId, second.sectionId);
  await call({ operation: 'remove_nodes', sectionId: second.sectionId, nodeIds: ['a'] });
  assert.equal(project.nodes.find((node) => node.id === 'a').canvasSectionId, null);
  await tools.executeProductRequest(request(binding, 'undo_canvas', {}, { approvedByHarness: true }));
  assert.equal(project.nodes.find((node) => node.id === 'a').canvasSectionId, second.sectionId);
  const arranged = await call({ operation: 'arrange', sectionId: second.sectionId });
  assert.equal(arranged.success, true);
  const serialized = JSON.stringify(project.nodes);
  assert.equal((await call({ operation: 'add_nodes', sectionId: id, nodeIds: ['c', 'missing'] })).success, false);
  assert.equal((await call({ operation: 'add_nodes', sectionId: id, nodeIds: [second.sectionId] })).success, false);
  assert.equal(JSON.stringify(project.nodes), serialized);
  await call({ operation: 'delete', sectionId: second.sectionId });
  assert.ok(!project.nodes.some((node) => node.id === second.sectionId));
  assert.equal(project.nodes.find((node) => node.id === 'a').canvasSectionId, null);
  assert.equal(project.nodes.find((node) => node.id === 'c').canvasSectionId, null);
  assert.deepEqual(project.edges, [{ id: 'ab', source: 'a', target: 'b' }]);
  await tools.executeProductRequest(request(binding, 'undo_canvas', {}, { approvedByHarness: true }));
  assert.ok(project.nodes.some((node) => node.id === second.sectionId));
  assert.equal(project.nodes.find((node) => node.id === 'c').canvasSectionId, second.sectionId);
  assert.equal(
    fixture('editor-primary', 'clip').catalog.some((tool) => tool.name === 'canvas_manage_section'),
    false,
  );
});

test('empty section creation replays safely and automatically arranges later additions', async () => {
  const { binding } = fixture();
  const input = { operation: 'create', title: '分镜', x: -500, y: -200, width: 600, height: 400 };
  const create = request(binding, 'canvas_manage_section', input, { approvedByHarness: true });
  const first = (await tools.executeProductRequest(create)).result;
  const replay = (await tools.executeProductRequest(create)).result;
  assert.equal(first.sectionId, replay.sectionId);
  assert.equal(projects.store.project.nodes.length, 1);
  assert.deepEqual(first.section.nodeIds, []);
  assert.equal(first.section.width, 600);
  assert.equal(first.section.height, 400);
  projects.store.project.nodes.push({
    id: 'later',
    type: 'textGeneration',
    x: 5000,
    y: 5000,
    canvasWidth: 180,
    canvasHeight: 120,
  });
  const added = (
    await tools.executeProductRequest(
      request(
        binding,
        'canvas_manage_section',
        {
          operation: 'add_nodes',
          sectionId: first.sectionId,
          nodeIds: ['later'],
        },
        { approvedByHarness: true },
      ),
    )
  ).result;
  assert.deepEqual(added.section.nodeIds, ['later']);
  assert.deepEqual([projects.store.project.nodes[1].x, projects.store.project.nodes[1].y], [-468, -144]);
});

test('canvas and editor all receive video frame tool with file path and contact sheet options', () => {
  for (const agentId of ['canvas-primary', 'editor-primary']) {
    const { catalog } = fixture(agentId);
    const frame = catalog.find((tool) => tool.name === 'canvas_media_frame');
    assert.ok(frame, `${agentId} should receive canvas_media_frame`);
    assert.equal(frame.effect, 'read');
    assert.ok(frame.parameters.properties.nodeId);
    assert.ok(frame.parameters.properties.filePath);
    assert.deepEqual(frame.parameters.properties.outputMode.enum, ['frames', 'contact_sheet']);
    assert.match(frame.parameters.properties.outputMode.description, /多时间点概览优先选 contact_sheet/);
    assert.equal(frame.parameters.properties.timesSec.maxItems, 24);
  }
  assert.equal(
    fixture('text-primary').catalog.some((tool) => tool.name === 'canvas_media_frame'),
    false,
  );
});

test('project snapshot excludes persisted chats and media bytes while retaining real node facts', async () => {
  const { binding } = fixture();
  const legacyImage = 'data:image/jpeg;base64,' + 'A'.repeat(200000);
  projects.store.project.agentConversations = [
    { id: 'legacy', messages: [{ content: 'private old chat' }], runtimeTranscript: [{ image: legacyImage }] },
  ];
  projects.store.project.nodes.push({ id: 'real-node', type: 'textGeneration', title: '真实节点', prompt: 'hello' });
  const receipt = await tools.executeProductRequest(request(binding, 'project_snapshot'));
  const serialized = JSON.stringify(receipt);
  assert.ok(serialized.includes('real-node'));
  assert.ok(!serialized.includes('private old chat'));
  assert.ok(!serialized.includes('runtimeTranscript'));
  assert.ok(!serialized.includes(legacyImage));
  assert.equal(projects.store.project.agentConversations[0].runtimeTranscript[0].image, legacyImage);
});

test('Harness model limits come from the product catalog', async () => {
  settings.providerConfigs.starrouter = { apiKey: 'isolated-test', baseUrl: 'https://example.invalid/v1' };
  const config = (await env.load('services/harnessModelConfig')).harnessModelConfig();
  const model = config.providers['shotloom-starrouter-openai-completions'].profile.models.find(
    (row) => row.id === 'qwen3.6-plus',
  );
  assert.equal(model.contextWindow, 131072);
  assert.equal(model.maxTokens, 16384);
});

test('shared MiniMax media connection gives Harness the declared text API prefix', async () => {
  const previous = settings.providerConfigs.minimax;
  try {
    settings.providerConfigs.minimax = { apiKey: 'isolated-test', baseUrl: 'https://example.invalid' };
    const config = (await env.load('services/harnessModelConfig')).harnessModelConfig();
    const profile = config.providers['shotloom-minimax-openai-completions'].profile;
    assert.equal(profile.baseURL, 'https://example.invalid/v1');
    const flash = profile.models.find((model) => model.id === 'MiniMax-M3.1-Flash');
    assert.deepEqual(flash.reasoningEfforts, {
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: 'xhigh',
      max: 'max',
    });
    assert.equal(profile.models.find((model) => model.id === 'MiniMax-M3').reasoningEfforts, undefined);
  } finally {
    settings.providerConfigs.minimax = previous;
  }
});

test('Harness advertises StarRouter DeepSeek Flash reasoning levels and Agent defaults', async () => {
  settings.providerConfigs.starrouter = { apiKey: 'isolated-test', baseUrl: 'https://example.invalid/v1' };
  const previous = settings.agentPreferredTextModel;
  try {
    settings.agentPreferredTextModel = 'starrouter-deepseek-flash';
    const build = (await env.load('services/harnessModelConfig')).harnessModelConfig;
    const config = build();
    const models = config.providers['shotloom-starrouter-openai-completions'].profile.models;
    assert.equal(
      models.some((row) => row.id === 'deepseek-v4-pro'),
      false,
    );
    assert.equal(config.defaultModel.reasoningEffort, 'high');
    const flash = models.find((row) => row.id === 'deepseek-flash');
    assert.equal(flash.maxTokens, 393216);
    assert.deepEqual(flash.input, ['text', 'image']);
    assert.deepEqual(flash.reasoningEfforts, { off: 'none', low: 'low', high: 'high', max: 'max' });
    assert.equal(flash.compat.supportsReasoningEffort, true);
  } finally {
    settings.agentPreferredTextModel = previous;
  }
});

test('product boundary rejects forged bindings, switched project instances and disabled generation', async () => {
  const { binding } = fixture();
  await assert.rejects(
    tools.executeProductRequest(request({ ...binding, projectKey: 'forged' }, 'canvas_list_nodes')),
    { message: translate('agent.bindingUnknown') },
  );
  await assert.rejects(
    tools.executeProductRequest(
      request(binding, 'canvas_start_generation', { type: 'start_generation', nodeId: 'missing' }),
    ),
    /unavailable/,
  );
  // The same path and project id with a new mounted instance is still a different owner.
  projects.store.project = { ...projects.store.project };
  await assert.rejects(tools.executeProductRequest(request(binding, 'canvas_list_nodes')), /项目已经切换/);
});

test('real text draft writes use native bound node and replay one call without repeating the write', async () => {
  const { binding } = fixture('text-primary', 'text-a');
  projects.store.project.nodes.push(
    { id: 'text-a', type: 'text', content: 'original' },
    { id: 'text-b', type: 'text', content: 'other' },
  );
  let text = 'user draft';
  let writes = 0;
  const release = drafts.registerTextDraftTarget({
    nodeId: 'text-a',
    read: () => text,
    apply(content, mode) {
      writes++;
      text = mode === 'append' ? text + content : content;
      return text;
    },
  });
  try {
    const call = request(binding, 'text_draft_write', { content: ' plus', mode: 'append' });
    const preflight = await tools.executeProductRequest({ ...call, phase: 'authorize' });
    assert.deepEqual(preflight, { success: true, approvalRequired: false });
    const receipt = await tools.executeProductRequest(call);
    assert.equal(receipt.sessionId, binding.sessionId);
    await tools.executeProductRequest(call);
    assert.equal(text, 'user draft plus');
    assert.equal(writes, 1);
    assert.equal(projects.store.project.nodes[1].content, 'other');
    projects.store.project.nodes = projects.store.project.nodes.filter((node) => node.id !== 'text-a');
    await assert.rejects(tools.executeProductRequest(request(binding, 'text_draft_read')), {
      message: translate('agent.bindingNodeMissing'),
    });
  } finally {
    release();
  }
});

test('live approval settings are checked on both preflight and execution', async () => {
  const { binding } = fixture();
  const call = request(binding, 'undo_canvas');
  assert.equal((await tools.executeProductRequest({ ...call, phase: 'authorize' })).approvalRequired, true);
  assert.equal((await tools.executeProductRequest(call)).code, 'APPROVAL_REQUIRED');
  settings.agentApprovalPolicy = 'never';
  assert.equal((await tools.executeProductRequest({ ...call, phase: 'authorize' })).approvalRequired, false);
});

test('composer canvas references resolve real text and reject deleted nodes, wrong roles and switched projects', async () => {
  const { binding } = fixture();
  projects.store.project.nodes.push({
    id: 'mention-text',
    type: 'text',
    title: '引用便签',
    content: '真实内容：秋日咖啡',
  });
  const catalog = await tools.readHarnessCanvasReference(binding.sessionId);
  assert.equal(catalog.nodes.find((node) => node.id === 'mention-text').label, '引用便签');
  const resolved = await tools.readHarnessCanvasReference(binding.sessionId, 'mention-text');
  assert.match(JSON.stringify(resolved.snapshot), /真实内容：秋日咖啡/);
  assert.deepEqual(resolved.images, []);
  projects.store.project.nodes = [];
  await assert.rejects(tools.readHarnessCanvasReference(binding.sessionId, 'mention-text'), /删除/);
  const text = fixture('text-primary', 'text-ref');
  await assert.rejects(tools.readHarnessCanvasReference(text.binding.sessionId), /不能引用画布/);
  await assert.rejects(tools.readHarnessCanvasReference('unknown'), /不能引用画布/);
  await assert.rejects(tools.readHarnessCanvasReference(binding.sessionId), /工程|project/i);
});

test('prop classification survives persistence and is visible to Harness references and filtered tools', async () => {
  const { binding, catalog } = fixture();
  projects.store.project.nodes.push(
    { id: 'real-prop', type: 'text', title: '杯子资料', content: '陶瓷咖啡杯', artifactType: 'prop' },
    { id: 'unclassified', type: 'text', title: '场景名称不自动分类', content: 'not a classified scene' },
  );
  const loaded = normalization.normalizeProject(JSON.parse(JSON.stringify(projects.store.project)));
  assert.equal(loaded.nodes.find((node) => node.id === 'real-prop').artifactType, 'prop');
  assert.equal(loaded.nodes.find((node) => node.id === 'unclassified').artifactType, 'other');
  const references = await tools.readHarnessCanvasReference(binding.sessionId);
  assert.equal(references.nodes.find((node) => node.id === 'real-prop').artifactType, 'prop');
  assert.equal(references.nodes.find((node) => node.id === 'unclassified').artifactType, 'other');
  assert.ok(JSON.stringify(catalog.find((tool) => tool.name === 'canvas_update_node').parameters).includes('prop'));
  const receipt = await tools.executeProductRequest(
    request(binding, 'canvas_list_nodes', { artifactType: 'prop', view: 'summary' }),
  );
  assert.match(JSON.stringify(receipt), /real-prop/);
  assert.ok(!JSON.stringify(receipt).includes('unclassified'));
  await tools.executeProductRequest(
    request(
      binding,
      'canvas_update_node',
      { type: 'set_artifact_type', nodeId: 'unclassified', artifactType: 'prop' },
      { approvedByHarness: true },
    ),
  );
  assert.equal(projects.store.project.nodes.find((node) => node.id === 'unclassified').artifactType, 'prop');
});

test('reference media revision changes with selected output even when filenames match', async () => {
  const { binding } = fixture();
  const node = {
    id: 'media-versions',
    type: 'imageGeneration',
    title: '同名版本',
    selectedOutputNodeId: 'v1',
    generatedOutputs: [
      {
        id: 'v1',
        url: 'data:image/png;base64,' + 'A'.repeat(10000),
        fileName: 'same.png',
        filePath: '/isolated/v1/same.png',
        resourceType: 'image',
      },
      { id: 'v2', fileName: 'same.png', filePath: '/isolated/v2/same.png', resourceType: 'image' },
    ],
  };
  projects.store.project.nodes.push(node);
  const before = (await tools.readHarnessCanvasReference(binding.sessionId)).nodes.find((item) => item.id === node.id);
  node.selectedOutputNodeId = 'v2';
  const after = (await tools.readHarnessCanvasReference(binding.sessionId)).nodes.find((item) => item.id === node.id);
  assert.equal(before.label, after.label);
  assert.notEqual(before.mediaRevision, after.mediaRevision);
  assert.ok(
    before.mediaRevision.length < 32,
    'reference index carries a compact fingerprint, never inline media bytes',
  );
});

test('editor reads canvas subtitle sources and stays confined to canvas reads', async () => {
  const { binding, catalog } = fixture('editor-primary', 'clip-subtitles');
  projects.store.project.nodes.push(
    { id: binding.nodeId, type: 'clipStudio', title: '字幕剪辑' },
    { id: 'subtitle-source', type: 'text', title: '字幕稿', content: '00:00–00:03 你好，世界。' },
    {
      id: 'source-video',
      type: 'videoGeneration',
      title: '视频',
      resourceType: 'video',
      generatedOutputs: [
        {
          id: 'real-output',
          name: 'real.mp4',
          filePath: '/harness-project/assets/real.mp4',
          resourceType: 'video',
          duration: 3,
        },
      ],
    },
  );
  for (const name of ['canvas_list_nodes', 'canvas_get_node', 'canvas_media_frame'])
    assert.ok(
      catalog.some((tool) => tool.name === name),
      name,
    );
  for (const name of [
    'canvas_create_node',
    'canvas_update_node',
    'canvas_start_generation',
    'canvas_prepare_editor',
    'video_project_media',
    'video_project_import_media',
  ]) {
    assert.ok(!catalog.some((tool) => tool.name === name), name);
  }
  const text = await tools.executeProductRequest(request(binding, 'canvas_get_node', { nodeId: 'subtitle-source' }));
  assert.match(JSON.stringify(text.result), /你好，世界/);
  const reference = await tools.readHarnessCanvasReference(binding.sessionId, 'subtitle-source');
  assert.match(JSON.stringify(reference.snapshot), /你好，世界/);
  await assert.rejects(tools.executeProductRequest(request(binding, 'canvas_create_node', {})));
  await assert.rejects(
    tools.executeProductRequest(
      request(binding, 'video_project_import_media', { assetId: 'source-video' }, { approvedByHarness: true }),
    ),
  );
});

test('canvas preparation waits for its actual editor and rejects missing targets and stale project bindings', async (context) => {
  const { creativePlugins } = await env.load('store/creativePluginStore');
  creativePlugins.records = [
    {
      enabled: true,
      digest: 'clip-plugin',
      bytes: 0,
      manifest: {
        id: 'shotloom.editor',
        version: '1.0.0',
        name: 'Editor',
        schema: 1,
        permissions: ['agent.tools'],
        canvasNodeTypes: ['clipStudio'],
        entries: { node: 'index.html' },
      },
    },
  ];
  context.after(() => {
    creativePlugins.records = [];
    tools.productToolCount();
  });
  const { binding, catalog } = fixture();
  assert.ok(catalog.some((tool) => tool.name === 'canvas_prepare_editor'));
  projects.store.project.nodes.push({ id: 'delegated-clip', type: 'clipStudio', title: '剪辑' });
  const editor = await env.load('services/videoEditorSession');
  let opened,
    releaseRuntime,
    bound = 0,
    startupFailed = true;
  const closeLauncher = editor.registerVideoEditorLauncher((nodeId) => {
    opened = nodeId;
    queueMicrotask(() => {
      if (startupFailed) {
        editor.reportVideoEditorStartupFailure(
          nodeId,
          identity.getAgentProjectFenceKey(),
          new Error('fixture failed to load'),
        );
        return;
      }
      releaseRuntime = editor.registerActiveVideoEditor({ projectKey: binding.projectKey, nodeId });
    });
  });
  tools.registerEditorSessionBinder(async (nodeId) => {
    bound++;
    return {
      sessionId: 'actual-editor-session',
      projectKey: binding.projectKey,
      nodeId,
      conversationId: 'editor-conversation',
      agentId: 'editor-primary',
    };
  });
  try {
    const missing = await tools.executeProductRequest(
      request(binding, 'canvas_prepare_editor', { nodeId: 'missing-clip' }),
    );
    assert.equal(missing.result.success, false);
    assert.equal(opened, undefined);
    await assert.rejects(
      tools.executeProductRequest(request(binding, 'canvas_prepare_editor', { nodeId: 'delegated-clip' })),
      /fixture failed to load/,
    );
    assert.equal(bound, 0, 'a failed runtime must not bind an editor child');
    startupFailed = false;
    const result = await tools.executeProductRequest(
      request(binding, 'canvas_prepare_editor', { nodeId: 'delegated-clip' }),
    );
    assert.equal(result.result.success, true);
    assert.equal(result.result.binding.nodeId, 'delegated-clip');
    assert.equal(opened, 'delegated-clip');
    assert.equal(bound, 1);
    projects.store.project = normalization.createProject('another canvas');
    assert.equal(
      editor.videoEditorSession(binding.projectKey, 'delegated-clip'),
      undefined,
      'reopened project cannot borrow an old editor runtime',
    );
    await assert.rejects(
      tools.executeProductRequest(request(binding, 'canvas_prepare_editor', { nodeId: 'delegated-clip' })),
    );
  } finally {
    releaseRuntime?.();
    closeLauncher();
  }
});

test('standalone editor binding resolves the project workspace without a fabricated canvas node', async () => {
  const { binding } = fixture('editor-primary', 'workspace-video-editor');
  projects.store.project.videoEditorSession = { project: { assets: [], tracks: [] } };
  projects.store.project.nodes.push({ id: 'source-text', type: 'text', content: '独立工作台也能读的字幕' });
  const result = await tools.executeProductRequest(request(binding, 'canvas_get_node', { nodeId: 'source-text' }));
  assert.match(JSON.stringify(result.result), /独立工作台也能读的字幕/);
  projects.store.project.videoEditorSession = null;
  await assert.rejects(tools.executeProductRequest(request(binding, 'canvas_get_node', { nodeId: 'source-text' })));
});
