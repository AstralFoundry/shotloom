import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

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
for (const [name, source] of [['editor', 'renderer/public/openreel'], ['director', 'renderer/public/previs-world-app'], ['layers', 'creative-plugins/layers/ui'], ['color', 'creative-plugins/color/ui']]) {
  execFileSync(process.execPath, ['scripts/creative-pack.mjs', `creative-plugins/${name}/manifest.json`, source, output], {
    env: { ...process.env, SHOTLOOM_CREATIVE_SIGNING_KEY_FILE: path }, stdio: 'inherit',
  });
}
console.log(`Development packages: ${output}`);
