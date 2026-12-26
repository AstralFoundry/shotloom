/**
 * Generic capabilities a mounted plugin workspace exposes to Agent tools.
 *
 * Preview capture and product export are host services, not plugin-specific logic:
 * a plugin page registers its live workspace here, and a plugin-declared Agent tool
 * asks for them by capability name.
 */
export interface CreativeNodeCaptureRequest {
  sceneId?: string;
  shotId?: string;
  updatedAt?: string;
  mode?: 'clay' | 'beauty';
  [key: string]: unknown;
}

type CaptureFrame = (request: CreativeNodeCaptureRequest) => Promise<string>;
type ExportRequest = { requestKey?: string; [key: string]: unknown };
type ExportWorkspace = (request: ExportRequest) => Promise<unknown>;

const captures = new Map<string, CaptureFrame>();
const exporters = new Map<string, ExportWorkspace>();

export function registerCreativeNodeCapture(nodeId: string, capture: CaptureFrame) {
  captures.set(nodeId, capture);
  return () => {
    if (captures.get(nodeId) === capture) captures.delete(nodeId);
  };
}

export async function captureCreativeNode(nodeId: string, request: CreativeNodeCaptureRequest) {
  const capture = captures.get(nodeId);
  if (!capture) throw new Error('Open the bound workspace before requesting a preview.');
  const image = await capture(request);
  if (captures.get(nodeId) !== capture) throw new Error('The bound workspace closed during capture.');
  return image;
}

export function registerCreativeNodeExport(nodeId: string, exporter: ExportWorkspace) {
  exporters.set(nodeId, exporter);
  return () => {
    if (exporters.get(nodeId) === exporter) exporters.delete(nodeId);
  };
}

export async function exportCreativeNode(nodeId: string, request: ExportRequest) {
  const exporter = exporters.get(nodeId);
  if (!exporter) throw new Error('The bound workspace is not ready to export.');
  return exporter(request);
}

type NodeCapability = (payload: Record<string, unknown>) => Promise<unknown>;
const capabilities = new Map<string, Map<string, NodeCapability>>();

/** A mounted plugin workspace exposes product workbenches and media services through generic names. */
export function registerCreativeNodeCapability(nodeId: string, method: string, handler: NodeCapability) {
  let available = capabilities.get(nodeId);
  if (!available) {
    available = new Map();
    capabilities.set(nodeId, available);
  }
  available.set(method, handler);
  return () => {
    const current = capabilities.get(nodeId);
    if (!current || current.get(method) !== handler) return;
    current.delete(method);
    if (!current.size) capabilities.delete(nodeId);
  };
}

export async function invokeCreativeNodeCapability(
  nodeId: string,
  method: string,
  payload: Record<string, unknown> = {},
) {
  if (!nodeId) throw new Error('The bound workspace is not available.');
  const handler = capabilities.get(nodeId)?.get(method);
  if (!handler) throw new Error(`Workspace capability unavailable: ${method}`);
  return handler(payload);
}
