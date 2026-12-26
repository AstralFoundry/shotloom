import {
  captureCreativeNode,
  registerCreativeNodeCapture,
  type CreativeNodeCaptureRequest,
} from './creativeNodeCapabilities';

export type PrevisAgentFrameRequest = CreativeNodeCaptureRequest & {
  sceneId: string;
  updatedAt: string;
  shotId: string;
  mode: 'clay' | 'beauty';
};

export function registerPrevisAgentPreview(
  nodeId: string,
  capture: (request: PrevisAgentFrameRequest) => Promise<string>,
) {
  return registerCreativeNodeCapture(nodeId, (request) => capture(request as PrevisAgentFrameRequest));
}

export async function capturePrevisAgentFrame(nodeId: string, request: PrevisAgentFrameRequest) {
  try {
    return await captureCreativeNode(nodeId, request);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === 'Open the bound workspace before requesting a preview.')
      throw new Error('Open the bound world engine workspace before requesting a preview.');
    if (message === 'The bound workspace closed during capture.')
      throw new Error('The world engine workspace closed during capture.');
    throw error;
  }
}
