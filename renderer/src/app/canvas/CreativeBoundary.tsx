import { Button, Spin } from 'antd';
import { CreativeLayout } from './CreativeLayout';
import { Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { t } from '@/i18n';
import { desktopApi } from '../../services/desktopApi';
import { creativePlugins, manageCreativePlugin } from '../../store/creativePluginStore';
import { getDomainRevision, subscribeDomain } from '../../store/domainReactivity';

export function CreativeBoundary({ id, children }: { id: string; children: ReactNode }) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const web = id === 'shotloom.editor' ? 'openreel' : id === 'shotloom.director' ? 'previs-world-app' : '';
  const content = web ? <CreativeLayout id={id} web={web}>{children}</CreativeLayout> : children;
  if (!desktopApi.creativePlugins.supported) return content;
  const { ready, records, busy, error } = creativePlugins;
  const plugin = records.find(record => record.manifest.id === id);
  const upgrade = web && plugin && !plugin.manifest.entries.layout;
  if (plugin?.enabled && !upgrade) return <Fragment key={plugin.digest}>{content}</Fragment>;
  return <div className="creative-placeholder">
    {!ready ? <Spin /> : <>
      <strong>{id === 'shotloom.editor' ? t('ui.videoEditorActions.text.801f1d23')
        : id === 'shotloom.director' ? t('ui.navigation.label.1386e28f') : plugin?.manifest.name ?? t('plugins.creative')}</strong>
      <span>{t('plugins.creativeRetained')}</span>
      <Button className="nodrag" disabled={Boolean(busy)}
        onClick={() => void manageCreativePlugin(plugin && !upgrade ? 'enable' : 'install', id)}>
        {t(plugin && !upgrade ? 'plugins.creativeEnable' : 'plugins.creativeImport')}
      </Button>
      {error && <span role="alert">{error}</span>}
    </>}
  </div>;
}
