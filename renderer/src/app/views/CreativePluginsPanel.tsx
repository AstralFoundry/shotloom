import { Button, Empty, Popconfirm, Switch } from 'antd';
import { useSyncExternalStore } from 'react';
import { t } from '@/i18n';
import { creativePlugins, manageCreativePlugin } from '../../store/creativePluginStore';
import { subscribeDomain, getDomainRevision } from '../../store/domainReactivity';
import { IconSymbol } from '../components/IconSymbol';

export function CreativePluginsPanel() {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const { records, busy, error, ready } = creativePlugins;
  const available = creativePlugins.releases.filter(release => !records.some(record => record.digest === release.digest));
  return <>
    <div className="provider-plugin-toolbar">
      <Button type="primary" disabled={Boolean(busy)} loading={busy === 'install'}
        onClick={() => void manageCreativePlugin('install')}>
        <IconSymbol name="folder" />{t('plugins.creativeImport')}
      </Button>
      <Button disabled={Boolean(busy)} loading={busy === 'catalog'} onClick={() => void manageCreativePlugin('catalog')}>
        {t('plugins.creativeOnline')}
      </Button>
      {(busy === 'install' || busy === 'download') && <Button onClick={() => void manageCreativePlugin('cancel')}>{t('plugins.cancel')}</Button>}
    </div>
    {error && <p role="alert" className="provider-plugin-error">{error}</p>}
    {ready && !records.length && !available.length && <Empty description={t('plugins.creativeEmpty')} />}
    <div className="provider-plugin-grid">
      {available.map(release => <article key={release.digest} className="provider-plugin-card">
        <div className="provider-plugin-card-heading">
          <div className="provider-plugin-card-icon"><IconSymbol name="blocks" /></div>
          <div><h2>{release.name}</h2><span className="provider-plugin-version">v{release.version} · {(release.bytes / 1024 ** 2).toFixed(1)} MiB</span></div>
        </div>
        <p className="provider-plugin-card-description">{release.id}</p>
        <footer className="provider-plugin-card-footer">
          <Button disabled={Boolean(busy)} onClick={() => void manageCreativePlugin('download', release.id)}>
            {t('plugins.creativeDownload')}
          </Button>
        </footer>
      </article>)}
      {records.map(({ manifest, enabled, previousVersion, bytes }) => (
        <article key={manifest.id} className="provider-plugin-card">
          <div className="provider-plugin-card-heading">
            <div className="provider-plugin-card-icon"><IconSymbol name="blocks" /></div>
            <div><h2 title={manifest.name}>{manifest.name}</h2>
              <span className="provider-plugin-version">v{manifest.version} · {(bytes / 1024 ** 2).toFixed(1)} MiB</span>
            </div>
          </div>
          <p className="provider-plugin-card-description">{manifest.id}</p>
          <footer className="provider-plugin-card-footer" style={{ flexWrap: 'wrap' }}>
            <span className={`provider-plugin-state${enabled ? ' is-enabled' : ''}`}><i />{t(enabled ? 'plugins.enabled' : 'plugins.disabled')}</span>
            <Switch size="small" aria-label={manifest.name} checked={enabled} disabled={Boolean(busy)}
              onChange={checked => void manageCreativePlugin(checked ? 'enable' : 'disable', manifest.id)} />
            {previousVersion && <Popconfirm title={t('plugins.creativeRollback', { version: previousVersion })}
              onConfirm={() => manageCreativePlugin('rollback', manifest.id)}>
              <Button disabled={Boolean(busy)}>{t('plugins.rollback')}</Button>
            </Popconfirm>}
            <Popconfirm title={t('plugins.creativeRemove')} onConfirm={() => manageCreativePlugin('uninstall', manifest.id)}>
              <Button disabled={Boolean(busy)} danger type="text">{t('plugins.remove')}</Button>
            </Popconfirm>
          </footer>
        </article>
      ))}
    </div>
  </>;
}
