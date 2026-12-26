import { Button, Spin } from 'antd';
import { creativeBindings, hasNativeEntries, type CreativeBinding } from '../../../../shared/creativeBindings';
import { CreativeLayout } from './CreativeLayout';
import { Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '@/i18n';
import { desktopApi } from '../../services/desktopApi';
import { creativeBindingPlugin, creativePlugins, manageCreativePlugin } from '../../store/creativePluginStore';
import { getDomainRevision, subscribeDomain } from '../../store/domainReactivity';

/**
 * Either a built-in canvas node type resolved through manifest-declared bindings, or a plugin id
 * for a generic plugin node. Generic nodes own their whole UI and do not receive host layout styles.
 */
type Props = { children: ReactNode } & ({ type: CreativeBinding; id?: never } | { id: string; type?: never });

export function CreativeBoundary(props: Props) {
  const { children } = props;
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const binding = props.type ? creativeBindings[props.type] : undefined;
  const plugin = props.type
    ? creativeBindingPlugin(props.type)
    : creativePlugins.records.find((record) => record.manifest.id === props.id);
  const content = binding ? (
    <CreativeLayout id={plugin?.manifest.id ?? String(props.type)}>{children}</CreativeLayout>
  ) : (
    children
  );
  if (!desktopApi.creativePlugins.supported)
    return (
      <div className="creative-placeholder">
        <strong>{plugin?.manifest.name ?? t(binding?.label ?? 'plugins.creative')}</strong>
        <span>{t('plugins.creativeRequired')}</span>
      </div>
    );
  const { ready, busy, error } = creativePlugins;
  const upgrade = Boolean(plugin) && !hasNativeEntries(plugin?.manifest.entries);
  if (plugin?.enabled && !upgrade) return <Fragment key={plugin.digest}>{content}</Fragment>;
  return (
    <div className="creative-placeholder">
      {!ready ? (
        <Spin />
      ) : (
        <>
          <strong>{plugin?.manifest.name ?? t(binding?.label ?? 'plugins.creative')}</strong>
          <span>{t('plugins.creativeRetained')}</span>
          <Button
            className="nodrag"
            disabled={Boolean(busy)}
            onClick={() =>
              void manageCreativePlugin(
                plugin && !upgrade ? 'enable' : 'install',
                plugin && !upgrade ? plugin.manifest.id : undefined,
              )
            }
          >
            {t(plugin && !upgrade ? 'plugins.creativeEnable' : 'plugins.creativeImport')}
          </Button>
          {error && <span role="alert">{error}</span>}
        </>
      )}
    </div>
  );
}
