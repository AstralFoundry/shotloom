import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { modelProcessingCapabilities, pluginCapabilityErrors } from '../shared/pluginCapabilities.ts';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

for (const folder of ['vendor.starrouter', 'defaults/vendor.fal']) {
  const manifest = JSON.parse(readFileSync(`plugin-packages/${folder}/manifest.json`, 'utf8'));
  const runtime = await import(`../plugin-packages/${folder}/runtime/index.mjs`);
  for (const capability of modelProcessingCapabilities(manifest).filter(
    (mode) => mode.capability === 'audio.stemSeparation',
  )) {
    test(`${manifest.name} ${capability.name} 分轨请求与多轨回执`, async (context) => {
      assert.deepEqual(pluginCapabilityErrors(manifest), []);
      const source = { type: 'audio', url: 'https://example.com/mix.mp3' };
      const contract = {
        capability,
        operation: manifest.protocols.find((item) => item.id === capability.operation),
        inputs: { source: [source] },
        parameters: { prompt: 'rain', output_format: 'wav' },
      };
      const config = { baseUrl: 'https://example.com', apiKey: 'test' };
      const tracks = ['speaker', 'bgm'].map((type) => ({ type, url: `https://example.com/${type}.wav` }));
      context.mock.method(globalThis, 'fetch', async (url, options) => {
        if (options.method === 'POST') {
          const body = JSON.parse(options.body);
          assert.equal(body.output_format, 'wav');
          if (folder === 'vendor.starrouter') {
            assert.equal(body.content[1].role, 'separate_audio');
            assert.equal(body.content[1].audio_url.url, source.url);
            assert.equal(body.model, 'doubao-seed-audio-1-5-261128');
            return Response.json({ content: { audios: tracks } });
          }
          assert.equal(body.audio_url, source.url);
          assert.equal(body.prompt, 'rain');
          return Response.json({ request_id: 'stem-id' });
        }
        if (String(url).endsWith('/status')) return Response.json({ status: 'COMPLETED' });
        return Response.json(
          capability.id === 'sam-stems'
            ? { target: tracks[0], residual: tracks[1] }
            : { stems: tracks.map((audio) => ({ audio, type: audio.type })) },
        );
      });
      let result = await runtime.submit({ processingContract: contract }, { config });
      if (result.status === 'queued')
        result = await runtime.poll({ processingContract: contract, remoteTaskId: result.remoteTaskId }, { config });
      assert.deepEqual(
        result.result.outputs.stems.map((file) => file.metadata.stem.type),
        capability.id === 'sam-stems' ? ['target', 'residual'] : ['speaker', 'bgm'],
      );
    });
  }
}

test('分轨支持本地视频，音轨独立归组且不把原视频作为生成输入', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true, includeStarrouter: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { desktopApi } = await env.load('services/desktopApi');
  const { preparePluginAction } = await env.load('domain/provider/plugins/PluginCapabilities');
  const { archiveGeneratedOutput } = await env.load('services/generatedResultArchive');
  const source = { id: 'video', type: 'videoGeneration', filePath: '/movie.mp4' };
  const section = { id: 'group', type: 'canvasSection', x: 900, y: 120, canvasWidth: 414, canvasHeight: 420 };
  store.project.nodes = [source, section];
  store.project.edges = [];
  const prepared = preparePluginAction(
    { key: 'plugin:vendor.starrouter:seed-audio-stems', connectionId: 'starrouter', inputs: { source: [source.id] } },
    store.project,
  );
  assert.equal(prepared.ready, true, prepared.errors.join('; '));
  assert.equal(prepared.contract.inputs.source[0].type, 'video');
  context.mock.method(desktopApi.file, 'downloadUrlToProject', async (url) => ({
    path: `/sample/${url.split('/').at(-1)}`,
  }));
  const task = { id: 'task', layerSectionId: section.id, requestPayload: { processingContract: prepared.contract } };
  const files = ['speaker', 'sfx'].map((type) => ({
    url: `https://example.com/${type}.wav`,
    resourceType: 'audio',
    mimeType: 'audio/wav',
    metadata: { stem: { type } },
  }));
  const { resultNodes } = await archiveGeneratedOutput({
    project: store.project,
    task,
    output: { files },
    node: { type: 'pluginProcessing', id: 'processing', title: 'Seed Audio' },
  });
  assert.deepEqual(
    resultNodes.map((node) => node.audioStem.type),
    ['speaker', 'sfx'],
  );
  assert.ok(resultNodes.every((node) => node.type === 'audioGeneration' && node.canvasSectionId === section.id));
  assert.ok(store.project.edges.every((edge) => edge.data.skipTaskInput));
});
