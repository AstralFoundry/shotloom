import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { creativePublicKey } from '../scripts/build-electron.mjs';
import { assertPluginFree } from '../scripts/verify-plugin-free.mjs';

test('release embeds only public Ed25519 key material', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const secret = privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => creativePublicKey(secret));
  assert.equal(creativePublicKey(pem + secret), pem);
  assert.throws(() => creativePublicKey(generateKeyPairSync('x25519').publicKey.export({ type: 'spki', format: 'pem' })));
});

test('release rejects bundled creative and vendor plugin artifacts', () => {
  for (const path of ['/dist/renderer/openreel/assets/style.css', 'resources\\previs-world-app\\card.html',
    'dist/renderer/a.slc', 'app.asar.unpacked/provider-plugins/test.js', 'assets/embedded-runtime.js',
    'config/creative-plugins/sdk/index.js', 'plugins/fal.shotloom-plugin']) {
    assert.throws(() => assertPluginFree([path]), /Bundled plugin/);
  }
  assertPluginFree(['dist/renderer/main.js', 'resources/agent-host/openreel-native-editing/SKILL.md']);
});
