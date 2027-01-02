import { Button, Popconfirm, Switch } from 'antd';
import { t } from '@/i18n';
import { creativePlugins, manageCreativePlugin, type CreativePlugin } from '../../store/creativePluginStore';
import { CreativeIcon, formatSize } from './CreativePluginsPanel';

/** 创作工具详情与操作面板：启停、更新、回滚和卸载都在当前弹窗内完成，不再跳转插件市场。 */
export function CreativePluginDetails({
  record,
  update,
  busy,
}: {
  record: CreativePlugin;
  update?: { id: string; version: string } | undefined;
  busy: boolean;
}) {
  const { manifest } = record;
  return (
    <div className="provider-plugin-dialog provider-plugin-inspector">
      <div className="provider-plugin-details">
        <header>
          <div className="provider-plugin-card-heading">
            <CreativeIcon key={manifest.version} icon={manifest.icon} />
            <div>
              <h2 title={manifest.name}>{manifest.name}</h2>
              <span className="provider-plugin-version">
                v{manifest.version} · {formatSize(record.bytes)}
              </span>
            </div>
          </div>
        </header>
        <section>
          <h3>{t('plugins.protocolIdentity')}</h3>
          <dl>
            <dt>{t('plugins.pluginId')}</dt>
            <dd>
              <code>{manifest.id}</code>
            </dd>
            <dt>{t('plugins.version')}</dt>
            <dd>{manifest.version}</dd>
            <dt>{t('plugins.categories')}</dt>
            <dd>{t('plugins.creative')}</dd>
            <dt>{t('plugins.size')}</dt>
            <dd>{formatSize(record.bytes)}</dd>
            <dt>{t('plugins.permissions')}</dt>
            <dd>
              {manifest.permissions.length
                ? manifest.permissions.map((permission) => <code key={permission}>{permission}</code>)
                : t('plugins.unspecified')}
            </dd>
          </dl>
        </section>
        <section className="provider-plugin-advanced">
          <div className="provider-plugin-advanced-header">
            <div>
              <h3>{t('plugins.advanced')}</h3>
              <small>
                {manifest.id} · v{manifest.version}
              </small>
            </div>
            <Switch
              size="small"
              checked={record.enabled}
              disabled={busy}
              aria-label={manifest.name}
              onChange={(enabled) => void manageCreativePlugin(enabled ? 'enable' : 'disable', manifest.id)}
            />
          </div>
          <p>{t('plugins.retentionHint')}</p>
          <div className="provider-plugin-actions">
            {update && (
              <Button
                type="primary"
                disabled={busy}
                loading={creativePlugins.busy === 'download' && creativePlugins.busyId === manifest.id}
                onClick={() => void manageCreativePlugin('download', manifest.id)}
              >
                {t('plugins.updateAvailable', { version: update.version })}
              </Button>
            )}
            {record.previousVersion && (
              <Popconfirm
                title={t('plugins.creativeRollback', { version: record.previousVersion })}
                onConfirm={() => void manageCreativePlugin('rollback', manifest.id)}
              >
                <Button disabled={busy}>{t('plugins.rollback')}</Button>
              </Popconfirm>
            )}
            <Popconfirm
              title={t('plugins.creativeRemove')}
              onConfirm={() => void manageCreativePlugin('uninstall', manifest.id)}
            >
              <Button danger disabled={busy}>
                {t('plugins.remove')}
              </Button>
            </Popconfirm>
          </div>
        </section>
      </div>
    </div>
  );
}
