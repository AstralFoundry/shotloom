import assert from 'node:assert/strict';
import test from 'node:test';
import { readSource } from './helpers/sourceContract.mjs';
import {
  VIDEO_SAMPLE_DEFAULT_MAX_FRAMES,
  VIDEO_SAMPLE_MAX_SCENE_CUTS,
  normalizeSampleMaxFrames,
  normalizeSceneThreshold,
  parseSceneCutsFromShowinfo,
  parseVideoSceneCuts,
  planVideoFrameTimestamps,
  uniformSampleCount,
} from '../shared/videoFrameSampling.ts';

test('短视频保持 2fps 密采样，长视频固定预算并保留等比帧', () => {
  assert.equal(uniformSampleCount(2, 48), 4);
  assert.deepEqual(planVideoFrameTimestamps(2, { maxFrames: 48 }), [0, 0.5, 1, 1.5]);
  assert.deepEqual(planVideoFrameTimestamps(2, { maxFrames: 48, sceneCuts: [0.5] }), [0, 0.5, 1, 1.5]);

  // 10 minutes: base uniform frames + scene-cut frames up to the budget.
  const cuts = Array.from({ length: 80 }, (_, index) => (index + 1) * 7.5);
  const timestamps = planVideoFrameTimestamps(600, { maxFrames: 48, sceneCuts: cuts });
  assert.ok(timestamps.length <= 48);
  assert.ok(timestamps.length > 30);
  assert.equal(timestamps[0], 0);
  assert.ok(timestamps.every((time, index) => index === 0 || time > timestamps[index - 1]));
  assert.ok(timestamps.every((time) => time >= 0 && time < 600));
});

test('采样参数规范化与切点解析', () => {
  assert.equal(normalizeSampleMaxFrames(undefined), VIDEO_SAMPLE_DEFAULT_MAX_FRAMES);
  assert.equal(normalizeSampleMaxFrames(1), 2);
  assert.equal(normalizeSampleMaxFrames(999), 120);
  assert.equal(normalizeSceneThreshold(undefined), 0.32);
  assert.equal(normalizeSceneThreshold(2), 0.9);
  assert.equal(normalizeSceneThreshold(0), 0.05);

  const stderr = [
    '[Parsed_showinfo_2 @ 0x1] n:0 pts:0 pts_time:0.000 pos:0',
    '[Parsed_showinfo_2 @ 0x1] n:1 pts:120 pts_time:4.500 pos:1234',
    '[Parsed_showinfo_2 @ 0x1] n:2 pts:240 pts_time:9.250 pos:2345',
    '[Parsed_showinfo_2 @ 0x1] n:3 pts:360 pts_time:9.250 pos:2345',
    '[Parsed_showinfo_2 @ 0x1] n:4 pts:480 pts_time:12.000 pos:3456',
  ].join('\n');
  assert.deepEqual(parseSceneCutsFromShowinfo(stderr, 10), [4.5, 9.25]);
  assert.deepEqual(parseSceneCutsFromShowinfo(stderr, 0), []);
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

test('electron 抽帧命令接入镜头切换探测与帧预算', () => {
  const media = readSource('electron/ipc/commands/media.ts');
  assert.match(media, /sampleSceneCuts/);
  assert.match(media, /select='gt\(scene,\$\{threshold\.toFixed\(2\)\}\)',showinfo/);
  assert.match(media, /planVideoFrameTimestamps\(duration, \{ maxFrames, sceneCuts \}\)/);
  assert.match(media, /sceneCuts: sceneCuts\.length/);
  assert.ok(!/Math\.min\(12, Math\.max\(2, Math\.ceil\(duration \* 2\)\)\)/.test(media));
});
