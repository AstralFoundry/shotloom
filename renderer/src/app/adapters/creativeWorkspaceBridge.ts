import { isCreativeFrameMessage, postCreativeFrame } from '../canvas/creativeFrameChannel';
import {
  readWorkspaceMessage,
  workspaceMessageType,
  type WorkspaceBridgeMessageKey,
  type WorkspaceBridgeProtocol,
} from '../../../../shared/workspaceCapabilities';

/**
 * Transport for the generic workspace bridge protocol. Plugins declare the channel and
 * message names in their manifest; this module owns delivery, origin checks and parsing.
 */
export function postWorkspaceMessage(
  frame: HTMLIFrameElement | null,
  protocol: WorkspaceBridgeProtocol,
  key: WorkspaceBridgeMessageKey,
  payload: Record<string, unknown> = {},
  transfer?: Transferable[],
) {
  postCreativeFrame(frame, { type: workspaceMessageType(protocol, key), payload }, transfer);
}

export function receiveWorkspaceMessage(
  protocol: WorkspaceBridgeProtocol,
  event: MessageEvent,
  frame: HTMLIFrameElement | null,
): { key: WorkspaceBridgeMessageKey; payload: Record<string, unknown> } | null {
  if (!isCreativeFrameMessage(event, frame)) return null;
  const key = readWorkspaceMessage(protocol, (event.data as { type?: unknown } | null)?.type);
  if (!key) return null;
  const payload = (event.data as { payload?: unknown }).payload;
  return {
    key,
    payload:
      payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {},
  };
}
