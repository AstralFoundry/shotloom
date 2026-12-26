import { t } from '../../i18n/index.ts';
import type { AssetPurpose } from './assetCategories.ts';

/** 主体卡（角色 / 场景 / 道具）是项目素材库里的第一等参考主体。 */
export const ENTITY_CARD_CATEGORIES = ['character', 'scene', 'prop'] as const;
export type EntityCardCategory = (typeof ENTITY_CARD_CATEGORIES)[number];

export const MAX_ENTITY_CARD_REFERENCES = 8;

export interface EntityCardReference {
  materialId: string;
  role: string;
  label?: string;
}

export interface EntityCardDefinition {
  [key: string]: string | undefined;
}

export interface EntityCard {
  version: number;
  category: EntityCardCategory;
  definition: EntityCardDefinition;
  /** 第一项是主图；其余为多角度 / 服装 / 光影等补充参考。 */
  references: EntityCardReference[];
  /** 默认关闭：只有用户显式打开后，Agent 才能改写这张卡。 */
  allowAgentEdit: boolean;
  updatedAt: string;
}

export interface EntityCardFieldDefinition {
  key: string;
  labelKey:
    | 'entityCard.field.appearance'
    | 'entityCard.field.consistencyPrompt'
    | 'entityCard.field.voice'
    | 'entityCard.field.clothing'
    | 'entityCard.field.personality'
    | 'entityCard.field.description'
    | 'entityCard.field.architecture'
    | 'entityCard.field.lighting'
    | 'entityCard.field.atmosphere'
    | 'entityCard.field.material'
    | 'entityCard.field.sizeScale'
    | 'entityCard.field.usage';
  multiline: boolean;
}

const entityCategoryKeys = {
  character: 'assets.purpose.character',
  scene: 'assets.purpose.scene',
  prop: 'assets.purpose.prop',
} as const;

const categoryAssetCategories: Record<EntityCardCategory, string> = {
  character: 'characters',
  scene: 'scenes',
  prop: 'props',
};

const fieldsByCategory: Record<EntityCardCategory, EntityCardFieldDefinition[]> = {
  character: [
    { key: 'appearance', labelKey: 'entityCard.field.appearance', multiline: true },
    { key: 'clothing', labelKey: 'entityCard.field.clothing', multiline: true },
    { key: 'personality', labelKey: 'entityCard.field.personality', multiline: false },
    { key: 'voice', labelKey: 'entityCard.field.voice', multiline: false },
    { key: 'consistencyPrompt', labelKey: 'entityCard.field.consistencyPrompt', multiline: true },
  ],
  scene: [
    { key: 'description', labelKey: 'entityCard.field.description', multiline: true },
    { key: 'architecture', labelKey: 'entityCard.field.architecture', multiline: true },
    { key: 'lighting', labelKey: 'entityCard.field.lighting', multiline: false },
    { key: 'atmosphere', labelKey: 'entityCard.field.atmosphere', multiline: false },
    { key: 'consistencyPrompt', labelKey: 'entityCard.field.consistencyPrompt', multiline: true },
  ],
  prop: [
    { key: 'description', labelKey: 'entityCard.field.description', multiline: true },
    { key: 'material', labelKey: 'entityCard.field.material', multiline: false },
    { key: 'sizeScale', labelKey: 'entityCard.field.sizeScale', multiline: false },
    { key: 'usage', labelKey: 'entityCard.field.usage', multiline: false },
    { key: 'consistencyPrompt', labelKey: 'entityCard.field.consistencyPrompt', multiline: true },
  ],
};

const purposePattern = /^(character|scene|prop|characters|scenes|props)$/i;

export function isEntityCardCategory(value: unknown): value is EntityCardCategory {
  return typeof value === 'string' && (ENTITY_CARD_CATEGORIES as readonly string[]).includes(value);
}

export function normalizeEntityCardCategory(value: unknown): EntityCardCategory {
  if (value === 'scene' || value === 'scenes') return 'scene';
  if (value === 'prop' || value === 'props') return 'prop';
  return 'character';
}

/** 素材分类 purpose / id 是否属于主体卡类别；其他用途（分镜、配音等）不是主体卡。 */
export function entityCardCategoryForPurpose(value: unknown): EntityCardCategory | null {
  const raw = String(value ?? '').trim();
  if (!purposePattern.test(raw)) return null;
  return normalizeEntityCardCategory(raw);
}

export function assetCategoryIdForEntityCard(category: EntityCardCategory): string {
  return categoryAssetCategories[category];
}

export function entityCardCategoryLabel(category: EntityCardCategory): string {
  return t(entityCategoryKeys[category]);
}

export function entityCardFields(category: EntityCardCategory): EntityCardFieldDefinition[] {
  return fieldsByCategory[normalizeEntityCardCategory(category)];
}

export function normalizeEntityCardReferences(value: unknown): EntityCardReference[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const references: EntityCardReference[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const materialId = String(record.materialId ?? '').trim();
    if (!materialId || seen.has(materialId)) continue;
    seen.add(materialId);
    const role = String(record.role ?? '').trim() || (references.length ? 'reference' : 'primary');
    const label =
      typeof record.label === 'string' && record.label.trim() ? record.label.trim().slice(0, 80) : undefined;
    references.push({ materialId, role, ...(label ? { label } : {}) });
    if (references.length >= MAX_ENTITY_CARD_REFERENCES) break;
  }
  return references;
}

export function normalizeEntityCardDefinition(value: unknown): EntityCardDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const definition: EntityCardDefinition = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key)) continue;
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text) definition[key] = text.slice(0, 4000);
  }
  return definition;
}

export function normalizeEntityCard(value: unknown, fallbackCategory: EntityCardCategory = 'character'): EntityCard {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const category = isEntityCardCategory(source.category) ? source.category : fallbackCategory;
  const version = Number.isFinite(Number(source.version)) ? Math.max(1, Math.round(Number(source.version))) : 1;
  return {
    version,
    category,
    definition: normalizeEntityCardDefinition(source.definition),
    references: normalizeEntityCardReferences(source.references),
    allowAgentEdit: source.allowAgentEdit === true,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : '',
  };
}

export function entityCardOfAsset(asset: Record<string, unknown> | null | undefined): EntityCard | null {
  if (!asset || !asset.entityCard || typeof asset.entityCard !== 'object') return null;
  return normalizeEntityCard(asset.entityCard, normalizeEntityCardCategory(asset.category));
}

/** 主体卡内容是否有实质变更；只比较设定与参考图，不比较版本与更新时间。 */
export function entityCardContentChanged(current: EntityCard, next: EntityCard): boolean {
  return (
    current.category !== next.category ||
    JSON.stringify(current.definition) !== JSON.stringify(next.definition) ||
    JSON.stringify(current.references) !== JSON.stringify(next.references)
  );
}

export function entityCardPrimaryMaterialId(asset: Record<string, unknown> | null | undefined): string {
  const card = entityCardOfAsset(asset);
  const primary = card?.references.find((reference) => reference.materialId)?.materialId;
  if (primary) return primary;
  return String(asset?.materialId ?? '').trim();
}

/** 把主体卡设定编译成可注入生成请求的文字块；缺失字段不补写。 */
export function compileEntityCardPrompt(asset: Record<string, unknown> | null | undefined, name?: string): string {
  const card = entityCardOfAsset(asset);
  if (!card) return '';
  const title = String(name ?? asset?.name ?? '').trim() || entityCardCategoryLabel(card.category);
  const lines = [t('entityCard.promptHeader', { category: entityCardCategoryLabel(card.category), name: title })];
  for (const field of entityCardFields(card.category)) {
    const value = card.definition[field.key]?.trim();
    if (value) lines.push(`${t(field.labelKey)}：${value}`);
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

/** Agent 修改主体卡的目标卡；未打开开关时拒绝并说明原因。 */
export function assertEntityCardAgentEditable(asset: Record<string, unknown> | null | undefined): void {
  const card = entityCardOfAsset(asset);
  if (!card || card.allowAgentEdit) return;
  throw new Error(t('entityCard.agentEditBlocked'));
}

/**
 * 主体卡版本与引用边记录的版本比较。
 * 边在写入时记录当时版本，卡片升版后旧镜头据此显示「主体卡已更新」。
 */
export function isEntityCardEdgeStale(edgeVersion: unknown, currentVersion: number): boolean {
  const recorded = Number(edgeVersion);
  if (!Number.isFinite(recorded) || recorded <= 0) return false;
  return recorded < currentVersion;
}

export function entityPurposeOfCategory(category: EntityCardCategory): AssetPurpose {
  return category;
}

export function entityCardFieldCount(card: EntityCard): number {
  return Object.values(card.definition).filter((value) => typeof value === 'string' && value.trim()).length;
}
