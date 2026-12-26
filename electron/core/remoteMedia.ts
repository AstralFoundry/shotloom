import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { errorMessage, localizedError } from './errors';
import { fetchThroughSystemProxy } from './proxy';

/**
 * 远端媒体解析：素材搬到对象存储后，项目里的路径字段可能是公网 http(s) 地址。
 * 原生媒体命令（探测、截帧、裁剪、读取字节等）只需要一个可读的本地文件，这里
 * 把远端地址下载到按 URL 命名的本地缓存再交给原处理流程。
 *
 * 缓存只服务读取与本机转码，不写回项目素材目录，也不改变项目记录。
 */

const CACHE_DIR = 'remote-media-cache';
const CACHE_MAX_BYTES = 4 * 1024 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
const inFlight = new Map<string, Promise<string>>();

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
  'image/tiff': '.tiff',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/flac': '.flac',
};

export function isRemoteMediaUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

function extensionFromUrl(url: URL, contentType = ''): string {
  const name = url.pathname.split('/').pop() || '';
  const match = /\.([a-z0-9]{1,8})$/i.exec(name);
  if (match) return `.${match[1]!.toLowerCase()}`;
  const mime = contentType.split(';')[0]?.trim().toLowerCase() || '';
  return MIME_EXTENSIONS[mime] || '.bin';
}

async function trimCache(root: string): Promise<void> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
    let total = 0;
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.endsWith('.part')) continue;
      const path = join(root, entry.name);
      const info = await stat(path).catch(() => null);
      if (!info?.isFile()) continue;
      files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
      total += info.size;
    }
    if (total <= CACHE_MAX_BYTES) return;
    files.sort((left, right) => left.mtimeMs - right.mtimeMs);
    for (const file of files) {
      if (total <= CACHE_MAX_BYTES) break;
      await unlink(file.path).catch(() => undefined);
      total -= file.size;
    }
  } catch {
    /* 缓存清理失败不影响读取 */
  }
}

async function download(url: URL, target: string, signal?: AbortSignal): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const temporary = `${target}.${process.pid}.${Date.now()}.part`;
  try {
    let response: Response;
    try {
      response = await fetchThroughSystemProxy(url.toString(), {
        signal: controller.signal,
        redirect: 'follow',
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(localizedError('native.remoteMedia.timeout', {}, '下载远端媒体超时，请检查网络与素材地址'));
      }
      throw new Error(
        localizedError(
          'native.remoteMedia.network',
          { error: errorMessage(error) },
          `无法下载远端媒体：${errorMessage(error)}`,
        ),
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        localizedError(
          'native.remoteMedia.status',
          { status: String(response.status) },
          `远端媒体无法访问（HTTP ${response.status}）`,
        ),
      );
    }
    if (!response.body) {
      await writeFile(temporary, Buffer.alloc(0));
    } else {
      await pipeline(Readable.fromWeb(response.body as never), createWriteStream(temporary));
    }
    const downloaded = await stat(temporary).catch(() => null);
    if (!downloaded?.isFile() || downloaded.size === 0) {
      throw new Error(localizedError('native.remoteMedia.empty', {}, '远端媒体响应为空'));
    }
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export function remoteMediaCacheDir(appData: string): string {
  return join(appData, CACHE_DIR);
}

/**
 * 把 http(s) 素材地址解析成本地可读文件；本地路径原样返回。
 * 同一 URL 的并发读取共享一次下载，成功后复用缓存文件。
 */
export async function resolveMediaSource(
  source: string,
  appData: string | (() => string),
  signal?: AbortSignal,
): Promise<string> {
  const value = String(source || '');
  if (!isRemoteMediaUrl(value)) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      throw new Error(localizedError('native.remoteMedia.invalidUrl', {}, '远端媒体只支持 http/https 地址'));
    }
    return value;
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(localizedError('native.remoteMedia.invalidUrl', {}, '远端媒体地址无效'));
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(localizedError('native.remoteMedia.invalidUrl', {}, '远端媒体只支持 http/https 地址'));
  }
  const root = remoteMediaCacheDir(typeof appData === 'function' ? appData() : appData);
  await mkdir(root, { recursive: true });
  const target = join(root, `${createHash('sha256').update(url.toString()).digest('hex')}${extensionFromUrl(url)}`);
  const existing = await stat(target).catch(() => null);
  if (existing?.isFile() && existing.size > 0) {
    const now = new Date();
    await utimes(target, now, now).catch(() => undefined);
    return target;
  }
  const pending = inFlight.get(target);
  if (pending) return pending;
  const task = (async () => {
    if ((await stat(target).catch(() => null))?.isFile()) return target;
    await download(url, target, signal);
    await trimCache(root);
    return target;
  })().finally(() => {
    if (inFlight.get(target) === task) inFlight.delete(target);
  });
  inFlight.set(target, task);
  return task;
}

export function isRemoteMediaError(error: unknown): boolean {
  return error instanceof Error && /shotloom:localized-error/.test(error.message);
}

export async function resolveMediaSources(sources: string[], appData: string | (() => string)): Promise<string[]> {
  return Promise.all(sources.map((source) => resolveMediaSource(source, appData)));
}
