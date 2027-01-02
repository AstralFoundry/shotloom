/** Absolute filesystem paths only: no URLs, UNC shares, device paths or Windows ADS. */
export function isLocalFilePath(path: unknown, platform?: string): path is string {
  if (typeof path !== 'string' || path.includes('\0')) return false;
  const posix = /^\/(?![/\\])/.test(path);
  const windows = /^[a-z]:[/\\](?![/\\])[^:]*$/i.test(path);
  return platform === 'win32' ? windows : platform ? posix : posix || windows;
}
