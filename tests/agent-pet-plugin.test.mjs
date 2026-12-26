import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { packCreative, inspectCreative } from '../electron/core/creativeArchive.ts';
import { agentPetCatalogPaths, agentPetPresetsFromCatalog, isAgentPetCatalog } from '../shared/agentPets.ts';
import { readSource, sourceExists } from './helpers/sourceContract.mjs';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

const clips = {
  idle: 'demo/idle.webm',
  thinking: 'demo/thinking.webm',
  working: 'demo/working.webm',
  completed: 'demo/completed.webm',
};
const catalog = {
  pets: [{ id: 'demo', name: 'Demo', poster: 'demo/poster.png', clips }],
};

test('Agent 宠物目录校验媒体路径，并将资源路径改写到插件协议地址', () => {
  assert.equal(isAgentPetCatalog(catalog), true);
  assert.deepEqual(agentPetCatalogPaths(catalog), [
    'demo/poster.png',
    'demo/idle.webm',
    'demo/thinking.webm',
    'demo/working.webm',
    'demo/completed.webm',
  ]);
  assert.deepEqual(agentPetPresetsFromCatalog('abc', catalog), [
    {
      id: 'demo',
      name: 'Demo',
      poster: 'shotloom-plugin://abc/demo/poster.png',
      clips: {
        idle: 'shotloom-plugin://abc/demo/idle.webm',
        thinking: 'shotloom-plugin://abc/demo/thinking.webm',
        working: 'shotloom-plugin://abc/demo/working.webm',
        completed: 'shotloom-plugin://abc/demo/completed.webm',
      },
    },
  ]);
  assert.equal(isAgentPetCatalog({ pets: [] }), false);
  assert.equal(isAgentPetCatalog({ pets: [{ ...catalog.pets[0], poster: '../poster.png' }] }), false);
  assert.equal(isAgentPetCatalog({ pets: [{ ...catalog.pets[0], poster: 'demo/idle.webm' }] }), false);
  assert.equal(
    isAgentPetCatalog({ pets: [{ ...catalog.pets[0], clips: { ...clips, working: 'demo/working.mp4' } }] }),
    false,
  );
  assert.equal(isAgentPetCatalog({ pets: [catalog.pets[0], catalog.pets[0]] }), false);
});

test('仓库的 Agent 宠物插件声明与实际媒体文件一致', () => {
  const manifest = JSON.parse(readSource('creative-plugins/pets/manifest.json'));
  assert.equal(manifest.id, 'shotloom.pets');
  assert.equal(isAgentPetCatalog(manifest.agentPets), true);
  for (const path of agentPetCatalogPaths(manifest.agentPets)) {
    assert.equal(sourceExists(`creative-plugins/pets/ui/${path}`), true, path);
  }
});

test('创作包接受 Agent 宠物声明并拒绝缺失或非法媒体', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-pets-plugin-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  await mkdir(join(source, 'demo'), { recursive: true });
  await writeFile(join(source, 'demo/poster.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  for (const path of Object.values(clips)) await writeFile(join(source, path), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  const manifest = {
    id: 'shotloom.pets-demo',
    name: 'Pets demo',
    version: '1.0.0',
    api: 1,
    schema: 1,
    permissions: [],
    entries: {},
    agentPets: catalog,
  };
  const output = join(root, 'pets.slc');
  await packCreative(source, manifest, output);
  assert.deepEqual((await inspectCreative(output)).manifest.agentPets, catalog);
  await assert.rejects(
    packCreative(
      source,
      { ...manifest, agentPets: { pets: [{ ...catalog.pets[0], poster: 'missing.png' }] } },
      join(root, 'missing.slc'),
    ),
    /Invalid Agent pet catalog/,
  );
  await assert.rejects(
    packCreative(
      source,
      { ...manifest, agentPets: { pets: [{ ...catalog.pets[0], id: '../escape' }] } },
      join(root, 'bad.slc'),
    ),
    /Invalid Agent pet catalog/,
  );
});

test('内置宠物来自插件目录，未安装插件时不保留旧内置素材', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { setBuiltinAgentPets, getAgentPetLibrary } = await env.load('services/agentPetLibrary');
  assert.deepEqual(getAgentPetLibrary().pets, []);
  assert.equal(getAgentPetLibrary().visible, false);
  setBuiltinAgentPets(agentPetPresetsFromCatalog('digest', catalog));
  assert.equal(getAgentPetLibrary().pets[0].id, 'demo');
  assert.equal(getAgentPetLibrary().pets[0].poster, 'shotloom-plugin://digest/demo/poster.png');
  assert.equal(getAgentPetLibrary().selected, 'demo');
  assert.equal(getAgentPetLibrary().visible, false);
  setBuiltinAgentPets([]);
  assert.deepEqual(getAgentPetLibrary().pets, []);
});

test('宠物插件协议允许视频流式播放并支持 Range 请求，避免宠物退化成静止海报', () => {
  const main = readSource('electron/main.ts');
  assert.match(
    main,
    /scheme:\s*'shotloom-plugin'[\s\S]*?stream:\s*true/,
    'shotloom-plugin 需要 stream 权限，否则 Chromium 媒体管线会拒绝播放插件里的 webm 视频',
  );
  const handler = readSource('electron/ipc/commands/creative.ts');
  assert.match(handler, /protocol\.handle\('shotloom-plugin'/);
  assert.match(handler, /Accept-Ranges/);
  assert.match(handler, /Content-Range/);
  assert.match(handler, /status:\s*206/);
});
