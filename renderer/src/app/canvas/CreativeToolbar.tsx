import { Modal } from 'antd';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { creativeToolbar } from '../../store/creativePluginStore';
import { subscribeDomain, getDomainRevision } from '../../store/domainReactivity';
import { store } from '../../store/projectStore';
import { desktopApi } from '../../services/desktopApi';
import { localMediaPath, selectedNodeMedia } from '../../utils/nodeMedia';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import { IconSymbol } from '../components/IconSymbol';
import type { WorkflowNodeActions } from './WorkflowCanvas';

type Props = { nodeId: string; scope: string; path: string; actions: WorkflowNodeActions; showLabels: boolean };

export function CreativeToolbar({ nodeId, scope, path, actions, showLabels }: Props) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const tools = creativeToolbar(scope);
  const [active, setActive] = useState('');
  const panel = tools.find(tool => tool.key === active);
  const surface = useWorkbenchSurfaceRoot();
  const port = useRef<MessagePort | null>(null);
  const project = store.project;
  useEffect(() => {
    if (!panel && active) setActive('');
    return () => port.current?.close();
  }, [active, panel?.key]);

  function connect(frame: HTMLIFrameElement) {
    if (!panel || !frame.contentWindow) return;
    port.current?.close();
    const { port1, port2 } = new MessageChannel();
    port.current = port1;
    const { plugin, key } = panel;
    const current = (permission: string) => {
      const node = project.nodes.find((item: { id: string }) => item.id === nodeId);
      if (!frame.isConnected || port.current !== port1 || project !== store.project || !node || node.archived ||
        localMediaPath(selectedNodeMedia(node)) !== path || !plugin.manifest.permissions.includes(permission) ||
        !creativeToolbar(scope).some(tool => tool.key === key)) throw new Error('Plugin session unavailable');
      return node;
    };
    port1.onmessage = async ({ data }) => {
      try {
        if (data.method === 'assets.inputs') {
          current('assets.read');
          const bytes = await desktopApi.file.readArrayBuffer(path);
          const node = current('assets.read');
          const media = selectedNodeMedia(node);
          const mime = String(media?.mimeType || media?.type || '');
          port1.postMessage({ id: data.id, result: [{ id: nodeId, type: scope, bytes,
            mime: mime.startsWith(`${scope}/`) ? mime : '', name: String(node.title || scope) }] }, [bytes]);
        } else if (data.method === 'assets.publish') {
          current('assets.create');
          const image = data.payload?.image;
          if (typeof image !== 'string' || !image.startsWith('data:image/png;base64,iVBORw0KGgo')) throw new Error('Expected PNG');
          const receipt = await actions.exportDirectorAsset(nodeId, image, `output-${crypto.randomUUID()}.png`, 'image');
          if (!receipt) throw new Error('Output registration failed');
          port1.postMessage({ id: data.id, result: { nodeId: receipt.nodeId } });
        } else if (data.method === 'ui.close') setActive('');
        else throw new Error('Unsupported toolbar operation');
      } catch (error) { port1.postMessage({ id: data?.id, error: String(error) }); }
    };
    const style = getComputedStyle(frame);
    frame.contentWindow.postMessage({ type: 'shotloom:connect', api: 1, theme: {
      surface: style.getPropertyValue('--surface'), text: style.color, font: style.fontFamily,
      line: style.getPropertyValue('--line-solid'), radius: style.getPropertyValue('--canvas-node-radius'),
    } }, `shotloom-plugin://${plugin.digest}`, [port2]);
  }

  return <>
    {tools.map(tool => <button key={tool.key} type="button" title={tool.title} aria-label={tool.title}
      onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); setActive(tool.key); }}>
      {tool.icon ? <img alt="" width={16} height={16} src={`shotloom-plugin://${tool.plugin.digest}/${tool.icon}`} />
        : <IconSymbol name="blocks" />}
      {showLabels && <span>{tool.title}</span>}
    </button>)}
    {panel && <Modal open centered footer={null} width={680} title={panel.title} getContainer={surface || false}
      onCancel={() => setActive('')}>
      <iframe title={panel.title} sandbox="allow-scripts allow-same-origin" className="nodrag nowheel"
        style={{ display: 'block', border: 0, width: '100%', height: 'min(60vh, 480px)' }}
        src={`shotloom-plugin://${panel.plugin.digest}/${panel.entry}`} onLoad={event => connect(event.currentTarget)} />
    </Modal>}
  </>;
}
