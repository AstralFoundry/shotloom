import { Drawer, Modal } from 'antd';
import { publishCreativeMedia, publishCreativeGroup, publishCreativeLayers } from './creativeMedia';
import { creativeTask, restoreCreativeTasks } from './creativeTasks';
import { registerCreativeShortcuts } from './creativeShortcuts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { creativePlugins, creativeToolbar } from '../../store/creativePluginStore';
import { subscribeDomain, getDomainRevision } from '../../store/domainReactivity';
import { store } from '../../store/projectStore';
import { desktopApi } from '../../services/desktopApi';
import { createCreativeHostSession } from '../../services/creativePluginHost';
import { mediaSourcePath as localMediaPath, selectedNodeMedia } from '../../utils/nodeMedia';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import { IconSymbol } from '../components/IconSymbol';
import { t } from '@/i18n';
import type { WorkflowNodeActions } from './WorkflowCanvas';

type Props = {
  nodeId: string;
  scope: string;
  path: string;
  actions: WorkflowNodeActions;
  showLabels: boolean;
  menuKey?: string;
  onClose?: () => void;
  /** 面板宿主模式：按钮由节点工具条统一排序渲染。 */
  renderButtons?: boolean;
  activeKey?: string;
  onActiveChange?: (key: string) => void;
};

export function CanvasCreativeToolbar({ actions }: Pick<Props, 'actions'>) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  useEffect(() => {
    if (creativePlugins.ready) {
      void restoreCreativeTasks(actions).catch((error) =>
        actions.notify(t('canvas.creative.taskReadFailed', { error: String(error) })),
      );
    }
  }, [store.project, store.projectDir, creativePlugins.ready, creativePlugins.records]);
  if (!creativeToolbar('canvas').length) return null;
  const selected = store.project.nodes.find((item: { id: string }) => item.id === store.selectedNodeId);
  const path = localMediaPath(selectedNodeMedia(selected));
  return (
    <div className="creative-top-tools" role="toolbar">
      <CreativeToolbar
        key={`${store.project.id}:${selected?.id}:${path}`}
        nodeId={selected?.id ?? ''}
        scope="canvas"
        path={path}
        actions={actions}
        showLabels
      />
    </div>
  );
}

export function CreativeToolbar({
  nodeId,
  scope,
  path,
  actions,
  showLabels,
  menuKey,
  onClose,
  renderButtons = true,
  activeKey,
  onActiveChange,
}: Props) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const location = menuKey ? 'contextMenu' : 'toolbar';
  const tools = creativeToolbar(scope, location);
  const [localActive, setLocalActive] = useState(menuKey ?? '');
  const controlled = activeKey !== undefined && onActiveChange !== undefined;
  const active = menuKey ?? (controlled ? activeKey : localActive);
  const setActive = (key: string) => {
    if (controlled) onActiveChange(key);
    else setLocalActive(key);
  };
  const panel = tools.find((tool) => tool.key === active);
  const surface = useWorkbenchSurfaceRoot();
  const port = useRef<MessagePort | null>(null);
  const session = useRef<ReturnType<typeof createCreativeHostSession> | null>(null);
  const project = store.project;
  useEffect(() => {
    if (!panel && active) setActive('');
    if (!panel && menuKey) onClose?.();
    return () => {
      port.current?.close();
      void session.current?.dispose();
      session.current = null;
    };
  }, [active, panel?.key, menuKey, path, project]);

  useEffect(() => {
    if (menuKey || active || !tools.some((tool) => tool.shortcut)) return;
    return registerCreativeShortcuts({
      tools,
      eligible: () => scope === 'canvas' || nodeId === store.selectedNodeId,
      open: setActive,
    });
  }, [active, menuKey, nodeId, scope, tools]);

  function connect(frame: HTMLIFrameElement) {
    if (!panel || !frame.contentWindow) return;
    port.current?.close();
    void session.current?.dispose();
    session.current = null;
    const { port1, port2 } = new MessageChannel();
    port.current = port1;
    const { plugin, key } = panel;
    const current = (permission?: string) => {
      const node = project.nodes.find((item: { id: string }) => item.id === nodeId);
      if (
        !frame.isConnected ||
        port.current !== port1 ||
        project !== store.project ||
        ((!node || node.archived) && (scope !== 'canvas' || nodeId)) ||
        (scope === 'canvas' && (store.selectedNodeId || '') !== nodeId) ||
        localMediaPath(selectedNodeMedia(node)) !== path ||
        !creativeToolbar(scope, location).some((tool) => tool.key === key)
      )
        throw new Error('Plugin session unavailable');
      if (permission && !plugin.manifest.permissions.includes(permission))
        throw new Error(`Missing plugin permission: ${permission}`);
      return node;
    };
    const capabilities = createCreativeHostSession({
      nodeId,
      permissions: plugin.manifest.permissions,
      projectDirectory: () => store.projectDir ?? '',
      nativeExport: desktopApi.platform !== 'browser',
      assertActive: () => {
        if (!current()) throw new Error('Plugin node unavailable');
      },
    });
    session.current = capabilities;
    port1.onmessage = async ({ data }) => {
      try {
        if (
          data.method.startsWith('storage.') ||
          data.method.startsWith('media.') ||
          data.method.startsWith('nativeExport.') ||
          data.method.startsWith('models.')
        ) {
          port1.postMessage({ id: data.id, result: await capabilities.invoke(data.method, data.payload ?? {}) });
        } else if (data.method.startsWith('tasks.')) {
          current('assets.create');
          const sources =
            scope === 'canvas' && plugin.manifest.permissions.includes('assets.read')
              ? creativeSelection(project, nodeId)
              : undefined;
          port1.postMessage({
            id: data.id,
            result: await creativeTask(plugin, actions, nodeId, data.method, data.payload, undefined, sources),
          });
        } else if (data.method === 'assets.inputs' || (scope === 'canvas' && data.method === 'assets.selection')) {
          if (!plugin.manifest.permissions.includes('assets.read'))
            throw new Error('Missing plugin permission: assets.read');
          current();
          const ids = data.method === 'assets.selection' ? creativeSelection(project, nodeId) : [nodeId];
          const result = await readCreativeInputs(project, ids, () => current());
          port1.postMessage(
            { id: data.id, result },
            result.flatMap((input) => ('bytes' in input && input.bytes ? [input.bytes] : [])),
          );
        } else if (data.method === 'assets.publishGroup') {
          current('assets.create');
          const result = await publishCreativeGroup(actions, nodeId, data.payload, () => current('assets.create'));
          port1.postMessage({ id: data.id, result });
        } else if (data.method === 'assets.publishLayers') {
          current('assets.create');
          const result = await publishCreativeLayers(actions, nodeId, data.payload, () => current('assets.create'));
          port1.postMessage({ id: data.id, result });
        } else if (data.method === 'assets.publish') {
          current('assets.create');
          const result = await publishCreativeMedia(actions, nodeId, data.payload?.dataUrl ?? data.payload?.image);
          port1.postMessage({ id: data.id, result });
        } else if (data.method === 'ui.close') setActive('');
        else throw new Error('Unsupported toolbar operation');
      } catch (error) {
        port1.postMessage({ id: data?.id, ...creativeError(error) });
      }
    };
    const style = getComputedStyle(frame);
    frame.contentWindow.postMessage(
      {
        type: 'shotloom:connect',
        api: plugin.manifest.api ?? 1,
        capabilities: creativeSessionCapabilities(plugin.manifest, 'panel', {
          section: Boolean(actions.beginCreativeSection),
          nativeExport: desktopApi.platform !== 'browser',
          selection: scope === 'canvas',
        }),
        theme: {
          surface: style.getPropertyValue('--surface'),
          text: style.color,
          font: style.fontFamily,
          line: style.getPropertyValue('--line-solid'),
          radius: style.getPropertyValue('--canvas-node-radius'),
        },
      },
      `shotloom-plugin://${plugin.digest}`,
      [port2],
    );
  }

  const side = panel?.surface === 'left' || panel?.surface === 'right' ? panel.surface : undefined;
  const fullscreen = panel?.surface === 'workspace';
  const modalWidth = fullscreen
    ? '100%'
    : typeof panel?.width === 'number'
      ? Math.min(Math.max(panel.width, 480), 1200)
      : 680;
  const modalHeight = typeof panel?.height === 'number' ? Math.min(Math.max(panel.height, 360), 900) : undefined;
  const frameHeight = side
    ? '100%'
    : fullscreen
      ? 'calc(100dvh - 86px)'
      : modalHeight
        ? `min(${modalHeight}px, calc(100dvh - 200px))`
        : 'min(60vh, 480px)';
  const content = panel && (
    <iframe
      key={panel.key}
      title={panel.title}
      sandbox="allow-scripts allow-same-origin"
      className="nodrag nowheel"
      style={{ display: 'block', border: 0, width: '100%', height: frameHeight }}
      src={`shotloom-plugin://${panel.plugin.digest}/${panel.entry}`}
      onLoad={(event) => connect(event.currentTarget)}
    />
  );
  return (
    <>
      {renderButtons &&
        !menuKey &&
        tools.map((tool) => (
          <button
            key={tool.key}
            type="button"
            title={tool.shortcut ? `${tool.title} · ${tool.shortcut}` : tool.title}
            aria-label={tool.title}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setActive(tool.key);
            }}
          >
            {tool.icon ? (
              <img alt="" width={16} height={16} src={`shotloom-plugin://${tool.plugin.digest}/${tool.icon}`} />
            ) : (
              <IconSymbol name="blocks" />
            )}
            {showLabels && <span>{tool.title}</span>}
          </button>
        ))}
      {panel &&
        (side ? (
          <Drawer
            open
            placement={side}
            title={panel.title}
            getContainer={surface || false}
            onClose={() => setActive('')}
          >
            {content}
          </Drawer>
        ) : (
          <Modal
            open
            centered={!fullscreen}
            footer={null}
            width={modalWidth}
            style={fullscreen ? { top: 0, margin: 0, maxWidth: '100%', paddingBottom: 0 } : {}}
            title={panel.title}
            getContainer={surface || false}
            onCancel={() => setActive('')}
          >
            {content}
          </Modal>
        ))}
    </>
  );
}
import { creativeError, creativeSessionCapabilities } from '../../../../shared/creativeCapabilities';
import { creativeSelection, readCreativeInputs } from './creativeInputs';
