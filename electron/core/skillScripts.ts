import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import {
  SKILL_SCRIPT_MAX_BYTES,
  SKILL_SCRIPT_MAX_OUTPUT_FILE_BYTES,
  SKILL_SCRIPT_MAX_OUTPUT_FILES,
  SKILL_SCRIPT_MAX_OUTPUT_TOTAL_BYTES,
  SKILL_SCRIPT_MAX_STREAM_BYTES,
  byteLength,
  normalizeSkillScriptPath,
  skillScriptRunner,
  validateSkillScriptRunLimits,
  type SkillScriptOutputFile,
  type SkillScriptRunner,
  type SkillScriptRunResult,
} from '../../shared/skillScripts.ts';

const SKILL_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

/** 只把运行脚本必需的环境变量传进子进程；模型密钥、工程凭据和调试变量一律不继承。 */
const ALLOWED_ENV_KEYS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'APPDATA',
  'LOCALAPPDATA',
];

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
};

export type SkillScriptRunInput = {
  skillId: unknown;
  path: unknown;
  content: unknown;
  args?: unknown;
  stdin?: unknown;
  timeoutMs?: unknown;
};

export type SkillScriptRunOptions = {
  rootDir?: string;
  executable?: string;
  env?: NodeJS.ProcessEnv;
  /** 仅测试用：替换某个运行器的命令与前置参数。 */
  commandOverrides?: Partial<Record<SkillScriptRunner, { command: string; args?: string[] }>>;
};

function minimalEnv(outputDir: string, source: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ALLOWED_ENV_KEYS) {
    if (source?.[key] !== undefined) env[key] = source[key];
  }
  env.SHOTLOOM_OUTPUT_DIR = outputDir;
  return env;
}

function runnerCommand(
  runner: SkillScriptRunner,
  options: SkillScriptRunOptions,
): { command: string; prefix: string[] } {
  const override = options.commandOverrides?.[runner];
  if (override) return { command: override.command, prefix: override.args ?? [] };
  if (runner === 'node') return { command: options.executable || process.execPath, prefix: [] };
  if (runner === 'python') return { command: process.platform === 'win32' ? 'python' : 'python3', prefix: [] };
  return { command: 'bash', prefix: [] };
}

async function collectOutputFiles(outputDir: string): Promise<SkillScriptOutputFile[]> {
  const files: Array<{ absolute: string; relativeName: string; size: number }> = [];
  const stack = [outputDir];
  while (stack.length) {
    const directory = stack.pop()!;
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch {
      continue;
    }
    for (const name of entries) {
      const absolute = join(directory, name);
      const info = await stat(absolute);
      if (info.isDirectory()) stack.push(absolute);
      else if (info.isFile()) {
        files.push({
          absolute,
          relativeName: relative(outputDir, absolute).replace(/\\/g, '/'),
          size: info.size,
        });
      }
    }
  }
  files.sort((left, right) => left.relativeName.localeCompare(right.relativeName));
  const outputs: SkillScriptOutputFile[] = [];
  let total = 0;
  for (const file of files) {
    if (outputs.length >= SKILL_SCRIPT_MAX_OUTPUT_FILES) break;
    const mimeType = MIME_BY_EXTENSION[extname(file.relativeName).toLowerCase()];
    if (file.size > SKILL_SCRIPT_MAX_OUTPUT_FILE_BYTES || total + file.size > SKILL_SCRIPT_MAX_OUTPUT_TOTAL_BYTES) {
      outputs.push({
        name: file.relativeName,
        size: file.size,
        ...(mimeType ? { mimeType } : {}),
        truncated: true,
      });
      continue;
    }
    const bytes = await readFile(file.absolute);
    total += bytes.length;
    outputs.push({
      name: file.relativeName,
      size: file.size,
      ...(mimeType ? { mimeType } : {}),
      base64: bytes.toString('base64'),
    });
  }
  return outputs;
}

function capStream() {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  return {
    push(chunk: Buffer) {
      if (size >= SKILL_SCRIPT_MAX_STREAM_BYTES) {
        truncated = true;
        return;
      }
      const remaining = SKILL_SCRIPT_MAX_STREAM_BYTES - size;
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        size += remaining;
        truncated = true;
      } else {
        chunks.push(chunk);
        size += chunk.length;
      }
    },
    text: () => Buffer.concat(chunks).toString('utf8'),
    truncated: () => truncated,
  };
}

/**
 * 在独立临时目录运行技能携带的脚本。渲染进程按技能记录解析出脚本内容后才调用它；
 * 主进程再次校验技能 ID、路径、大小、参数与超时，结束后清理整个运行目录。
 */
export async function runSkillScript(
  input: SkillScriptRunInput,
  options: SkillScriptRunOptions = {},
): Promise<SkillScriptRunResult> {
  const skillId = String(input.skillId ?? '').trim();
  if (!SKILL_ID_PATTERN.test(skillId)) throw new Error('技能 ID 格式无效');
  const path = normalizeSkillScriptPath(input.path);
  const content = String(input.content ?? '');
  if (!content.trim()) throw new Error(`技能脚本 ${path} 内容不能为空`);
  if (byteLength(content) > SKILL_SCRIPT_MAX_BYTES) throw new Error(`技能脚本 ${path} 超过单文件大小上限`);
  const { args, stdin, timeoutMs } = validateSkillScriptRunLimits({
    args: input.args,
    stdin: input.stdin,
    timeoutMs: input.timeoutMs,
  });
  const runner = skillScriptRunner(path);
  const rootDir = options.rootDir || join(process.cwd(), '.shotloom-skill-scripts');
  await mkdir(rootDir, { recursive: true });
  const runDir = await mkdtemp(join(rootDir, `skill-script-${randomUUID().slice(0, 8)}-`));
  const startedAt = Date.now();
  try {
    const scriptPath = resolve(runDir, path);
    if (!scriptPath.startsWith(`${resolve(runDir)}${sep}`)) throw new Error('技能脚本路径越界');
    await mkdir(dirname(scriptPath), { recursive: true });
    await writeFile(scriptPath, content, { encoding: 'utf8', mode: 0o600 });
    const outputDir = join(runDir, 'output');
    await mkdir(outputDir, { recursive: true });
    const env = minimalEnv(outputDir, options.env ?? process.env);
    const { command, prefix } = runnerCommand(runner, options);
    if (runner === 'node') env.ELECTRON_RUN_AS_NODE = '1';

    const stdout = capStream();
    const stderr = capStream();
    const outcome = await new Promise<{
      exitCode: number | null;
      signal: string | null;
      timedOut: boolean;
      spawnError?: string;
    }>((resolveOutcome) => {
      let settled = false;
      let timedOut = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (value: { exitCode: number | null; signal: string | null; spawnError?: string }) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolveOutcome({ ...value, timedOut });
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(command, [...prefix, scriptPath, ...args], {
          cwd: runDir,
          env,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (error) {
        finish({ exitCode: null, signal: null, spawnError: error instanceof Error ? error.message : String(error) });
        return;
      }
      child.stdout?.on('data', (chunk: Buffer) => stdout.push(Buffer.from(chunk)));
      child.stderr?.on('data', (chunk: Buffer) => stderr.push(Buffer.from(chunk)));
      child.on('error', (error) => finish({ exitCode: null, signal: null, spawnError: error.message }));
      child.on('close', (code, signal) => finish({ exitCode: code, signal: signal || null }));
      timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      if (stdin) child.stdin?.end(stdin);
      else child.stdin?.end();
    });

    const outputs = await collectOutputFiles(outputDir);
    const durationMs = Date.now() - startedAt;
    const base = {
      skillId,
      path,
      runner,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      timedOut: outcome.timedOut,
      durationMs,
      stdout: stdout.text(),
      stderr: stderr.text(),
      stdoutTruncated: stdout.truncated(),
      stderrTruncated: stderr.truncated(),
      outputs,
    };
    if (outcome.spawnError) {
      const missing = /ENOENT/.test(outcome.spawnError)
        ? runner === 'python'
          ? '未找到 Python 3，请先安装并加入 PATH'
          : runner === 'bash'
            ? '未找到 Bash，请先安装 Bash 并加入 PATH'
            : '未找到可执行运行器'
        : outcome.spawnError;
      return { ...base, success: false, error: missing };
    }
    if (outcome.timedOut) {
      return { ...base, success: false, error: `脚本运行超时（${timeoutMs}ms）` };
    }
    return {
      ...base,
      success: outcome.exitCode === 0,
      ...(outcome.exitCode === 0 ? {} : { error: `脚本退出码 ${outcome.exitCode ?? 'unknown'}` }),
    };
  } finally {
    await rm(runDir, { recursive: true, force: true }).catch(() => {});
  }
}
