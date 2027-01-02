/**
 * 模型接口地址规范化：用户常把完整端点（如 .../v1/chat/completions）粘进基础地址输入框。
 * 这里只剥离明确的资源端点后缀与查询串，保留服务前缀（/v1、/v1beta 等），
 * 让后续请求按当前协议插件的 path 拼接，不把整条端点重复拼两遍。
 */

const ENDPOINT_SUFFIXES: RegExp[] = [
  /\/models\/[^/]+(?::(?:stream)?generateContent)?\/?$/i,
  /\/chat\/completions\/?$/i,
  /\/completions\/?$/i,
  /\/responses\/?$/i,
  /\/messages\/?$/i,
  /\/images\/(?:generations|edits)\/?$/i,
  /\/video\/generations\/?$/i,
  /\/videos?\/?$/i,
  /\/audio\/(?:speech|transcriptions|translations)\/?$/i,
  /\/embeddings\/?$/i,
  /\/models\/?$/i,
  /:(?:stream)?generateContent\/?$/i,
];

export function normalizeProviderBaseUrl(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) return raw.replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }
  parsed.search = '';
  parsed.hash = '';
  let pathname = parsed.pathname.replace(/\/+$/, '');
  // Anthropic 协议路径自带 /v1/messages，基础地址要回到域名根；其余端点只剥资源后缀。
  if (/^\/v\d+(?:beta\d*)?\/messages$/i.test(pathname)) pathname = '';
  // 最多剥离两层端点（例如 /v1/chat/completions 只剩 /v1）；保留 /v1 这类版本前缀。
  for (let round = 0; round < 2 && pathname; round += 1) {
    let changed = false;
    for (const suffix of ENDPOINT_SUFFIXES) {
      if (!suffix.test(pathname)) continue;
      const next = pathname.replace(suffix, '').replace(/\/+$/, '');
      if (!next || next === pathname) continue;
      pathname = next;
      changed = true;
      break;
    }
    if (!changed) break;
  }
  // /v1beta 这类可能是 Gemini 的根路径，不能继续折叠为空。
  const base = `${parsed.origin}${pathname === '/' ? '' : pathname}`;
  return base.replace(/\/+$/, '');
}
