import { registerAgentTool } from '../core/toolRegistry';
import { assertAgentProject } from '../../services/agentProjectIdentity';
import { invokeCreativeTool } from '../../services/creativeInvocation';
import { creativePlugins } from '../../store/creativePluginStore';
import { store, touchProject } from '../../store/projectStore';
import { recordCanvasHistory } from '../../store/canvasHistoryStore';
import type { AgentToolContext, JsonObject } from '../core/types';
import { t } from '@/i18n';

function binding(input: JsonObject, context: AgentToolContext) {
  assertAgentProject(context.projectKey, context.projectInstanceId, context.projectGeneration);
  const node = store.project.nodes.find((item: { id: string }) => item.id === input.nodeId);
  const plugin = creativePlugins.records.find((item) => item.enabled && item.manifest.id === node?.creative?.id);
  if (
    node?.type !== 'creative' ||
    node.archived ||
    !node.creative ||
    !plugin?.manifest.agent ||
    !plugin.manifest.permissions.includes('project.storage') ||
    !plugin.manifest.permissions.includes('agent.tools') ||
    node.creative.schema !== plugin.manifest.schema
  )
    throw new Error('Creative node unavailable');
  const nodeType = node.creative.nodeType ?? '';
  const contribution = plugin.manifest.contributes?.nodes?.find((item) => item.id === nodeType);
  if (nodeType ? !contribution : !plugin.manifest.entries.node) throw new Error('Creative node type unavailable');
  const declared = plugin.manifest.agent.tools;
  const tools = nodeType
    ? Object.fromEntries(Object.entries(declared).filter(([method]) => contribution?.agentTools?.includes(method)))
    : declared;
  if (!Object.keys(tools).length) throw new Error('No Agent operations authorized for this node type');
  return { node, creative: node.creative, plugin, tools };
}

export function registerCreativeTools() {
  registerAgentTool({
    id: 'creative_inspect',
    icon: 'search',
    title: t('plugins.creative'),
    effect: 'read',
    description: 'Inspect a creative node, its current revision, plugin skill and supported operations before editing.',
    inputSchema: {
      type: 'object',
      required: ['nodeId'],
      properties: { nodeId: { type: 'string' } },
      additionalProperties: false,
    },
    async execute(input, context) {
      const { node, creative, plugin, tools } = binding(input, context);
      return {
        success: true,
        nodeId: node.id,
        revision: creative.revision,
        state: JSON.parse(JSON.stringify(creative.state)),
        skill: plugin.manifest.agent!.skill,
        tools,
      };
    },
  });
  registerAgentTool({
    id: 'creative_edit',
    icon: 'pencil',
    title: t('plugins.creative'),
    effect: 'canvas_write',
    approvalRequired: true,
    description: 'Apply a declared operation from creative_inspect to one node at its inspected revision.',
    inputSchema: {
      type: 'object',
      required: ['nodeId', 'revision', 'method', 'args'],
      additionalProperties: false,
      properties: {
        nodeId: { type: 'string' },
        revision: { type: 'number' },
        method: { type: 'string' },
        args: { type: 'object' },
      },
    },
    async execute(input, context) {
      const { node, creative: data, plugin, tools } = binding(input, context);
      const method = String(input.method);
      if (!Object.hasOwn(tools, method)) throw new Error('Unknown plugin operation');
      if (input.revision !== data.revision) throw new Error('Reload the current revision');
      const result = await invokeCreativeTool<{ state: JsonObject }>(plugin.manifest.id, method, [
        data.state,
        input.args,
      ]);
      const latest = binding(input, context);
      if (
        context.signal.aborted ||
        latest.node !== node ||
        latest.plugin.digest !== plugin.digest ||
        latest.node.creative !== data ||
        !result?.state
      )
        throw new Error('Creative edit cancelled or stale');
      recordCanvasHistory(plugin.manifest.name);
      node.creative = { ...data, state: JSON.parse(JSON.stringify(result.state)), revision: data.revision + 1 };
      node.updatedAt = new Date().toISOString();
      touchProject();
      return { success: true, nodeId: node.id, revision: node.creative.revision };
    },
  });
}
