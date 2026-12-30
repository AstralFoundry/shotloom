import { desktopApi } from '../services/desktopApi';
import { reactive } from './domainReactivity';
import type { WorkspaceBridgeProtocol } from '../../../shared/workspaceCapabilities';
import { isCreativeAgentToolCatalog, type CreativeAgentToolCatalog } from '../../../shared/creativeAgentTools';
import type { AgentPetCatalog } from '../../../shared/agentPets';

interface NodeContribution {
  id: string;
  title: string;
  entry: string;
  width?: number;
  height?: number;
  agentTools?: string[];
}
export interface CreativePlugin {
  manifest: {
    icon?: string;
    id: string;
    version: string;
    name: string;
    schema: number;
    api?: 1 | 2;
    permissions: string[];
    canvasNodeTypes?: string[];
    workspaceBridge?: WorkspaceBridgeProtocol;
    agentPets?: AgentPetCatalog;
    entries: Record<string, string>;
    contributes?: Partial<
      Record<
        'toolbar' | 'contextMenu',
        Array<{
          target: string;
          title: string;
          entry: string;
          icon?: string;
          shortcut?: string;
          surface?: 'modal' | 'left' | 'right' | 'workspace';
          width?: number;
          height?: number;
        }>
      >
    > & { nodes?: NodeContribution[] };
    agent?: { skill: string; tools: Record<string, string> };
  };
  /** Agent tool catalog shipped by the plugin, loaded when the plugin list refreshes. */
  agentTools?: CreativeAgentToolCatalog;
  digest: string;
  enabled: boolean;
  bytes: number;
  previousVersion?: string;
}

type Operation = 'install' | 'uninstall' | 'rollback' | 'enable' | 'disable' | 'cancel' | 'catalog' | 'download';
export const creativePlugins = reactive({
  records: [] as CreativePlugin[],
  ready: false,
  busy: '',
  /** 当前正在操作的插件 id（下载/安装时用于在对应卡片上显示 loading）。 */
  busyId: '',
  error: '',
  releases: [] as Array<{ id: string; version: string; digest: string; bytes: number; name: string; icon?: string }>,
});
let subscribed = false;
let revision = 0;

/** 把已启用创作工具的工具栏入口注册到节点工具条，让它们和内置工具一起被管理。 */
export function syncCreativeToolbarTools(records: CreativePlugin[] = creativePlugins.records) {
  const tools: Partial<Record<NodeToolbarScope, NodeToolDefinition[]>> = {};
  for (const plugin of records) {
    if (!plugin.enabled) continue;
    (plugin.manifest.contributes?.toolbar ?? []).forEach((tool, index) => {
      if (tool.target !== 'image' && tool.target !== 'video' && tool.target !== 'audio') return;
      const scope: NodeToolbarScope = tool.target;
      const definitions = tools[scope] ?? (tools[scope] = []);
      definitions.push({
        id: `plugin:${plugin.manifest.id}:creative-toolbar-${index}`,
        label: tool.title,
        icon: 'blocks',
        interaction: 'opens_panel',
        panelKey: `toolbar:${plugin.digest}:${index}`,
        ...(tool.icon ? { iconUrl: `shotloom-plugin://${plugin.digest}/${tool.icon}` } : {}),
        ...(tool.shortcut ? { shortcut: tool.shortcut } : {}),
        autoPin: true,
      });
    });
  }
  setCreativeToolbarTools(tools);
}

async function withAgentTools(records: CreativePlugin[]): Promise<CreativePlugin[]> {
  return Promise.all(
    records.map(async (record) => {
      const path = record.manifest?.entries?.agentTools;
      if (
        !record.enabled ||
        !path ||
        !record.manifest.permissions?.includes('agent.tools') ||
        !record.digest ||
        !/^[a-z][a-z0-9_-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*\.json$/.test(path)
      )
        return record;
      try {
        // The app CSP excludes plugin origins from connect-src. Read this declared
        // asset through the same trusted registry boundary used for plugin layouts.
        const catalog = await desktopApi.creativePlugins.manage('agentTools', record.digest);
        if (!isCreativeAgentToolCatalog(catalog)) throw new Error('Invalid Agent tool catalog');
        return { ...record, agentTools: catalog };
      } catch {
        const { agentTools: _invalid, ...rest } = record;
        return rest;
      }
    }),
  );
}

export async function loadCreativePlugins() {
  const api = desktopApi.creativePlugins;
  if (!api.supported) return;
  const request = ++revision;
  try {
    if (!subscribed) {
      api.onChanged(() => void loadCreativePlugins());
      subscribed = true;
    }
    const records = await api.manage('list');
    if (request === revision && Array.isArray(records)) {
      const loaded = await withAgentTools(records);
      if (request === revision) {
        creativePlugins.records = loaded;
        syncCreativeToolbarTools(loaded);
      }
    }
  } catch (error) {
    if (request === revision) creativePlugins.error = String(error);
  } finally {
    if (request === revision) creativePlugins.ready = true;
  }
}

export async function manageCreativePlugin(operation: Operation, id?: string) {
  if (creativePlugins.busy && operation !== 'cancel') return;
  if (operation !== 'cancel') {
    creativePlugins.busy = operation;
    creativePlugins.busyId = id || '';
  }
  if (operation === 'catalog') creativePlugins.releases = [];
  creativePlugins.error = '';
  try {
    const result = await desktopApi.creativePlugins.manage(operation, id);
    if (operation === 'catalog' && Array.isArray(result)) {
      creativePlugins.releases = result;
      return;
    }
    if (Array.isArray(result)) {
      revision++;
      const loaded = await withAgentTools(result);
      creativePlugins.records = loaded;
      syncCreativeToolbarTools(loaded);
      creativePlugins.ready = true;
    }
  } catch (error) {
    creativePlugins.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (operation !== 'cancel') {
      creativePlugins.busy = '';
      creativePlugins.busyId = '';
    }
  }
}

export function creativeEntry(id: string, entry: string) {
  const plugin = creativePlugins.records.find((item) => item.manifest.id === id && item.enabled);
  const path = plugin?.manifest.entries[entry];
  return plugin && path ? `shotloom-plugin://${plugin.digest}/${path}` : null;
}

import {
  hasCanvasBindings,
  hasNativeEntries,
  isCreativeBinding,
  manifestProvidesBinding,
  type CreativeBinding,
} from '../../../shared/creativeBindings';
import { setCreativeToolbarTools, type NodeToolDefinition, type NodeToolbarScope } from '../utils/canvasNodeToolbar';

/** The plugin record that declares it supplies a runtime for a built-in canvas node type. */
export function creativeBindingPlugin(type: CreativeBinding) {
  return creativePlugins.records.find((plugin) => manifestProvidesBinding(plugin.manifest, type));
}

export function creativeBindingEntry(type: CreativeBinding, entry: string) {
  const plugin = creativeBindingPlugin(type);
  const path = plugin?.manifest.entries[entry];
  return plugin?.enabled && path ? `shotloom-plugin://${plugin.digest}/${path}` : null;
}

export function nativeNodeAvailable(type: string) {
  if (!isCreativeBinding(type)) return true;
  const plugin = creativeBindingPlugin(type);
  return Boolean(plugin?.enabled && hasNativeEntries(plugin.manifest.entries));
}

export function creativeNodePlugins() {
  return creativePlugins.records.flatMap((plugin) => {
    if (!plugin.enabled) return [];
    const { manifest } = plugin;
    const nodes: NodeContribution[] = [...(manifest.contributes?.nodes ?? [])];
    if (manifest.entries.node && !hasCanvasBindings(manifest)) {
      nodes.unshift({ id: '', title: manifest.name, entry: manifest.entries.node });
    }
    return nodes.map((node) => ({
      manifest,
      node,
      key: `creative:${manifest.id}${node.id ? `:${node.id}` : ''}`,
      url: `shotloom-plugin://${plugin.digest}/${node.entry}`,
    }));
  });
}

export function creativeToolbar(scope: string | null, location: 'toolbar' | 'contextMenu' = 'toolbar') {
  return creativePlugins.records.flatMap((plugin) =>
    !plugin.enabled
      ? []
      : (plugin.manifest.contributes?.[location] ?? []).flatMap((tool, index) =>
          tool.target === scope ? [{ ...tool, plugin, key: `${location}:${plugin.digest}:${index}` }] : [],
        ),
  );
}
