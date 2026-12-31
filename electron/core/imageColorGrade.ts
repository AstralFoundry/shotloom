/**
 * 本地图片调色（RGBA 像素处理，不调用任何模型）：
 * 亮度/对比度/饱和度/色相按固定顺序计算，alpha 保持不变。
 */
import type { ImageColorGradeOptions } from '../../shared/imageColorGrade.ts';

function clampByte(value: number): number {
  return value <= 0 ? 0 : value >= 255 ? 255 : Math.round(value);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  if (max === min) return [0, 0, lightness];
  const delta = max - min;
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue: number;
  if (max === r) hue = ((g - b) / delta + (g < b ? 6 : 0)) / 6;
  else if (max === g) hue = ((b - r) / delta + 2) / 6;
  else hue = ((r - g) / delta + 4) / 6;
  return [hue, saturation, lightness];
}

function hueToChannel(p: number, q: number, t: number): number {
  let value = t;
  if (value < 0) value += 1;
  if (value > 1) value -= 1;
  if (value < 1 / 6) return p + (q - p) * 6 * value;
  if (value < 1 / 2) return q;
  if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hueToChannel(p, q, h + 1 / 3), hueToChannel(p, q, h), hueToChannel(p, q, h - 1 / 3)];
}

export function applyImageColorGradeRgba(
  width: number,
  height: number,
  source: Uint8Array,
  options: ImageColorGradeOptions,
): Uint8Array {
  const pixels = Math.max(0, width * height);
  if (source.length < pixels * 4) throw new Error('图片像素数据长度不足');
  const output = new Uint8Array(source.length);
  const brightnessShift = (options.brightness / 100) * 70;
  const contrastFactor = 1 + (options.contrast / 100) * 0.8;
  const saturationFactor = 1 + options.saturation / 100;
  const hueShift = options.hue / 360;
  for (let offset = 0; offset < pixels * 4; offset += 4) {
    let r = source[offset]!;
    let g = source[offset + 1]!;
    let b = source[offset + 2]!;
    r += brightnessShift;
    g += brightnessShift;
    b += brightnessShift;
    r = (r - 128) * contrastFactor + 128;
    g = (g - 128) * contrastFactor + 128;
    b = (b - 128) * contrastFactor + 128;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    r = luma + (r - luma) * saturationFactor;
    g = luma + (g - luma) * saturationFactor;
    b = luma + (b - luma) * saturationFactor;
    if (hueShift !== 0) {
      let [h, s, l] = rgbToHsl(clampByte(r) / 255, clampByte(g) / 255, clampByte(b) / 255);
      h = (((h + hueShift) % 1) + 1) % 1;
      const [nr, ng, nb] = hslToRgb(h, s, l);
      r = nr * 255;
      g = ng * 255;
      b = nb * 255;
    }
    output[offset] = clampByte(r);
    output[offset + 1] = clampByte(g);
    output[offset + 2] = clampByte(b);
    output[offset + 3] = source[offset + 3]!;
  }
  return output;
}
