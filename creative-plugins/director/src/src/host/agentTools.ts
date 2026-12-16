import { applyAgentPrevisPatch, createAgentPrevisScene, previsAgentCatalog } from './agent';

type Row = Record<string, unknown>;
type HostCall = (method: string, payload: Record<string, unknown>) => Promise<unknown>;

type ToolContext = {
  toolId?: string;
  nodeId?: string;
  state?: unknown;
  stateText?: string;
  [key: string]: unknown;
};

export type DirectorToolOutcome = { result: unknown; state?: unknown };

const stale = {
  success: false,
  applied: false,
  code: 'PREVIS_REVISION_CONFLICT',
  error: 'Scene changed. Read it with previs_scene_read and retry against its new revision.',
};

async function revision(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function sceneText(context: ToolContext) {
  return typeof context.stateText === 'string' ? context.stateText : JSON.stringify(context.state ?? null);
}

function sceneFrom(context: ToolContext) {
  const text = sceneText(context);
  return { text, scene: JSON.parse(text) as Row | null };
}

async function readScene(input: Row, context: ToolContext): Promise<DirectorToolOutcome> {
  const catalog = input.includeCatalog === true ? previsAgentCatalog() : undefined;
  const { text, scene } = sceneFrom(context);
  return {
    result: {
      success: true,
      nodeId: context.nodeId,
      revision: await revision(text),
      scene,
      ...(catalog !== undefined ? { catalog } : {}),
    },
  };
}

async function writeScene(input: Row, context: ToolContext, mode: 'create' | 'patch'): Promise<DirectorToolOutcome> {
  const before = sceneText(context);
  if (await revision(before) !== input.revision) return { result: stale };
  const current = JSON.parse(before) as Row | null;
  try {
    if (mode === 'create') {
      if (current && input.replace !== true) {
        return { result: { success: false, applied: false, error: 'A scene already exists. Edit it with previs_apply_patch.' } };
      }
      const scene = createAgentPrevisScene(String(input.title), input.template) as Row;
      return {
        state: scene,
        result: {
          success: true,
          applied: true,
          nodeId: context.nodeId,
          sceneId: scene.id,
          revision: await revision(JSON.stringify(scene)),
          operations: [],
        },
      };
    }
    if (!current) return { result: { success: false, applied: false, error: 'Scene is uninitialized. Create it first.' } };
    const operations = Array.isArray(input.operations) ? input.operations : [];
    const result = applyAgentPrevisPatch(current as never, operations);
    return {
      state: result.scene,
      result: {
        success: true,
        applied: true,
        nodeId: context.nodeId,
        sceneId: result.scene.id,
        revision: await revision(JSON.stringify(result.scene)),
        operations: result.results,
      },
    };
  } catch (error) {
    return { result: { success: false, applied: false, error: error instanceof Error ? error.message : String(error) } };
  }
}

async function previewScene(input: Row, context: ToolContext, callHost: HostCall): Promise<DirectorToolOutcome> {
  const { scene } = sceneFrom(context);
  if (!scene || typeof scene.activeShotId !== 'string' || typeof scene.updatedAt !== 'string') {
    return { result: { success: false, error: 'No active shot is available.' } };
  }
  const mode = input.mode === 'beauty' ? 'beauty' : 'clay';
  try {
    const url = await callHost('node.capture', {
      sceneId: scene.id,
      shotId: scene.activeShotId,
      updatedAt: scene.updatedAt,
      mode,
    });
    if (typeof url !== 'string' || !url) throw new Error('The world engine returned no preview.');
    return {
      result: {
        success: true,
        sceneId: scene.id,
        shotId: scene.activeShotId,
        mode,
        __toolAttachments: [{ mime: 'image/png', filename: `${mode}-preview.png`, url }],
      },
    };
  } catch (error) {
    let message = error instanceof Error ? error.message : String(error);
    // Keep the public director-specific messages for a closed workspace.
    if (message === 'Open the bound workspace before requesting a preview.') {
      message = 'Open the bound world engine workspace before requesting a preview.';
    } else if (message === 'The bound workspace closed during capture.') {
      message = 'The world engine workspace closed during capture.';
    }
    return { result: { success: false, error: message } };
  }
}

export async function invokeDirectorAgentTool(method: string, args: unknown[], callHost: HostCall): Promise<DirectorToolOutcome> {
  if (!Array.isArray(args) || !args.length) throw new Error('Invalid director command');
  const input = args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? args[0] as Row : {};
  const context = args[1] && typeof args[1] === 'object' && !Array.isArray(args[1]) ? args[1] as ToolContext : {};
  switch (method) {
    case 'previs_scene_read': return readScene(input, context);
    case 'previs_scene_create': return writeScene(input, context, 'create');
    case 'previs_apply_patch': return writeScene(input, context, 'patch');
    case 'previs_preview': return previewScene(input, context, callHost);
    default: throw new Error('Invalid director command');
  }
}
