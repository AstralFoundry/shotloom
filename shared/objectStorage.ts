/**
 * S3 标准对象存储配置的共享契约。
 *
 * 主进程用它读写并校验配置、生成对象地址；渲染进程用它展示与归一化设置表单。
 * 只实现标准 S3（PUT/GET/DELETE + Signature V4），不按具体厂商扩展专有协议。
 */

export interface ObjectStorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
}

export interface ObjectStoragePublicConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  hasSecretAccessKey: boolean;
  publicBaseUrl: string;
}

export interface ObjectStorageUploadInput {
  filePath?: string;
  dataUrl?: string;
  fileName?: string;
  mimeType?: string;
}

export interface ObjectStorageUploadResult {
  url: string;
  key: string;
}

export type ObjectStorageConfigError =
  | 'fieldsRequired'
  | 'invalidBucket'
  | 'invalidEndpoint'
  | 'insecureEndpoint'
  | 'invalidPublicBaseUrl';

const bucketName = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function defaultObjectStorageConfig(): ObjectStorageConfig {
  return {
    endpoint: '',
    bucket: '',
    region: 'auto',
    accessKeyId: '',
    secretAccessKey: '',
    publicBaseUrl: '',
  };
}

export function normalizeObjectStorageConfig(value: unknown): ObjectStorageConfig {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    endpoint: text(record.endpoint),
    bucket: text(record.bucket),
    region: text(record.region) || 'auto',
    accessKeyId: text(record.accessKeyId),
    secretAccessKey: text(record.secretAccessKey),
    publicBaseUrl: text(record.publicBaseUrl).replace(/\/+$/, ''),
  };
}

export function objectStoragePublicConfig(config: ObjectStorageConfig): ObjectStoragePublicConfig {
  return {
    endpoint: config.endpoint,
    bucket: config.bucket,
    region: config.region,
    accessKeyId: config.accessKeyId,
    hasSecretAccessKey: config.secretAccessKey !== '',
    publicBaseUrl: config.publicBaseUrl,
  };
}

export function isEmptyObjectStorageConfig(config: ObjectStorageConfig): boolean {
  return (
    config.endpoint === '' &&
    config.bucket === '' &&
    (config.region === '' || config.region === 'auto') &&
    config.accessKeyId === '' &&
    config.secretAccessKey === '' &&
    config.publicBaseUrl === ''
  );
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1' || host.endsWith('.localhost')) return true;
  if (/^127\./.test(host) || host === '0.0.0.0') return true;
  if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
  const match = /^172\.(\d+)\./.exec(host);
  return Boolean(match && Number(match[1]) >= 16 && Number(match[1]) <= 31);
}

function addressError(value: string, emptyError: ObjectStorageConfigError | null): ObjectStorageConfigError | null {
  if (!value) return emptyError;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return 'invalidEndpoint';
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return 'invalidEndpoint';
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'invalidEndpoint';
  if (parsed.protocol === 'http:' && !isLocalHostname(parsed.hostname)) return 'insecureEndpoint';
  return null;
}

/**
 * 校验对象存储配置：完全空白的配置表示未配置（可用于停用），返回空数组；
 * 一旦填写了任意字段，就要求端点、桶与访问密钥齐全且格式合法。
 * HTTP 只允许本机/局域网端点（例如本地 MinIO），其余必须是 HTTPS。
 */
export function objectStorageConfigErrors(config: ObjectStorageConfig): ObjectStorageConfigError[] {
  if (isEmptyObjectStorageConfig(config)) return [];
  const errors: ObjectStorageConfigError[] = [];
  const missingFields = !config.endpoint || !config.bucket || !config.accessKeyId || !config.secretAccessKey;
  if (missingFields) errors.push('fieldsRequired');
  if (config.bucket && !bucketName.test(config.bucket)) errors.push('invalidBucket');
  if (config.endpoint) {
    const endpointError = addressError(config.endpoint, null);
    if (endpointError) errors.push(endpointError);
  }
  if (config.publicBaseUrl) {
    const publicError = addressError(config.publicBaseUrl, null);
    if (publicError) errors.push(publicError === 'invalidEndpoint' ? 'invalidPublicBaseUrl' : publicError);
  }
  return [...new Set(errors)];
}

/** 配置完整且合法时对象存储才生效：没有单独开关，填好地址即自动开始同步。 */
export function objectStorageConfigured(config: ObjectStorageConfig): boolean {
  return !isEmptyObjectStorageConfig(config) && objectStorageConfigErrors(config).length === 0;
}

function encodePathSegments(path: string): string {
  return path
    .split('/')
    .map((segment) =>
      encodeURIComponent(segment).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`),
    )
    .join('/');
}

function joinUrlPath(base: string, suffix: string): string {
  const prefix = base.replace(/\/+$/, '');
  const tail = suffix.replace(/^\/+/, '');
  return tail ? `${prefix}/${tail}` : prefix;
}

/**
 * 生成对象在端点上的实际地址。虚拟主机风格只用于明确只支持该风格的厂商域名
 * （OSS/COS），其余 S3 兼容端点使用路径风格（endpoint/bucket/key），本地 MinIO 同样适用。
 */
export function objectStorageObjectUrl(config: ObjectStorageConfig, key: string): string {
  const endpoint = new URL(config.endpoint);
  const host = endpoint.hostname.toLowerCase();
  const bucket = config.bucket.toLowerCase();
  const cleanKey = key.replace(/^\/+/, '');
  const basePath = endpoint.pathname === '/' ? '' : endpoint.pathname;
  if (host.startsWith(`${bucket}.`)) {
    endpoint.pathname = encodePathSegments(joinUrlPath(basePath, cleanKey));
    return endpoint.toString();
  }
  const virtualHostedOnly = host.endsWith('.aliyuncs.com') || host.endsWith('.myqcloud.com');
  if (virtualHostedOnly) {
    endpoint.hostname = `${config.bucket}.${endpoint.hostname}`;
    endpoint.pathname = encodePathSegments(joinUrlPath(basePath, cleanKey));
    return endpoint.toString();
  }
  endpoint.pathname = encodePathSegments(joinUrlPath(basePath, `${config.bucket}/${cleanKey}`));
  return endpoint.toString();
}

export function objectStoragePublicUrl(config: ObjectStorageConfig, key: string): string {
  if (!config.publicBaseUrl) return objectStorageObjectUrl(config, key);
  const base = new URL(config.publicBaseUrl);
  const basePath = base.pathname === '/' ? '' : base.pathname;
  base.pathname = encodePathSegments(joinUrlPath(basePath, key.replace(/^\/+/, '')));
  return base.toString();
}

export function objectStorageKeyPrefix(): string {
  return 'shotloom/references';
}

export function objectStorageConfigFingerprint(config: ObjectStorageConfig): string {
  return [config.endpoint, config.bucket, config.region, config.publicBaseUrl, config.accessKeyId].join('|');
}
