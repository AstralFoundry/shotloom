import { desktopApi } from '../services/desktopApi';
import { reactive } from './domainReactivity';

export interface CreativePlugin {
  manifest: {
    icon?: string;
    id: string;
    version: string;
    name: string;
    schema: number;
    permissions: string[];
    entries: Record<string, string>;
    contributes?: Partial<Record<'toolbar' | 'contextMenu', Array<{ target: string; title: string; entry: string; icon?: string; surface?: 'modal' | 'left' | 'right' | 'workspace' }>>>;
    agent?: { skill: string; tools: Record<string, string> };
  };
  digest: string;
  enabled: boolean;
  bytes: number;
  previousVersion?: string;
}

type Operation = 'install' | 'uninstall' | 'rollback' | 'enable' | 'disable' | 'cancel' | 'catalog' | 'download';
export const creativePlugins = reactive({
  records: [] as CreativePlugin[], ready: false, busy: '', error: '',
  releases: [] as Array<{ id: string; version: string; digest: string; bytes: number; name: string; icon?: string }>,
});
let subscribed = false;
let revision = 0;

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
    if (request === revision && Array.isArray(records)) creativePlugins.records = records;
  } catch (error) {
    if (request === revision) creativePlugins.error = String(error);
  } finally {
    if (request === revision) creativePlugins.ready = true;
  }
}

export async function manageCreativePlugin(operation: Operation, id?: string) {
  if (creativePlugins.busy && operation !== 'cancel') return;
  if (operation !== 'cancel') creativePlugins.busy = operation;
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
      creativePlugins.records = result;
      creativePlugins.ready = true;
    }
  } catch (error) {
    creativePlugins.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (operation !== 'cancel') creativePlugins.busy = '';
  }
}

export function creativeEntry(id: string, entry: string) {
  const plugin = creativePlugins.records.find(item => item.manifest.id === id && item.enabled);
  const path = plugin?.manifest.entries[entry];
  return plugin && path ? `shotloom-plugin://${plugin.digest}/${path}` : null;
}

export function creativeNodePlugins() {
  return creativePlugins.records.filter(plugin => plugin.enabled && plugin.manifest.entries?.node &&
    !['shotloom.editor', 'shotloom.director'].includes(plugin.manifest.id));
}

export function creativeToolbar(scope: string | null, location: 'toolbar' | 'contextMenu' = 'toolbar') {
  return creativePlugins.records.flatMap(plugin => !plugin.enabled ? [] :
    (plugin.manifest.contributes?.[location] ?? []).flatMap((tool, index) => tool.target === scope
      ? [{ ...tool, plugin, key: `${location}:${plugin.digest}:${index}` }] : []));
}
