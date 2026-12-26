import { t } from '../i18n/index.ts';
import {
  assetCategoryIdForEntityCard,
  compileEntityCardPrompt,
  entityCardCategoryForPurpose,
  entityCardContentChanged,
  entityCardOfAsset,
  entityCardPrimaryMaterialId,
  isEntityCardEdgeStale,
  normalizeEntityCard,
  normalizeEntityCardCategory,
  type EntityCardCategory,
  type EntityCardDefinition,
  type EntityCardReference,
} from '../domain/asset/EntityCard.ts';
import { creativeBibleHasContent, normalizeCreativeBible, type CreativeBible } from '../domain/asset/CreativeBible.ts';
import { addNode } from './nodeStore.ts';
import { store, touchProject } from './projectStore.ts';
import { uid } from '../utils/format.ts';

type AnyRecord = Record<string, any>;

function projectMaterials(): AnyRecord[] {
  return Array.isArray(store.project.materials) ? (store.project.materials as AnyRecord[]) : [];
}

function projectAssets(): AnyRecord[] {
  return Array.isArray(store.project.assets) ? (store.project.assets as AnyRecord[]) : [];
}

export function findEntityCardAsset(assetId: string): AnyRecord | null {
  return projectAssets().find((asset) => String(asset.id) === assetId) || null;
}

/** 项目里可作为 @ 主体卡引用的素材：有主体卡记录且至少有一张真实参考图。 */
export function listEntityCards(project: AnyRecord = store.project): AnyRecord[] {
  return (Array.isArray(project.assets) ? project.assets : []).filter((asset: AnyRecord) => {
    if (!asset?.entityCard) return false;
    const materialId = entityCardPrimaryMaterialId(asset);
    return Boolean(materialId && (project.materials || []).some((material: AnyRecord) => material.id === materialId));
  });
}

export function creativeBible(): CreativeBible {
  return normalizeCreativeBible(store.project.creativeBible);
}

export function updateCreativeBible(patch: Partial<CreativeBible>): CreativeBible {
  const next = normalizeCreativeBible({ ...creativeBible(), ...patch, updatedAt: new Date().toISOString() });
  store.project.creativeBible = next;
  touchProject();
  return next;
}

/** 把设定集画风/色彩补进尚未填写一致性约束的主体卡；不覆盖已有内容。 */
export function syncCreativeBibleToEntityCards(): number {
  const bible = creativeBible();
  if (!creativeBibleHasContent(bible)) return 0;
  const style = [
    bible.style && `${t('creativeBible.field.style')}：${bible.style}`,
    bible.color && `${t('creativeBible.field.color')}：${bible.color}`,
  ]
    .filter(Boolean)
    .join('；');
  let changed = 0;
  for (const asset of listEntityCards()) {
    const card = entityCardOfAsset(asset);
    if (!card || card.definition.consistencyPrompt?.trim()) continue;
    asset.entityCard = {
      ...card,
      definition: { ...card.definition, consistencyPrompt: style },
      version: card.version + 1,
      updatedAt: new Date().toISOString(),
    };
    syncEntityCardToNodes(asset);
    changed++;
  }
  if (changed) touchProject();
  return changed;
}

export function createEntityCard(input: {
  name: string;
  category?: unknown;
  materialId?: string;
  references?: EntityCardReference[];
  definition?: EntityCardDefinition;
  allowAgentEdit?: boolean;
}): AnyRecord {
  const category = normalizeEntityCardCategory(input.category);
  const name =
    String(input.name || '').trim() || t('entityCard.defaultName', { category: t(`assets.purpose.${category}`) });
  const references = input.references?.length
    ? input.references
    : input.materialId
      ? [{ materialId: input.materialId, role: 'primary' }]
      : [];
  const card = normalizeEntityCard(
    {
      version: 1,
      category,
      definition: input.definition || {},
      references,
      allowAgentEdit: input.allowAgentEdit === true,
      updatedAt: new Date().toISOString(),
    },
    category,
  );
  const asset: AnyRecord = {
    id: uid(),
    name,
    code: '',
    phone: '',
    category: assetCategoryIdForEntityCard(category),
    note: '',
    tags: [t('entityCard.tag'), t(`assets.purpose.${category}`)],
    materialId: card.references[0]?.materialId || '',
    resourceType: 'image',
    sourceType: 'entity-card',
    nodeType: 'imageGeneration',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    entityCard: card,
  };
  projectAssets().unshift(asset);
  store.project.assets = projectAssets();
  touchProject();
  return asset;
}

/**
 * 给已有素材补齐主体卡字段（从图片节点“存为主体卡”时调用）。
 * 已存在时保留原卡设定，只校正分类与参考图主图。
 */
export function ensureEntityCardForAsset(assetId: string, category?: EntityCardCategory): AnyRecord | null {
  const asset = findEntityCardAsset(assetId);
  if (!asset) return null;
  const existing = entityCardOfAsset(asset);
  const nextCategory = category || existing?.category || entityCardCategoryForPurpose(asset.category) || 'character';
  if (existing) {
    if (
      existing.category !== nextCategory ||
      (asset.materialId && existing.references[0]?.materialId !== asset.materialId)
    ) {
      const references =
        asset.materialId && existing.references[0]?.materialId !== asset.materialId
          ? [
              { materialId: String(asset.materialId), role: 'primary' },
              ...existing.references.filter((item) => item.materialId !== asset.materialId),
            ]
          : existing.references;
      asset.entityCard = {
        ...existing,
        category: nextCategory,
        references,
        version: existing.version + 1,
        updatedAt: new Date().toISOString(),
      };
      asset.category = assetCategoryIdForEntityCard(nextCategory);
      asset.updatedAt = new Date().toISOString();
      syncEntityCardToNodes(asset);
      touchProject();
    }
    return asset;
  }
  const materialId = String(asset.materialId || '').trim();
  const card = normalizeEntityCard(
    {
      version: 1,
      category: nextCategory,
      definition: { description: String(asset.note || '').trim() },
      references: materialId ? [{ materialId, role: 'primary' }] : [],
      allowAgentEdit: false,
      updatedAt: new Date().toISOString(),
    },
    nextCategory,
  );
  asset.category = assetCategoryIdForEntityCard(nextCategory);
  asset.entityCard = card;
  asset.sourceType = asset.sourceType || 'entity-card';
  asset.updatedAt = new Date().toISOString();
  touchProject();
  return asset;
}

export interface EntityCardPatch {
  name?: string;
  category?: EntityCardCategory;
  definition?: EntityCardDefinition;
  references?: EntityCardReference[];
  allowAgentEdit?: boolean;
}

/**
 * 修改主体卡。内容变化会升版并同步画布上绑定该卡的节点；
 * 引用了旧版的镜头保留旧版本号，由界面提醒用户忽略或按新版重生成。
 */
export function updateEntityCard(
  assetId: string,
  patch: EntityCardPatch,
  options: { actor?: 'user' | 'agent' } = {},
): AnyRecord | null {
  const asset = findEntityCardAsset(assetId);
  if (!asset) return null;
  const current = entityCardOfAsset(asset) || normalizeEntityCard({}, patch.category || 'character');
  if (options.actor === 'agent' && !current.allowAgentEdit) throw new Error(t('entityCard.agentEditBlocked'));
  const next = normalizeEntityCard(
    {
      ...current,
      ...(patch.category === undefined ? {} : { category: patch.category }),
      ...(patch.definition === undefined ? {} : { definition: patch.definition }),
      ...(patch.references === undefined ? {} : { references: patch.references }),
      ...(patch.allowAgentEdit === undefined ? {} : { allowAgentEdit: patch.allowAgentEdit }),
    },
    current.category,
  );
  const changed = entityCardContentChanged(current, next);
  const name = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 80) : asset.name;
  if (name !== asset.name) {
    asset.name = name;
    asset.updatedAt = new Date().toISOString();
  }
  if (changed) {
    next.version = current.version + 1;
    next.updatedAt = new Date().toISOString();
  }
  if (changed || next.allowAgentEdit !== current.allowAgentEdit || !asset.entityCard) {
    asset.entityCard = next;
    asset.category = assetCategoryIdForEntityCard(next.category);
    asset.materialId = next.references[0]?.materialId || '';
    asset.updatedAt = new Date().toISOString();
    if (changed) syncEntityCardToNodes(asset);
  }
  store.project.assets = projectAssets();
  touchProject();
  return asset;
}

export function duplicateEntityCard(assetId: string): AnyRecord | null {
  const source = findEntityCardAsset(assetId);
  const card = entityCardOfAsset(source);
  if (!source || !card) return null;
  const copy: AnyRecord = {
    ...JSON.parse(JSON.stringify(source)),
    id: uid(),
    name: t('entityCard.duplicateName', {
      name: source.name || t('entityCard.defaultName', { category: t(`assets.purpose.${card.category}`) }),
    }),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    entityCard: {
      ...card,
      version: 1,
      allowAgentEdit: false,
      updatedAt: new Date().toISOString(),
    },
  };
  projectAssets().unshift(copy);
  store.project.assets = projectAssets();
  touchProject();
  return copy;
}

function entityMaterial(materialId: string) {
  return projectMaterials().find((material) => String(material.id) === materialId) || null;
}

/** 将主体卡的最新名称与主图同步到画布上绑定它的节点。 */
export function syncEntityCardToNodes(asset: AnyRecord): void {
  const card = entityCardOfAsset(asset);
  if (!card) return;
  const primaryMaterial = entityMaterial(entityCardPrimaryMaterialId(asset));
  const primaryPath = String(primaryMaterial?.path || primaryMaterial?.filePath || '');
  for (const node of (store.project.nodes || []) as AnyRecord[]) {
    if (String(node.entityCardId || '') !== String(asset.id)) continue;
    node.title = asset.name || node.title;
    node.artifactType = card.category;
    node.entityCardRole = card.category;
    node.entityCardVersion = card.version;
    if (primaryMaterial?.id) {
      node.materialId = primaryMaterial.id;
      node.resourceType = 'image';
      node.uploadedFile = {
        ...(node.uploadedFile || {}),
        name: asset.name || primaryMaterial.name || node.title,
        path: primaryPath,
        filePath: primaryPath,
        fileName: asset.name || primaryMaterial.name || node.title,
        type: primaryMaterial.mimeType || (node.uploadedFile || {}).type || 'image/png',
        mimeType: primaryMaterial.mimeType || (node.uploadedFile || {}).mimeType || 'image/png',
        size: Number(primaryMaterial.size || 0),
        materialId: primaryMaterial.id,
        resourceType: 'image',
        source: 'entity-card',
      };
    }
    node.updatedAt = new Date().toISOString();
  }
}

/**
 * 找到或创建主体卡在画布上的绑定节点。
 * 绑定节点就是普通图片引用节点，沿用现有连线与生成输入链路。
 */
export function ensureEntityCardNode(assetId: string, position?: { x: number; y: number }): AnyRecord | null {
  const asset = findEntityCardAsset(assetId);
  const card = entityCardOfAsset(asset);
  if (!asset || !card) return null;
  const material = entityMaterial(entityCardPrimaryMaterialId(asset));
  if (!material) return null;
  const existing = ((store.project.nodes || []) as AnyRecord[]).find(
    (node) => !node.archived && String(node.entityCardId || '') === assetId,
  );
  if (existing) {
    if (card.version !== existing.entityCardVersion) syncEntityCardToNodes(asset);
    return existing;
  }
  const path = String(material.path || material.filePath || '');
  const node = addNode('imageGeneration', { select: false }) as AnyRecord;
  const size = { width: 360, height: 240 };
  Object.assign(node, {
    title: asset.name,
    prompt: '',
    artifactType: card.category,
    entityCardId: assetId,
    entityCardVersion: card.version,
    entityCardRole: card.category,
    sourceType: 'entity-card',
    materialId: material.id,
    resourceType: 'image',
    ...(position ? { x: Math.round(position.x), y: Math.round(position.y) } : { x: 120, y: 120 }),
    canvasWidth: node.canvasWidth || size.width,
    canvasHeight: node.canvasHeight || size.height,
    uploadedFile: {
      name: asset.name || material.name,
      path,
      filePath: path,
      fileName: asset.name || material.name,
      type: material.mimeType || '',
      mimeType: material.mimeType || '',
      size: Number(material.size || 0),
      materialId: material.id,
      resourceType: 'image',
      source: 'entity-card',
    },
  });
  touchProject();
  return node;
}

/** 删除或移除主体卡后解除节点与连线的绑定，保留真实图片节点。 */
export function detachEntityCard(assetId: string): void {
  for (const node of (store.project.nodes || []) as AnyRecord[]) {
    if (String(node.entityCardId || '') !== assetId) continue;
    delete node.entityCardId;
    delete node.entityCardVersion;
    delete node.entityCardRole;
    if (node.sourceType === 'entity-card') node.sourceType = '';
  }
  for (const edge of (store.project.edges || []) as AnyRecord[]) {
    if (edge.data && edge.data.entityCardId === assetId) {
      const data = { ...edge.data };
      delete data.entityCardId;
      delete data.entityCardVersion;
      edge.data = data;
    }
  }
  touchProject();
}

/** 找出节点当前上游里引用了旧版主体卡的连线（供「主体卡已更新」提醒使用）。 */
export function staleEntityCardEdges(
  nodeId: string,
): Array<{ edgeId: string; assetId: string; name: string; version: number }> {
  const node = ((store.project.nodes || []) as AnyRecord[]).find((item) => item.id === nodeId);
  if (!node) return [];
  const assets = new Map(projectAssets().map((asset) => [String(asset.id), asset]));
  const stale: Array<{ edgeId: string; assetId: string; name: string; version: number }> = [];
  for (const edge of (store.project.edges || []) as AnyRecord[]) {
    if (edge.target !== nodeId) continue;
    const assetId = String(edge.data?.entityCardId || '');
    if (!assetId) continue;
    const asset = assets.get(assetId);
    const card = entityCardOfAsset(asset);
    if (!asset || !card) continue;
    if (isEntityCardEdgeStale(edge.data?.entityCardVersion, card.version))
      stale.push({ edgeId: String(edge.id), assetId, name: asset.name, version: card.version });
  }
  return stale;
}

/** 标记节点上的主体卡引用已读到指定版本（忽略提醒或准备按新版重生成）。 */
export function acknowledgeEntityCardEdges(edgeIds: string[], versions: Map<string, number>): void {
  for (const edge of (store.project.edges || []) as AnyRecord[]) {
    if (!edgeIds.includes(String(edge.id)) || !edge.data) continue;
    const assetId = String(edge.data.entityCardId || '');
    const version = versions.get(assetId);
    if (!assetId || version === undefined) continue;
    edge.data = { ...edge.data, entityCardVersion: version };
  }
}

/** 节点上的主体卡提示文字（供生成请求注入使用，保持与当前卡一致）。 */
export function entityCardPromptForAsset(assetId: string): string {
  const asset = findEntityCardAsset(assetId);
  return asset ? compileEntityCardPrompt(asset, asset.name) : '';
}

/** 供界面快速读取节点当前绑定的主体卡。 */
export function entityCardForNode(node: AnyRecord | null | undefined): AnyRecord | null {
  if (!node?.entityCardId) return null;
  return findEntityCardAsset(String(node.entityCardId));
}
