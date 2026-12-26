import { t, type MessageKey } from '../../i18n/index.ts';
import { canvasSectionMembers } from './CanvasSections.ts';

export type CanvasOutlineMode = 'group' | 'type';

export interface CanvasOutlineNode {
  id: string;
  type: string;
  title?: string;
  prompt?: string;
  artifactType?: string;
  archived?: boolean;
  x?: number;
  y?: number;
  canvasWidth?: number;
  canvasHeight?: number;
  canvasSectionId?: string | null;
  uploadedFile?: Record<string, unknown>;
  generatedOutputs?: Array<Record<string, unknown>>;
  selectedOutputNodeId?: string;
  filePath?: string;
  previewUrl?: string;
  url?: string;
  content?: string;
  [key: string]: unknown;
}

export interface CanvasOutlineItem {
  nodeId: string;
  title: string;
  typeLabel: string;
  subtitle: string;
  kind: 'image' | 'video' | 'audio' | 'text' | 'other';
  thumbnail: {
    path: string;
    previewUrl: string;
    kind: 'image' | 'video' | 'audio';
    revision: string;
  } | null;
}

export interface CanvasOutlineGroup {
  id: string;
  label: string;
  kind: 'section' | 'type' | 'ungrouped';
  sectionId?: string;
  count: number;
  items: CanvasOutlineItem[];
}

const typeLabelKeys: Record<string, MessageKey> = {
  canvasSection: 'canvas.outline.type.section',
  imageGeneration: 'canvas.outline.type.image',
  videoGeneration: 'canvas.outline.type.video',
  audioGeneration: 'canvas.outline.type.audio',
  textGeneration: 'canvas.outline.type.text',
  batchTable: 'canvas.outline.type.table',
  threeDDirector: 'canvas.outline.type.director',
  clipStudio: 'canvas.outline.type.editor',
  creative: 'canvas.outline.type.creative',
  resource: 'canvas.outline.type.resource',
};

const orderedTypes = [
  'videoGeneration',
  'imageGeneration',
  'audioGeneration',
  'textGeneration',
  'batchTable',
  'threeDDirector',
  'clipStudio',
  'creative',
  'canvasSection',
] as const;

function kindOfNode(node: CanvasOutlineNode): CanvasOutlineItem['kind'] {
  if (node.type === 'videoGeneration') return 'video';
  if (node.type === 'audioGeneration') return 'audio';
  if (node.type === 'textGeneration' || node.type === 'batchTable') return 'text';
  if (node.type === 'imageGeneration') return 'image';
  const media = String(node.uploadedFile?.resourceType || node.uploadedFile?.mimeType || '').toLowerCase();
  if (media.includes('video')) return 'video';
  if (media.includes('audio')) return 'audio';
  if (media.includes('image')) return 'image';
  return 'other';
}

function nodeTypeLabel(node: CanvasOutlineNode): string {
  return t(typeLabelKeys[node.type] || 'canvas.outline.type.other');
}

export function outlineNodeThumbnail(node: CanvasOutlineNode): CanvasOutlineItem['thumbnail'] {
  const outputs = Array.isArray(node.generatedOutputs) ? node.generatedOutputs : [];
  const selected =
    outputs.find((item) => item && String(item.id) === String(node.selectedOutputNodeId || '')) ||
    outputs.find((item) => item && item.selected) ||
    outputs.at(-1) ||
    node.uploadedFile;
  const source = (selected && typeof selected === 'object' ? selected : {}) as Record<string, unknown>;
  const path = String(source.filePath || source.path || source.originalPath || '');
  const previewUrl = String(source.previewUrl || source.url || '');
  if (!path && !previewUrl) return null;
  const kind = kindOfNode(node);
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio') return null;
  return {
    path,
    previewUrl,
    kind,
    revision: String(source.revision || source.updatedAt || source.createdAt || node.id),
  };
}

function outlineSubtitle(node: CanvasOutlineNode, sectionTitle: string): string {
  const parts: string[] = [];
  if (sectionTitle) parts.push(sectionTitle);
  if (typeof node.artifactType === 'string' && node.artifactType !== 'other') {
    const key = `assets.purpose.${node.artifactType}` as MessageKey;
    const label = t(key);
    if (label !== key) parts.push(label);
  }
  if (typeof node.status === 'string' && ['running', 'failed', 'completed'].includes(node.status)) {
    parts.push(t(`canvas.outline.status.${node.status}` as MessageKey));
  }
  if (!parts.length) parts.push(nodeTypeLabel(node));
  return parts.join(' · ');
}

function outlineMatches(node: CanvasOutlineNode, sectionTitle: string, query: string): boolean {
  if (!query) return true;
  const typeLabel = nodeTypeLabel(node);
  const haystack = [node.title, node.prompt, node.artifactType, sectionTitle, typeLabel]
    .filter((value) => typeof value === 'string')
    .join(' ')
    .toLocaleLowerCase();
  return haystack.includes(query);
}

/**
 * 画布节点大纲：按分区或节点类型聚合可导航条目。
 * 只读画布快照，不改变任何节点状态。
 */
export function buildCanvasOutline(
  nodes: CanvasOutlineNode[],
  options: { mode: CanvasOutlineMode; query?: string; sectionTitleById?: Map<string, string> },
): CanvasOutlineGroup[] {
  const live = nodes.filter((node) => node && !node.archived);
  const sections = live.filter((node) => node.type === 'canvasSection');
  const sectionTitle = (sectionId: string | null | undefined) =>
    sectionId ? String(options.sectionTitleById?.get(sectionId) || '') : '';
  const query = String(options.query || '')
    .trim()
    .toLocaleLowerCase();

  const itemFor = (node: CanvasOutlineNode, memberOf?: string): CanvasOutlineItem => {
    const parentTitle = memberOf !== undefined ? memberOf : sectionTitle(node.canvasSectionId);
    return {
      nodeId: node.id,
      title: String(node.title || nodeTypeLabel(node)).trim() || nodeTypeLabel(node),
      typeLabel: nodeTypeLabel(node),
      subtitle: outlineSubtitle(node, parentTitle),
      kind: kindOfNode(node),
      thumbnail: outlineNodeThumbnail(node),
    };
  };

  if (options.mode === 'type') {
    const groups: CanvasOutlineGroup[] = [];
    for (const type of orderedTypes) {
      const typed = live.filter((node) => node.type === type);
      if (!typed.length) continue;
      const items = typed
        .map((node) => ({ node, item: itemFor(node) }))
        .filter(({ node }) => outlineMatches(node, sectionTitle(node.canvasSectionId), query))
        .map(({ item }) => item);
      if (items.length || !query)
        groups.push({
          id: `type:${type}`,
          label: t(typeLabelKeys[type] || 'canvas.outline.type.other'),
          kind: 'type',
          count: items.length,
          items,
        });
    }
    const known = new Set<string>(orderedTypes);
    const other = live.filter((node) => !known.has(node.type));
    if (other.length) {
      const items = other
        .filter((node) => outlineMatches(node, sectionTitle(node.canvasSectionId), query))
        .map((node) => itemFor(node));
      if (items.length || !query)
        groups.push({
          id: 'type:other',
          label: t('canvas.outline.type.other'),
          kind: 'type',
          count: items.length,
          items,
        });
    }
    return groups;
  }

  const groups: CanvasOutlineGroup[] = [];
  const claimed = new Set<string>();
  for (const section of sections) {
    const members = canvasSectionMembers(section as never, live as never) as CanvasOutlineNode[];
    for (const member of members) claimed.add(member.id);
    const title = String(section.title || t('canvas.section.default'));
    const items = members.filter((node) => outlineMatches(node, title, query)).map((node) => itemFor(node, title));
    if (items.length || (!query && title.toLocaleLowerCase().includes(query)))
      groups.push({
        id: `section:${section.id}`,
        label: title,
        kind: 'section',
        sectionId: section.id,
        count: items.length,
        items,
      });
  }
  const ungrouped = live.filter(
    (node) => node.type !== 'canvasSection' && !claimed.has(node.id) && !sectionTitle(node.canvasSectionId),
  );
  const ungroupedItems = ungrouped.filter((node) => outlineMatches(node, '', query)).map((node) => itemFor(node, ''));
  if (ungroupedItems.length || !query)
    groups.push({
      id: 'ungrouped',
      label: t('canvas.outline.ungrouped'),
      kind: 'ungrouped',
      count: ungroupedItems.length,
      items: ungroupedItems,
    });
  return groups.filter((group) => !query || group.items.length > 0);
}

export function outlineItemCount(groups: CanvasOutlineGroup[]): number {
  return groups.reduce((total, group) => total + group.count, 0);
}
