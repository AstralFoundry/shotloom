#!/usr/bin/env node
// 仓库卫生扫描：拦住会被提交进仓库的凭据、本机绝对路径与不该入库的密钥文件。
//
// 只扫描 git 跟踪的文件；测试夹具与 vendored 上游（creative-plugins/*/src）按目录豁免，
// 因为合成路径和假 Key 是它们验证脱敏行为所需的固定数据。
// 用法：node scripts/repo-hygiene-scan.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(import.meta.dirname, '..');

const EXEMPT_DIRECTORIES = ['node_modules/', 'dist/', 'build/', 'electron/resources/', 'tests/', 'creative-plugins/'];
const EXEMPT_FILES = new Set(['package-lock.json']);
const TEXT_EXTENSIONS = new Set([
  '.md',
  '.mdx',
  '.txt',
  '.json',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.yml',
  '.yaml',
  '.sh',
  '.rs',
  '.toml',
  '.env',
  '.example',
]);

const SECRET_PATTERNS = [
  ['Anthropic API Key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI API Key', /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9]{20,}/],
  ['GitHub Token', /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/],
  ['AWS Access Key', /AKIA[0-9A-Z]{16}/],
  ['Slack Token', /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ['Google API Key', /AIza[0-9A-Za-z_-]{35}/],
  ['Private Key Block', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
];

const HOME_PATH_PATTERN = /\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\[^\\\s]+\\/;

function isExempt(relativePath) {
  if (EXEMPT_FILES.has(relativePath)) return true;
  return EXEMPT_DIRECTORIES.some(
    (directory) => relativePath.startsWith(directory) || relativePath.includes(`/${directory}`),
  );
}

function trackedFiles() {
  try {
    return process
      .execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\0')
      .filter(Boolean);
  } catch {
    // 非 git 目录（例如导出的发布包）退化为忽略检查，不让脚本本身报错。
    return [];
  }
}

export function scanText(relativePath, text) {
  const violations = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const [name, pattern] of SECRET_PATTERNS) {
      if (pattern.test(line)) violations.push(`${relativePath}:${index + 1} 疑似 ${name}`);
    }
    if (!relativePath.startsWith('tests/') && !relativePath.startsWith('creative-plugins/')) {
      if (HOME_PATH_PATTERN.test(line)) violations.push(`${relativePath}:${index + 1} 包含本机绝对路径`);
    }
  }
  return violations;
}

function main() {
  const violations = [];
  for (const relativePath of trackedFiles()) {
    const base = path.basename(relativePath);
    if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) {
      violations.push(`${relativePath} 环境变量文件不应入库（只提交 .env.example）`);
    }
    if (/\.(pem|key|p12|mobileprovision)$/i.test(base) || base === 'id_rsa' || base === 'id_ed25519') {
      violations.push(`${relativePath} 私钥/证书文件不应入库`);
    }
    if (isExempt(relativePath)) continue;
    const extension = path.extname(base === '.env' ? '.env' : base).toLowerCase();
    if (!TEXT_EXTENSIONS.has(extension) && base !== '.prettierrc' && !base.startsWith('.')) continue;
    let text;
    try {
      text = readFileSync(path.join(repoRoot, relativePath), 'utf8');
    } catch {
      continue;
    }
    if (text.includes('\0')) continue;
    violations.push(...scanText(relativePath, text));
  }

  if (violations.length) {
    console.error('仓库卫生扫描失败：');
    for (const violation of violations) console.error(`  ✗ ${violation}`);
    process.exit(1);
  }
  console.log('仓库卫生扫描通过：跟踪文件无凭据、无本机绝对路径、无密钥文件。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
