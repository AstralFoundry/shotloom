import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

let env, tools, projects, normalization, settings, identity, sessions, library, api;
let runCalls = [];

before(async () => {
  env = await createRendererEnv({ storage: new Map(), withWindow: true });
  projects = await env.load('store/projectStore');
  normalization = await env.load('store/projectNormalization');
  settings = (await env.load('store/settingsStore')).settingsStore;
  identity = await env.load('services/agentProjectIdentity');
  sessions = await env.load('services/harnessSessionStore');
  tools = await env.load('services/harnessProductTools');
  library = await env.load('store/skillsStore');
  api = (await env.load('services/desktopApi')).desktopApi;
  api.platform = 'darwin';
  api.skills.runScript = async (input) => {
    runCalls.push(input);
    return {
      success: true,
      skillId: input.skillId,
      path: input.path,
      runner: 'node',
      exitCode: 0,
      signal: null,
      timedOut: false,
      durationMs: 12,
      stdout: 'hello\n',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      outputs: [
        { name: 'result.txt', size: 4, mimeType: 'text/plain', base64: Buffer.from('done').toString('base64') },
      ],
    };
  };
  api.file.saveDataUrlToProject = async (_dataUrl, name) => ({ path: `/project/assets/${name}` });
});
after(async () => {
  await env?.dispose();
});

function fixture(agentId = 'canvas-primary') {
  projects.store.project = normalization.createProject('Skill script approval');
  projects.store.projectDir = '/skill-project';
  projects.store.filePath = '/skill-project/project.shotloom.json';
  settings.agentApprovalPolicy = 'ask';
  settings.agentCanRunNodes = false;
  const conversation = sessions.createHarnessSession(projects.store.project, { agentId });
  const binding = {
    sessionId: crypto.randomUUID(),
    projectKey: identity.getAgentProjectKey(),
    conversationId: conversation.id,
    agentId,
  };
  const catalog = tools.productToolCatalog(binding);
  tools.bindProductSession(binding);
  return { binding, catalog };
}
function request(binding, input = {}, extra = {}) {
  return { requestId: crypto.randomUUID(), binding, toolName: 'skill_script_run', input, ...extra };
}

test('技能脚本运行每次先经审批，确认卡带出路径/运行器/参数与超时', async () => {
  await library.loadGlobalSkills();
  await library.upsertSkill({
    id: 'script-demo',
    name: '脚本示例',
    description: '演示脚本',
    instructions: '使用 scripts/echo.mjs。',
    agentIds: ['canvas-primary'],
    scripts: [{ path: 'scripts/echo.mjs', content: 'console.log("hi")' }],
  });
  const { binding, catalog } = fixture();
  const tool = catalog.find((item) => item.name === 'skill_script_run');
  assert.ok(tool);
  assert.equal(tool.approvalRequired, true);

  const authorize = await tools.executeProductRequest(
    request(binding, { skillId: 'script-demo', path: 'scripts/echo.mjs', args: ['a'] }, { phase: 'authorize' }),
  );
  assert.equal(authorize.success, true);
  assert.equal(authorize.approvalRequired, true);
  assert.match(authorize.approvalReason, /script-demo\/scripts\/echo\.mjs/);
  assert.match(authorize.approvalReason, /node/);
  assert.match(authorize.approvalReason, /参数 1 个/);

  runCalls = [];
  const denied = await tools.executeProductRequest(
    request(binding, { skillId: 'script-demo', path: 'scripts/echo.mjs' }),
  );
  assert.equal(denied.code, 'APPROVAL_REQUIRED');
  assert.equal(runCalls.length, 0, '未批准时不得运行脚本');

  const allowed = await tools.executeProductRequest(
    request(binding, { skillId: 'script-demo', path: 'scripts/echo.mjs', args: ['a'] }, { approvedByHarness: true }),
  );
  assert.equal(allowed.result.success, true);
  assert.equal(allowed.result.stdout, 'hello\n');
  assert.equal(allowed.result.outputFiles.length, 1);
  assert.equal(allowed.result.outputFiles[0].savedPath, '/project/assets/result.txt');
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0].content, 'console.log("hi")');
  assert.deepEqual(runCalls[0].args, ['a']);
});

test('非法路径、缺失脚本和越界参数返回可修正回执', async () => {
  const { binding } = fixture();
  const traversal = await tools.executeProductRequest(
    request(binding, { skillId: 'script-demo', path: '../evil.mjs' }, { approvedByHarness: true }),
  );
  assert.equal(traversal.result.code, 'INVALID_SCRIPT_PATH');

  const missing = await tools.executeProductRequest(
    request(binding, { skillId: 'script-demo', path: 'scripts/none.mjs' }, { approvedByHarness: true }),
  );
  assert.equal(missing.result.code, 'SKILL_SCRIPT_NOT_FOUND');
  assert.deepEqual(missing.result.scripts, ['scripts/echo.mjs']);

  const oversizedStdin = await tools.executeProductRequest(
    request(
      binding,
      { skillId: 'script-demo', path: 'scripts/echo.mjs', stdin: 'x'.repeat(70 * 1024) },
      { approvedByHarness: true },
    ),
  );
  assert.equal(oversizedStdin.result.code, 'INVALID_SCRIPT_REQUEST');
  await assert.rejects(
    tools.executeProductRequest(
      request(
        binding,
        { skillId: 'script-demo', path: 'scripts/echo.mjs', args: new Array(65).fill('x') },
        { approvedByHarness: true },
      ),
    ),
    /at most 64 items/,
  );
});

test('技能开启自动运行后不再逐次确认', async () => {
  const existing = library.skillsStore.skills.find((skill) => skill.id === 'script-demo');
  assert.ok(existing);
  await library.upsertSkill({ ...existing, autoRunScripts: true });
  const { binding } = fixture();
  const authorize = await tools.executeProductRequest(
    request(binding, { skillId: 'script-demo', path: 'scripts/echo.mjs' }, { phase: 'authorize' }),
  );
  assert.equal(authorize.approvalRequired, false);
  const result = await tools.executeProductRequest(
    request(binding, { skillId: 'script-demo', path: 'scripts/echo.mjs' }),
  );
  assert.equal(result.result.success, true);
});

test('随包技能的 scripts/ 目录随 SKILL.md 一起加载', async () => {
  const builtIn = (await env.load('services/builtInSkills')).builtInSkills;
  const creator = builtIn.find((skill) => skill.id === 'skill-creator');
  assert.ok(creator.scripts.some((script) => script.path === 'scripts/validate-skill.mjs'));
});
