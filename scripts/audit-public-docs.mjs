#!/usr/bin/env node
// 公开文档审计：README 与 docs/ 下的本地链接、本地图片必须真实存在，且不能泄露本机路径或凭据。
// 用法：node scripts/audit-public-docs.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(import.meta.dirname, '..');
const HOME_PATH_PATTERN = /\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\[^\\\s]+\\/;
const SECRET_PATTERN =
  /sk-ant-[A-Za-z0-9_-]{20,}|(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}/;

function markdownFiles() {
  const files = ['README.md', 'README.en.md'];
  const docsRoot = path.join(repoRoot, 'docs');
  if (existsSync(docsRoot)) {
    const stack = [docsRoot];
    while (stack.length) {
      const directory = stack.pop();
      for (const name of readdirSync(directory)) {
        const entry = path.join(directory, name);
        if (statSync(entry).isDirectory()) stack.push(entry);
        else if (name.endsWith('.md') || name.endsWith('.mdx')) files.push(path.relative(repoRoot, entry));
      }
    }
  }
  return files.filter((file) => existsSync(path.join(repoRoot, file)));
}

function stripFencedCode(text) {
  let inside = false;
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (/^\s*(?:```|~~~)/.test(line)) {
        inside = !inside;
        return '';
      }
      return inside ? '' : line;
    })
    .join('\n');
}

export function auditMarkdown(relativePath, text) {
  const violations = [];
  const body = stripFencedCode(text);
  const lines = body.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (HOME_PATH_PATTERN.test(line)) violations.push(`${relativePath}:${index + 1} 包含本机绝对路径`);
    if (SECRET_PATTERN.test(line)) violations.push(`${relativePath}:${index + 1} 疑似泄露凭据`);
    for (const match of line.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
      const target = match[1].trim().replace(/^<|>$/g, '');
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) continue;
      const withoutAnchor = target.split('#')[0];
      if (!withoutAnchor) continue;
      let decoded = withoutAnchor;
      try {
        decoded = decodeURIComponent(withoutAnchor);
      } catch {
        /* 保留原文件名 */
      }
      const resolved = path.resolve(repoRoot, path.dirname(relativePath), decoded);
      if (!existsSync(resolved)) {
        violations.push(`${relativePath}:${index + 1} 本地链接不存在：${target}`);
      }
    }
  }
  return violations;
}

function main() {
  const violations = [];
  for (const file of markdownFiles()) {
    violations.push(...auditMarkdown(file, readFileSync(path.join(repoRoot, file), 'utf8')));
  }
  if (!existsSync(path.join(repoRoot, 'THIRD_PARTY_NOTICES.md'))) {
    violations.push('缺少 THIRD_PARTY_NOTICES.md（第三方代码与素材许可声明）');
  }
  if (violations.length) {
    console.error('公开文档审计失败：');
    for (const violation of violations) console.error(`  ✗ ${violation}`);
    process.exit(1);
  }
  console.log(`公开文档审计通过：${markdownFiles().length} 份文档的本地链接、图片与脱敏检查正常。`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
