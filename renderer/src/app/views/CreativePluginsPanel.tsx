import { Button, Empty, Popconfirm, Select, Spin, Switch } from 'antd';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { SearchInput } from '../components/SearchInput';
import { t } from '@/i18n';
import { creativePlugins, manageCreativePlugin } from '../../store/creativePluginStore';
import { subscribeDomain, getDomainRevision } from '../../store/domainReactivity';
import { IconSymbol } from '../components/IconSymbol';

function CreativeIcon({ icon }: { icon: string | undefined }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="provider-plugin-card-icon">
      {!failed &&
      typeof icon === 'string' &&
      icon.length < 44000 &&
      /^data:image\/(svg\+xml|png);base64,[\w+/]+=*$/.test(icon) ? (
        <img
          src={icon}
          alt=""
          style={{ width: '100%', height: '100%', borderRadius: 'inherit' }}
          onError={() => setFailed(true)}
        />
      ) : (
        <IconSymbol name="blocks" />
      )}
    </div>
  );
}

function formatSize(bytes: number) {
  return bytes < 1024 ** 2 ? `${Math.ceil(bytes / 1024)} KiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

export function CreativePluginsPanel({
  registry,
  onRegistryChange,
}: {
  registry: string;
  onRegistryChange: (value: string) => void;
}) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const [query, setQuery] = useState('');
  const { records, busy, busyId, error, ready } = creativePlugins;
  useEffect(() => {
    void manageCreativePlugin('catalog', registry);
  }, [registry]);
  const keyword = query.trim().toLowerCase();
  const matches = ({ id, name }: { id: string; name: string }) =>
    `${name} ${id} @${id.replace('.', '/shotloom-creative-')}`.toLowerCase().includes(keyword);
  const installed = records.filter((record) => matches(record.manifest));
  const available = creativePlugins.releases.filter((release) => {
    const current = records.find((record) => record.manifest.id === release.id);
    return (
      matches(release) &&
      (!current || release.version.localeCompare(current.manifest.version, 'en', { numeric: true }) > 0)
    );
  });
  const busyRelease = creativePlugins.releases.find((release) => release.id === busyId);
  const busyInstalled = records.find((record) => record.manifest.id === busyId);
  const busyName = busyRelease?.name || busyInstalled?.manifest.name || busyId;
  const installing = busy === 'download' || busy === 'install';
  return (
    <div className="provider-plugin-marketplace">
      <form
        className="provider-plugin-toolbar provider-plugin-marketplace-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          void manageCreativePlugin('catalog', registry);
        }}
      >
        <div className="provider-plugin-search">
          <SearchInput value={query} onChange={setQuery} placeholder={t('plugins.creativeSearch')} />
        </div>
        <Button htmlType="submit" disabled={Boolean(busy)} loading={busy === 'catalog'}>
          <IconSymbol name="search" />
          {t('plugins.searchNpm')}
        </Button>
        <Button
          disabled={Boolean(busy)}
          loading={busy === 'install'}
          onClick={() => void manageCreativePlugin('install')}
        >
          <IconSymbol name="folder" />
          {t('plugins.creativeImport')}
        </Button>
        {(busy === 'install' || busy === 'download') && (
          <Button onClick={() => void manageCreativePlugin('cancel')}>{t('plugins.cancel')}</Button>
        )}
        <label className="provider-plugin-marketplace-source">
          {t('plugins.downloadSource')}
          <Select
            disabled={Boolean(busy)}
            value={registry}
            onChange={onRegistryChange}
            aria-label={t('plugins.downloadSource')}
            options={[
              { value: 'npmmirror', label: t('plugins.npmMirror') },
              { value: 'npm', label: t('plugins.npmOfficial') },
            ]}
          />
        </label>
      </form>
      <p className="provider-plugin-marketplace-hint">{t('plugins.creativeHint')}</p>
      {error && (
        <p role="alert" className="provider-plugin-error">
          {error}
        </p>
      )}
      {busy === 'catalog' && (
        <div className="provider-plugin-marketplace-loading">
          <Spin />
        </div>
      )}
      {installing && (
        <div
          className="provider-plugin-marketplace-loading provider-plugin-marketplace-installing"
          role="status"
          aria-live="polite"
        >
          <Spin size="small" />
          <span>
            {t(busy === 'download' ? 'plugins.creativeDownloading' : 'plugins.creativeInstalling', {
              name: busyName || t('plugins.creative'),
            })}
          </span>
        </div>
      )}
      {ready && !busy && !error && !installed.length && !available.length && (
        <Empty description={keyword ? t('plugins.creativeNoMatch') : t('plugins.creativeEmpty')} />
      )}
      <div className="provider-plugin-grid">
        {available.map((release) => (
          <article key={release.digest} className="provider-plugin-card">
            <div className="provider-plugin-card-heading">
              <CreativeIcon icon={release.icon} />
              <div>
                <h2>{release.name}</h2>
                <span className="provider-plugin-version">
                  v{release.version} · {formatSize(release.bytes)}
                </span>
              </div>
            </div>
            <p className="provider-plugin-card-description">{release.id}</p>
            <footer className="provider-plugin-card-footer">
              <Button
                loading={busy === 'download' && busyId === release.id}
                disabled={Boolean(busy)}
                onClick={() => void manageCreativePlugin('download', release.id)}
              >
                {t('plugins.creativeDownload')}
              </Button>
            </footer>
          </article>
        ))}
        {installed.map(({ manifest, enabled, previousVersion, bytes }) => (
          <article key={manifest.id} className="provider-plugin-card">
            <div className="provider-plugin-card-heading">
              <CreativeIcon key={manifest.version} icon={manifest.icon} />
              <div>
                <h2 title={manifest.name}>{manifest.name}</h2>
                <span className="provider-plugin-version">
                  v{manifest.version} · {formatSize(bytes)}
                </span>
              </div>
            </div>
            <p className="provider-plugin-card-description">{manifest.id}</p>
            <footer className="provider-plugin-card-footer" style={{ flexWrap: 'wrap' }}>
              <span className={`provider-plugin-state${enabled ? ' is-enabled' : ''}`}>
                <i />
                {t(enabled ? 'plugins.enabled' : 'plugins.disabled')}
              </span>
              <Switch
                size="small"
                aria-label={manifest.name}
                checked={enabled}
                disabled={Boolean(busy)}
                onChange={(checked) => void manageCreativePlugin(checked ? 'enable' : 'disable', manifest.id)}
              />
              {previousVersion && (
                <Popconfirm
                  title={t('plugins.creativeRollback', { version: previousVersion })}
                  onConfirm={() => manageCreativePlugin('rollback', manifest.id)}
                >
                  <Button disabled={Boolean(busy)}>{t('plugins.rollback')}</Button>
                </Popconfirm>
              )}
              <Popconfirm
                title={t('plugins.creativeRemove')}
                onConfirm={() => manageCreativePlugin('uninstall', manifest.id)}
              >
                <Button disabled={Boolean(busy)} danger type="text">
                  {t('plugins.remove')}
                </Button>
              </Popconfirm>
            </footer>
          </article>
        ))}
      </div>
    </div>
  );
}
