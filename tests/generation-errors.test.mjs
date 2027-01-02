import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GENERATION_ERROR_CATEGORIES, classifyGenerationError } from '../renderer/src/domain/tasks/GenerationError.ts';

const fixtures = JSON.parse(readFileSync('tests/fixtures/generation-errors.json', 'utf8'));
const zh = JSON.parse(readFileSync('renderer/src/i18n/locales/zh-CN.json', 'utf8'));
const en = JSON.parse(readFileSync('renderer/src/i18n/locales/en-US.json', 'utf8'));

test('共享夹具覆盖全部分类，归类结果与可重试标记稳定', () => {
  for (const fixture of fixtures) {
    const result = classifyGenerationError(fixture.input);
    assert.equal(result.category, fixture.category, `${fixture.name} 应归类为 ${fixture.category}`);
    assert.equal(result.retryable, fixture.retryable, `${fixture.name} retryable 不符合预期`);
  }
  const covered = new Set(fixtures.map((fixture) => fixture.category));
  for (const category of GENERATION_ERROR_CATEGORIES) {
    assert.ok(covered.has(category), `夹具缺少分类：${category}`);
  }
});

test('每个分类都有中英文下一步提示', () => {
  for (const fixture of fixtures) {
    const { nextStepKey } = classifyGenerationError(fixture.input);
    assert.ok(Object.hasOwn(zh, nextStepKey), `缺少中文词条：${nextStepKey}`);
    assert.ok(Object.hasOwn(en, nextStepKey), `缺少英文词条：${nextStepKey}`);
    assert.ok(zh[nextStepKey].trim().length > 0);
    assert.ok(en[nextStepKey].trim().length > 0);
  }
});

test('结构化状态与错误码优先于正文里的数字', () => {
  assert.equal(classifyGenerationError({ status: 401, message: '请求超时，状态码 500' }).category, 'auth');
  assert.equal(
    classifyGenerationError({ code: 'model_not_found', message: 'too many requests' }).category,
    'model_missing',
  );
});
