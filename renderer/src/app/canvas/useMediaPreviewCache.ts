import { useEffect, useMemo, useState } from 'react';
import { convertFileSrc } from '@/desktop/core.ts';
import { desktopApi } from '../../services/desktopApi.ts';
import { acquireMediaPreview, type CachedMediaKind, type CachedMediaLease } from '../../services/mediaPreviewCache';
import { schedulePreviewLoad } from './previewLoadQueue';

const supportedKinds = new Set(['image', 'video', 'audio']);

export function useMediaPreviewCache(input: {
  path: string;
  kind: string;
  mimeType?: string | undefined;
  maxSize?: number | undefined;
  revision?: string | undefined;
  fallbackUrl?: string | undefined;
  enabled?: boolean | undefined;
}) {
  const [cachedUrl, setCachedUrl] = useState('');
  const [bufferedPath, setBufferedPath] = useState('');
  const path = input.path;
  const kind = input.kind as CachedMediaKind;
  const remote = /^https?:\/\//i.test(path);
  const buffered = Boolean(path && bufferedPath === path);
  const streamUrl = useMemo(
    () =>
      input.enabled !== false &&
      path &&
      !remote &&
      (kind === 'video' || kind === 'audio') &&
      desktopApi.platform !== 'browser' &&
      !buffered
        ? convertFileSrc(path)
        : '',
    [buffered, input.enabled, kind, path],
  );

  useEffect(() => {
    let cancelled = false;
    let lease: CachedMediaLease | null = null;
    let cancelLoad = () => {};
    setCachedUrl('');
    if (input.enabled !== false && path && !remote && supportedKinds.has(kind) && (!streamUrl || buffered)) {
      cancelLoad = schedulePreviewLoad(async () => {
        try {
          const acquired = await acquireMediaPreview({
            path,
            kind,
            buffered,
            ...(input.mimeType === undefined ? {} : { mimeType: input.mimeType }),
            ...(input.maxSize === undefined ? {} : { maxSize: input.maxSize }),
            ...(input.revision === undefined ? {} : { revision: input.revision }),
          });
          if (cancelled) {
            acquired.release();
            return;
          }
          lease = acquired;
          setCachedUrl(acquired.url);
        } catch {
          if (!cancelled) setCachedUrl('');
        }
      });
    }
    return () => {
      cancelled = true;
      cancelLoad();
      lease?.release();
    };
  }, [buffered, input.enabled, input.maxSize, input.mimeType, input.revision, kind, path, remote, streamUrl]);

  const raw = String(input.fallbackUrl || '');
  const fallbackUrl = /^(https?:|blob:|data:|file:)/i.test(raw) ? raw : '';
  return {
    url: remote ? path : cachedUrl || streamUrl || fallbackUrl,
    buffered,
    retryBuffered() {
      if (path && (kind === 'video' || kind === 'audio') && !buffered) {
        setBufferedPath(path);
      }
    },
  };
}
