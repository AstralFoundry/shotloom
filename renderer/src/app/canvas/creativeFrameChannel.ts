/**
 * Shared message channel helpers for plugin iframes.
 *
 * Two kinds of plugin frames exist: frames served from `shotloom-plugin://<digest>/...`
 * and legacy frames served from the host's own origin. Every message must be delivered
 * to the exact origin of the frame, and every incoming message must come from that same
 * window and origin. Plugins own their message protocols; this module owns only the
 * transport-level checks both bridges need.
 */

export function pluginFrameOrigin(frame: HTMLIFrameElement | null) {
  const source = frame?.src;
  if (!source?.startsWith('shotloom-plugin://')) return window.location.origin;
  const url = new URL(source);
  return `${url.protocol}//${url.host}`;
}

/** Only plain data may cross into an iframe: project reads hand back Proxies that structured clone rejects. */
export function plainCreativeMessage<T>(message: T): T {
  return JSON.parse(JSON.stringify(message)) as T;
}

export function postCreativeFrame(frame: HTMLIFrameElement | null, message: unknown, transfer?: Transferable[]) {
  frame?.contentWindow?.postMessage(plainCreativeMessage(message), pluginFrameOrigin(frame), transfer);
}

export function isCreativeFrameMessage(event: MessageEvent, frame: HTMLIFrameElement | null) {
  return Boolean(frame) && event.origin === pluginFrameOrigin(frame) && event.source === frame?.contentWindow;
}
