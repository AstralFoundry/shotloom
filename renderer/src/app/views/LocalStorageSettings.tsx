import { App, Button, Checkbox } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { t } from '@/i18n';
import { desktopApi } from '@/services/desktopApi';
import { showToast } from '@/store/notificationStore';
import { formatSize } from '@/utils/format';
import {
  STORAGE_CLEANUP_CATEGORY_IDS,
  STORAGE_PROTECTION_WINDOW_MS,
  type StorageCleanupCategoryId,
  type StorageCleanupPreview,
  type StorageUsage,
} from '../../../../shared/storageCleanup';

const CATEGORY_LABEL_KEYS: Record<
  StorageCleanupCategoryId,
  'settings.localStorage.category.previewCache' | 'settings.localStorage.category.tmp'
> = {
  'preview-cache': 'settings.localStorage.category.previewCache',
  tmp: 'settings.localStorage.category.tmp',
};

/** 设置 → 存储：本地数据占用、只读扫描与可重建缓存清理。 */
export function LocalStorageSettings() {
  const { modal } = App.useApp();
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [preview, setPreview] = useState<StorageCleanupPreview | null>(null);
  const [selected, setSelected] = useState<StorageCleanupCategoryId[]>([...STORAGE_CLEANUP_CATEGORY_IDS]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [nextUsage, nextPreview] = await Promise.all([
        desktopApi.storage.usage(),
        desktopApi.storage.cleanupPreview(),
      ]);
      setUsage(nextUsage);
      setPreview(nextPreview);
    } catch (cause) {
      setError(t('settings.localStorage.error', { error: cause instanceof Error ? cause.message : String(cause) }));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedPreview = preview?.categories.filter((category) => selected.includes(category.id)) ?? [];
  const deletableBytes = selectedPreview.reduce((sum, category) => sum + category.deletableBytes, 0);
  const deletableFiles = selectedPreview.reduce((sum, category) => sum + category.deletableFiles, 0);

  function clean() {
    if (busy || !deletableFiles) return;
    modal.confirm({
      title: t('settings.localStorage.cleanConfirm', { size: formatSize(deletableBytes) }),
      onOk: async () => {
        setBusy(true);
        setError('');
        try {
          const result = await desktopApi.storage.cleanup(selected);
          showToast(
            t('settings.localStorage.cleaned', { size: formatSize(result.freedBytes), count: result.removedFiles }),
          );
          await load();
        } catch (cause) {
          setError(t('settings.localStorage.error', { error: cause instanceof Error ? cause.message : String(cause) }));
        } finally {
          setBusy(false);
        }
      },
    });
  }

  return (
    <section className="settings-section local-storage-settings">
      <h4>{t('settings.localStorage.title')}</h4>
      <div className="settings-row">
        <div>
          <strong>{t('settings.localStorage.total')}</strong>
          <span>
            {usage
              ? `${formatSize(usage.totalBytes)}${
                  usage.diskFreeBytes !== null
                    ? ` · ${t('settings.localStorage.diskFree')} ${formatSize(usage.diskFreeBytes)}`
                    : ''
                }`
              : t('ui.SettingsFeature.text.09e424b5')}
          </span>
        </div>
        <Button size="small" onClick={() => void load()} disabled={busy}>
          {t('settings.localStorage.refresh')}
        </Button>
      </div>
      {usage && usage.directories.length > 0 && (
        <div className="local-storage-directories">
          {usage.directories.map((directory) => (
            <div key={directory.id} className="local-storage-directory">
              <span>{directory.id}</span>
              <em>{formatSize(directory.bytes)}</em>
            </div>
          ))}
        </div>
      )}
      <div className="local-storage-cleanup">
        <p className="settings-hint">
          {t('settings.localStorage.hint', { minutes: Math.round(STORAGE_PROTECTION_WINDOW_MS / 60000) })}
        </p>
        {preview?.categories.map((category) => (
          <label key={category.id} className="local-storage-category">
            <Checkbox
              checked={selected.includes(category.id)}
              onChange={(event) =>
                setSelected((current) =>
                  event.target.checked
                    ? [...new Set([...current, category.id])]
                    : current.filter((id) => id !== category.id),
                )
              }
            />
            <span>{t(CATEGORY_LABEL_KEYS[category.id])}</span>
            <em>
              {formatSize(category.deletableBytes)} / {formatSize(category.bytes)}
            </em>
            {category.protectedFiles > 0 && (
              <small>{t('settings.localStorage.protected', { count: category.protectedFiles })}</small>
            )}
          </label>
        ))}
        <div className="local-storage-actions">
          <Button danger disabled={busy || !deletableFiles} onClick={clean}>
            {t('settings.localStorage.clean')}
          </Button>
          {preview && deletableFiles === 0 && <span>{t('settings.localStorage.empty')}</span>}
        </div>
      </div>
      {error && <p className="settings-inline-error">{error}</p>}
    </section>
  );
}
