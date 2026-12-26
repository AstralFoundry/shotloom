import { useEffect, useState } from 'react';
import { Alert, Button, Input } from 'antd';
import { t, type MessageKey } from '@/i18n';
import {
  isEmptyObjectStorageConfig,
  normalizeObjectStorageConfig,
  objectStorageConfigErrors,
  type ObjectStorageConfigError,
  type ObjectStoragePublicConfig,
} from '../../../../shared/objectStorage';
import type { ObjectStorageSyncState } from '../../store/objectStorageSyncStore';

export interface ObjectStorageFormValue {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  publicBaseUrl: string;
  secretAccessKey: string;
}

export interface ObjectStorageTestOutcome {
  ok: boolean;
  message: string;
}

const CONFIG_ERROR_KEYS: Record<ObjectStorageConfigError, MessageKey> = {
  fieldsRequired: 'settings.objectStorage.error.fieldsRequired',
  invalidBucket: 'settings.objectStorage.error.invalidBucket',
  invalidEndpoint: 'settings.objectStorage.error.invalidEndpoint',
  insecureEndpoint: 'settings.objectStorage.error.insecureEndpoint',
  invalidPublicBaseUrl: 'settings.objectStorage.error.invalidPublicBaseUrl',
};

export function objectStorageErrorKey(error: ObjectStorageConfigError): MessageKey {
  return CONFIG_ERROR_KEYS[error];
}

/** 设置弹窗中的 S3 标准对象存储配置：端点、桶、区域、访问密钥与公网地址。 */
export function ObjectStorageSettings({
  value,
  sync,
  onSave,
  onTest,
  onRetrySync,
}: {
  value: ObjectStoragePublicConfig;
  sync?: ObjectStorageSyncState | undefined;
  onSave: (next: ObjectStorageFormValue) => void | Promise<void>;
  onTest: (next: ObjectStorageFormValue) => Promise<ObjectStorageTestOutcome>;
  onRetrySync?: () => void | Promise<void>;
}) {
  const [draft, setDraft] = useState<ObjectStorageFormValue>(() => ({
    endpoint: value.endpoint,
    bucket: value.bucket,
    region: value.region || 'auto',
    accessKeyId: value.accessKeyId,
    publicBaseUrl: value.publicBaseUrl,
    secretAccessKey: '',
  }));
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [error, setError] = useState('');
  const [testResult, setTestResult] = useState<ObjectStorageTestOutcome | null>(null);

  useEffect(() => {
    setDraft({
      endpoint: value.endpoint,
      bucket: value.bucket,
      region: value.region || 'auto',
      accessKeyId: value.accessKeyId,
      publicBaseUrl: value.publicBaseUrl,
      secretAccessKey: '',
    });
    setTestResult(null);
    setError('');
  }, [value]);

  function patch(next: Partial<ObjectStorageFormValue>) {
    setError('');
    setTestResult(null);
    setDraft((current) => ({ ...current, ...next }));
  }

  async function run(mode: 'save' | 'test') {
    if (busy) return;
    const clearing = !draft.endpoint.trim() && !draft.bucket.trim() && !draft.accessKeyId.trim();
    if (!(mode === 'save' && clearing)) {
      const normalized = normalizeObjectStorageConfig({
        ...draft,
        secretAccessKey: draft.secretAccessKey || (value.hasSecretAccessKey ? 'placeholder' : ''),
      });
      if (mode === 'test' && isEmptyObjectStorageConfig(normalized)) {
        setError(t('settings.objectStorage.error.fieldsRequired'));
        return;
      }
      const errors = objectStorageConfigErrors(normalized);
      if (errors.length) {
        setError(t(objectStorageErrorKey(errors[0]!)));
        return;
      }
    }
    setBusy(mode);
    setError('');
    setTestResult(null);
    try {
      if (mode === 'test') {
        const result = await onTest(draft);
        setTestResult(result);
        if (result.ok) setDraft((current) => ({ ...current, secretAccessKey: '' }));
      } else {
        await onSave(draft);
        setDraft((current) => ({ ...current, secretAccessKey: '' }));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="settings-section object-storage-settings">
      <h4>{t('settings.objectStorage.title')}</h4>
      <div className="object-storage-fields">
        <label>
          <span>{t('settings.objectStorage.endpoint')}</span>
          <Input
            aria-label={t('settings.objectStorage.endpoint')}
            value={draft.endpoint}
            placeholder="https://s3.example.com 或 http://127.0.0.1:9000"
            disabled={busy !== null}
            autoComplete="off"
            onChange={(event) => patch({ endpoint: event.target.value })}
          />
        </label>
        <label>
          <span>{t('settings.objectStorage.bucket')}</span>
          <Input
            aria-label={t('settings.objectStorage.bucket')}
            value={draft.bucket}
            placeholder="shotloom-media"
            disabled={busy !== null}
            autoComplete="off"
            onChange={(event) => patch({ bucket: event.target.value })}
          />
        </label>
        <label>
          <span>{t('settings.objectStorage.region')}</span>
          <Input
            aria-label={t('settings.objectStorage.region')}
            value={draft.region}
            placeholder="auto"
            disabled={busy !== null}
            autoComplete="off"
            onChange={(event) => patch({ region: event.target.value })}
          />
        </label>
        <label>
          <span>{t('settings.objectStorage.publicBaseUrl')}</span>
          <Input
            aria-label={t('settings.objectStorage.publicBaseUrl')}
            value={draft.publicBaseUrl}
            placeholder={t('settings.objectStorage.publicBaseUrlPlaceholder')}
            disabled={busy !== null}
            autoComplete="off"
            onChange={(event) => patch({ publicBaseUrl: event.target.value })}
          />
        </label>
        <label>
          <span>{t('settings.objectStorage.accessKeyId')}</span>
          <Input
            aria-label={t('settings.objectStorage.accessKeyId')}
            value={draft.accessKeyId}
            disabled={busy !== null}
            autoComplete="off"
            onChange={(event) => patch({ accessKeyId: event.target.value })}
          />
        </label>
        <label>
          <span>{t('settings.objectStorage.secretAccessKey')}</span>
          <Input.Password
            aria-label={t('settings.objectStorage.secretAccessKey')}
            value={draft.secretAccessKey}
            placeholder={
              value.hasSecretAccessKey
                ? t('settings.objectStorage.secretSaved')
                : t('settings.objectStorage.secretPlaceholder')
            }
            disabled={busy !== null}
            autoComplete="new-password"
            onChange={(event) => patch({ secretAccessKey: event.target.value })}
          />
        </label>
      </div>
      <p className="object-storage-note">{t('settings.objectStorage.notes')}</p>
      {error && <Alert className="object-storage-alert" type="error" showIcon title={error} />}
      {testResult && (
        <Alert
          className="object-storage-alert"
          type={testResult.ok ? 'success' : 'error'}
          showIcon
          title={testResult.ok ? t('settings.objectStorage.testPassed') : t('settings.objectStorage.testFailed')}
          description={testResult.message}
        />
      )}
      {sync && sync.phase !== 'idle' && (
        <div className="object-storage-sync" role="status" aria-live="polite">
          <span>
            {t(`settings.objectStorage.syncPhase.${sync.phase}` as MessageKey, {
              processed: sync.processed,
              total: sync.total,
              uploaded: sync.uploaded,
              failed: sync.failed,
            })}
          </span>
          {sync.current ? <small>{sync.current}</small> : null}
          {sync.phase === 'failed' && onRetrySync && (
            <Button size="small" onClick={() => void onRetrySync()}>
              {t('settings.objectStorage.syncRetry')}
            </Button>
          )}
        </div>
      )}
      <div className="object-storage-actions">
        <Button
          aria-label={t('settings.objectStorage.test')}
          loading={busy === 'test'}
          disabled={
            busy !== null ||
            !draft.endpoint.trim() ||
            !draft.bucket.trim() ||
            !draft.accessKeyId.trim() ||
            !(draft.secretAccessKey.trim() || value.hasSecretAccessKey)
          }
          onClick={() => void run('test')}
        >
          {t('settings.objectStorage.test')}
        </Button>
        <Button
          type="primary"
          aria-label={t('settings.objectStorage.save')}
          loading={busy === 'save'}
          disabled={busy !== null}
          onClick={() => void run('save')}
        >
          {t('settings.objectStorage.save')}
        </Button>
      </div>
    </section>
  );
}
