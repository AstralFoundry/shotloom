import { registerCreativeNodeCapture, type CreativeNodeCaptureRequest } from './creativeNodeCapabilities';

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
