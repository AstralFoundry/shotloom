export interface AgentArtifactRefs {
  nodeIds: string[];
  taskIds: string[];
}

export interface AgentArtifact {
  nodeId: string;
  focusNodeId: string;
  title: string;
  kind: 'image' | 'video' | 'audio' | 'text' | 'node';
  path: string;
  fallbackUrl: string;
  excerpt: string;
}

export const ARTIFACT_DRAG_TYPE = 'application/x-shotloom-artifact';
