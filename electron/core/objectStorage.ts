import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { deflateSync } from 'node:zlib';
import { errorMessage, localizedError } from './errors';
import { fetchThroughSystemProxy } from './proxy';
import { homeRoot, resolveInputFile } from './media';
import { withDatabase } from './db';
import { loadSettings } from './storage';
import {
  isEmptyObjectStorageConfig,
  normalizeObjectStorageConfig,
  objectStorageConfigErrors,
  objectStorageKeyPrefix,
  objectStorageObjectUrl,
  objectStoragePublicUrl,
  type ObjectStorageConfig,
  type ObjectStorageConfigError,
  type ObjectStorageUploadResult,
} from '../../shared/objectStorage.ts';

/**
 * S3 标准对象存储：按配置把本地参考素材上传到桶内并返回公网地址。
 *
 * 只实现 S3 标准的 PUT / GET / DELETE 与 Signature V4，不内置任何厂商专有接口；
 * 配置与密钥保存在本机 app.sqlite 的设置记录里，和模型凭据同一套边界，由主进程读取。
 */

export interface ObjectStorageEnvironment {
  appData: string;
  settingsFile: string;
}

const UPLOAD_TIMEOUT_MS = 10 * 60_000;
const CHECK_TIMEOUT_MS = 60_000;
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.m4v': 'video/x-m4v',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
};

const CONFIG_ERROR_KEYS: Record<ObjectStorageConfigError, { key: string; fallback: string }> = {
  fieldsRequired: {
    key: 'native.objectStorage.fieldsRequired',
    fallback: '请填写对象存储端点、存储桶名称与完整访问密钥',
  },
  invalidBucket: {
    key: 'native.objectStorage.invalidBucket',
    fallback: '存储桶名称须为 3–63 位小写字母、数字、连字符或点，且首尾不能是符号',
  },
  invalidEndpoint: {
    key: 'native.objectStorage.invalidEndpoint',
    fallback: '对象存储端点须为 http/https 地址，且不能包含认证信息、查询参数或片段',
  },
  insecureEndpoint: {
    key: 'native.objectStorage.insecureEndpoint',
    fallback: '对象存储端点须使用 HTTPS；只有本机或局域网地址可以使用 HTTP',
  },
  invalidPublicBaseUrl: {
    key: 'native.objectStorage.invalidPublicBaseUrl',
    fallback: '存储桶公网地址须为 http/https 地址，且不能包含认证信息、查询参数或片段',
  },
};

function configError(error: ObjectStorageConfigError): Error {
  const entry = CONFIG_ERROR_KEYS[error];
  return new Error(localizedError(entry.key, {}, entry.fallback));
}

/**
 * 读取已保存的对象存储配置。未保存时返回默认空白配置；配置损坏或字段非法时
 * 返回可供调用方决定是否继续的结果，不静默改写成别的凭据。
 */
export function readObjectStorageConfig(settingsFile: string): ObjectStorageConfig {
  const settings = withDatabase(settingsFile, (db) => loadSettings(db, {})) as Record<string, unknown>;
  return normalizeObjectStorageConfig(settings?.objectStorage);
}

/** 读取并校验对象存储配置；空白配置视为尚未配置，部分填写或格式非法都拒绝。 */
export function requireObjectStorageConfig(settingsFile: string): ObjectStorageConfig {
  const config = readObjectStorageConfig(settingsFile);
  if (isEmptyObjectStorageConfig(config)) throw configError('fieldsRequired');
  const errors = objectStorageConfigErrors(config);
  if (errors.length) throw configError(errors[0]!);
  return config;
}

// ── Signature V4 ─────────────────────────────────────────────────────────────

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeObjectPath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeRfc3986(decodeURIComponent(segment)))
    .join('/');
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function amzTimestamp(now: Date): { amzDate: string; date: string } {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate, date: amzDate.slice(0, 8) };
}

/**
 * 生成 S3 Signature V4 请求头。路径编码与地址一致，查询参数只支持空参数（对象读写不需要）。
 */
export function signedS3Headers({
  method,
  url,
  region,
  accessKeyId,
  secretAccessKey,
  contentType,
  payloadHash,
  now = new Date(),
}: {
  method: string;
  url: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  contentType?: string;
  payloadHash: string;
  now?: Date;
}): Record<string, string> {
  const parsed = new URL(url);
  const { amzDate, date } = amzTimestamp(now);
  const canonicalUri = encodeObjectPath(parsed.pathname || '/');
  const headers: Record<string, string> = {
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...(contentType ? { 'content-type': contentType } : {}),
  };
  const signedHeaderNames = Object.keys(headers).sort();
  const canonicalHeaders = signedHeaderNames
    .map((name) => `${name}:${headers[name]!.trim().replace(/\s+/g, ' ')}\n`)
    .join('');
  const signedHeaders = signedHeaderNames.join(';');
  const canonicalRequest = [method.toUpperCase(), canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join(
    '\n',
  );
  const scope = `${date}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, date), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/** 供测试清理对象时使用的 DELETE 请求。 */
async function sendS3Request(
  config: ObjectStorageConfig,
  method: 'GET' | 'PUT' | 'DELETE',
  url: string,
  body: Buffer | null,
  options: { contentType?: string; timeoutMs: number; headers?: Record<string, string> },
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const payloadHash = sha256Hex(body ?? '');
    const headers = signedS3Headers({
      method,
      url,
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      ...(options.contentType ? { contentType: options.contentType } : {}),
      payloadHash,
    });
    return await fetchThroughSystemProxy(url, {
      method,
      headers: { ...headers, ...(options.headers || {}) },
      ...(body ? { body: new Uint8Array(body) } : {}),
      redirect: 'manual',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

// ── 错误诊断 ────────────────────────────────────────────────────────────────

const SAFE_S3_ERROR_CODES = new Set([
  'AccessDenied',
  'SignatureDoesNotMatch',
  'InvalidAccessKeyId',
  'NoSuchBucket',
  'InvalidBucketName',
  'RequestTimeTooSkewed',
  'AuthorizationHeaderMalformed',
  'PermanentRedirect',
]);

async function parseS3ErrorCode(response: Response): Promise<string> {
  try {
    const body = await response.text();
    const match = /<Code>([^<]+)<\/Code>/.exec(body);
    const code = match?.[1]?.trim() || '';
    return SAFE_S3_ERROR_CODES.has(code) ? code : '';
  } catch {
    return '';
  }
}

function uploadFailureError(status: number, code: string): Error {
  const detail = code ? `HTTP ${status}，${code}` : `HTTP ${status}`;
  switch (code) {
    case 'AccessDenied':
      return new Error(
        localizedError(
          'native.objectStorage.denied',
          { detail },
          `对象存储拒绝访问（${detail}）。请检查存储桶读写权限，以及是否已开启公开读取`,
        ),
      );
    case 'SignatureDoesNotMatch':
    case 'InvalidAccessKeyId':
      return new Error(
        localizedError(
          'native.objectStorage.credentials',
          { detail },
          `对象存储签名校验失败（${detail}）。请检查 Access Key、Secret Key 与区域设置`,
        ),
      );
    case 'NoSuchBucket':
    case 'InvalidBucketName':
      return new Error(
        localizedError(
          'native.objectStorage.bucket',
          { detail },
          `找不到指定的存储桶（${detail}）。请检查存储桶名称与端点是否一致`,
        ),
      );
    case 'RequestTimeTooSkewed':
      return new Error(
        localizedError('native.objectStorage.clock', { detail }, '对象存储拒绝请求：本机时间偏差过大，请校准系统时间'),
      );
    case 'AuthorizationHeaderMalformed':
    case 'PermanentRedirect':
      return new Error(
        localizedError(
          'native.objectStorage.region',
          { detail },
          `对象存储区域与端点不匹配（${detail}）。请核对区域设置`,
        ),
      );
    default:
      return new Error(
        localizedError(
          'native.objectStorage.failed',
          { detail },
          `对象存储请求失败（${detail}），请检查端点、存储桶与访问密钥`,
        ),
      );
  }
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

// ── 对象操作 ────────────────────────────────────────────────────────────────

function contentUrl(config: ObjectStorageConfig, key: string): string {
  return objectStoragePublicUrl(config, key);
}

function assertPublicReadable(url: string, expectedPrefix: Buffer, timeoutMs: number): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetchThroughSystemProxy(url, {
    method: 'GET',
    headers: { range: 'bytes=0-511' },
    redirect: 'manual',
    signal: controller.signal,
  })
    .then(async (response) => {
      if (response.status !== 200 && response.status !== 206) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(
          localizedError(
            'native.objectStorage.publicRead',
            { status: String(response.status) },
            `素材已上传，但公网地址无法读取（HTTP ${response.status}）。请开启存储桶公开读取或填写正确的公网地址`,
          ),
        );
      }
      const bytes = Buffer.from(await response.arrayBuffer()).subarray(0, expectedPrefix.length);
      if (!bytes.equals(expectedPrefix)) {
        throw new Error(
          localizedError(
            'native.objectStorage.publicMismatch',
            {},
            '公网地址返回的内容与已上传素材不一致，请检查公网地址与存储桶的对应关系',
          ),
        );
      }
    })
    .catch((error: unknown) => {
      if (error instanceof Error && error.message.includes('shotloom:localized-error')) throw error;
      if (controller.signal.aborted) {
        throw new Error(
          localizedError('native.objectStorage.timeout', {}, '检查公网地址超时，请检查网络与对象存储端点'),
        );
      }
      const detail = errorMessage(error);
      throw new Error(
        localizedError(
          'native.objectStorage.publicUnreachable',
          { detail },
          `素材已上传，但公网地址无法访问：${detail}`,
        ),
      );
    })
    .finally(() => clearTimeout(timer));
}

async function putObject(config: ObjectStorageConfig, key: string, body: Buffer, contentType: string): Promise<void> {
  const url = objectStorageObjectUrl(config, key);
  let response: Response;
  try {
    response = await sendS3Request(config, 'PUT', url, body, {
      contentType,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('shotloom:localized-error')) throw error;
    throw new Error(
      localizedError(
        'native.objectStorage.network',
        { detail: errorMessage(error) },
        `无法连接对象存储：${errorMessage(error)}。请检查端点、网络与系统代理`,
      ),
    );
  }
  if (!isSuccess(response.status)) {
    const code = await parseS3ErrorCode(response);
    throw uploadFailureError(response.status, code);
  }
  await response.body?.cancel().catch(() => undefined);
}

async function deleteObject(config: ObjectStorageConfig, key: string): Promise<void> {
  const url = objectStorageObjectUrl(config, key);
  try {
    const response = await sendS3Request(config, 'DELETE', url, null, { timeoutMs: CHECK_TIMEOUT_MS });
    await response.body?.cancel().catch(() => undefined);
  } catch {
    /* 清理失败不覆盖主要结果 */
  }
}

function objectKey(sha256: string, extension: string): string {
  return `${objectStorageKeyPrefix()}/${sha256}${extension.toLowerCase()}`;
}

export function contentTypeForFile(fileName: string, fallback = 'application/octet-stream'): string {
  return CONTENT_TYPES[extname(fileName).toLowerCase()] || fallback;
}

const uploadedCache = new Map<string, ObjectStorageUploadResult>();

function cacheKey(config: ObjectStorageConfig, sha256: string): string {
  return [config.endpoint, config.bucket, config.region, config.publicBaseUrl, sha256].join('|');
}

/**
 * 上传本地参考素材并返回可公开读取的地址。对象键由内容摘要决定，同一文件重复请求
 * 不会重复上传；上传后实际检查公网地址可读并返回相同字节前缀，避免返回模型拉不到的链接。
 */
export async function uploadObjectStorageFile(
  config: ObjectStorageConfig,
  environment: ObjectStorageEnvironment,
  input: { filePath: string; fileName?: string; mimeType?: string },
): Promise<ObjectStorageUploadResult> {
  if (isEmptyObjectStorageConfig(config)) throw configError('fieldsRequired');
  const errors = objectStorageConfigErrors(config);
  if (errors.length) throw configError(errors[0]!);
  if (!input.filePath) {
    throw new Error(localizedError('native.objectStorage.fileRequired', {}, '缺少要上传的本地素材路径'));
  }
  const resolved = await resolveInputFile(environment.appData, homeRoot(), input.filePath);
  const metadata = await stat(resolved);
  if (metadata.size <= 0)
    throw new Error(localizedError('native.objectStorage.emptyFile', {}, '参考素材文件为空，无法上传'));
  if (metadata.size > MAX_UPLOAD_BYTES) {
    const megabytes = Math.trunc(metadata.size / (1024 * 1024));
    throw new Error(
      localizedError(
        'native.objectStorage.tooLarge',
        { size: String(megabytes) },
        `参考素材有 ${megabytes} MB，超过对象存储上传上限`,
      ),
    );
  }
  const bytes = await readFile(resolved);
  const digest = sha256Hex(bytes);
  const extension = extname(String(input.fileName || resolved)).toLowerCase();
  const key = objectKey(digest, extension);
  const cached = uploadedCache.get(cacheKey(config, digest));
  if (cached) return cached;
  const contentType =
    String(input.mimeType || '').trim() ||
    contentTypeForFile(String(input.fileName || resolved), 'application/octet-stream');
  await putObject(config, key, bytes, contentType);
  const url = contentUrl(config, key);
  await assertPublicReadable(url, bytes.subarray(0, Math.min(512, bytes.length)), CHECK_TIMEOUT_MS);
  const result = { url, key };
  uploadedCache.set(cacheKey(config, digest), result);
  return result;
}

// ── 连接测试 ────────────────────────────────────────────────────────────────

/** 极小的合法 PNG 生成器：8×8 随机像素，用于验证上传、公开读取与删除权限。 */
function samplePng(): Buffer {
  const width = 8;
  const height = 8;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  const pixels = randomBytes(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    raw[row * (width * 4 + 1)] = 0;
    pixels.subarray(row * width * 4, (row + 1) * width * 4).copy(raw, row * (width * 4 + 1) + 1);
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 上传测试图片、验证公开读取，并删除测试对象；不会上传用户素材，也不会调用生成模型。
 */
export async function testObjectStorage(environment: ObjectStorageEnvironment): Promise<{ key: string; url: string }> {
  const config = requireObjectStorageConfig(environment.settingsFile);
  const bytes = samplePng();
  const digest = sha256Hex(bytes);
  const key = `${objectStorageKeyPrefix()}/check-${digest.slice(0, 16)}.png`;
  await putObject(config, key, bytes, 'image/png');
  const url = contentUrl(config, key);
  try {
    await assertPublicReadable(url, bytes.subarray(0, Math.min(512, bytes.length)), CHECK_TIMEOUT_MS);
  } finally {
    await deleteObject(config, key);
  }
  return { key, url };
}

// ── 供命令层使用的组合入口 ───────────────────────────────────────────────────

export async function uploadToStoredObjectStorage(
  environment: ObjectStorageEnvironment,
  input: { filePath: string; fileName?: string; mimeType?: string },
): Promise<ObjectStorageUploadResult> {
  const config = requireObjectStorageConfig(environment.settingsFile);
  return uploadObjectStorageFile(config, environment, input);
}
