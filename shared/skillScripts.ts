/**
 * 技能脚本契约：路径、运行器与输入/输出上限由渲染进程与 Electron 主进程共用一份校验。
 *
 * 技能脚本只能来自技能本身携带的 scripts/ 或 script/ 目录；每次运行走独立临时目录，
 * 结束后清理，不继承宿主模型密钥或工程凭据。上限参考生产实践留出充足余量，
 * 但必须在进入子进程之前拦截，不把越界参数交给运行器。
 */

export type SkillScriptFile = {
  path: string;
  content: string;
};

export type SkillScriptRunner = 'node' | 'python' | 'bash';

export type SkillScriptOutputFile = {
  name: string;
  size: number;
  mimeType?: string;
  base64?: string;
  truncated?: boolean;
};

export type SkillScriptRunResult = {
  success: boolean;
  skillId: string;
  path: string;
  runner: SkillScriptRunner;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  outputs: SkillScriptOutputFile[];
  error?: string;
};

export const SKILL_SCRIPT_MAX_FILES = 20;
export const SKILL_SCRIPT_MAX_BYTES = 256 * 1024;
export const SKILL_SCRIPT_MAX_TOTAL_BYTES = 1024 * 1024;
export const SKILL_SCRIPT_MAX_PATH_LENGTH = 240;
export const SKILL_SCRIPT_MAX_ARGS = 64;
export const SKILL_SCRIPT_MAX_ARG_BYTES = 4096;
export const SKILL_SCRIPT_MAX_STDIN_BYTES = 64 * 1024;
export const SKILL_SCRIPT_MAX_INPUT_BYTES = 64 * 1024;
export const SKILL_SCRIPT_MAX_STREAM_BYTES = 64 * 1024;
export const SKILL_SCRIPT_MAX_OUTPUT_FILES = 20;
export const SKILL_SCRIPT_MAX_OUTPUT_FILE_BYTES = 2 * 1024 * 1024;
export const SKILL_SCRIPT_MAX_OUTPUT_TOTAL_BYTES = 8 * 1024 * 1024;
export const SKILL_SCRIPT_DEFAULT_TIMEOUT_MS = 300_000;
export const SKILL_SCRIPT_MIN_TIMEOUT_MS = 1_000;
export const SKILL_SCRIPT_MAX_TIMEOUT_MS = 1_800_000;

const SCRIPT_PATH_PATTERN =
  /^(?:scripts|script)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:mjs|cjs|js|py|sh|bash)$/;
const encoder = new TextEncoder();

export function byteLength(value: string): number {
  return encoder.encode(value).length;
}

/** 只接受 scripts/ 或 script/ 下的相对路径；非法路径直接报错，不做静默截断。 */
export function normalizeSkillScriptPath(value: unknown): string {
  const path = String(value ?? '')
    .trim()
    .replace(/\\/g, '/');
  if (!path) throw new Error('技能脚本路径不能为空');
  if (path.length > SKILL_SCRIPT_MAX_PATH_LENGTH)
    throw new Error(`技能脚本路径不能超过 ${SKILL_SCRIPT_MAX_PATH_LENGTH} 个字符`);
  if (path.startsWith('/') || path.includes('..') || !SCRIPT_PATH_PATTERN.test(path)) {
    throw new Error('技能脚本路径只能位于 scripts/ 或 script/ 目录下，且仅支持 .js/.mjs/.cjs/.py/.sh/.bash');
  }
  return path;
}

export function skillScriptRunner(path: string): SkillScriptRunner {
  const normalized = normalizeSkillScriptPath(path);
  const extension = normalized.slice(normalized.lastIndexOf('.')).toLowerCase();
  if (extension === '.py') return 'python';
  if (extension === '.sh' || extension === '.bash') return 'bash';
  return 'node';
}

/** 规范化技能携带的脚本清单：路径唯一、正文非空、单文件与总量受限。 */
export function normalizeSkillScripts(input: unknown): SkillScriptFile[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('技能脚本必须是数组');
  if (input.length > SKILL_SCRIPT_MAX_FILES) throw new Error(`单个技能最多携带 ${SKILL_SCRIPT_MAX_FILES} 个脚本`);
  const scripts: SkillScriptFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('技能脚本条目格式无效');
    const record = item as Record<string, unknown>;
    const path = normalizeSkillScriptPath(record.path);
    if (seen.has(path)) throw new Error(`技能脚本路径重复：${path}`);
    seen.add(path);
    const content = String(record.content ?? '');
    if (!content.trim()) throw new Error(`技能脚本 ${path} 内容不能为空`);
    const size = byteLength(content);
    if (size > SKILL_SCRIPT_MAX_BYTES) throw new Error(`技能脚本 ${path} 超过单文件大小上限`);
    total += size;
    if (total > SKILL_SCRIPT_MAX_TOTAL_BYTES) throw new Error('技能脚本总量超过上限');
    scripts.push({ path, content });
  }
  return scripts.sort((left, right) => left.path.localeCompare(right.path));
}

export function validateSkillScriptArgs(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('脚本参数必须是字符串数组');
  if (value.length > SKILL_SCRIPT_MAX_ARGS) throw new Error(`脚本参数最多 ${SKILL_SCRIPT_MAX_ARGS} 个`);
  const args = value.map((item) => {
    if (typeof item !== 'string') throw new Error('脚本参数必须是字符串');
    if (byteLength(item) > SKILL_SCRIPT_MAX_ARG_BYTES) throw new Error('单个脚本参数过长');
    return item;
  });
  const total = args.reduce((sum, item) => sum + byteLength(item), 0);
  if (total > SKILL_SCRIPT_MAX_INPUT_BYTES) throw new Error('脚本参数总大小超过上限');
  return args;
}

export function validateSkillScriptStdin(value: unknown): string {
  if (value === undefined || value === null) return '';
  const stdin = String(value);
  if (byteLength(stdin) > SKILL_SCRIPT_MAX_STDIN_BYTES) throw new Error('脚本标准输入超过大小上限');
  return stdin;
}

export function clampSkillScriptTimeout(value: unknown): number {
  if (value === undefined || value === null || value === '') return SKILL_SCRIPT_DEFAULT_TIMEOUT_MS;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) throw new Error('脚本超时时间必须是数字');
  const rounded = Math.round(numeric);
  if (rounded > 0) return Math.max(SKILL_SCRIPT_MIN_TIMEOUT_MS, Math.min(SKILL_SCRIPT_MAX_TIMEOUT_MS, rounded));
  return SKILL_SCRIPT_MIN_TIMEOUT_MS;
}

/** 运行请求在进入子进程前的联合校验：参数与 stdin 合计不超过输入预算。 */
export function validateSkillScriptRunLimits(input: { args?: unknown; stdin?: unknown; timeoutMs?: unknown }): {
  args: string[];
  stdin: string;
  timeoutMs: number;
} {
  const args = validateSkillScriptArgs(input.args);
  const stdin = validateSkillScriptStdin(input.stdin);
  const argsBytes = args.reduce((sum, item) => sum + byteLength(item), 0);
  if (argsBytes + byteLength(stdin) > SKILL_SCRIPT_MAX_INPUT_BYTES) {
    throw new Error('脚本参数与标准输入的合计大小超过上限');
  }
  return { args, stdin, timeoutMs: clampSkillScriptTimeout(input.timeoutMs) };
}
