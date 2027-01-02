import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundled = await build({
  stdin: {
    contents: `export * from './electron/core/skillScripts'; export * from './shared/skillScripts';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const bundleRoot = mkdtempSync(join(tmpdir(), 'shotloom-skill-scripts-module-'));
const bundleFile = join(bundleRoot, 'skill-scripts.mjs');
writeFileSync(bundleFile, bundled.outputFiles[0].text);
const api = await import(pathToFileURL(bundleFile));
test.after(() => rmSync(bundleRoot, { recursive: true, force: true }));

function runRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'shotloom-skill-script-run-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('技能脚本路径只允许 scripts/ 或 script/ 下的受支持脚本', () => {
  assert.equal(api.normalizeSkillScriptPath('scripts/hello.mjs'), 'scripts/hello.mjs');
  assert.equal(api.normalizeSkillScriptPath('script/sub/check.py'), 'script/sub/check.py');
  assert.equal(api.skillScriptRunner('scripts/a.js'), 'node');
  assert.equal(api.skillScriptRunner('scripts/a.py'), 'python');
  assert.equal(api.skillScriptRunner('scripts/a.sh'), 'bash');
  assert.throws(() => api.normalizeSkillScriptPath('../evil.mjs'), /scripts/);
  assert.throws(() => api.normalizeSkillScriptPath('/scripts/abs.mjs'), /scripts/);
  assert.throws(() => api.normalizeSkillScriptPath('scripts/run.txt'), /scripts/);
  assert.throws(
    () =>
      api.normalizeSkillScripts([
        { path: 'scripts/a.mjs', content: 'a' },
        { path: 'scripts/a.mjs', content: 'b' },
      ]),
    /重复/,
  );
  assert.throws(() => api.normalizeSkillScripts([{ path: 'scripts/a.mjs', content: '   ' }]), /不能为空/);
});

test('脚本参数、标准输入与超时在进入运行器前受限', () => {
  assert.throws(() => api.validateSkillScriptArgs(new Array(65).fill('a')), /最多 64 个/);
  assert.throws(() => api.validateSkillScriptArgs(['x'.repeat(5000)]), /单个脚本参数过长/);
  assert.throws(() => api.validateSkillScriptStdin('x'.repeat(70 * 1024)), /标准输入/);
  assert.throws(
    () => api.validateSkillScriptRunLimits({ args: ['a'.repeat(4000)], stdin: 'b'.repeat(64 * 1024) }),
    /合计大小/,
  );
  assert.equal(api.clampSkillScriptTimeout(undefined), api.SKILL_SCRIPT_DEFAULT_TIMEOUT_MS);
  assert.equal(api.clampSkillScriptTimeout(10), api.SKILL_SCRIPT_MIN_TIMEOUT_MS);
  assert.equal(api.clampSkillScriptTimeout(9_999_999), api.SKILL_SCRIPT_MAX_TIMEOUT_MS);
});

test('node 技能脚本在独立临时目录运行，不继承无关环境变量并回收输出文件', async (t) => {
  const rootDir = runRoot(t);
  const script = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  writeFileSync(join(process.env.SHOTLOOM_OUTPUT_DIR, 'result.txt'), 'artifact:' + input);
  console.log(JSON.stringify({ args: process.argv.slice(2), stdin: input, secret: process.env.SHOTLOOM_SECRET ?? null }));
  console.error('warn-line');
});
`;
  const result = await api.runSkillScript(
    {
      skillId: 'demo-skill',
      path: 'scripts/run.mjs',
      content: script,
      args: ['a', 'b'],
      stdin: 'hello',
      timeoutMs: 5000,
    },
    { rootDir, env: { ...process.env, SHOTLOOM_SECRET: 'top-secret' } },
  );
  assert.equal(result.success, true);
  assert.equal(result.runner, 'node');
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.args, ['a', 'b']);
  assert.equal(parsed.stdin, 'hello');
  assert.equal(parsed.secret, null);
  assert.equal(result.stderr.trim(), 'warn-line');
  assert.equal(result.outputs.length, 1);
  assert.equal(result.outputs[0].name, 'result.txt');
  assert.equal(Buffer.from(result.outputs[0].base64, 'base64').toString('utf8'), 'artifact:hello');
  assert.deepEqual(readdirSync(rootDir), [], '运行目录应在结束后清理');
});

test('脚本失败与超时返回真实退出状态', async (t) => {
  const rootDir = runRoot(t);
  const failed = await api.runSkillScript(
    { skillId: 'demo-skill', path: 'scripts/fail.mjs', content: 'process.exit(3);' },
    { rootDir, env: process.env },
  );
  assert.equal(failed.success, false);
  assert.equal(failed.exitCode, 3);
  assert.match(failed.error, /退出码 3/);

  const timedOut = await api.runSkillScript(
    { skillId: 'demo-skill', path: 'scripts/slow.mjs', content: 'setTimeout(() => {}, 5000);', timeoutMs: 1000 },
    { rootDir, env: process.env },
  );
  assert.equal(timedOut.success, false);
  assert.equal(timedOut.timedOut, true);
  assert.match(timedOut.error, /超时/);

  await assert.rejects(
    api.runSkillScript({ skillId: 'Bad ID', path: 'scripts/x.mjs', content: '1' }, { rootDir }),
    /技能 ID/,
  );
});
