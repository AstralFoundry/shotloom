import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Input, Modal, Spin } from 'antd';
import { t } from '@/i18n';
import {
  detectVideoSplitPoints,
  probeVideoNodeDuration,
  splitVideoNode,
  videoSplitSource,
} from '../adapters/canvas/videoSplitActions';
import {
  INLINE_VIDEO_SPLIT_CHUNK_PRESETS,
  buildInlineVideoFixedChunkSplitPoints,
  formatInlineVideoTrimDuration,
  formatInlineVideoTrimPoint,
  inlineVideoSplitRanges,
  insertInlineVideoSplitPoint,
  moveInlineVideoSplitPoint,
  parseInlineVideoTrimTimeMs,
  planInlineVideoSceneCuts,
  removeInlineVideoSplitPoint,
  snapInlineVideoSplitPointMs,
} from '@/domain/graph/InlineVideoSplit';
import { mediaSourceUrl } from '@/services/mediaPoster';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import './VideoSplitDialog.css';

export function VideoSplitDialog({ nodeId, onClose }: { nodeId: string; onClose: () => void }) {
  const { message } = App.useApp();
  const surface = useWorkbenchSurfaceRoot();
  const [source] = useState(() => videoSplitSource(nodeId));
  const sourceUrl = source ? mediaSourceUrl({ sourceFile: source.path }) : '';
  const [durationMs, setDurationMs] = useState(0);
  const [hasAudio, setHasAudio] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [points, setPoints] = useState<number[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState<'clips' | 'storyboard' | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [createClips, setCreateClips] = useState(false);
  const [sceneNotice, setSceneNotice] = useState<{ type: 'info' | 'warning' | 'error'; message: string } | null>(null);
  const cutRevision = useRef(0);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [editing, setEditing] = useState<{ index: number; value: string } | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dragRef = useRef<{ index: number; pointerId: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (source ? probeVideoNodeDuration(source) : Promise.reject(new Error(t('videoSplit.noVideo'))))
      .then((info) => {
        if (cancelled) return;
        setDurationMs(info.durationMs);
        setHasAudio(info.hasAudio);
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      cutRevision.current++;
    };
  }, [source]);

  const updatePoints = useCallback((next: React.SetStateAction<number[]>) => {
    cutRevision.current++;
    setSceneNotice(null);
    setPoints(next);
  }, []);

  const ranges = useMemo(() => inlineVideoSplitRanges(points, durationMs), [points, durationMs]);
  const storyboardRanges = ranges.length ? ranges : [{ startMs: 0, endMs: durationMs }];

  async function detectCuts() {
    if (!source || detecting || busy) return;
    const revision = ++cutRevision.current;
    setDetecting(true);
    setSceneNotice(null);
    try {
      const result = await detectVideoSplitPoints(source);
      if (revision !== cutRevision.current) return;
      const { points: next, truncated } = planInlineVideoSceneCuts(result.cutPointsMs, durationMs);
      if (!next.length) {
        setSceneNotice({ type: 'info', message: t('videoSplit.noSceneCuts') });
        return;
      }
      setPoints(next);
      setSelected(0);
      if (result.truncated || truncated) {
        setSceneNotice({ type: 'warning', message: t('videoSplit.sceneCutsLimited', { count: next.length }) });
      }
    } catch (cause) {
      if (revision === cutRevision.current) {
        setSceneNotice({
          type: 'error',
          message: t('videoSplit.detectFailed', { error: cause instanceof Error ? cause.message : String(cause) }),
        });
      }
    } finally {
      setDetecting(false);
    }
  }
  const activeIndex =
    selected !== null && selected < points.length ? selected : points.length ? points.length - 1 : null;

  const applyPreset = useCallback(
    (maxSegmentMs: number) => {
      const next = buildInlineVideoFixedChunkSplitPoints(durationMs, maxSegmentMs);
      updatePoints(next);
      setSelected(next.length ? next.length - 1 : null);
    },
    [durationMs, updatePoints],
  );

  const seek = useCallback(
    (ms: number) => {
      const video = videoRef.current;
      const target = Math.max(0, Math.min(durationMs, ms));
      setPlayheadMs(target);
      if (video && Number.isFinite(video.duration)) {
        video.currentTime = Math.min(video.duration, target / 1000);
      }
    },
    [durationMs],
  );

  const msFromPointer = useCallback(
    (clientX: number) => {
      const bar = barRef.current;
      if (!bar || !(durationMs > 0)) return 0;
      const rect = bar.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
      return Math.round(ratio * durationMs);
    },
    [durationMs],
  );

  const addPointAt = useCallback(
    (ms: number) => {
      const result = insertInlineVideoSplitPoint(points, ms, durationMs);
      if (result.addedMs === null) {
        const hint =
          result.reason === 'too_many'
            ? t('videoSplit.tooMany')
            : result.reason === 'too_short'
              ? t('videoSplit.tooShortClip')
              : t('videoSplit.tooClose');
        void message.info(hint);
        return;
      }
      updatePoints(result.pointsMs);
      setSelected(result.pointsMs.indexOf(result.addedMs));
    },
    [points, durationMs, message, updatePoints],
  );

  const commitEdit = useCallback(
    (index: number, raw: string) => {
      const parsed = parseInlineVideoTrimTimeMs(raw);
      setEditing(null);
      if (parsed === null || busy) return;
      updatePoints((current) => moveInlineVideoSplitPoint(current, index, parsed, durationMs));
    },
    [busy, durationMs, updatePoints],
  );

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (busy || !drag || event.pointerId !== drag.pointerId) return;
      const bar = barRef.current;
      const width = bar?.getBoundingClientRect().width ?? 0;
      const raw = msFromPointer(event.clientX);
      const snapped = snapInlineVideoSplitPointMs(raw, points, drag.index, durationMs, width);
      updatePoints((current) => moveInlineVideoSplitPoint(current, drag.index, snapped.valueMs, durationMs));
      setSelected(drag.index);
      seek(snapped.valueMs);
    };
    const end = (event: PointerEvent) => {
      if (dragRef.current && event.pointerId === dragRef.current.pointerId) dragRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [busy, msFromPointer, points, durationMs, seek, updatePoints]);

  async function confirm(storyboard: boolean) {
    if (!source || busy || detecting) return;
    const confirmedRanges = storyboard ? storyboardRanges : ranges;
    if (!confirmedRanges.length || durationMs <= 0) return;
    setBusy(storyboard ? 'storyboard' : 'clips');
    try {
      const ids = await splitVideoNode(source, confirmedRanges, {
        storyboard,
        createClips: !storyboard || createClips,
      });
      void message.success(
        storyboard
          ? t('videoSplit.storyboardDone', { count: confirmedRanges.length })
          : t('videoSplit.done', { count: ids.length }),
      );
      onClose();
    } catch (cause) {
      void message.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }

  const percent = (ms: number) => (durationMs > 0 ? `${(ms / durationMs) * 100}%` : '0%');

  return (
    <Modal
      open
      centered
      width={920}
      className="video-split-dialog"
      title={t('videoSplit.titleNamed', { name: source?.node.title || '' })}
      onCancel={() => {
        if (!busy) onClose();
      }}
      closable={!busy}
      mask={{ closable: !busy }}
      getContainer={surface || false}
      footer={
        <div className="video-split-footer">
          <span className="video-split-hint">{t('videoSplit.hint')}</span>
          <Button disabled={Boolean(busy)} onClick={onClose}>
            {t('imageRecipe.common.cancel')}
          </Button>
          <Button
            loading={busy === 'clips'}
            disabled={loading || detecting || Boolean(error || busy) || !ranges.length}
            onClick={() => void confirm(false)}
          >
            {t('videoSplit.confirm', { count: ranges.length || 1 })}
          </Button>
          <Button
            type="primary"
            loading={busy === 'storyboard'}
            disabled={loading || detecting || Boolean(error || busy) || durationMs <= 0}
            onClick={() => void confirm(true)}
          >
            {t('videoSplit.createStoryboard')}
          </Button>
        </div>
      }
    >
      {loading ? (
        <div className="video-split-loading">
          <Spin />
        </div>
      ) : error ? (
        <Alert type="warning" showIcon message={error} />
      ) : (
        <div className="video-split-body">
          <div className="video-split-monitor">
            <video
              ref={videoRef}
              src={sourceUrl}
              controls
              playsInline
              preload="metadata"
              aria-label={source?.node.title || t('videoSplit.label')}
              onTimeUpdate={(event) => setPlayheadMs(Math.round(event.currentTarget.currentTime * 1000))}
            />
          </div>
          <div className="video-split-controls">
            <div className="video-split-presets">
              <Button size="small" loading={detecting} disabled={Boolean(busy)} onClick={() => void detectCuts()}>
                {t('videoSplit.detectSceneCuts')}
              </Button>
              <span>{t('videoSplit.presets')}</span>
              {INLINE_VIDEO_SPLIT_CHUNK_PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  size="small"
                  disabled={Boolean(busy) || durationMs <= preset.maxSegmentMs}
                  onClick={() => applyPreset(preset.maxSegmentMs)}
                >
                  {t('videoSplit.presetEqual', { seconds: preset.limitLabel })}
                </Button>
              ))}
              <Button
                size="small"
                disabled={Boolean(busy) || !points.length}
                onClick={() => {
                  updatePoints([]);
                  setSelected(null);
                }}
              >
                {t('videoSplit.clear')}
              </Button>
            </div>
            {sceneNotice && <Alert showIcon type={sceneNotice.type} message={sceneNotice.message} />}
            <div
              ref={barRef}
              className="video-split-bar"
              role="slider"
              aria-label={t('videoSplit.barLabel')}
              aria-valuemin={0}
              aria-valuemax={durationMs}
              aria-valuenow={playheadMs}
              tabIndex={0}
              onPointerDown={(event) => {
                if (busy || (event.target instanceof Element && event.target.closest('[data-split-point]'))) return;
                const ms = msFromPointer(event.clientX);
                addPointAt(ms);
                seek(ms);
              }}
              onKeyDown={(event) => {
                if (busy || (event.key !== 'Enter' && event.key !== ' ')) return;
                event.preventDefault();
                addPointAt(playheadMs);
              }}
            >
              <div className="video-split-playhead" style={{ left: percent(playheadMs) }} />
              {points.map((point, index) => (
                <button
                  key={`${point}-${index}`}
                  type="button"
                  data-split-point
                  className={`video-split-point${index === activeIndex ? ' is-active' : ''}`}
                  style={{ left: percent(point) }}
                  aria-label={t('videoSplit.pointLabel', { index: index + 1, time: formatInlineVideoTrimPoint(point) })}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    if (busy) return;
                    cutRevision.current++;
                    dragRef.current = { index, pointerId: event.pointerId };
                    setSelected(index);
                    seek(point);
                  }}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={() => {
                    if (!busy) updatePoints((current) => removeInlineVideoSplitPoint(current, index));
                  }}
                />
              ))}
            </div>
            <div className="video-split-ranges">
              {ranges.length ? (
                ranges.map((range, index) => (
                  <span key={index} className="video-split-range">
                    <strong>{t('videoSplit.segment', { index: index + 1 })}</strong>
                    <span>
                      {formatInlineVideoTrimPoint(range.startMs)}–{formatInlineVideoTrimPoint(range.endMs)}
                    </span>
                    <small>{formatInlineVideoTrimDuration(range.endMs - range.startMs)}</small>
                    <Button
                      size="small"
                      type="text"
                      onClick={() => seek(range.startMs)}
                      aria-label={t('videoSplit.playSegment', { index: index + 1 })}
                    >
                      ▶
                    </Button>
                  </span>
                ))
              ) : (
                <span className="video-split-empty">{t('videoSplit.empty')}</span>
              )}
            </div>
            {activeIndex !== null && (
              <div className="video-split-edit">
                <span>{t('videoSplit.editPoint', { index: activeIndex + 1 })}</span>
                <Input
                  size="small"
                  style={{ width: 140 }}
                  value={
                    editing && editing.index === activeIndex
                      ? editing.value
                      : formatInlineVideoTrimPoint(points[activeIndex] ?? 0)
                  }
                  disabled={Boolean(busy)}
                  onChange={(event) => {
                    cutRevision.current++;
                    setEditing({ index: activeIndex, value: event.target.value });
                  }}
                  onBlur={(event) => commitEdit(activeIndex, event.target.value)}
                  onPressEnter={(event) => commitEdit(activeIndex, event.currentTarget.value)}
                />
                <Button
                  size="small"
                  disabled={Boolean(busy)}
                  onClick={() => {
                    updatePoints((current) => removeInlineVideoSplitPoint(current, activeIndex));
                    setSelected(null);
                  }}
                >
                  {t('videoSplit.removePoint')}
                </Button>
              </div>
            )}
            <Checkbox
              disabled={Boolean(busy)}
              checked={createClips}
              onChange={(event) => setCreateClips(event.target.checked)}
            >
              {t('videoSplit.storyboardWithClips')}
            </Checkbox>
            {hasAudio && <span className="video-split-hint">{t('videoSplit.audioKept')}</span>}
          </div>
        </div>
      )}
    </Modal>
  );
}
