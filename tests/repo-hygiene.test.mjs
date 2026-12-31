import test from 'node:test';
import assert from 'node:assert/strict';

import { scanText } from '../scripts/repo-hygiene-scan.mjs';
import { auditMarkdown } from '../scripts/audit-public-docs.mjs';

test('仓库卫生扫描拦截凭据样式与本机绝对路径', () => {
  const fakeKey = ['sk-', 'a'.repeat(32)].join('');
  assert.match(scanText('renderer/src/settings.ts', `const key = '${fakeKey}';`).join('\n'), /OpenAI API Key/);
  assert.match(scanText('docs/guide.md', '示例：/Users/someone/project/file.ts').join('\n'), /本机绝对路径/);
  assert.deepEqual(scanText('renderer/src/settings.ts', 'const key = config.apiKey ?? "";'), []);
  // tests/ 下的合成路径与假 Key 属于脱敏验证夹具，按目录豁免。
  assert.deepEqual(scanText('tests/redaction.test.mjs', "const file = '/Users/demo/secret.png';"), []);
});

test('公开文档审计检查本地链接、图片与脱敏', () => {
  assert.deepEqual(auditMarkdown('README.md', '[代码导航](./docs/code-map.md)'), []);
  assert.deepEqual(auditMarkdown('README.md', '![图](./docs/images/missing.png)'), [
    'README.md:1 本地链接不存在：./docs/images/missing.png',
  ]);
  assert.deepEqual(auditMarkdown('README.md', '[外链](https://example.com) [锚点](#start)'), []);
  assert.match(auditMarkdown('docs/guide.md', '路径 `/Users/someone/project`').join('\n'), /本机绝对路径/);
  assert.deepEqual(auditMarkdown('docs/guide.md', '```\n[坏链接](./missing.md)\n```'), []);
});
