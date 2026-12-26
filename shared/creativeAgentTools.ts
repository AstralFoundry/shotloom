/**
 * Plugin-declared Agent tool contribution.
 *
 * The host only supplies generic execution boundaries: binding a conversation to its
 * workspace node, guarding a plugin-owned node state field, invoking the plugin page,
 * and recording history. What a tool does and how it computes its result stays in the
 * plugin package, declared as JSON next to the plugin's other entries.
 */
export const creativeAgentToolTransports = ['page', 'session'] as const;
export type CreativeAgentToolTransport = (typeof creativeAgentToolTransports)[number];

export const creativeAgentToolEffects = [
  'read',
  'agent_state_write',
  'project_write',
  'canvas_write',
  'media_generation',
] as const;
export type CreativeAgentToolEffect = (typeof creativeAgentToolEffects)[number];

export type CreativeAgentToolCondition = {
  input: string;
  equals: boolean | number | string;
};

export type CreativeAgentToolState = {
  /** Dot path inside the bound canvas node, for example `directorData.scene`. */
  path: string;
  /** History label for host canvas history (plain or localized by the host). */
  historyLabel?: string;
  conflictCode?: string;
  conflictError?: string;
};

export interface CreativeAgentToolDescriptor {
  id: string;
  agent: string;
  method: string;
  transport: CreativeAgentToolTransport;
  title: string;
  titleKey?: string;
  description: string;
  descriptionKey?: string;
  icon?: string;
  inputSchema: Record<string, unknown>;
  effect: CreativeAgentToolEffect;
  activity?: string;
  approvalRequired?: boolean;
  timeoutMs?: number;
  /** Visible only after a tool with `unlocksTools` unlocked it in this conversation. */
  locked?: boolean;
  /** Marks the tool as a catalog finder; returned `unlockedTools` are granted. */
  unlocksTools?: boolean;
  requiresDesktopProject?: boolean;
  readOnlyWhen?: CreativeAgentToolCondition;
  /** Required bound canvas node type, when the conversation owns a node. */
  nodeType?: string;
  state?: CreativeAgentToolState;
  /** Strip model-invisible binary payloads from the tool result before it reaches the model. */
  stripBinaryPayloads?: boolean;
  /** Generic host capabilities the plugin may call while this tool runs. */
  capabilities?: string[];
}

export interface CreativeAgentToolCatalog {
  tools: CreativeAgentToolDescriptor[];
}

const idPattern = /^[a-z][a-z0-9_]{0,79}$/;
const agentPattern = /^[a-z][a-z0-9-]{0,63}$/;
const methodPattern = /^[a-z][a-zA-Z0-9_]{0,127}$/;
const pathPattern = /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/;
const nodeTypePattern = /^[a-z][a-zA-Z0-9]{0,63}$/;

function optionalString(value: unknown, max = 4096) {
  return value === undefined || (typeof value === 'string' && value.length <= max);
}

function isCondition(value: unknown): value is CreativeAgentToolCondition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const condition = value as Record<string, unknown>;
  return (
    optionalString(condition.input, 128) &&
    typeof condition.input === 'string' &&
    ['boolean', 'number', 'string'].includes(typeof condition.equals)
  );
}

export function isCreativeAgentToolDescriptor(value: unknown): value is CreativeAgentToolDescriptor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const tool = value as Record<string, unknown>;
  if (typeof tool.id !== 'string' || !idPattern.test(tool.id)) return false;
  if (typeof tool.agent !== 'string' || !agentPattern.test(tool.agent)) return false;
  if (typeof tool.method !== 'string' || !methodPattern.test(tool.method)) return false;
  if (!(creativeAgentToolTransports as readonly string[]).includes(tool.transport as string)) return false;
  if (typeof tool.title !== 'string' || !tool.title.trim() || tool.title.length > 300) return false;
  if (typeof tool.description !== 'string' || tool.description.length > 8000) return false;
  if (!optionalString(tool.titleKey, 200) || !optionalString(tool.descriptionKey, 200)) return false;
  if (!optionalString(tool.icon, 100) || !optionalString(tool.activity, 100)) return false;
  if (!(creativeAgentToolEffects as readonly string[]).includes(tool.effect as string)) return false;
  if (!tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema)) return false;
  if (tool.approvalRequired !== undefined && typeof tool.approvalRequired !== 'boolean') return false;
  if (tool.locked !== undefined && typeof tool.locked !== 'boolean') return false;
  if (tool.unlocksTools !== undefined && typeof tool.unlocksTools !== 'boolean') return false;
  if (tool.requiresDesktopProject !== undefined && typeof tool.requiresDesktopProject !== 'boolean') return false;
  if (tool.stripBinaryPayloads !== undefined && typeof tool.stripBinaryPayloads !== 'boolean') return false;
  if (
    tool.timeoutMs !== undefined &&
    (typeof tool.timeoutMs !== 'number' || !Number.isFinite(tool.timeoutMs) || tool.timeoutMs < 0)
  )
    return false;
  if (tool.readOnlyWhen !== undefined && (!isCondition(tool.readOnlyWhen) || tool.effect !== 'project_write'))
    return false;
  if (tool.nodeType !== undefined && (typeof tool.nodeType !== 'string' || !nodeTypePattern.test(tool.nodeType)))
    return false;
  if (tool.capabilities !== undefined) {
    if (!Array.isArray(tool.capabilities) || tool.capabilities.length > 16) return false;
    const names = new Set<string>();
    for (const capability of tool.capabilities) {
      if (typeof capability !== 'string' || !/^[a-z][a-zA-Z0-9_.-]{0,63}$/.test(capability) || names.has(capability))
        return false;
      names.add(capability);
    }
  }
  if (tool.state !== undefined) {
    const state = tool.state;
    if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
    const binding = state as Record<string, unknown>;
    if (typeof binding.path !== 'string' || !pathPattern.test(binding.path)) return false;
    if (
      !optionalString(binding.historyLabel, 200) ||
      !optionalString(binding.conflictCode, 100) ||
      !optionalString(binding.conflictError, 500)
    )
      return false;
    if (tool.transport === 'session') return false;
  }
  return true;
}

export function isCreativeAgentToolCatalog(value: unknown): value is CreativeAgentToolCatalog {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const tools = (value as Record<string, unknown>).tools;
  if (!Array.isArray(tools) || !tools.length || tools.length > 1024) return false;
  const ids = new Set<string>();
  for (const tool of tools) {
    if (!isCreativeAgentToolDescriptor(tool) || ids.has(tool.id)) return false;
    ids.add(tool.id);
  }
  return true;
}
