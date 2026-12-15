import { useEffect, useRef, type ComponentProps } from 'react';
import { creativeEntry, creativePlugins } from '../../store/creativePluginStore';
import { store } from '../../store/projectStore';
import { recordCanvasHistory } from '../../store/canvasHistoryStore';
import { CreativeBoundary } from './CreativeBoundary';
import type { WorkflowNodeRenderer } from './WorkflowCanvas';

interface DocumentState {
  id: string;
  version: string;
  schema: number;
  revision: number;
  state: unknown;
}

export const CreativeNode: WorkflowNodeRenderer = props => {
  const document = props.node.creative as DocumentState | undefined;
  if (!document) return null;
  return <CreativeBoundary id={document.id}>
    <CreativeFrame {...props} pluginId={document.id} />
  </CreativeBoundary>;
};

function CreativeFrame({ node, actions, inputRevision, pluginId }: ComponentProps<WorkflowNodeRenderer> & { pluginId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const revision = (node.creative as DocumentState).revision;
  const known = useRef(revision);
  useEffect(() => {
    if (known.current !== revision) port.current?.postMessage({ event: 'inputs' });
    known.current = revision;
  }, [revision]);
  const project = store.project;
  const entry = creativeEntry(pluginId, 'node');
  const plugin = creativePlugins.records.find(item => item.manifest.id === pluginId && item.enabled);
  useEffect(() => () => port.current?.close(), []);
  useEffect(() => { port.current?.postMessage({ event: 'inputs' }); }, [inputRevision]);
  if (!entry || !plugin) return null;
  const { manifest, digest } = plugin;
  function connect() {
    const target = frame.current?.contentWindow;
    if (!target) return;
    port.current?.close();
    const { port1, port2 } = new MessageChannel();
    port.current = port1;
    function current(permission: string) {
      const owner = project.nodes.find((item: { id: string }) => item.id === node.id);
      const data = owner?.creative as DocumentState | undefined;
      if (!frame.current?.isConnected || port.current !== port1 || store.project !== project || owner?.archived ||
        data?.id !== pluginId || creativeEntry(pluginId, 'node') !== entry || !manifest.permissions.includes(permission)) {
        throw new Error('Plugin session unavailable');
      }
      if (data.schema !== manifest.schema) throw new Error('Incompatible project schema');
      return data;
    }
    async function handle(method: string, payload: Record<string, unknown>) {
      if (method === 'project.load') return JSON.parse(JSON.stringify(current('project.storage')));
      if (method === 'project.save') {
        const previous = current('project.storage');
        if (payload.revision !== previous.revision) throw new Error('Project changed; reload before saving');
        const state = JSON.parse(JSON.stringify(payload.state));
        const revision = previous.revision + 1;
        known.current = revision;
        recordCanvasHistory(manifest.name);
        actions.update(node.id, { creative: { ...previous, version: manifest.version, revision, state } });
        return revision;
      }
      if (method === 'assets.inputs') {
        current('assets.read');
        const images = await actions.getDirectorIncomingImages(node.id);
        current('assets.read');
        return images.filter(image => image.url.startsWith('data:image/')).map(image => ({
          id: image.edgeId, name: image.name, dataUrl: image.url,
        }));
      }
      if (method === 'assets.publish') {
        current('assets.create');
        if (typeof payload.image !== 'string' || !payload.image.startsWith('data:image/png;base64,iVBORw0KGgo')) {
          throw new Error('Expected PNG');
        }
        const receipt = await actions.exportDirectorAsset(node.id, payload.image, `output-${crypto.randomUUID()}.png`, 'image');
        if (!receipt?.nodeId) throw new Error('Unable to save image');
        return { nodeId: receipt.nodeId };
      }
      throw new Error('Unknown SDK method');
    }
    port1.onmessage = async ({ data }) => {
      try { port1.postMessage({ id: data.id, result: await handle(data.method, data.payload) }); }
      catch (error) { port1.postMessage({ id: data?.id, error: String(error) }); }
    };
    target.postMessage({ type: 'shotloom:connect', api: 1 }, `shotloom-plugin://${digest}`, [port2]);
  }
  return <iframe className="nodrag nowheel" ref={frame} title={manifest.name} sandbox="allow-scripts allow-same-origin"
    style={{ border: 0, width: '100%', height: '100%', borderRadius: 'var(--canvas-node-radius)' }}
    src={entry} onLoad={connect} />;
}
