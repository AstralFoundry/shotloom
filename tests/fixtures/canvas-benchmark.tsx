import React, { Profiler, useCallback, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { App, Button, ConfigProvider, Modal } from 'antd';
import {
  WorkflowCanvas,
  type WorkflowNodeData,
  type WorkflowNodeActions,
  type WorkflowCanvasController,
  type WorkflowNodeRenderer,
} from '../../renderer/src/app/canvas/WorkflowCanvas';
import { GenerationNode } from '../../renderer/src/app/canvas/GenerationNode';
import { ProjectSnapshotCanvas } from '../../renderer/src/app/components/ProjectSnapshotCanvas';
import { useEditorMount } from '../../renderer/src/app/editor/openReel/useEditorMount';
import film from '../../web/assets/film.mp4?url';
import '../../renderer/styles/tokens.css';
import '../../renderer/styles/canvas.css';
import '../../renderer/styles/creation-canvas.css';
import '../../creative-plugins/editor/ui/layout.css';

const count = new URLSearchParams(location.search).get('nodes') === '1000' ? 1000 : 200;
const viewport = { x: 30, y: 40, zoom: 0.65 };
const image = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="350" height="240"><rect width="350" height="240" fill="#506c85"/><circle cx="180" cy="110" r="70" fill="#dbbe78"/></svg>')}`;
const initial: WorkflowNodeData[] = Array.from({ length: count }, (_, i) => {
  const media =
    i % 3 === 1
      ? { resourceType: 'image', url: image }
      : i % 60 === 2
        ? { resourceType: 'video', url: new URL(film, location.href).href }
        : null;
  return {
    id: `n${i}`,
    type: i === 3 ? 'clipStudio' : i % 3 === 0 ? 'textGeneration' : i % 3 === 1 ? 'imageGeneration' : 'videoGeneration',
    title: `Shot ${i}`,
    prompt: `Scene ${i}`,
    textContent: `Scene ${i}\n${'A quiet landscape. '.repeat(30)}`,
    status: 'idle',
    x: (i % 20) * 420,
    y: Math.floor(i / 20) * 580 + (i % 3) * 30,
    selected: i < 3,
    generatedOutputs: media ? [{ ...media, id: `out${i}`, selected: true }] : [],
  };
});
const edges = initial.slice(1).map((node, i) => ({ id: `e${i}`, source: initial[i].id, target: node.id }));
// Exercise the real detached timeline mount without loading a media engine.
const ClipMountProbe: WorkflowNodeRenderer = ({ node }) => {
  const { mount } = useEditorMount(document.body, node.id, false, false);
  return (
    <div data-clip-node-id={node.id} style={{ width: '100%', height: '100%' }}>
      {createPortal(
        <section data-clip-probe style={{ background: 'var(--surface)' }}>
          Timeline mount
        </section>,
        mount,
      )}
    </div>
  );
};
const renderers = {
  textGeneration: GenerationNode,
  imageGeneration: GenerationNode,
  videoGeneration: GenerationNode,
  clipStudio: ClipMountProbe,
};
const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const round = (value: number) => Math.round(value * 100) / 100;
const steps = 60;
const longFrameMs = 33.3;
const settleMs = 350;
type Gesture = 'pan' | 'zoom' | 'multiDrag';
const gestures: Gesture[] = ['multiDrag', 'zoom', 'pan'];

function element<E extends Element>(scope: ParentNode, selector: string): E {
  const result = scope.querySelector<E>(selector);
  if (!result) throw new Error(`Benchmark target missing: ${selector}`);
  return result;
}

function summarize(intervals: number[]) {
  const sorted = [...intervals].sort((a, b) => a - b);
  const percentile = (p: number) => (sorted.length ? round(sorted[Math.ceil(sorted.length * p) - 1]) : null);
  return {
    frames: sorted.length,
    frameP50Ms: percentile(0.5),
    frameP95Ms: percentile(0.95),
    longFrames: sorted.filter((ms) => ms > longFrameMs).length,
  };
}

function mouse(target: EventTarget, type: string, x: number, y: number) {
  target.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type === 'mouseup' ? 0 : 1,
    }),
  );
}

async function measure(
  host: HTMLElement,
  gesture: Gesture,
  commits: number[],
  readNodes: () => WorkflowNodeData[],
  readMoves: () => number,
) {
  const pane = element(host, '.react-flow__pane');
  const camera = element<HTMLElement>(host, '.react-flow__viewport');
  const paneBounds = pane.getBoundingClientRect();
  const edgeCount = () => host.querySelectorAll('.react-flow__edge').length;
  const mountedCount = () => host.querySelectorAll('.react-flow__node').length;
  const visibleEdgesStart = edgeCount();
  const mountedStart = mountedCount();
  const canvas = element(host, '.react-workflow-canvas');
  const cameraStart = camera.style.transform;
  let cameraChanged = false;
  const movesStart = readMoves();
  const selection = readNodes().filter((node) => node.selected);
  const dragNode = gesture === 'multiDrag' ? element(host, `.react-flow__node[data-id="${selection[0]?.id}"]`) : null;
  const dragBounds = dragNode?.getBoundingClientRect();
  const x = dragBounds ? dragBounds.left + dragBounds.width / 2 : paneBounds.left + paneBounds.width / 2;
  const y = dragBounds ? dragBounds.top + dragBounds.height / 2 : paneBounds.top + paneBounds.height / 2;
  const intervals: number[] = [];
  let previous = await frame();
  commits.length = 0;
  if (dragNode) mouse(dragNode, 'mousedown', x, y);
  for (let i = 1; i <= steps; i++) {
    if (dragNode) mouse(window, 'mousemove', x + i * 2, y + i);
    else
      pane.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: gesture === 'zoom',
          deltaX: gesture === 'pan' ? 16 : 0,
          deltaY: gesture === 'pan' ? 12 : i <= steps / 2 ? 8 : -8,
          clientX: x,
          clientY: y,
        }),
      );
    const next = await frame();
    intervals.push(next - previous);
    cameraChanged ||= camera.style.transform !== cameraStart;
    previous = next;
  }
  const visibleEdgesActiveEnd = edgeCount();
  const activeCommits = commits.length;
  if (dragNode) mouse(window, 'mouseup', x + steps * 2, y + steps);
  const settling: number[] = [];
  // Keep measuring through the deferred edge/preview update and drag release.
  const until = previous + settleMs;
  let drainFrames = 0;
  while (drainFrames < 3) {
    const next = await frame();
    settling.push(next - previous);
    previous = next;
    // If a long frame crosses the deadline, still let queued wheel/React work paint.
    if (next >= until && !canvas.hasAttribute('data-interacting')) drainFrames++;
    else drainFrames = 0;
  }
  const moved = new Map(readNodes().map((node) => [node.id, node]));
  const movedSelected = selection.filter(
    (node) => node.x !== moved.get(node.id)?.x || node.y !== moved.get(node.id)?.y,
  ).length;
  if (mountedStart !== count || mountedCount() !== count) throw new Error('Node mount count changed');
  if (dragNode && (movedSelected !== selection.length || movedSelected < 2 || readMoves() - movesStart !== 1)) {
    throw new Error(`Multi-drag did not move the whole selection in one commit (${movedSelected}/${selection.length})`);
  }
  if (!dragNode && !cameraChanged) throw new Error(`${gesture} did not move the viewport`);
  return {
    gesture,
    active: summarize(intervals),
    settle: summarize(settling),
    activeCommits,
    settleCommits: commits.length - activeCommits,
    reactTotalMs: round(commits.reduce((a, b) => a + b, 0)),
    visibleEdgesStart,
    visibleEdgesActiveEnd,
    visibleEdgesSettled: edgeCount(),
    moveCommits: readMoves() - movesStart,
    movedSelected,
  };
}

function Benchmark() {
  const [nodes, setNodes] = useState(initial);
  const [history, setHistory] = useState<WorkflowNodeData[][]>([]);
  const [preview, setPreview] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const latestNodes = useRef(nodes);
  latestNodes.current = nodes;
  const commits = useRef<number[]>([]);
  const moves = useRef(0);
  const onReady = useCallback(() => setReady(true), []);
  const controller = useMemo<WorkflowCanvasController>(
    () => ({
      moveNodes(positions) {
        const current = latestNodes.current;
        const byId = new Map(positions.map((position) => [position.id, position]));
        moves.current++;
        setHistory((stack) => [...stack, current]);
        setNodes(current.map((node) => (byId.has(node.id) ? { ...node, ...byId.get(node.id) } : node)));
      },
      selectNodes(ids) {
        const selected = new Set(ids);
        setNodes((current) =>
          current.map((node) =>
            Boolean(node.selected) === selected.has(node.id) ? node : { ...node, selected: selected.has(node.id) },
          ),
        );
      },
      selectEdge() {},
      connect() {},
      saveViewport() {},
      createNodeAt() {},
      createArtifactNodeAt() {},
      deleteSelection() {},
    }),
    [],
  );
  const actions = useMemo(
    () =>
      new Proxy(
        { select: (id: string) => controller.selectNodes([id]), listReferenceCandidates: () => [] },
        { get: (target, key) => target[key as keyof typeof target] || (() => {}) },
      ) as unknown as WorkflowNodeActions,
    [controller],
  );
  async function run() {
    const root = host.current;
    if (!root) return;
    setBusy(true);
    setResult('Measuring…');
    try {
      await wait(settleMs);
      const workload = {
        nodes: count,
        edges: edges.length,
        width: root.clientWidth,
        height: root.clientHeight,
        longFrameMs,
        images: root.querySelectorAll('.work-preview img').length,
        videos: root.querySelectorAll('.work-preview video').length,
      };
      const results = [];
      for (const gesture of gestures)
        results.push(
          await measure(
            root,
            gesture,
            commits.current,
            () => latestNodes.current,
            () => moves.current,
          ),
        );
      setResult(JSON.stringify({ ...workload, results }));
    } catch (error) {
      setResult(String(error));
    } finally {
      setBusy(false);
      // A repeat uses a fresh canvas and exactly the same positions/viewport.
      setReady(false);
      setHistory([]);
      setNodes(initial);
      setVersion((value) => value + 1);
    }
  }
  return (
    <>
      <div style={{ height: 54, display: 'flex', gap: 12, alignItems: 'center' }}>
        <Button disabled={!ready || busy} onClick={run}>
          Measure pan, zoom and multi-drag
        </Button>
        <Button
          disabled={busy || !history.length}
          onClick={() => {
            setNodes(history.at(-1)!);
            setHistory(history.slice(0, -1));
          }}
        >
          Undo
        </Button>
        <Button disabled={busy} onClick={() => setPreview(true)}>
          Preview snapshot
        </Button>
        <a href="?nodes=200">200 nodes</a>
        <a href="?nodes=1000">1000 nodes</a>
        <span>Scene: {count}</span>
      </div>
      <div ref={host} style={{ height: 'calc(100vh - 120px)' }}>
        <Profiler id="canvas" onRender={(_id, _phase, duration) => commits.current.push(duration)}>
          <WorkflowCanvas
            key={version}
            nodes={nodes}
            edges={edges}
            viewport={viewport}
            renderers={renderers}
            nodeActions={actions}
            controller={controller}
            onReady={onReady}
          />
        </Profiler>
      </div>
      <output aria-label="Benchmark result" style={{ fontSize: 12 }}>
        {result}
      </output>
      <Modal open={preview} onCancel={() => setPreview(false)} footer={null} width={1000} destroyOnHidden>
        {preview && <ProjectSnapshotCanvas payload={{ nodes: initial, edges }} />}
      </Modal>
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <ConfigProvider>
    <App>
      <Benchmark />
    </App>
  </ConfigProvider>,
);
