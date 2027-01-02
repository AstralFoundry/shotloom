/** 本地图片调色参数与预设：渲染进程预览与主进程像素处理共用一份归一化。 */

export type ImageColorGradeOptions = {
  brightness: number;
  contrast: number;
  saturation: number;
  hue: number;
};

export const DEFAULT_IMAGE_COLOR_GRADE: ImageColorGradeOptions = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  hue: 0,
};

export type ImageColorGradePreset = {
  id: string;
  labelKey:
    | 'imageColorGrade.preset.original'
    | 'imageColorGrade.preset.warm'
    | 'imageColorGrade.preset.cool'
    | 'imageColorGrade.preset.film'
    | 'imageColorGrade.preset.mono'
    | 'imageColorGrade.preset.punch';
  options: ImageColorGradeOptions;
};

export const IMAGE_COLOR_GRADE_PRESETS: ImageColorGradePreset[] = [
  { id: 'original', labelKey: 'imageColorGrade.preset.original', options: { ...DEFAULT_IMAGE_COLOR_GRADE } },
  {
    id: 'warm',
    labelKey: 'imageColorGrade.preset.warm',
    options: { brightness: 8, contrast: 6, saturation: 18, hue: -12 },
  },
  {
    id: 'cool',
    labelKey: 'imageColorGrade.preset.cool',
    options: { brightness: 2, contrast: 8, saturation: 4, hue: 18 },
  },
  {
    id: 'film',
    labelKey: 'imageColorGrade.preset.film',
    options: { brightness: -4, contrast: 14, saturation: -18, hue: 4 },
  },
  {
    id: 'mono',
    labelKey: 'imageColorGrade.preset.mono',
    options: { brightness: 0, contrast: 10, saturation: -100, hue: 0 },
  },
  {
    id: 'punch',
    labelKey: 'imageColorGrade.preset.punch',
    options: { brightness: -3, contrast: 26, saturation: 12, hue: 0 },
  },
];

function clampRound(value: unknown, min: number, max: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

export function normalizeImageColorGrade(value: unknown): ImageColorGradeOptions {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    brightness: clampRound(source.brightness, -100, 100),
    contrast: clampRound(source.contrast, -100, 100),
    saturation: clampRound(source.saturation, -100, 100),
    hue: clampRound(source.hue, -180, 180),
  };
}

export function isDefaultImageColorGrade(options: ImageColorGradeOptions): boolean {
  return options.brightness === 0 && options.contrast === 0 && options.saturation === 0 && options.hue === 0;
}

/** 仅用于界面实时预览的近似 CSS 滤镜；真实输出由主进程按像素计算。 */
export function imageColorGradeCssFilter(options: ImageColorGradeOptions): string {
  const normalized = normalizeImageColorGrade(options);
  const parts = [
    `brightness(${(1 + normalized.brightness * 0.005).toFixed(3)})`,
    `contrast(${(1 + normalized.contrast * 0.008).toFixed(3)})`,
    `saturate(${(1 + normalized.saturation * 0.01).toFixed(3)})`,
  ];
  if (normalized.hue !== 0) parts.push(`hue-rotate(${normalized.hue}deg)`);
  return parts.join(' ');
}
