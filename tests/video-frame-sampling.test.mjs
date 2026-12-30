import assert from 'node:assert/strict';
import test from 'node:test';
import { readSource } from './helpers/sourceContract.mjs';
import {
  VIDEO_SAMPLE_MAX_SCENE_CUTS,
  normalizeSceneThreshold,
  parseVideoSceneCuts,
} from '../shared/videoFrameSampling.ts';

test('镜头检测阈值规范化', () => {
  assert.equal(normalizeSceneThreshold(undefined), 0.32);
  assert.equal(normalizeSceneThreshold(2), 0.9);
  assert.equal(normalizeSceneThreshold(0), 0.05);
});

test('显式切点检测按去重后的片内毫秒位置报告是否截断', () => {
  const count = VIDEO_SAMPLE_MAX_SCENE_CUTS;
  const line = (time) => `[Parsed_showinfo_2 @ 0x1] n:1 pts:1 pts_time:${time}\n`;
  const timings = Array.from({ length: count }, (_, index) => line((index + 1) / 1000)).join('');
  const valid = `title: pts_time:0.25\n${line(-1)}${line('4e-4')}${timings}${line(0.2404)}${line(0.3)}`;
  const expected = Array.from({ length: count }, (_, index) => index + 1);
  assert.deepEqual(parseVideoSceneCuts(valid, 300), { durationMs: 300, cutPointsMs: expected, truncated: false });
  assert.deepEqual(parseVideoSceneCuts(`${valid}${line(0.241)}`, 300), {
    durationMs: 300,
    cutPointsMs: expected,
    truncated: true,
  });
});

test('Electron 拆镜命令接入镜头切换检测', () => {
  const media = readSource('electron/ipc/commands/media.ts');
  assert.match(media, /select='gt\(scene,\$\{threshold\.toFixed\(2\)\}\)',showinfo/);
});
