import test from 'node:test';
import assert from 'node:assert/strict';

import { countLines, evaluateBudget, findJsonStringifySearch, tightenBudget } from '../scripts/structure-budget.mjs';

const baseline = {
  largeFiles: ['renderer/src/big.ts'],
  sourceTextTests: 2,
  cssImportantCount: 3,
  largeFixtures: ['tests/fixtures/big.json'],
  jsonStringifySearchAllowlist: ['renderer/src/legacy.ts'],
};

function current(overrides = {}) {
  return {
    largeFiles: [...baseline.largeFiles],
    sourceTextTests: baseline.sourceTextTests,
    cssImportantCount: baseline.cssImportantCount,
    largeFixtures: [...baseline.largeFixtures],
    jsonStringifySearchAllowlist: [...baseline.jsonStringifySearchAllowlist],
    ...overrides,
  };
}

test('存量白名单内的指标通过，新增 >1000 行大文件失败', () => {
  assert.deepEqual(evaluateBudget(baseline, current()), []);
  const violations = evaluateBudget(baseline, current({ largeFiles: ['renderer/src/new-big.tsx'] }));
  assert.equal(violations.length, 1);
  assert.match(violations[0], /new-big\.tsx/);
});

test('读源码文本测试和手写 CSS !important 只降不升', () => {
  const violations = evaluateBudget(baseline, current({ sourceTextTests: 4, cssImportantCount: 7 }));
  assert.equal(violations.length, 2);
  assert.match(violations.join('\n'), /读源码文本断言的测试增加/);
  assert.match(violations.join('\n'), /手写 CSS !important 增加/);
  assert.deepEqual(evaluateBudget(baseline, current({ sourceTextTests: 1, cssImportantCount: 0 })), []);
});

test('新增超大夹具或新的 JSON.stringify 搜索筛选失败', () => {
  const violations = evaluateBudget(
    baseline,
    current({
      largeFixtures: ['tests/fixtures/new.json'],
      jsonStringifySearchAllowlist: ['renderer/src/search.ts'],
    }),
  );
  assert.match(violations.join('\n'), /new\.json/);
  assert.match(violations.join('\n'), /search\.ts/);
});

test('基线更新只能收紧，不能给新违规开口子', () => {
  const tightened = tightenBudget(baseline, current({ sourceTextTests: 1, largeFiles: [] }));
  assert.equal(tightened.ok, true);
  assert.equal(tightened.budget.sourceTextTests, 1);
  assert.deepEqual(tightened.budget.largeFiles, []);

  const refused = tightenBudget(baseline, current({ cssImportantCount: 4 }));
  assert.equal(refused.ok, false);
  assert.match(refused.regressions.join('\n'), /cssImportantCount/);

  const added = tightenBudget(baseline, current({ largeFiles: ['renderer/src/new-big.tsx'] }));
  assert.equal(added.ok, false);
  assert.match(added.regressions.join('\n'), /new-big\.tsx/);
});

test('JSON.stringify 搜索检测覆盖链式与变量两种写法，不误伤正常序列化', () => {
  assert.equal(
    findJsonStringifySearch('const text = JSON.stringify(row).toLowerCase(); text.includes(word);').length,
    1,
  );
  assert.equal(
    findJsonStringifySearch('const haystack = JSON.stringify(item); return haystack.indexOf(query) >= 0;').length,
    1,
  );
  assert.equal(findJsonStringifySearch('const body = JSON.stringify(payload); send(body);').length, 0);
  assert.equal(
    findJsonStringifySearch('// JSON.stringify(x).includes(y)\nconst body = JSON.stringify(payload);').length,
    0,
  );
});

test('行数统计与 wc -l 一致', () => {
  assert.equal(countLines('a\nb\nc\n'), 3);
  assert.equal(countLines('a\nb\nc'), 3);
  assert.equal(countLines(''), 0);
});
