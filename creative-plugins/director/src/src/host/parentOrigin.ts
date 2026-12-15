export function parentOrigin() {
  if (window.location.protocol !== 'shotloom-plugin:') return window.location.origin;
  const host = window.location.ancestorOrigins?.[0];
  if (host === 'shotloom://app' || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(host)) return host;
  return 'shotloom://app';
}
