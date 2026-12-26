import { useSyncExternalStore } from 'react';
import { Button, Progress } from 'antd';
import { t } from '@/i18n';
import { getDomainRevision, subscribeDomain } from '@/store/domainReactivity';
import { objectStorageSyncStore } from '@/store/objectStorageSyncStore';
import { retryObjectStorageSync } from '@/services/objectStorageSyncService';
import './ObjectStorageSyncBanner.css';

/**
 * 全局对象存储同步进度：后台把本地素材迁移到存储桶时，不依赖设置弹窗也能看到进度，
 * 失败时可以直接重试。完成后由 Toast 告知，这里自动隐藏。
 */
export function ObjectStorageSyncBanner({ onOpenSettings }: { onOpenSettings?: () => void }) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const sync = objectStorageSyncStore;
  const visible = sync.phase === 'scanning' || sync.phase === 'running' || sync.phase === 'failed';
  if (!visible) return null;
  const percent = sync.total > 0 ? Math.min(100, Math.round((sync.processed / sync.total) * 100)) : 0;
  return (
    <aside className="object-storage-banner" role="status" aria-live="polite">
      <div className="object-storage-banner-text">
        <strong>
          {t(`settings.objectStorage.syncPhase.${sync.phase}` as 'settings.objectStorage.syncPhase.running', {
            processed: sync.processed,
            total: sync.total,
            uploaded: sync.uploaded,
            failed: sync.failed,
          })}
        </strong>
        {sync.current ? <small>{sync.current}</small> : null}
        {sync.phase === 'running' || sync.phase === 'scanning' ? (
          <Progress percent={percent} size="small" showInfo={false} aria-label={t('settings.objectStorage.title')} />
        ) : null}
      </div>
      <div className="object-storage-banner-actions">
        {sync.phase === 'failed' && (
          <Button size="small" onClick={() => void retryObjectStorageSync()}>
            {t('settings.objectStorage.syncRetry')}
          </Button>
        )}
        {onOpenSettings && (
          <Button size="small" type="text" onClick={onOpenSettings}>
            {t('settings.objectStorage.title')}
          </Button>
        )}
      </div>
    </aside>
  );
}
