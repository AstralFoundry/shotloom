import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPluginFree } from '../scripts/verify-plugin-free.mjs';

test('release rejects bundled creative and vendor plugin artifacts', () => {
  for (const path of [
    '/dist/renderer/openreel/assets/style.css',
    'resources\\previs-world-app\\card.html',
    'dist/renderer/a.slc',
    'app.asar.unpacked/provider-plugins/test.js',
    'assets/embedded-runtime.js',
    'config/creative-plugins/sdk/index.js',
    'plugins/fal.shotloom-plugin',
  ]) {
    assert.throws(() => assertPluginFree([path]), /Bundled plugin/);
  }
  assertPluginFree(['dist/renderer/main.js', 'resources/agent-host/openreel-native-editing/SKILL.md']);
});
