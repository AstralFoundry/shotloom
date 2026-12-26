import { useState, useSyncExternalStore } from 'react';
import { Alert, Button, Checkbox, Input, InputNumber, Modal, Select } from 'antd';
import { t } from '../../i18n';
import { store } from '../../store/projectStore';
import { subscribeDomain, getDomainRevision } from '../../store/domainReactivity';
import {
  acceptsProcessingInput,
  actionKey,
  capabilityConnections,
  nodeCapabilityMedia,
  registeredCapabilities,
} from '../../domain/provider/plugins/PluginCapabilities';
import { runCanvasPluginAction } from '../../store/pluginActionStore';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import { mediaSourceUrl } from '@/services/mediaPoster';

type DialogProps = {
  capabilityKey: string;
  nodeId?: string;
  onClose: () => void;
  surfaceName?: 'toolbar' | 'contextMenu';
};

export function PluginActionDialog(props: DialogProps) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const operation = props.capabilityKey.startsWith('plugin:view:');
  const node = store.project.nodes.find((item: { id: string }) => item.id === props.nodeId);
  const media = node && nodeCapabilityMedia(node, store.project);
  const models = operation
    ? registeredCapabilities().filter(
        (entry) =>
          actionKey(entry) === props.capabilityKey &&
          entry.capability.surfaces.includes(props.surfaceName ?? 'toolbar') &&
          entry.capability.inputs.some((slot) => acceptsProcessingInput(entry.capability, slot.type, media)),
      )
    : [];
  const [selected, setSelected] = useState(() => (operation ? models[0]?.key || '' : props.capabilityKey));
  const options = models.map((entry) => ({
    value: entry.key,
    label: `${entry.capability.name} · ${entry.pluginName}`,
  }));
  return (
    <PluginActionForm
      {...props}
      key={selected}
      capabilityKey={selected}
      models={operation ? options : undefined}
      selectModel={setSelected}
    />
  );
}

function PluginActionForm({
  capabilityKey,
  nodeId,
  onClose,
  models,
  selectModel,
}: DialogProps & {
  models: { value: string; label: string }[] | undefined;
  selectModel: (key: string) => void;
}) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const surface = useWorkbenchSurfaceRoot();
  const registered = registeredCapabilities().find((c) => c.key === capabilityKey);
  const capability = registered?.capability;
  const view = capability?.view;
  const connections = registered ? capabilityConnections(registered.reference.id, registered.modelId) : [];
  const [connectionId, setConnectionId] = useState(connections[0]?.id || '');
  const [parameters, setParameters] = useState<Record<string, any>>(() =>
    Object.fromEntries(
      (capability?.parameters || []).filter((p) => p.default !== undefined).map((p) => [p.id, p.default]),
    ),
  );
  const [inputs, setInputs] = useState<Record<string, string[]>>(() => {
    const node = store.project.nodes.find((n: any) => n.id === nodeId);
    const media = node && nodeCapabilityMedia(node, store.project);
    const slot = capability?.inputs.find((slot) => acceptsProcessingInput(capability, slot.type, media));
    return slot && nodeId ? { [slot.id]: [nodeId] } : {};
  });
  const [submissionId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [project] = useState(() => store.project);
  const [digest] = useState(() => registered?.digest);
  async function run() {
    if (busy || store.project !== project || registered?.digest !== digest) return;
    setBusy(true);
    setError('');
    try {
      await runCanvasPluginAction({ key: capabilityKey, connectionId, inputs, parameters }, submissionId);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  const features = capability?.layerOutput;
  const featureLabels = [
    features?.transparency && t('layers.transparent'),
    features?.backgroundCompletion && t('layers.completion'),
    features?.metadata && t('layers.metadata'),
  ].filter(Boolean);
  const sourceId = models && capability && inputs[capability.inputs[0]!.id]?.[0];
  const source = sourceId && store.project.nodes.find((item: { id: string }) => item.id === sourceId);
  const media = source && nodeCapabilityMedia(source, store.project);
  const thumbnail = view?.preview === 'image' && media?.filePath ? mediaSourceUrl({ sourceFile: media.filePath }) : '';
  return (
    <Modal
      open
      centered={Boolean(models)}
      title={view?.title || capability?.name || t('pluginActions.unavailable')}
      onCancel={() => {
        if (!busy) onClose();
      }}
      getContainer={surface || false}
      footer={null}
      width={view?.width ?? 600}
    >
      {models && !models.some((model) => model.value === capabilityKey) ? (
        <Alert type="info" message={t('pluginActions.unavailable')} />
      ) : !registered || registered.digest !== digest || store.project !== project ? (
        <Alert type="warning" message={t('pluginActions.unavailable')} />
      ) : (
        <div className={models ? 'provider-plugin-dialog layer-form' : 'provider-plugin-dialog'}>
          {!models && <p>{capability!.description}</p>}
          {(!models || connections.length > 1 || connections[0]?.name !== registered.pluginName) && (
            <label>
              {t('pluginActions.connection')}
              <Select
                value={connectionId || null}
                onChange={(value) => setConnectionId(value)}
                disabled={busy}
                options={connections.map((connection) => ({ value: connection.id, label: connection.name }))}
              />
            </label>
          )}
          {!connections.length && <Alert type="info" message={t('pluginActions.configureConnection')} />}
          {capability!.inputs.map((slot) => (
            <label key={slot.id} className={thumbnail ? 'layer-source' : undefined}>
              {thumbnail && <img src={thumbnail} alt="" />}
              <span>
                {slot.label}
                {slot.required && !models ? ' *' : ''}
              </span>
              <Select
                {...(slot.multiple ? { mode: 'multiple' as const } : {})}
                disabled={busy}
                allowClear
                value={slot.multiple ? inputs[slot.id] || [] : inputs[slot.id]?.[0]}
                onChange={(value) =>
                  setInputs((prev) => ({ ...prev, [slot.id]: Array.isArray(value) ? value : value ? [value] : [] }))
                }
                options={store.project.nodes
                  .filter(
                    (item: any) =>
                      !item.archived &&
                      acceptsProcessingInput(capability!, slot.type, nodeCapabilityMedia(item, store.project)),
                  )
                  .map((item: any) => ({ value: item.id, label: item.title || item.id }))}
              />
            </label>
          ))}
          {view?.preview === 'audio' && media?.filePath && (
            <audio
              controls
              preload="metadata"
              style={{ width: '100%', order: 0 }}
              src={mediaSourceUrl({ sourceFile: media.filePath })}
            />
          )}
          {models && (
            <label className="layer-model">
              {view?.modelLabel}
              <Select disabled={busy} value={capabilityKey} options={models} onChange={selectModel} />
            </label>
          )}
          {capability!.parameters
            .filter((p) => !p.visibleWhen || parameters[p.visibleWhen.parameter] === p.visibleWhen.equals)
            .map((p) => {
              const update = (value: unknown) => setParameters((prev) => ({ ...prev, [p.id]: value ?? undefined }));
              return (
                <label key={p.id} className={models && p.enum ? 'layer-option' : undefined}>
                  {p.label}
                  {p.required ? ' *' : ''}
                  {p.enum ? (
                    <Select
                      disabled={busy}
                      value={parameters[p.id] === undefined ? undefined : String(parameters[p.id])}
                      options={p.enum.map((option) => ({
                        value: String(option),
                        label: models && option === 'auto' ? t('catalog.label.4afad87755') : String(option),
                      }))}
                      onChange={(value) => update(p.enum!.find((option) => String(option) === value))}
                    />
                  ) : p.type === 'boolean' ? (
                    <Checkbox
                      disabled={busy}
                      checked={parameters[p.id] === true}
                      onChange={(e) => update(e.target.checked)}
                    />
                  ) : p.type === 'number' ? (
                    <InputNumber
                      disabled={busy}
                      value={parameters[p.id]}
                      min={p.minimum}
                      max={p.maximum}
                      onChange={update}
                    />
                  ) : view ? (
                    <Input.TextArea
                      autoSize={{ minRows: view.rows, maxRows: 5 }}
                      placeholder={capability!.description}
                      disabled={busy}
                      value={parameters[p.id] || ''}
                      onChange={(event) => update(event.target.value)}
                    />
                  ) : (
                    <Input disabled={busy} value={parameters[p.id] || ''} onChange={(e) => update(e.target.value)} />
                  )}
                </label>
              );
            })}
          {models ? (
            featureLabels.length > 0 && <small>{featureLabels.join(' · ')}</small>
          ) : (
            <Alert type="info" message={t('pluginActions.remoteNotice')} />
          )}
          {error && <Alert type="error" message={error} role="alert" />}
          <div className="provider-plugin-actions">
            {models && <small>{t('pluginActions.remoteNotice')}</small>}
            <Button type={models ? 'text' : 'default'} disabled={busy} onClick={onClose}>
              {t('plugins.cancel')}
            </Button>
            <Button
              type="primary"
              loading={busy}
              disabled={!connectionId || Boolean(models && !source)}
              onClick={() => void run()}
            >
              {view?.submit ?? t('pluginActions.run')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
