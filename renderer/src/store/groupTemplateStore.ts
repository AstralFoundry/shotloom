import { parseGroupTemplate, type CanvasGroupTemplate } from '../domain/graph/GroupTemplate';
import { desktopApi } from '../services/desktopApi';
import { reactive } from './domainReactivity';

type AnyRecord = Record<string, any>;

export const groupTemplatesStore = reactive({
  storageVersion: 1,
  templates: [] as CanvasGroupTemplate[],
  loaded: false,
});

export async function loadGlobalGroupTemplates() {
  const storage = (await desktopApi.groupTemplates.getGlobal()) as AnyRecord;
  groupTemplatesStore.storageVersion = Number(storage?.storageVersion) || 1;
  const templates: CanvasGroupTemplate[] = [];
  for (const raw of Array.isArray(storage?.templates) ? storage.templates : []) {
    try {
      templates.push(parseGroupTemplate(raw));
    } catch {
      /* 忽略损坏的历史模板条目，不影响其他模板 */
    }
  }
  groupTemplatesStore.templates = templates;
  groupTemplatesStore.loaded = true;
  return templates;
}

export async function saveGlobalGroupTemplates() {
  const snapshot = JSON.parse(
    JSON.stringify({
      storageVersion: groupTemplatesStore.storageVersion,
      templates: groupTemplatesStore.templates,
    }),
  );
  await desktopApi.groupTemplates.setGlobal(snapshot);
  return groupTemplatesStore.templates;
}

/** 新增或按 id 替换模板，并立即落盘到全局模板库。 */
export async function upsertGroupTemplate(template: CanvasGroupTemplate): Promise<CanvasGroupTemplate> {
  if (!groupTemplatesStore.loaded) await loadGlobalGroupTemplates();
  const next = [...groupTemplatesStore.templates];
  const index = next.findIndex((item) => item.id === template.id);
  if (index >= 0) next[index] = template;
  else next.unshift(template);
  groupTemplatesStore.templates = next;
  await saveGlobalGroupTemplates();
  return template;
}

export async function removeGroupTemplate(id: string): Promise<boolean> {
  if (!groupTemplatesStore.loaded) await loadGlobalGroupTemplates();
  const next = groupTemplatesStore.templates.filter((item) => item.id !== id);
  if (next.length === groupTemplatesStore.templates.length) return false;
  groupTemplatesStore.templates = next;
  await saveGlobalGroupTemplates();
  return true;
}
