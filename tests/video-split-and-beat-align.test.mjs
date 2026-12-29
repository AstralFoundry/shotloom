import assert from 'node:assert/strict';
import test from 'node:test';
import { readSource } from './helpers/sourceContract.mjs';
import {
  INLINE_VIDEO_SPLIT_CHUNK_PRESETS,
  buildInlineVideoFixedChunkSplitPoints,
  formatInlineVideoTrimPoint,
  inlineVideoSplitRanges,
  insertInlineVideoSplitPoint,
  moveInlineVideoSplitPoint,
  normalizeInlineVideoSplitPoints,
  parseInlineVideoTrimTimeMs,
  planInlineVideoSceneCuts,
  removeInlineVideoSplitPoint,
  snapInlineVideoSplitPointMs,
} from '../renderer/src/domain/graph/InlineVideoSplit.ts';
import {
  DEFAULT_SEAM_FADE_SECONDS,
  planTimelineBeatAlignment,
  sourceBeatSeconds,
  sourceBeatSecondsByAsset,
} from '../renderer/src/domain/graph/TimelineBeatAlign.ts';
import { planBatchUploadLayout } from '../renderer/src/domain/graph/BatchUploadLayout.ts';

test('分段纯逻辑：等分切点、时间解析、增删移与磁吸', () => {
  assert.deepEqual(
    INLINE_VIDEO_SPLIT_CHUNK_PRESETS.map((preset) => [preset.id, preset.maxSegmentMs]),
    [
      ['15s', 14_800],
      ['30s', 29_800],
      ['45s', 44_800],
    ],
  );
  // 45s at the 14.8s limit needs 4 balanced segments (11.25s each), never a tiny trailing stub.
  assert.deepEqual(buildInlineVideoFixedChunkSplitPoints(45_000, 14_800), [11_250, 22_500, 33_750]);
  assert.deepEqual(buildInlineVideoFixedChunkSplitPoints(44_000, 14_800), [14_667, 29_333]);
  assert.deepEqual(buildInlineVideoFixedChunkSplitPoints(32_000, 14_800), [10_667, 21_333]);
  assert.deepEqual(buildInlineVideoFixedChunkSplitPoints(10_000, 14_800), []);

  assert.equal(parseInlineVideoTrimTimeMs('30'), 30_000);
  assert.equal(parseInlineVideoTrimTimeMs('30s'), 30_000);
  assert.equal(parseInlineVideoTrimTimeMs('30秒'), 30_000);
  assert.equal(parseInlineVideoTrimTimeMs('01:10.5'), 70_500);
  assert.equal(parseInlineVideoTrimTimeMs('1:02:03'), 3_723_000);
  assert.equal(parseInlineVideoTrimTimeMs('abc'), null);
  assert.equal(formatInlineVideoTrimPoint(15_000), '00:15.00');

  const ranges = inlineVideoSplitRanges([15_000, 30_000], 45_000);
  assert.deepEqual(ranges, [
    { startMs: 0, endMs: 15_000 },
    { startMs: 15_000, endMs: 30_000 },
    { startMs: 30_000, endMs: 45_000 },
  ]);
  assert.deepEqual(normalizeInlineVideoSplitPoints([30_000, 50, 100, 44_990, 15_000], 45_000), [100, 15_000, 30_000]);

  const added = insertInlineVideoSplitPoint([], 12_000, 45_000);
  assert.deepEqual(added.pointsMs, [12_000]);
  assert.equal(insertInlineVideoSplitPoint([12_000], 12_050, 45_000).reason, 'too_close');
  assert.equal(insertInlineVideoSplitPoint([], 50, 45_000).reason, 'too_close');
  assert.deepEqual(moveInlineVideoSplitPoint([12_000], 0, 20_000, 45_000), [20_000]);
  assert.deepEqual(moveInlineVideoSplitPoint([12_000, 20_000], 0, 19_950, 45_000), [19_900, 20_000]);
  assert.deepEqual(removeInlineVideoSplitPoint([12_000, 20_000], 0), [20_000]);

  const snap = snapInlineVideoSplitPointMs(14_960, [], 0, 45_000, 900);
  assert.deepEqual(snap, { valueMs: 15_000, snapped: true });
  assert.deepEqual(snapInlineVideoSplitPointMs(22_500, [], 0, 45_000, 900), { valueMs: 22_500, snapped: true });
});

test('自动切点遵守分段边界，并从全片选取超限候选', () => {
  const duration = 60_000;
  const cuts = Array.from({ length: 24 }, (_, i) => (i + 1) * 2_300);
  const { points, truncated } = planInlineVideoSceneCuts([...cuts, 3, 2_305, 59_995, NaN], duration);
  assert.equal(truncated, true);
  assert.equal(points.length, 15);
  assert.equal(points[0], cuts[0]);
  assert.equal(points.at(-1), cuts.at(-1));
  assert.deepEqual(planInlineVideoSceneCuts([2_000, 2_001], 7_000), { points: [2_000], truncated: false });
  assert.deepEqual(planInlineVideoSceneCuts([], 7_000), { points: [], truncated: false });
});

test('卡拍衔接规划：按 sourceDurationMs 裁回、闭合空隙、接缝加淡入淡出', () => {
  assert.equal(sourceBeatSeconds(3_500), 3.5);
  assert.equal(sourceBeatSeconds(0), null);
  assert.equal(sourceBeatSeconds('x'), null);
  const beats = sourceBeatSecondsByAsset(
    ['canvas:n1:out', 'canvas:n2:out', 'material:m1', 'unknown'],
    [
      { id: 'n1', sourceDurationMs: 4_000 },
      { id: 'n2', sourceDurationMs: 9_000 },
    ],
  );
  assert.deepEqual(
    [...beats.entries()],
    [
      ['canvas:n1:out', 4],
      ['canvas:n2:out', 9],
    ],
  );

  const project = {
    tracks: [
      {
        id: 'video-track',
        type: 'video',
        clips: [
          { id: 'a', type: 'video', assetId: 'canvas:n1:out', timelineStart: 0, duration: 6, trimStart: 0 },
          { id: 'b', type: 'video', assetId: 'canvas:n2:out', timelineStart: 7, duration: 5, trimStart: 0 },
        ],
      },
      {
        id: 'locked-track',
        type: 'video',
        locked: true,
        clips: [{ id: 'locked', type: 'video', assetId: 'canvas:n1:out', timelineStart: 0, duration: 6 }],
      },
    ],
  };
  const plan = planTimelineBeatAlignment(project, new Map([['canvas:n1:out', 4]]));
  assert.equal(plan.trimmedCount, 1);
  assert.equal(plan.fadedCount, 2);
  assert.equal(plan.closedGaps, true);
  // a trims back to its 4s beat, b moves to 4s; both clips get 100ms seam fades; locked track untouched.
  assert.ok(
    plan.actions.some(
      (action) =>
        action.type === 'clip/move' &&
        action.params.clipId === 'b' &&
        action.params.trackId === 'video-track' &&
        action.params.startTime === 4,
    ),
  );
  assert.ok(
    plan.actions.some(
      (action) => action.type === 'clip/trim' && action.params.clipId === 'a' && action.params.outPoint === 4,
    ),
  );
  assert.ok(
    plan.actions.some(
      (action) =>
        action.type === 'audio/setFade' &&
        action.params.clipId === 'a' &&
        action.params.fadeOut === DEFAULT_SEAM_FADE_SECONDS,
    ),
  );
  assert.ok(
    plan.actions.some(
      (action) =>
        action.type === 'audio/setFade' &&
        action.params.clipId === 'b' &&
        action.params.fadeIn === DEFAULT_SEAM_FADE_SECONDS,
    ),
  );
  assert.ok(plan.actions.every((action) => !('params' in action && action.params.clipId === 'locked')));
  const noop = planTimelineBeatAlignment(
    {
      tracks: [
        {
          id: 't',
          type: 'video',
          clips: [{ id: 'a', type: 'video', assetId: 'canvas:n1:out', timelineStart: 0, duration: 4 }],
        },
      ],
    },
    new Map([['canvas:n1:out', 4]]),
  );
  assert.deepEqual(noop.actions, []);
});

test('批量上传布局按媒体类型分组并紧凑排布', () => {
  const items = [
    { kind: 'video', width: 720, height: 405 },
    { kind: 'image', width: 720, height: 405 },
    { kind: 'image', width: 720, height: 405 },
    { kind: 'audio', width: 350, height: 125 },
    { kind: 'image', width: 720, height: 405 },
    { kind: 'text', width: 350, height: 500 },
  ];
  const placements = planBatchUploadLayout(items, { x: 100, y: 50 }, { maxRowWidth: 2300 });
  // videos first, then images in one row, then audio, then text
  assert.deepEqual(placements[0], { x: 100, y: 50 });
  assert.deepEqual(placements[1], { x: 100, y: 50 + 405 + 48 });
  assert.deepEqual(placements[2], { x: 100 + 720 + 48, y: 50 + 405 + 48 });
  assert.deepEqual(placements[4], { x: 100 + (720 + 48) * 2, y: 50 + 405 + 48 });
  assert.equal(placements[3].y, 50 + 405 + 48 + 405 + 48);
  assert.equal(placements[5].y, placements[3].y + 125 + 48);
  assert.deepEqual(planBatchUploadLayout([], { x: 0, y: 0 }), []);
});

test('分段命令、编辑器卡拍按钮与上传批处理都接到真实入口', () => {
  const media = readSource('electron/ipc/commands/media.ts');
  const electronApi = readSource('renderer/src/services/electronApi.ts');
  const splitActions = readSource('renderer/src/app/adapters/canvas/videoSplitActions.ts');
  const dialog = readSource('renderer/src/app/canvas/VideoSplitDialog.tsx');
  const layout = readSource('creative-plugins/editor/ui/layout.json');
  const workspace = readSource('renderer/src/app/editor/VideoEditorWorkspace.tsx');
  const adapter = readSource('renderer/src/app/adapters/canvasAdapter.ts');
  assert.match(media, /defineCommand\('file_split_video'/);
  assert.match(media, /'-c:v',\s*'libx264'/);
  assert.match(electronApi, /case 'file:split-video'/);
  assert.match(electronApi, /splitVideoToProject:/);
  assert.match(splitActions, /desktopApi\.file\.splitVideoToProject/);
  assert.match(splitActions, /sourceDurationMs:/);
  assert.match(dialog, /buildInlineVideoFixedChunkSplitPoints/);
  assert.match(layout, /\$beatAlign\.onClick/);
  assert.match(workspace, /planTimelineBeatAlignment\(project, beats\)/);
  assert.match(workspace, /'beatAlign\.onClick'/);
  assert.match(adapter, /planBatchUploadLayout\(sizes, position\)/);
  assert.match(readSource('renderer/src/utils/canvasNodeToolbar.ts'), /id: 'video-split'/);
});
