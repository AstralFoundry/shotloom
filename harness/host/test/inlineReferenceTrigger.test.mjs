import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(
  new URL('../client-dist/plugins/@deepseek-ai/dsh-client-ui-input-trigger/native.js', import.meta.url),
  'utf8',
);
const start = source.indexOf('function activeAtToken(');
const end = source.indexOf('//#region lib/types/core/menu.js', start);
assert.ok(start >= 0 && end > start, 'Expected the native trigger detector in the built client');
const detectTrigger = runInNewContext(`${source.slice(start, end)}\ndetectTrigger`);

test('inline @ detects the query and replaces only the text up to the caret', () => {
  for (const [prefix, token, suffix, query] of [
    ['替换为【', '@', '】，先试样。', ''],
    ['替换为', '@参考图', '，先试样。', '参考图'],
    ['参考图：', '@', '保留这段正文', ''],
    ['参考图（', '@"参考 图', '"）', '参考 图'],
    ['Use (', '@asset', ') here', 'asset'],
    ['Use ', '@asset', ' here', 'asset'],
    ['', '@asset', '', 'asset'],
  ]) {
    const caret = prefix.length + token.length;
    const hit = detectTrigger(prefix + token + suffix, caret, { tier: 'plain' });
    assert.equal(hit.trigger, '@');
    assert.equal(hit.query, query);
    assert.equal(hit.quoted, token.startsWith('@"'));
    assert.equal(hit.span.start, prefix.length);
    assert.equal(hit.span.end, caret);
    assert.equal(hit.position, prefix ? 'inline' : 'leading');
  }
});

test('email addresses and trigger availability keep their existing behavior', () => {
  for (const draft of ['Email me@example.com', '联系 me@example.com']) {
    assert.equal(detectTrigger(draft, draft.length, { tier: 'plain' }), null);
  }
  assert.equal(detectTrigger('【@】', 2, { tier: 'frozen' }), null);
  assert.equal(detectTrigger('【@】', 2, { tier: 'claimed' }).trigger, '@');
  assert.equal(detectTrigger(' /help', 6, { tier: 'plain' }).trigger, '/');
  assert.equal(detectTrigger(' /help', 6, { tier: 'claimed' }), null);
});
