import { t } from '../i18n/index.ts';
import { reactive } from '@/store/domainReactivity';
import { desktopApi } from '@/services/desktopApi';

// 模板条目来自磁盘 JSON 与内置库；必填字段与 upsertRecipe 的规范化输出一致，
// 索引签名容忍磁盘上的历史扩展字段。
type AnyRecord = Record<string, any>;

export interface RecipeRecord {
  id: string;
  name: string;
  description: string;
  generationType: string;
  operationTypes: string[];
  requiredElements: string[];
  systemPrompt: string;
  version: number;
  enabled: boolean;
  builtIn?: boolean;
  updatedAt: string;
  [key: string]: unknown;
}

export const recipesStore = reactive({
  storageVersion: 1,
  recipes: [] as RecipeRecord[],
});

export async function loadGlobalRecipes() {
  const storage = await desktopApi.recipes.getGlobal();
  recipesStore.storageVersion = Number(storage.storageVersion) || 1;
  recipesStore.recipes = Array.isArray(storage.recipes) ? storage.recipes : [];
}

export async function saveGlobalRecipes() {
  const snapshot = JSON.parse(
    JSON.stringify({
      storageVersion: recipesStore.storageVersion,
      recipes: recipesStore.recipes,
    }),
  );
  const storage = await desktopApi.recipes.setGlobal(snapshot);
  recipesStore.storageVersion = Number(storage.storageVersion) || 1;
  recipesStore.recipes = Array.isArray(storage.recipes) ? storage.recipes : [];
}

export async function upsertRecipe(recipe: AnyRecord): Promise<RecipeRecord> {
  const existing = recipesStore.recipes.find((item) => item.id === String(recipe.id || '').trim());
  const normalized = {
    ...recipe,
    id: String(recipe.id || '').trim(),
    name: String(recipe.name || '').trim(),
    description: String(recipe.description || '').trim(),
    operationTypes: [
      ...new Set((recipe.operationTypes || []).map((value: unknown) => String(value).trim()).filter(Boolean)),
    ],
    requiredElements: [
      ...new Set((recipe.requiredElements || []).map((value: unknown) => String(value).trim()).filter(Boolean)),
    ],
    systemPrompt: String(recipe.systemPrompt || '').trim(),
    version: Math.max(1, Number(recipe.version) || 1),
    enabled: recipe.enabled !== false,
    builtIn: existing?.builtIn === true,
    updatedAt: new Date().toISOString(),
  } as RecipeRecord;
  if (!/^[a-z0-9:_-]{1,80}$/.test(normalized.id)) throw new Error(t('errors.0de28473f8'));
  if (!normalized.name || !normalized.description || !normalized.systemPrompt) {
    throw new Error(t('errors.34a583ce66'));
  }
  if (!['image', 'video', 'audio', 'text'].includes(normalized.generationType)) {
    throw new Error(t('errors.0a269205ee', { value0: normalized.generationType || t('errors.82ca4a6ba6') }));
  }
  if (!normalized.operationTypes.length || !normalized.requiredElements.length) {
    throw new Error(t('errors.ac62e4dd35'));
  }
  const index = recipesStore.recipes.findIndex((item) => item.id === normalized.id);
  if (index >= 0) recipesStore.recipes[index] = normalized as RecipeRecord;
  else recipesStore.recipes.push(normalized);
  await saveGlobalRecipes();
  return normalized;
}
