/** Origin of a plugin iframe: the digest origin for packaged plugins, the host origin for legacy frames. */
export function pluginFrameOrigin(frame: { src?: string } | null) {
  const source = frame?.src;
  if (!source?.startsWith('shotloom-plugin://')) return window.location.origin;
  const url = new URL(source);
  return `${url.protocol}//${url.host}`;
}
