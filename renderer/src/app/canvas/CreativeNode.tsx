import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Modal } from 'antd';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import { creativeNodePlugins, creativePlugins } from '../../store/creativePluginStore';
import { store } from '../../store/projectStore';
import { createCreativeHostSession } from '../../services/creativePluginHost';
import { recordCanvasHistory } from '../../store/canvasHistoryStore';
import { CreativeBoundary } from './CreativeBoundary';
import { creativeTask } from './creativeTasks';
import { publishCreativeMedia, publishCreativeGroup, publishCreativeLayers } from './creativeMedia';
import type { WorkflowNodeRenderer } from './WorkflowCanvas';

interface DocumentState {
  nodeType?: string;
  id: string;
  version: string;
  schema: number;
  revision: number;
  state: unknown;
}

export const CreativeNode: WorkflowNodeRenderer = (props) => {
  const document = props.node.creative as DocumentState | undefined;
  if (!document) return null;
  return (
    <CreativeBoundary id={document.id}>
      <CreativeSession {...props} pluginId={document.id} />
    </CreativeBoundary>
  );
};

type SessionProps = ComponentProps<WorkflowNodeRenderer> & { pluginId: string };

function CreativeSession(props: SessionProps) {
  const [expanded, setExpanded] = useState(false);
  const surface = useWorkbenchSurfaceRoot();
  const title = String(props.node.title || props.pluginId);
  return (
    <>
      <CreativeFrame {...props} workspace={false} setExpanded={setExpanded} />
      {expanded && (
        <Modal
          open
          title={title}
          footer={null}
          width="100%"
          getContainer={surface || false}
          style={{ top: 0, paddingBottom: 0, maxWidth: '100%' }}
          onCancel={() => setExpanded(false)}
        >
          <div style={{ height: 'calc(100dvh - 86px)' }}>
            <CreativeFrame {...props} workspace setExpanded={setExpanded} />
          </div>
        </Modal>
      )}
    </>
  );
}

function CreativeFrame({
  node,
  actions,
  inputRevision,
  pluginId,
  workspace,
  setExpanded,
}: SessionProps & {
  workspace: boolean;
  setExpanded: (expanded: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const session = useRef<ReturnType<typeof createCreativeHostSession> | null>(null);
  const revision = (node.creative as DocumentState).revision;
  const known = useRef(revision);
  useEffect(() => {
    if (known.current !== revision) port.current?.postMessage({ event: 'inputs' });
    known.current = revision;
  }, [revision]);
  const project = store.project;
  const nodeType = (node.creative as DocumentState).nodeType ?? '';
  const resolveEntry = () => {
    const registration = creativeNodePlugins().find(
      (item) => item.manifest.id === pluginId && item.node.id === nodeType,
    );
    if (!registration || !workspace) return registration?.url;
    const path = registration.manifest.entries.workspace;
    return path ? new URL(path, registration.url.split('/').slice(0, 3).join('/') + '/').href : undefined;
  };
  const entry = resolveEntry();
  const plugin = creativePlugins.records.find((item) => item.manifest.id === pluginId && item.enabled);
  useEffect(
    () => () => {
      port.current?.close();
      void session.current?.dispose();
      session.current = null;
    },
    [],
  );
  useEffect(() => {
    port.current?.postMessage({ event: 'inputs' });
  }, [inputRevision]);
  if (!entry || !plugin)
    return (
      <span role="alert">
        {pluginId}: {nodeType || 'node'} unavailable
      </span>
    );
  const { manifest, digest } = plugin;
  function connect() {
    const target = frame.current?.contentWindow;
    if (!target) return;
    port.current?.close();
    void session.current?.dispose();
    session.current = null;
    const { port1, port2 } = new MessageChannel();
    port.current = port1;
    function current(permission?: string) {
      const owner = project.nodes.find((item: { id: string }) => item.id === node.id);
      const data = owner?.creative as DocumentState | undefined;
      if (
        !frame.current?.isConnected ||
        port.current !== port1 ||
        store.project !== project ||
        owner?.archived ||
        data?.id !== pluginId ||
        (data.nodeType ?? '') !== nodeType ||
        resolveEntry() !== entry
      ) {
        throw new Error('Plugin session unavailable');
      }
      if (data.schema !== manifest.schema) throw new Error('Incompatible project schema');
      if (permission && !manifest.permissions.includes(permission))
        throw new Error(`Missing plugin permission: ${permission}`);
      return data;
    }
    const capabilities = createCreativeHostSession({
      nodeId: node.id,
      permissions: manifest.permissions,
      projectDirectory: () => store.projectDir ?? '',
      nativeExport: true,
      assertActive: () => {
        current();
      },
    });
    session.current = capabilities;
    async function handle(method: string, payload: Record<string, unknown>) {
      if (
        method.startsWith('storage.') ||
        method.startsWith('media.') ||
        method.startsWith('nativeExport.') ||
        method.startsWith('models.')
      ) {
        return capabilities.invoke(method, payload);
      }
      if (method === 'ui.expand' || method === 'ui.close') {
        current();
        if (!manifest.entries.workspace || workspace !== (method === 'ui.close'))
          throw new Error('Workspace unavailable');
        setExpanded(!workspace);
        return;
      }
      if (method.startsWith('tasks.')) {
        current('assets.create');
        return creativeTask(plugin!, actions, node.id, method, payload);
      }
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
        return images
          .filter((image) => image.url.startsWith('data:image/'))
          .map((image) => ({
            id: image.edgeId,
            name: image.name,
            dataUrl: image.url,
          }));
      }
      if (method === 'assets.publishGroup') {
        current('assets.create');
        return publishCreativeGroup(actions, node.id, payload, () => current('assets.create'));
      }
      if (method === 'assets.publishLayers') {
        current('assets.create');
        return publishCreativeLayers(actions, node.id, payload, () => current('assets.create'));
      }
      if (method === 'assets.publish') {
        current('assets.create');
        return publishCreativeMedia(actions, node.id, payload.dataUrl ?? payload.image);
      }
      throw new Error('Unknown SDK method');
    }
    port1.onmessage = async ({ data }) => {
      try {
        port1.postMessage({ id: data.id, result: await handle(data.method, data.payload) });
      } catch (error) {
        port1.postMessage({ id: data?.id, ...creativeError(error) });
      }
    };
    target.postMessage(
      {
        type: 'shotloom:connect',
        api: manifest.api ?? 1,
        nodeType,
        capabilities: creativeSessionCapabilities(manifest, workspace ? 'workspace' : 'node', {
          section: Boolean(actions.beginCreativeSection),
          nativeExport: true,
        }),
        surface: workspace ? 'workspace' : 'node',
        canExpand: !workspace && Boolean(manifest.entries.workspace),
      },
      `shotloom-plugin://${digest}`,
      [port2],
    );
  }
  return (
    <iframe
      className="nodrag nowheel"
      ref={frame}
      title={manifest.name}
      sandbox="allow-scripts allow-same-origin"
      style={{ border: 0, width: '100%', height: '100%', borderRadius: 'var(--canvas-node-radius)' }}
      src={entry}
      onLoad={connect}
    />
  );
}
import { creativeError, creativeSessionCapabilities } from '../../../../shared/creativeCapabilities';
