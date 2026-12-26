import { t } from '../../i18n/index.ts';

/** 项目级创作设定集：统一全局画风、色彩与制作规则，供主体卡与生成请求引用。 */
export interface CreativeBible {
  style: string;
  color: string;
  notes: string;
  updatedAt: string;
}

const MAX_FIELD = 4000;

function clean(value: unknown) {
  return typeof value === 'string' ? value.trim().slice(0, MAX_FIELD) : '';
}

export function normalizeCreativeBible(value: unknown): CreativeBible {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    style: clean(source.style),
    color: clean(source.color),
    notes: clean(source.notes),
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : '',
  };
}

export function creativeBibleHasContent(bible: CreativeBible | null | undefined): boolean {
  return Boolean(bible && (bible.style || bible.color || bible.notes));
}

export function compileCreativeBiblePrompt(bible: CreativeBible | null | undefined): string {
  if (!creativeBibleHasContent(bible)) return '';
  const lines = [t('creativeBible.promptHeader')];
  if (bible!.style) lines.push(`${t('creativeBible.field.style')}：${bible!.style}`);
  if (bible!.color) lines.push(`${t('creativeBible.field.color')}：${bible!.color}`);
  if (bible!.notes) lines.push(`${t('creativeBible.field.notes')}：${bible!.notes}`);
  return lines.join('\n');
}
