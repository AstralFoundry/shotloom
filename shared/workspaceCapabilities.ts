/**
 * Generic workspace bridge contract shared by host validation and renderer transport.
 *
 * Plugins that expose a workspace/card iframe declare a `workspaceBridge` block in their
 * manifest. The block names the message channel and each operation suffix; the host never
 * hardcodes a plugin's message names. Payloads keep the standard workspace operation shapes
 * (state, images, captures, prompt, flush, close, error, result, card, agent frame).
 */
export const workspaceBridgeMessageKeys = [
  'session',
  'state',
  'images',
  'ready',
  'stateChanged',
  'captures',
  'addCanvas',
  'addPrompt',
  'flush',
  'close',
  'error',
  'result',
  'agentFrame',
  'agentFrameResult',
  'card',
  'cardReady',
] as const;

export type WorkspaceBridgeMessageKey = (typeof workspaceBridgeMessageKeys)[number];
export type WorkspaceBridgeProtocol = {
  prefix: string;
  messages: Record<WorkspaceBridgeMessageKey, string>;
};

const prefixPattern = /^[a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)+$/;
const suffixPattern = /^[a-z][a-z0-9-]*$/;

export function isValidWorkspaceBridgeProtocol(value: unknown): value is WorkspaceBridgeProtocol {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as { prefix?: unknown; messages?: unknown };
  if (typeof candidate.prefix !== 'string' || candidate.prefix.length > 80 || !prefixPattern.test(candidate.prefix))
    return false;
  if (!candidate.messages || typeof candidate.messages !== 'object' || Array.isArray(candidate.messages)) return false;
  const messages = candidate.messages as Record<string, unknown>;
  const keys = Object.keys(messages);
  if (
    keys.length !== workspaceBridgeMessageKeys.length ||
    keys.some((key) => !workspaceBridgeMessageKeys.includes(key as WorkspaceBridgeMessageKey))
  )
    return false;
  const values = new Set<string>();
  for (const key of workspaceBridgeMessageKeys) {
    const suffix = messages[key];
    if (typeof suffix !== 'string' || !suffixPattern.test(suffix) || values.has(suffix)) return false;
    values.add(suffix);
  }
  return true;
}

export function workspaceMessageType(protocol: WorkspaceBridgeProtocol, key: WorkspaceBridgeMessageKey) {
  return `${protocol.prefix}-${protocol.messages[key]}`;
}

export function readWorkspaceMessage(
  protocol: WorkspaceBridgeProtocol,
  type: unknown,
): WorkspaceBridgeMessageKey | null {
  if (typeof type !== 'string' || !type.startsWith(`${protocol.prefix}-`)) return null;
  for (const key of workspaceBridgeMessageKeys) {
    if (type === workspaceMessageType(protocol, key)) return key;
  }
  return null;
}
