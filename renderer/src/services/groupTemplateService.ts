import { t } from '../i18n/index.ts';
import { canvasSectionMembers } from '../domain/graph/CanvasSections.ts';
import {
  buildGroupTemplate,
  GROUP_TEMPLATE_EXTENSION,
  groupTemplateEnvelope,
  instantiateGroupTemplate,
  parseGroupTemplate,
  type CanvasGroupTemplate,
} from '../domain/graph/GroupTemplate.ts';
import { canvasNodeDimensions } from '../domain/graph/CanvasNodeDimensions.ts';
import { desktopApi } from './desktopApi';
import { recordCanvasHistory } from '../store/canvasHistoryStore';
import { upsertGroupTemplate } from '../store/groupTemplateStore';
import { showToast } from '../store/notificationStore';
import { store, touchProject } from '../store/projectStore';
import { uid } from '../utils/format';

type AnyRecord = Record<string, any>;

export function currentSectionTemplate(sectionId: string, title?: string): CanvasGroupTemplate | null {
  const section = (store.project.nodes || []).find(
    (node: AnyRecord) => node.id === sectionId && node.type === 'canvasSection' && !node.archived,
  );
  if (!section) return null;
  return buildGroupTemplate({
    id: uid(),
    section,
    nodes: store.project.nodes as never,
    edges: store.project.edges as never,
    ...(title !== undefined ? { title } : {}),
  });
}

/** 把画布分区保存到全局分组模板库；只保存提示词、模型参数与连线骨架。 */
export async function saveSectionAsTemplate(sectionId: string, title?: string): Promise<CanvasGroupTemplate | null> {
  const template = currentSectionTemplate(sectionId, title);
  if (!template) {
    showToast(t('canvas.template.sectionMissing'));
    return null;
  }
  await upsertGroupTemplate(template);
  showToast(
    t('canvas.template.saved', { name: template.title || t('canvas.template.untitled'), count: template.nodeCount }),
  );
  return template;
}

export async function exportSectionTemplate(sectionId: string, title?: string) {
  const template = currentSectionTemplate(sectionId, title);
  if (!template) {
    showToast(t('canvas.template.sectionMissing'));
    return null;
  }
  const safeName = (template.title || t('canvas.template.untitled')).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60);
  const result = await desktopApi.file.saveJson(
    `${safeName}${GROUP_TEMPLATE_EXTENSION}`,
    groupTemplateEnvelope(template),
  );
  if (result) showToast(t('canvas.template.exported', { name: safeName }));
  return result;
}

export async function importGroupTemplateFromFile(): Promise<CanvasGroupTemplate | null> {
  const picked = await desktopApi.file.pickResource('text');
  if (!picked) return null;
  const path = String((picked as AnyRecord).path || (picked as AnyRecord).filePath || '');
  if (!path) return null;
  try {
    const buffer = await desktopApi.file.readArrayBuffer(path);
    const raw = JSON.parse(new TextDecoder().decode(buffer));
    const template = parseGroupTemplate(raw);
    const stored = { ...template, id: uid(), updatedAt: new Date().toISOString() };
    await upsertGroupTemplate(stored);
    showToast(t('canvas.template.imported', { name: stored.title || t('canvas.template.untitled') }));
    return stored;
  } catch (cause) {
    showToast(t('canvas.template.invalid', { detail: cause instanceof Error ? cause.message : String(cause) }));
    return null;
  }
}

/**
 * 在画布指定位置插入分组模板：新建分区、节点和连线，不复制素材或主体卡。
 */
export function insertGroupTemplateAt(
  template: CanvasGroupTemplate,
  position: { x: number; y: number },
): { sectionId: string; nodeIds: string[] } {
  recordCanvasHistory(t('canvas.template.inserted', { name: template.title || t('canvas.template.untitled') }));
  const { section, nodes, edges } = instantiateGroupTemplate(template, position, uid);
  const project = store.project;
  project.nodes.push(section, ...nodes);
  project.edges.push(...edges);
  store.selectedNodeIds = [section.id];
  store.selectedNodeId = section.id;
  touchProject();
  return { sectionId: section.id, nodeIds: nodes.map((node) => node.id) };
}

/** 统计模板内节点与输入槽，供模板库列表展示。 */
export function templateSummary(template: CanvasGroupTemplate) {
  return {
    nodes: template.nodeCount,
    connections: template.connectionCount,
    slots: template.slots.length,
    updatedAt: template.updatedAt,
  };
}

/** 让模板槽位在保存前识别主体卡与外部引用，供调用方读取分区成员尺寸。 */
export function templateBounds(sectionId: string) {
  const section = (store.project.nodes || []).find(
    (node: AnyRecord) => node.id === sectionId && node.type === 'canvasSection',
  );
  if (!section) return null;
  const members = canvasSectionMembers(section, store.project.nodes as never) as AnyRecord[];
  const sizes = members.map((member: AnyRecord) => canvasNodeDimensions(member as never));
  return {
    members: members.length,
    width: Number(section.canvasWidth) || 0,
    height: Number(section.canvasHeight) || 0,
    sizes,
  };
}
