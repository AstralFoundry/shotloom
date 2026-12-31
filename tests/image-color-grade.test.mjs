import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundled = await build({
  stdin: {
    contents: `export * from './electron/core/imageColorGrade'; export * from './shared/imageColorGrade';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const moduleRoot = mkdtempSync(join(tmpdir(), 'shotloom-color-grade-module-'));
const moduleFile = join(moduleRoot, 'color-grade.mjs');
writeFileSync(moduleFile, bundled.outputFiles[0].text);
const api = await import(pathToFileURL(moduleFile));
test.after(() => rmSync(moduleRoot, { recursive: true, force: true }));

function pixel(r, g, b, a = 255) {
  return new Uint8Array([r, g, b, a]);
}

test('调色参数归一化、预设与默认判断稳定', () => {
  assert.deepEqual(api.normalizeImageColorGrade({ brightness: 999, contrast: -999, saturation: 'x', hue: 45.6 }), {
    brightness: 100,
    contrast: -100,
    saturation: 0,
    hue: 46,
  });
  assert.equal(api.isDefaultImageColorGrade(api.DEFAULT_IMAGE_COLOR_GRADE), true);
  assert.equal(
    api.isDefaultImageColorGrade(api.IMAGE_COLOR_GRADE_PRESETS.find((item) => item.id === 'warm').options),
    false,
  );
  assert.match(
    api.imageColorGradeCssFilter({ brightness: 0, contrast: 0, saturation: 0, hue: 0 }),
    /brightness\(1\.000\)/,
  );
  assert.match(
    api.imageColorGradeCssFilter({ brightness: 0, contrast: 0, saturation: 0, hue: 30 }),
    /hue-rotate\(30deg\)/,
  );
});

test('默认参数不改变像素，alpha 始终保留', () => {
  const source = new Uint8Array([120, 80, 200, 77, 10, 20, 30, 255]);
  const output = api.applyImageColorGradeRgba(2, 1, source, api.DEFAULT_IMAGE_COLOR_GRADE);
  assert.deepEqual([...output], [...source]);
});

test('亮度、对比度、饱和度和色相按像素生效', () => {
  const gray = pixel(100, 100, 100, 128);
  const brighter = api.applyImageColorGradeRgba(1, 1, gray, { brightness: 100, contrast: 0, saturation: 0, hue: 0 });
  assert.equal(brighter[0], 170);
  assert.equal(brighter[3], 128);

  const contrasted = api.applyImageColorGradeRgba(1, 1, gray, { brightness: 0, contrast: 100, saturation: 0, hue: 0 });
  assert.equal(contrasted[0], 78);

  const mono = api.applyImageColorGradeRgba(1, 1, pixel(255, 0, 0), {
    brightness: 0,
    contrast: 0,
    saturation: -100,
    hue: 0,
  });
  assert.equal(mono[0], mono[1]);
  assert.equal(mono[1], mono[2]);
  assert.equal(mono[0], 76);

  const rotated = api.applyImageColorGradeRgba(1, 1, pixel(255, 0, 0), {
    brightness: 0,
    contrast: 0,
    saturation: 0,
    hue: 120,
  });
  assert.ok(rotated[1] > 230 && rotated[0] < 20 && rotated[2] < 20, `红→绿旋转结果异常：${[...rotated]}`);
});

test('像素数据不足时明确失败，不越界读取', () => {
  assert.throws(() => api.applyImageColorGradeRgba(2, 2, new Uint8Array(4), api.DEFAULT_IMAGE_COLOR_GRADE), /像素数据/);
});
