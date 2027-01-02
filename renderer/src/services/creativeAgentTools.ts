import type { CreativeAgentToolCatalog, CreativeAgentToolDescriptor } from '../../../shared/creativeAgentTools';
import { isCreativeAgentToolCatalog, isCreativeAgentToolDescriptor } from '../../../shared/creativeAgentTools';
import {
  agentDefinition,
  clearAgentToolGrants,
  EDITOR_AGENT_ID,
  setAgentToolGrants,
} from '../agent/agents/definitions';
import { hasAgentTool, registerAgentTool, unregisterAgentTool } from '../agent/core/toolRegistry';
import type { AgentToolActivity, AgentToolContext, AgentToolEffect, JsonObject, JsonSchema } from '../agent/core/types';
import { catalogLabel, t } from '../i18n/index.ts';
import { creativePlugins } from '../store/creativePluginStore';
import { store, touchProject } from '../store/projectStore';
import { recordCanvasHistory } from '../store/canvasHistoryStore';
import { assertAgentProject } from './agentProjectIdentity';
import { videoEditorSession } from './videoEditorSession';
import { boundHarnessNodeId } from './harnessSessionStore';
import { omitModelBinaryPayloads } from './agentCanvasContext';
import { desktopApi } from './desktopApi';
import { buildAssetPayload } from './editorMediaPayload';
import { findEditorMediaCandidate, findEditorMediaSource, resolveEditorMediaAsset } from './editorMediaCatalog';
import { captureCreativeNode, exportCreativeNode, invokeCreativeNodeCapability } from './creativeNodeCapabilities';
import { hasCreativeSessionFrame, invokeCreativeToolEnvelope, type CreativeHostCapability } from './creativeInvocation';

type PluginSession = {
  id?: string;
  agentId?: string;
  editorNodeId?: string;
  directorNodeId?: string;
  textNodeId?: string;
};

type BoundNode = {
  id: string;
  type?: string;
  archived?: boolean;
  updatedAt?: string;
  [key: string]: unknown;
};

const sources = new Map<string, { signature: string; ids: string[] }>();
const owners = new Map<string, { source: string; descriptor: CreativeAgentToolDescriptor }>();
const unlocked = new Map<string, Set<string>>();
const catalogIds = new WeakMap<object, number>();
let catalogSequence = 0;

function grantSource(pluginId: string) {
  return `creative-plugin:${pluginId}`;
}

function catalogIdentity(catalog: CreativeAgentToolCatalog) {
  let value = catalogIds.get(catalog);
  if (!value) {
    value = ++catalogSequence;
    catalogIds.set(catalog, value);
  }
  return value;
}

function pluginActive(pluginId: string, permission?: string) {
  const record = creativePlugins.records.find((item) => item.manifest.id === pluginId);
  return Boolean(
    record?.enabled &&
      record.manifest.permissions.includes('agent.tools') &&
      (!permission || record.manifest.permissions.includes(permission)),
  );
}

function readPath(target: unknown, path: string): unknown {
  let cursor = target;
  for (const part of path.split('.')) {
    if (!cursor || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

function writePath(target: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split('.');
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const next = cursor[part];
    if (!next || typeof next !== 'object' || Array.isArray(next)) cursor[part] = {};
    cursor = cursor[part] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1];
  if (!last) return;
  cursor[last] = value;
}

function sessionFor(context: AgentToolContext): PluginSession {
  const session = (store.project.harnessSessions || []).find(
    (item: { id?: string }) => String(item.id || '') === context.conversationId,
  ) as PluginSession | undefined;
  if (!session) throw new Error(t('agent.bindingUnknown'));
  return session;
}

function boundNode(session: PluginSession, descriptor: CreativeAgentToolDescriptor) {
  const nodeId = boundHarnessNodeId(session as never);
  const node = nodeId ? (store.project.nodes as BoundNode[]).find((item) => item.id === nodeId) : undefined;
  if (!node || node.archived || (descriptor.nodeType && node.type !== descriptor.nodeType)) {
    throw new Error(t('agent.bindingNodeMissing'));
  }
  return node;
}

function activeDescriptor(toolId: string) {
  const owner = owners.get(toolId);
  if (!owner || !pluginActive(owner.source)) throw new Error(`Tool unavailable: ${toolId}`);
  return owner;
}

function stateConflict(descriptor: CreativeAgentToolDescriptor) {
  return {
    success: false,
    applied: false,
    code: descriptor.state?.conflictCode || 'AGENT_STATE_CONFLICT',
    error: descriptor.state?.conflictError || 'State changed. Read it again and retry against the new state.',
  };
}

function hostCapabilities(
  descriptor: CreativeAgentToolDescriptor,
  pluginId: string,
  nodeId: string,
): Record<string, CreativeHostCapability> {
  const plugin = creativePlugins.records.find((item) => item.manifest.id === pluginId && item.enabled);
  const allowed = (permission: string) => plugin?.manifest.permissions.includes(permission) === true;
  const host: Record<string, CreativeHostCapability> = {};
  for (const method of descriptor.capabilities || []) {
    if (method === 'node.capture') {
      // Capturing the plugin's own workspace preview is an asset-producing read.
      if (!allowed('assets.read')) continue;
      host[method] = (request) => captureCreativeNode(nodeId, request as never);
      continue;
    }
    if (method === 'node.export') {
      if (!allowed('native.export')) continue;
      host[method] = (request) =>
        exportCreativeNode(nodeId, {
          ...request,
          ...(typeof request.requestKey === 'string' && request.requestKey ? { requestKey: request.requestKey } : {}),
        });
      continue;
    }
    if (method === 'media.payload') {
      if (!allowed('assets.read')) continue;
      host[method] = async (request) => {
        const assetId = String(request.assetId || '');
        const candidate = findEditorMediaCandidate(assetId);
        if (!candidate) return { success: false, code: 'missingAsset' };
        try {
          const asset = await resolveEditorMediaAsset(candidate);
          const payload = await buildAssetPayload(asset);
          return { success: true, id: asset.id, name: asset.name, payload };
        } catch (error) {
          return {
            success: false,
            code: 'resolveFailed',
            error: error instanceof Error ? error.message : String(error),
          };
        }
      };
      continue;
    }
    if (method === 'media.frame') {
      // Frame capture reads project media and writes the extracted still into the project.
      if (!allowed('assets.read') || !allowed('assets.create')) continue;
      host[method] = async (request) => {
        const assetId = String(request.assetId || '');
        const sourceSec = Number(request.sourceSec);
        if (!assetId || !Number.isFinite(sourceSec)) return { success: false, code: 'invalidRequest' };
        const source = findEditorMediaSource(assetId);
        if (!source?.sourceFile) return { success: false, code: 'noSourceFile' };
        try {
          const frame = await desktopApi.file.captureVideoFrameToProject(
            source.sourceFile,
            sourceSec,
            String(request.filename || `agent-frame-${assetId}.png`),
          );
          const path = String(
            (frame as { filePath?: string; path?: string } | null)?.filePath ||
              (frame as { path?: string } | null)?.path ||
              '',
          );
          if (!path) return { success: false, code: 'noFile' };
          const bytes = await desktopApi.file.readImagePreview(path, 1280);
          if (!bytes?.byteLength) return { success: false, code: 'unreadable' };
          return { success: true, path, bytes };
        } catch (error) {
          return { success: false, code: 'failed', error: error instanceof Error ? error.message : String(error) };
        }
      };
      continue;
    }
    if (method === 'media.candidates' && !allowed('assets.read')) continue;
    host[method] = (request) => invokeCreativeNodeCapability(nodeId, method, request);
  }
  return host;
}

function toolDefinition(pluginId: string, descriptor: CreativeAgentToolDescriptor) {
  const title = catalogLabel(descriptor.title, descriptor.titleKey);
  const description = catalogLabel(descriptor.description, descriptor.descriptionKey);
  const effect = descriptor.effect as AgentToolEffect;
  return {
    id: descriptor.id,
    ...(descriptor.icon ? { icon: descriptor.icon } : {}),
    title,
    description,
    effect,
    ...(descriptor.activity ? { activity: descriptor.activity as AgentToolActivity } : {}),
    inputSchema: descriptor.inputSchema as JsonSchema,
    approvalRequired: descriptor.approvalRequired === true,
    ...(descriptor.timeoutMs !== undefined ? { timeoutMs: descriptor.timeoutMs } : {}),
    ...(descriptor.readOnlyWhen
      ? {
          resolveEffect: (input: JsonObject) =>
            input[descriptor.readOnlyWhen!.input] === descriptor.readOnlyWhen!.equals ? 'read' : effect,
        }
      : {}),
    isAvailable(context: AgentToolContext) {
      if (!pluginActive(pluginId)) return false;
      if (descriptor.agent !== context.agentId) return false;
      if (descriptor.requiresDesktopProject && (desktopApi.platform === 'browser' || !store.projectDir)) return false;
      if (descriptor.locked && !unlocked.get(context.conversationId)?.has(descriptor.id)) return false;
      if (descriptor.transport === 'session') {
        const session = (store.project.harnessSessions || []).find(
          (item: { id?: string }) => String(item.id || '') === context.conversationId,
        ) as PluginSession | undefined;
        const nodeId = session ? boundHarnessNodeId(session as never) : '';
        if (!nodeId || !hasCreativeSessionFrame(pluginId, nodeId)) return false;
        if (descriptor.agent === EDITOR_AGENT_ID && !videoEditorSession(context.projectKey, nodeId)) return false;
      }
      return true;
    },
    async execute(input: JsonObject, context: AgentToolContext) {
      assertAgentProject(context.projectKey, context.projectInstanceId, context.projectGeneration);
      const owner = activeDescriptor(descriptor.id);
      if (owner.source !== pluginId) throw new Error(`Tool unavailable: ${descriptor.id}`);
      const session = sessionFor(context);
      if (session.agentId && session.agentId !== descriptor.agent) throw new Error(t('agent.bindingChanged'));
      if (context.agentId !== descriptor.agent) throw new Error(t('agent.bindingChanged'));
      const nodeId = boundHarnessNodeId(session as never);
      const node = descriptor.nodeType || descriptor.state ? boundNode(session, descriptor) : undefined;
      const statePath = descriptor.state?.path;
      const beforeState = node && statePath ? readPath(node, statePath) : undefined;
      const beforeText = node && statePath ? JSON.stringify(beforeState ?? null) : '';
      const requestContext = {
        toolId: descriptor.id,
        requestId: context.requestId,
        turnId: context.turnId,
        agentId: context.agentId,
        agentSessionId: context.agentSessionId,
        conversationId: context.conversationId,
        projectKey: context.projectKey,
        nodeId: node?.id || nodeId,
        state: beforeState ?? null,
        stateText: beforeText,
      };
      if (descriptor.transport === 'session' && (!nodeId || !hasCreativeSessionFrame(pluginId, nodeId))) {
        throw new Error(`Tool unavailable: ${descriptor.id}`);
      }
      const envelope = await invokeCreativeToolEnvelope<unknown>(pluginId, descriptor.method, [input, requestContext], {
        ...(descriptor.transport === 'session' ? { nodeId } : {}),
        host: hostCapabilities(descriptor, pluginId, node?.id || nodeId),
        timeoutMs: descriptor.timeoutMs ?? 30000,
      });
      let result = envelope.result;
      if (descriptor.transport === 'session' && descriptor.agent === EDITOR_AGENT_ID && effect === 'project_write') {
        const reply = result as { success?: boolean; applied?: boolean } | null;
        const condition = descriptor.readOnlyWhen;
        if (
          reply?.success !== false &&
          reply?.applied !== false &&
          (!condition || input[condition.input] !== condition.equals)
        ) {
          assertAgentProject(context.projectKey, context.projectInstanceId, context.projectGeneration);
          await videoEditorSession(context.projectKey, nodeId)?.flush();
        }
      }
      if (envelope.state !== undefined && statePath) {
        assertAgentProject(context.projectKey, context.projectInstanceId, context.projectGeneration);
        const latest = boundNode(sessionFor(context), descriptor);
        if (latest !== node || JSON.stringify(readPath(latest, statePath) ?? null) !== beforeText) {
          return stateConflict(descriptor);
        }
        writePath(latest, statePath, envelope.state);
        latest.updatedAt = new Date().toISOString();
        recordCanvasHistory(
          catalogLabel(
            descriptor.state?.historyLabel || descriptor.title,
            descriptor.state?.historyLabel || descriptor.titleKey,
          ),
        );
        touchProject();
      }
      if (descriptor.stripBinaryPayloads) result = omitModelBinaryPayloads(result);
      if (descriptor.unlocksTools && result && typeof result === 'object' && !Array.isArray(result)) {
        // `unlockedTools` is a host-only instruction for the generic unlock
        // grant. The model only needs the tool list and count in the receipt.
        const { unlockedTools: ids, ...receipt } = result as Record<string, unknown>;
        if (Array.isArray(ids)) {
          const set = unlocked.get(context.conversationId) || new Set<string>();
          for (const id of ids) {
            if (typeof id !== 'string') continue;
            const candidate = owners.get(id);
            if (candidate?.source === pluginId && candidate.descriptor.locked) set.add(id);
          }
          unlocked.set(context.conversationId, set);
        }
        result = receipt;
      }
      return result;
    },
  };
}

/** Install plugin-declared Agent tools, keeping the host registry and agent grants in sync. */
export function syncCreativeAgentTools() {
  const desired = new Map<string, { signature: string; catalog: CreativeAgentToolCatalog }>();
  for (const record of creativePlugins.records) {
    if (!record.enabled || !record.manifest.permissions.includes('agent.tools') || !record.agentTools) continue;
    if (!isCreativeAgentToolCatalog(record.agentTools)) continue;
    const pluginId = record.manifest.id;
    if (desired.has(pluginId)) continue;
    desired.set(pluginId, {
      signature: [
        record.digest || '',
        record.manifest.entries?.agentTools || '',
        (record.manifest.canvasNodeTypes || []).join(','),
        catalogIdentity(record.agentTools),
      ].join(':'),
      catalog: record.agentTools,
    });
  }
  for (const [pluginId, state] of [...sources]) {
    const next = desired.get(pluginId);
    if (next && next.signature === state.signature) continue;
    for (const id of state.ids) {
      if (owners.get(id)?.source === pluginId) {
        unregisterAgentTool(id);
        owners.delete(id);
      }
    }
    clearAgentToolGrants(grantSource(pluginId));
    sources.delete(pluginId);
  }
  for (const [pluginId, entry] of desired) {
    if (sources.has(pluginId)) continue;
    const ids: string[] = [];
    const grants: Record<string, string[]> = {};
    for (const descriptor of entry.catalog.tools) {
      if (!isCreativeAgentToolDescriptor(descriptor)) continue;
      try {
        agentDefinition(descriptor.agent);
      } catch {
        continue;
      }
      if (hasAgentTool(descriptor.id)) continue;
      registerAgentTool(toolDefinition(pluginId, descriptor));
      owners.set(descriptor.id, { source: pluginId, descriptor });
      ids.push(descriptor.id);
      (grants[descriptor.agent] ||= []).push(descriptor.id);
    }
    sources.set(pluginId, { signature: entry.signature, ids });
    if (Object.keys(grants).length) setAgentToolGrants(grantSource(pluginId), grants);
    else clearAgentToolGrants(grantSource(pluginId));
  }
}

export function isCreativeAgentTool(toolId: string) {
  return owners.has(toolId);
}
