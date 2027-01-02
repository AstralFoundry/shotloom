// Run from the repository root: node tests/fixtures/canvas-benchmark.mjs [baseline-git-ref]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { performance } from 'node:perf_hooks';

const file = 'renderer/src/app/canvas/canvasEdgeCulling.ts';
const repo = new URL('../../', import.meta.url);
const current = await import(new URL(file, repo));
const baselineSource = process.argv[2]
  ? execFileSync('git', ['show', `${process.argv[2]}:${file}`], { cwd: repo, encoding: 'utf8' })
  : null;
const baseline = baselineSource
  ? await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(baselineSource)).toString('base64')}`)
  : current;
if (baselineSource && typeof baseline.visibleCanvasEdgeIds !== 'function') {
  throw new Error('Use a baseline revision from before createCanvasEdgeQuery.');
}

function workload(count) {
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    x: (i % 20) * 420,
    y: Math.floor(i / 20) * 580 + (i % 3) * 30,
    width: 350,
    height: 240,
  }));
  const edges = nodes.slice(1).map((node, i) => ({ id: `e${i}`, source: nodes[i].id, target: node.id, pinned: i < 3 }));
  const camera = Array.from({ length: 60 }, (_, i) => ({
    x: -20 * i,
    y: -12 * i,
    zoom: 0.65 + (i < 30 ? i : 60 - i) * 0.008,
    width: 1200,
    height: 680,
  }));
  return { nodes, edges, camera };
}

function oldQuery({ nodes, edges }) {
  return (viewport) => {
    const ids = baseline.visibleCanvasEdgeIds(edges, nodes, viewport, 320);
    return edges.filter((edge) => edge.pinned || ids.has(edge.id));
  };
}

function stats(make, { camera }, rebuild) {
  const query = make();
  const sample = () => {
    const start = performance.now();
    let visible = 0;
    for (let pass = 0; pass < 50; pass++) {
      const run = rebuild ? make() : query;
      for (const viewport of camera) visible += run(viewport).length;
    }
    return { ms: performance.now() - start, visible };
  };
  sample();
  const samples = Array.from({ length: 7 }, sample).sort((a, b) => a.ms - b.ms);
  return {
    medianMs: Number(samples[3].ms.toFixed(2)),
    queries: 50 * camera.length,
    visibleChecksum: samples[3].visible,
  };
}

for (const count of [200, 1000]) {
  const graph = workload(count);
  const old = () => oldQuery(graph);
  const results = { nodes: count };
  if (baseline.visibleCanvasEdgeIds) results.baseline = stats(old, graph, false);
  if (current.createCanvasEdgeQuery) {
    const optimized = () => current.createCanvasEdgeQuery(graph.edges, graph.nodes, (edge) => edge.pinned, 320);
    const newResults = graph.camera.map(optimized());
    if (baseline.visibleCanvasEdgeIds) assert.deepEqual(newResults, graph.camera.map(old()));
    results.reusedResults = newResults.filter((result, i) => i > 0 && result === newResults[i - 1]).length;
    results.optimized = stats(optimized, graph, false);
    results.optimizedRebuildEverySweep = stats(optimized, graph, true);
  }
  console.log(JSON.stringify(results));
}
