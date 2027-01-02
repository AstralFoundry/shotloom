/**
 * 数据库 JSON 载荷边界：SQLite 只存结构化元数据与文件路径，不直接存二进制/Base64 媒体。
 * 序列化前统一折叠已知二进制字段、data URL 和大块 Base64 内部状态，避免旧数据或供应商原始响应把数据库撑大。
 */

const BINARY_VALUE_KEYS = new Set([
  'b64json',
  'b64_json',
  'dataurl',
  'data_url',
  'base64',
  'base64data',
  'binary',
  'bytes',
]);

const TEXTUAL_KEYS = new Set([
  'text',
  'content',
  'message',
  'prompt',
  'instructions',
  'instruction',
  'resulttext',
  'outputtext',
  'script',
  'code',
  'markdown',
]);

const BASE64_LIKE = /^[A-Za-z0-9+/_=-]+$/;

export function archivedBinaryPlaceholder(length: number): string {
  return `[已归档，原始数据 ${length} 字符]`;
}

export function isInlineBinaryDataUrl(value: string): boolean {
  return /^data:[^;,]+;base64,/i.test(value);
}

function sanitizedString(field: string, value: string): string | undefined {
  if (isInlineBinaryDataUrl(value)) return archivedBinaryPlaceholder(value.length);
  const key = field.toLowerCase();
  if (BINARY_VALUE_KEYS.has(key) && BASE64_LIKE.test(value)) return archivedBinaryPlaceholder(value.length);
  // 供应商响应里的加密编辑态等大块 Base64 内部字段不属于用户文本；保留正文文本类字段原样。
  if (value.length > 1024 && !TEXTUAL_KEYS.has(key) && BASE64_LIKE.test(value)) {
    return archivedBinaryPlaceholder(value.length);
  }
  return undefined;
}

/** Return a JSON-safe copy with inline binary payloads folded into placeholders. */
export function sanitizeStoragePayload<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === 'string') return (sanitizedString('', value) ?? value) as T;
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value as object)) return null as T;
  seen.add(value as object);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeStoragePayload(item, seen)) as T;
  }
  const record = value as Record<string, unknown>;
  if (record.type === 'Buffer' && Array.isArray(record.data)) {
    return archivedBinaryPlaceholder(JSON.stringify(record).length) as T;
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => {
      if (typeof item === 'string') {
        return [key, sanitizedString(key, item) ?? item];
      }
      return [key, sanitizeStoragePayload(item, seen)];
    }),
  ) as T;
}

/** SQLite TEXT columns receive sanitized JSON only; binary media belongs in files. */
export function serializeStoragePayload(value: unknown): string {
  return JSON.stringify(sanitizeStoragePayload(value));
}
