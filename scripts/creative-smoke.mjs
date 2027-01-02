import { build } from 'esbuild';
import electron from 'electron';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'shotloom-creative-'));
try {
  const outfile = join(root, 'smoke.cjs');
  await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'jsx',
      contents: `
      import { createRoot } from 'react-dom/client';
      import { CreativeNode } from './renderer/src/app/canvas/CreativeNode';
      const root = createRoot(document.body.appendChild(document.createElement('div')));
      const actions = {
        update(id, patch) {
          Object.assign(window.fixtureStore.project.nodes[0], patch);
          render();
        },
        async getDirectorIncomingImages() { return [{edgeId:'red', name:'red', url:window.output}]; }
      };
      function render() {
        root.render(<CreativeNode node={window.fixtureStore.project.nodes[0]} actions={actions} />);
      }
      render();
      export const dispose = () => root.unmount();
    `,
    },
    bundle: true,
    jsx: 'automatic',
    globalName: 'workspaceTest',
    outfile: join(root, 'workspace.js'),
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'workspace-fixture',
        setup(builder) {
          builder.onResolve(
            {
              filter:
                /\/(workbenchSurface|creativePluginStore|projectStore|canvasHistoryStore|CreativeBoundary|creativeTasks|creativeMedia|creativePluginHost)$/,
            },
            (args) =>
              args.importer.endsWith('/CreativeNode.tsx') ? { path: args.path, namespace: 'fixture' } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: `
        export const store = window.fixtureStore;
        export const creativePlugins = window.fixturePlugins;
        export const creativeNodePlugins = () => creativePlugins.records;
        export const CreativeBoundary = ({children}) => children;
        export const useWorkbenchSurfaceRoot = () => document.body;
        export function recordCanvasHistory() {}
        export function creativeTask() {}
        export function publishCreativeMedia() {}
        export function publishCreativeGroup() {}
        export function publishCreativeLayers() {}
        export function createCreativeHostSession() { return { storage: {}, media: {}, invoke: async () => { throw new Error('Unavailable') }, dispose: async () => {} }; }
      `,
          }));
        },
      },
    ],
  });
  await build({
    entryPoints: ['renderer/src/app/editor/openReel/isolatedEditor.ts'],
    bundle: true,
    format: 'iife',
    globalName: 'editorHost',
    outfile: join(root, 'controller.js'),
  });
  await build({
    entryPoints: ['scripts/creative-smoke.ts'],
    bundle: true,
    outfile,
    platform: 'node',
    external: ['electron'],
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(electron, [outfile, '--no-sandbox', ...process.argv.slice(2)], {
    env,
    stdio: 'inherit',
    timeout: 60000,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(root, { recursive: true, force: true });
}
