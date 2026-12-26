import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { store } from '../../store/projectStore';
import { actionKey, capabilitiesForNode } from '../../domain/provider/plugins/PluginCapabilities';
import { PluginActionDialog } from './PluginActionDialog';
import { Dropdown } from 'antd';
import { creativeToolbar } from '../../store/creativePluginStore';
import { nodeToolbarScope } from '../../utils/canvasNodeToolbar';
import { mediaSourcePath, selectedNodeMedia } from '../../utils/nodeMedia';
import { CreativeToolbar } from './CreativeToolbar';
import type { WorkflowNodeActions } from './WorkflowCanvas';

export function PluginNodeContextMenu({
  nodeId,
  x,
  y,
  onClose,
  actions,
}: {
  actions: WorkflowNodeActions;
  nodeId: string;
  x: number;
  y: number;
  onClose: () => void;
}) {
  const [key, setKey] = useState('');
  const node = store.project.nodes.find((n: any) => n.id === nodeId);
  const scope = node ? nodeToolbarScope(node.type) : null;
  const capabilities = node ? capabilitiesForNode(node, store.project, 'contextMenu') : [];
  const items = Array.from(
    new Map(
      capabilities.map((entry) => [
        actionKey(entry),
        entry.capability.view?.title ?? `${entry.capability.name} · ${entry.pluginName}`,
      ]),
    ).entries(),
    ([key, label]) => ({ key, label }),
  );
  useEffect(() => {
    if (key) return;
    const close = () => onClose();
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', escape);
    };
  }, [key, onClose]);
  for (const tool of creativeToolbar(scope, 'contextMenu')) items.push({ key: tool.key, label: tool.title });
  if (key.startsWith('contextMenu:'))
    return (
      <CreativeToolbar
        actions={actions}
        nodeId={nodeId}
        scope={scope ?? ''}
        path={mediaSourcePath(selectedNodeMedia(node))}
        showLabels={false}
        menuKey={key}
        onClose={onClose}
      />
    );
  if (key)
    return <PluginActionDialog capabilityKey={key} nodeId={nodeId} onClose={onClose} surfaceName="contextMenu" />;
  return createPortal(
    <Dropdown
      open
      trigger={['contextMenu']}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      menu={{ items, onClick: (item) => setKey(item.key) }}
      popupRender={(menu) => <div onPointerDown={(event) => event.stopPropagation()}>{menu}</div>}
    >
      <span
        style={{
          position: 'fixed',
          left: Math.max(8, Math.min(x, window.innerWidth - 280)),
          top: Math.max(8, Math.min(y, window.innerHeight - 240)),
        }}
      />
    </Dropdown>,
    document.body,
  );
}
