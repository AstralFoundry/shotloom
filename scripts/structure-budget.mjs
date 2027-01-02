#!/usr/bin/env node
// 结构门禁：守住架构边界，拦截钻空子写法，不为存量大文件 +1 行或个别历史遗留误伤正常修复。
//
// 1. 预算项（只许变小）：存量 >1000 行大文件白名单、读产品源码文本做断言的测试数、
//    renderer 手写 CSS `!important` 总数、tests 下超大 JSON 夹具白名单、
//    `JSON.stringify` 搜索筛选白名单。基线写在 scripts/structure-budget.json。
// 2. 零容忍红线（不进基线，发现即挂）：新增 >1000 行产品源码文件、新增超大 JSON 夹具、
//    新增读源码文本断言的测试、新增拿 JSON.stringify 做搜索筛选、新增 *-lock.css / *-final.css
//    样式补丁文件、测试绕过 helpers 直接 readFileSync 产品源码。
//
// 用法：node scripts/structure-budget.mjs [--update] [--hotspots N]
//   --update 只能收紧基线（计数取小 / 白名单取交集），无法用来给新违规开口子。
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const repoRoot = path.resolve(import.meta.dirname, '..');
const baselinePath = path.join(repoRoot, 'scripts', 'structure-budget.json');

export const LARGE_FILE_LINES = 1000;
export const MAX_FIXTURE_LINES = 500;
export const MAX_FIXTURE_BYTES = 64 * 1024;

// 产品源码：渲染进程 + 主进程 + 共享契约。vendor（creative-plugins/*/src、electron/resources）
// 与生成产物不算我们的手写结构。
const PRODUCT_ROOTS = ['renderer/src', 'electron', 'shared'];
const PRODUCT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const PRODUCT_EXCLUDES = [
  'electron/resources/',
  'renderer/src/i18n/message-parameters.d.ts',
  'node_modules/',
  '/dist/',
  '/build/',
];
const STYLE_ROOTS = ['renderer/styles.css', 'renderer/styles', 'renderer/src'];
const TESTS_ROOT = 'tests';

export function countLines(text) {
  if (!text) return 0;
  const newlines = (text.match(/\n/g) || []).length;
  return text.endsWith('\n') ? newlines : newlines + 1;
}

export function maskComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (match, prefix) => prefix + ' '.repeat(match.length - prefix.length));
}

function toPosix(value) {
  return value.replace(/\\/g, '/');
}

function relative(root, file) {
  return toPosix(path.relative(root, file));
}

function walk(root, directory, visit) {
  const entry = path.join(root, directory);
  if (!existsSync(entry)) return;
  for (const name of readdirSync(entry)) {
    const absolute = path.join(entry, name);
    const rel = relative(root, absolute);
    if (PRODUCT_EXCLUDES.some((excluded) => rel.startsWith(excluded) || rel.includes(excluded))) continue;
    const info = statSync(absolute);
    if (info.isDirectory()) walk(root, rel, visit);
    else visit(absolute, rel, info);
  }
}

function productSourceFiles(root, extensionFilter = PRODUCT_EXTENSIONS) {
  const files = [];
  for (const productRoot of PRODUCT_ROOTS) {
    walk(root, productRoot, (absolute, rel, info) => {
      if (extensionFilter.has(path.extname(rel))) files.push({ absolute, rel, info });
    });
  }
  return files;
}

function styleFiles(root) {
  const files = [];
  for (const styleRoot of STYLE_ROOTS) {
    const absolute = path.join(root, styleRoot);
    if (!existsSync(absolute)) continue;
    const info = statSync(absolute);
    if (info.isFile()) {
      files.push({ absolute, rel: styleRoot });
      continue;
    }
    const stack = [styleRoot];
    while (stack.length) {
      const dir = stack.pop();
      for (const name of readdirSync(path.join(root, dir))) {
        const rel = toPosix(path.join(dir, name));
        const entry = path.join(root, rel);
        const entryInfo = statSync(entry);
        if (entryInfo.isDirectory()) stack.push(rel);
        else if (rel.endsWith('.css')) files.push({ absolute: entry, rel });
      }
    }
  }
  return files;
}

/**
 * `JSON.stringify` 做文本搜索/筛选的两种常见写法：
 * 1) 链式：`JSON.stringify(x).includes(...)` / `.toLowerCase().indexOf(...)`；
 * 2) 先存变量再搜：`const text = JSON.stringify(x); text.includes(...)`。
 * 只认这两种，避免把序列化请求体、缓存键等正常用途误判为搜索筛选。
 */
const STRINGIFY_CALL = /\bJSON\.stringify\s*\(/g;
const CHAINED_SEARCH =
  /^\s*\.\s*(?:toLowerCase|toUpperCase|toLocaleLowerCase|toLocaleUpperCase)\s*\(\s*\)\s*\.\s*(?:includes|indexOf|search)\s*\(|^\s*\.\s*(?:includes|indexOf|search)\s*\(/;
const PRECEDING_BIND = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/;

export function findJsonStringifySearch(text) {
  const clean = maskComments(text);
  if (!clean.includes('JSON.stringify')) return [];
  const hits = [];
  const bound = new Set();
  for (const match of clean.matchAll(STRINGIFY_CALL)) {
    const start = match.index;
    const open = start + match[0].length - 1;
    // 线性扫描找到配对的右括号，覆盖多行参数；深度封顶避免病态输入拖慢门禁。
    let depth = 0;
    let end = -1;
    for (let index = open; index < clean.length && index < open + 4000; index += 1) {
      if (clean[index] === '(') depth += 1;
      else if (clean[index] === ')') {
        depth -= 1;
        if (depth === 0) {
          end = index;
          break;
        }
      }
    }
    if (end < 0) continue;
    if (CHAINED_SEARCH.test(clean.slice(end + 1, end + 80))) {
      hits.push({ offset: start });
      continue;
    }
    const bind = PRECEDING_BIND.exec(clean.slice(Math.max(0, start - 160), start));
    if (bind) bound.add(bind[1]);
  }
  for (const name of bound) {
    const use = new RegExp(`\\b${name}\\b[^;\\n]{0,160}\\.\\s*(?:includes|indexOf|search)\\s*\\(`);
    const found = use.exec(clean);
    if (found) hits.push({ offset: found.index });
  }
  return hits.map((hit) => clean.slice(0, hit.offset).split('\n').length);
}

export function collectMetrics(root = repoRoot) {
  const largeFiles = [];
  const jsonStringifySearchAllowlist = new Set();
  for (const file of productSourceFiles(root)) {
    const text = readFileSync(file.absolute, 'utf8');
    if (countLines(text) > LARGE_FILE_LINES) largeFiles.push(file.rel);
    if (findJsonStringifySearch(text).length) jsonStringifySearchAllowlist.add(file.rel);
  }

  const testsDir = path.join(root, TESTS_ROOT);
  let sourceTextTests = 0;
  for (const name of existsSync(testsDir) ? readdirSync(testsDir) : []) {
    if (!name.endsWith('.test.mjs')) continue;
    const text = readFileSync(path.join(testsDir, name), 'utf8');
    if (/(?:readSource|readSources|readLocalizedSource|assertSource)\s*\(/.test(text)) sourceTextTests += 1;
  }

  let cssImportantCount = 0;
  for (const file of styleFiles(root)) {
    const text = maskComments(readFileSync(file.absolute, 'utf8'));
    cssImportantCount += (text.match(/!important\b/g) || []).length;
  }

  const largeFixtures = [];
  const fixtureStack = [TESTS_ROOT];
  while (fixtureStack.length) {
    const dir = fixtureStack.pop();
    const absoluteDir = path.join(root, dir);
    if (!existsSync(absoluteDir)) continue;
    for (const name of readdirSync(absoluteDir)) {
      const rel = toPosix(path.join(dir, name));
      const absolute = path.join(root, rel);
      const info = statSync(absolute);
      if (info.isDirectory()) {
        fixtureStack.push(rel);
        continue;
      }
      if (!name.endsWith('.json')) continue;
      if (countLines(readFileSync(absolute, 'utf8')) > MAX_FIXTURE_LINES || info.size > MAX_FIXTURE_BYTES) {
        largeFixtures.push(rel);
      }
    }
  }

  return {
    largeFiles: largeFiles.sort(),
    sourceTextTests,
    cssImportantCount,
    largeFixtures: largeFixtures.sort(),
    jsonStringifySearchAllowlist: [...jsonStringifySearchAllowlist].sort(),
  };
}

/** 只降不升：把当前指标收紧进基线；任何指标上升都拒绝更新，避免用 --update 绕过门禁。 */
export function tightenBudget(baseline, current) {
  const regressions = [];
  for (const key of ['sourceTextTests', 'cssImportantCount']) {
    if (current[key] > baseline[key]) regressions.push(`${key}: ${baseline[key]} → ${current[key]}`);
  }
  for (const key of ['largeFiles', 'largeFixtures', 'jsonStringifySearchAllowlist']) {
    const allowed = new Set(baseline[key] || []);
    for (const entry of current[key] || []) {
      if (!allowed.has(entry)) regressions.push(`${key}: 新增 ${entry}`);
    }
  }
  if (regressions.length) return { ok: false, regressions };
  const all = (key) => new Set([...(baseline[key] || []), ...(current[key] || [])]);
  const first = (key) => (current[key] || []).filter((entry) => all(key).has(entry)).sort();
  return {
    ok: true,
    budget: {
      largeFiles: first('largeFiles'),
      sourceTextTests: Math.min(baseline.sourceTextTests, current.sourceTextTests),
      cssImportantCount: Math.min(baseline.cssImportantCount, current.cssImportantCount),
      largeFixtures: first('largeFixtures'),
      jsonStringifySearchAllowlist: first('jsonStringifySearchAllowlist'),
    },
  };
}

export function evaluateBudget(baseline, current) {
  const violations = [];
  const allowedLarge = new Set(baseline.largeFiles || []);
  for (const file of current.largeFiles || []) {
    if (!allowedLarge.has(file)) {
      violations.push(`新增 >${LARGE_FILE_LINES} 行产品源码文件：${file}（按职责拆分，不为存量基线开口子）`);
    }
  }
  if (current.sourceTextTests > baseline.sourceTextTests) {
    violations.push(
      `读源码文本断言的测试增加：${baseline.sourceTextTests} → ${current.sourceTextTests}（新测试验证真实行为，先走 helpers 也不能增加）`,
    );
  }
  if (current.cssImportantCount > baseline.cssImportantCount) {
    violations.push(
      `手写 CSS !important 增加：${baseline.cssImportantCount} → ${current.cssImportantCount}（用层叠顺序或作用域替代）`,
    );
  }
  const allowedFixtures = new Set(baseline.largeFixtures || []);
  for (const fixture of current.largeFixtures || []) {
    if (!allowedFixtures.has(fixture)) {
      violations.push(`新增超大 JSON 夹具：${fixture}（超过 ${MAX_FIXTURE_LINES} 行或 ${MAX_FIXTURE_BYTES / 1024}KB）`);
    }
  }
  const allowedJsonSearch = new Set(baseline.jsonStringifySearchAllowlist || []);
  for (const file of current.jsonStringifySearchAllowlist || []) {
    if (!allowedJsonSearch.has(file)) {
      violations.push(`${file} 用 JSON.stringify 做搜索筛选（在写入前保存可检索字段）`);
    }
  }
  return violations;
}

function findStylePatchFiles(root) {
  const found = [];
  for (const productRoot of ['renderer', 'electron', 'shared']) {
    const stack = [productRoot];
    while (stack.length) {
      const dir = stack.pop();
      const absoluteDir = path.join(root, dir);
      if (!existsSync(absoluteDir)) continue;
      for (const name of readdirSync(absoluteDir)) {
        const rel = toPosix(path.join(dir, name));
        if (rel.includes('node_modules/') || rel.startsWith('electron/resources/')) continue;
        const absolute = path.join(root, rel);
        const info = statSync(absolute);
        if (info.isDirectory()) stack.push(rel);
        else if (/-lock\.css$|-final\.css$/.test(name)) found.push(rel);
      }
    }
  }
  return found;
}

function findRawSourceReads(root) {
  const violations = [];
  const testsDir = path.join(root, TESTS_ROOT);
  if (!existsSync(testsDir)) return violations;
  for (const name of readdirSync(testsDir)) {
    if (!name.endsWith('.test.mjs')) continue;
    const file = path.join(testsDir, name);
    const text = readFileSync(file, 'utf8');
    if (text.includes('helpers/sourceContract.mjs')) continue;
    // 只拦直接读产品源码（.ts/.tsx/...）；读 JSON 数据合约不算读源码文本断言。
    if (/readFileSync\s*\([^)]*(?:renderer\/|electron\/|shared\/)[^)]*\.(?:ts|tsx|js|jsx|mjs|cjs)['"`]/.test(text)) {
      violations.push(`tests/${name} 绕过 helpers/sourceContract.mjs 直接读产品源码`);
    }
  }
  return violations;
}

function readBaseline() {
  if (!existsSync(baselinePath)) return null;
  return JSON.parse(readFileSync(baselinePath, 'utf8'));
}

function main() {
  const args = process.argv.slice(2);
  const update = args.includes('--update');
  const hotspotsIndex = args.indexOf('--hotspots');
  const hotspots = hotspotsIndex >= 0 ? Math.max(1, Number(args[hotspotsIndex + 1]) || 7) : 0;

  const current = collectMetrics(repoRoot);
  const existing = readBaseline();
  const stylePatches = findStylePatchFiles(repoRoot);
  const rawReads = findRawSourceReads(repoRoot);

  if (update) {
    if (!existing) {
      writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
      console.log(`结构预算基线已首次生成：${relative(repoRoot, baselinePath)}`);
      return;
    }
    const result = tightenBudget(existing, current);
    if (!result.ok) {
      console.error('结构预算门禁：当前指标高于基线，不能放宽基线。先修复以下回归：');
      for (const regression of result.regressions) console.error(`  ✗ ${regression}`);
      process.exit(1);
    }
    writeFileSync(baselinePath, `${JSON.stringify(result.budget, null, 2)}\n`);
    console.log(`结构预算基线已更新：${relative(repoRoot, baselinePath)}`);
    return;
  }

  if (!existing) {
    console.error(
      '结构预算基线不存在：运行 node scripts/structure-budget.mjs --update 初始化 scripts/structure-budget.json。',
    );
    process.exit(1);
  }

  const violations = [...evaluateBudget(existing, current), ...rawReads];
  for (const file of stylePatches) violations.push(`发现样式补丁文件：${file}（*-lock.css / *-final.css 禁止提交）`);

  if (violations.length) {
    console.error('结构门禁检查失败：');
    for (const violation of violations) console.error(`  ✗ ${violation}`);
    console.error('\n修复后运行 node scripts/structure-budget.mjs --update 收紧基线。');
    process.exit(1);
  }

  console.log(
    `结构门禁通过：${current.largeFiles.length} 个存量 >${LARGE_FILE_LINES} 行文件，` +
      `${current.sourceTextTests} 个读源码文本测试，${current.cssImportantCount} 处 CSS !important，` +
      `${current.largeFixtures.length} 个大夹具，${current.jsonStringifySearchAllowlist.length} 个存量搜索筛选点。`,
  );
  if (hotspots > 0) {
    const ranked = productSourceFiles(repoRoot)
      .map((file) => ({ file: file.rel, lines: countLines(readFileSync(file.absolute, 'utf8')) }))
      .sort((a, b) => b.lines - a.lines)
      .slice(0, hotspots);
    for (const entry of ranked) console.log(`  ${String(entry.lines).padStart(5)}  ${entry.file}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
