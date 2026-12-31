import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeProviderBaseUrl } from '../shared/providerBaseUrl.ts';

test('粘贴完整端点时剥离资源后缀并保留版本前缀', () => {
  assert.equal(normalizeProviderBaseUrl('https://api.openai.com/v1/chat/completions'), 'https://api.openai.com/v1');
  assert.equal(normalizeProviderBaseUrl('https://api.openai.com/v1/images/generations'), 'https://api.openai.com/v1');
  assert.equal(normalizeProviderBaseUrl('https://api.anthropic.com/v1/messages'), 'https://api.anthropic.com');
  assert.equal(
    normalizeProviderBaseUrl(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    ),
    'https://generativelanguage.googleapis.com/v1beta',
  );
  assert.equal(
    normalizeProviderBaseUrl('https://api.example.com/openai/v1/responses?foo=1#bar'),
    'https://api.example.com/openai/v1',
  );
  assert.equal(normalizeProviderBaseUrl('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1');
});

test('已有基础地址与非 HTTP 输入保持稳定', () => {
  assert.equal(normalizeProviderBaseUrl('https://api.example.com/v1'), 'https://api.example.com/v1');
  assert.equal(normalizeProviderBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeProviderBaseUrl('  https://api.example.com/v1/  '), 'https://api.example.com/v1');
  assert.equal(normalizeProviderBaseUrl(''), '');
  assert.equal(normalizeProviderBaseUrl('custom/path/'), 'custom/path');
});
