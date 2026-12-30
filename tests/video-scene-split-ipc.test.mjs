import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';

test('本地视频镜头检测和切片 IPC', async (context) => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  } catch {
    context.skip('FFmpeg 不在 PATH');
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), 'shotloom-video-split-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, 'motion.mp4');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=160x90:rate=24',
    '-t',
    '2',
    '-c:v',
    'mpeg4',
    source,
  ]);
  const withAudio = join(directory, 'motion-with-sound.mp4');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    source,
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440',
    '-shortest',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    withAudio,
  ]);
  const outfile = join(directory, 'media.cjs');
  await build({
    stdin: {
      contents: `import './electron/ipc/commands/media'; export { registerCommandChannel } from './electron/ipc/registry'; export { ipcMain } from 'electron';`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'node',
    outfile,
    plugins: [
      {
        name: 'media-ipc',
        setup(builder) {
          builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
          builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
            contents: `
        export const ipcMain = { handle(_channel, handler) { this.invoke = handler; } };
        export const BrowserWindow = { fromWebContents: () => ({}) };
        export const app = { isPackaged: false };
      `,
          }));
        },
      },
    ],
  });
  const { registerCommandChannel, ipcMain } = createRequire(import.meta.url)(outfile);
  registerCommandChannel();
  const senderFrame = { url: process.env.SHOTLOOM_DEV_URL || 'shotloom://app/index.html' };
  const invoke = (path, command, args = {}) =>
    ipcMain.invoke({ senderFrame, sender: { mainFrame: senderFrame } }, command, { source: path, ...args });
  await context.test('检测合成短片的真实切点，区分无切点、截断和失败', async () => {
    const detect = (path) => invoke(path, 'file_detect_video_scene_cuts');
    const synthesize = (name, filter) => {
      const path = join(directory, name);
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', filter, '-c:v', 'mpeg4', path]);
      return path;
    };
    const still = synthesize('still.mp4', 'color=black:s=64x64:r=30:d=1');
    assert.deepEqual(await detect(still), { ok: true, value: { durationMs: 1000, cutPointsMs: [], truncated: false } });
    assert.deepEqual(await invoke(still, 'file_detect_video_scene_cuts', { localOnly: true }), await detect(still));
    for (const command of ['file_detect_video_scene_cuts', 'file_probe_media']) {
      assert.equal((await invoke('http://127.0.0.1:1/not-local.mp4', command, { localOnly: true })).ok, false);
      assert.equal((await invoke(`file://${still}`, command, { localOnly: true })).ok, false);
      const playlist = join(directory, 'playlist.m3u8');
      writeFileSync(playlist, `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${still}\n#EXT-X-ENDLIST\n`);
      assert.equal((await invoke(playlist, command, { localOnly: true })).ok, false);
    }
    const fastCuts = synthesize(
      'fast-cuts.mp4',
      "nullsrc=s=64x64:r=30:d=1,geq=lum='if(mod(floor(N/3),2),235,16)':cb=128:cr=128",
    );
    assert.deepEqual(await detect(fastCuts), {
      ok: true,
      value: { durationMs: 1000, cutPointsMs: [100, 200, 300, 400, 500, 600, 700, 800, 900], truncated: false },
    });
    const manyCuts = synthesize(
      'many-cuts.mp4',
      "nullsrc=s=64x64:r=60:d=13,geq=lum='if(mod(floor(N/3),2),235,16)':cb=128:cr=128",
    );
    assert.deepEqual(await detect(manyCuts), {
      ok: true,
      value: {
        durationMs: 13000,
        cutPointsMs: Array.from({ length: 240 }, (_, index) => (index + 1) * 50),
        truncated: true,
      },
    });
    const missing = await detect(join(directory, 'missing.mp4'));
    assert.equal(missing.ok, false);
    const corrupt = join(directory, 'broken.mp4');
    writeFileSync(corrupt, 'not a media file');
    assert.equal((await detect(corrupt)).ok, false);
    const coverOnly = join(directory, 'cover-only.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=1',
      '-f',
      'lavfi',
      '-i',
      'color=black:s=64x64',
      '-map',
      '0:a',
      '-map',
      '1:v',
      '-c:a',
      'aac',
      '-c:v',
      'mjpeg',
      '-frames:v',
      '1',
      '-disposition:v:0',
      'attached_pic',
      coverOnly,
    ]);
    // Positive duration and video dimensions from the cover alone, but no decodable motion stream.
    assert.equal((await invoke(coverOnly, 'file_probe_media')).ok, true);
    const noMotion = await detect(coverOnly);
    assert.equal(noMotion.ok, false);
    assert.match(noMotion.error, /2cb490f7af/);
  });

  await context.test('切片回执顺序稳定，重名不覆盖，编码或发布失败不留下本批文件', async () => {
    const output = join(directory, 'assets');
    mkdirSync(output);
    const occupied = join(output, 'part.mp4');
    writeFileSync(occupied, 'existing asset');
    const ranges = [
      { startMs: 0, endMs: 1000 },
      { startMs: 1000, endMs: 2000 },
    ];
    const split = (args) => invoke(withAudio, 'file_split_video', args);
    const args = { directory: output, names: ['part.mp4', 'part.mp4'], ranges };
    const first = await split(args);
    assert.equal(first.ok, true, first.error);
    assert.equal(first.value.hasAudio, true);
    assert.deepEqual(
      first.value.segments.map(({ name }) => name),
      ['part-2.mp4', 'part-3.mp4'],
    );
    for (const [index, segment] of first.value.segments.entries()) {
      assert.deepEqual({ startMs: segment.startMs, endMs: segment.endMs }, ranges[index]);
      assert.equal(segment.filePath, join(output, segment.name));
      assert.ok(segment.size > 0);
      assert.equal((await invoke(segment.filePath, 'file_has_audio')).value, true);
    }
    const before = readdirSync(output).sort();
    const failedEncode = await split({ ...args, ranges: [ranges[0], { startMs: 3000, endMs: 4000 }] });
    assert.equal(failedEncode.ok, false);
    assert.deepEqual(readdirSync(output).sort(), before);

    const failedPublish = await split({ ranges, targets: [join(output, 'rolled-back.mp4'), occupied] });
    assert.equal(failedPublish.ok, false);
    assert.deepEqual(readdirSync(output).sort(), before);
    assert.equal(readFileSync(occupied, 'utf8'), 'existing asset');

    const [left, right] = await Promise.all([split(args), split(args)]);
    assert.equal(left.ok, true, left.error);
    assert.equal(right.ok, true, right.error);
    assert.equal(new Set([...left.value.segments, ...right.value.segments].map(({ path }) => path)).size, 4);
    assert.equal(readFileSync(occupied, 'utf8'), 'existing asset');
  });
});
