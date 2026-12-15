import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const single = process.argv[2] === '--single';
if (single && process.argv.length !== 4) throw new Error('Usage: npm run creative:local -- <plugin-directory>');
const directory = resolve('tmp/creative-dev');
await mkdir(directory, { recursive: true, mode: 0o700 });
const path = join(directory, 'signing.pem');
try {
  const { privateKey } = generateKeyPairSync('ed25519');
  await writeFile(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const key = createPrivateKey(await readFile(path));
await writeFile(join(directory, 'public.pem'), createPublicKey(key).export({ type: 'spki', format: 'pem' }));
const output = await mkdtemp(join(directory, 'packages-'));
const packages = single ? [[process.argv[3], join(process.argv[3], 'ui')]] : [
  ['creative-plugins/editor', 'renderer/public/openreel'],
  ['creative-plugins/director', 'renderer/public/previs-world-app'],
  ['creative-plugins/layers', 'creative-plugins/layers/ui'],
  ['creative-plugins/color', 'creative-plugins/color/ui'],
];
for (const [root, source] of packages) {
  execFileSync(process.execPath, [fileURLToPath(new URL('./creative-pack.mjs', import.meta.url)), resolve(root, 'manifest.json'), resolve(source), output], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, SHOTLOOM_CREATIVE_SIGNING_KEY_FILE: path }, stdio: 'inherit',
  });
}
console.log(`Development packages: ${output}`);
