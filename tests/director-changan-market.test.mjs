import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

test('长安市集随应用构建，保存为独立、可重复添加的戏段', async () => {
  const env = await createRendererEnv();
  try {
    const root = 'shotloom-director-desk/src/core';
    const { createScene } = await env.loadVendor(`${root}/scene-templates.ts`);
    const { addDocumentScene, instantiateScenePreset, projectForScene, readSceneDocument } = await env.loadVendor(
      `${root}/scenes/sequence-project.ts`,
    );
    const { findAsset } = await env.loadVendor(`${root}/asset-catalog.ts`);
    const asset = new URL(
      '../vendor/shotloom-director-desk/public/presets/changan-market.director.json',
      import.meta.url,
    );
    const preset = JSON.parse(await readFile(asset, 'utf8'));
    const template = structuredClone(preset);
    const original = readSceneDocument(createScene());
    const first = addDocumentScene(original, instantiateScenePreset(preset), '长安市集', 'market-first');
    const second = addDocumentScene(first, instantiateScenePreset(preset), '长安市集', 'market-second');
    assert.deepEqual(preset, template);
    const reopened = readSceneDocument(JSON.parse(JSON.stringify(second)));
    const market = projectForScene(reopened, 'market-first');
    assert.deepEqual(reopened.scenes[0], original.scenes[0]);
    assert.equal(reopened.activeSceneId, 'market-second');
    assert.equal(reopened.resources.length, 0);
    const ids = new Set(market.entities.map((entity) => entity.id));
    assert.equal(ids.size, market.entities.length);
    assert.ok(projectForScene(reopened).entities.every((entity) => !ids.has(entity.id)));
    assert.equal(market.entities.filter((entity) => entity.asset === 'building-shop').length, 34);
    assert.equal(
      market.entities.reduce(
        (total, entity) => total + (entity.kind === 'crowd' ? entity.count : Number(entity.kind === 'actor')),
        0,
      ),
      162,
    );
    assert.deepEqual(
      market.cuts.map((cut) => cut.time),
      [0, 7, 16],
    );
    assert.ok(
      market.cuts.every((cut) =>
        market.entities.some((entity) => entity.kind === 'camera' && entity.id === cut.cameraId),
      ),
    );
    for (const entity of market.entities) {
      if (entity.kind === 'camera') assert.ok(entity.camera);
      else assert.ok(findAsset(entity.asset), `missing asset: ${entity.asset}`);
    }
  } finally {
    await env.dispose();
  }
});
