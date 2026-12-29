import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Input, Modal, Spin } from 'antd';
import { t } from '@/i18n';
import { selectedNodeLocalMedia } from '../adapters/canvas/canvasMediaSelection';
import { probeVideoNodeDuration, splitVideoNode } from '../adapters/canvas/videoSplitActions';
import {
  INLINE_VIDEO_SPLIT_CHUNK_PRESETS,
  buildInlineVideoFixedChunkSplitPoints,
  formatInlineVideoTrimDuration,
  formatInlineVideoTrimPoint,
  inlineVideoSplitRanges,
  insertInlineVideoSplitPoint,
  moveInlineVideoSplitPoint,
  parseInlineVideoTrimTimeMs,
  removeInlineVideoSplitPoint,
  snapInlineVideoSplitPointMs,
} from '@/domain/graph/InlineVideoSplit';
import { mediaSourceUrl } from '@/services/mediaPoster';
import { store } from '@/store/projectStore';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import './VideoSplitDialog.css';

export function VideoSplitDialog({ nodeId, onClose }: { nodeId: string; onClose: () => void }) {
  const { message } = App.useApp();
  const surface = useWorkbenchSurfaceRoot();
  const source = useMemo(
    () => (store.project.nodes || []).find((item: any) => item.id === nodeId && !item.archived),
    [nodeId],
  );
  const path = source ? selectedNodeLocalMedia(store.project, source).sourcePath : '';
  const sourceUrl = path ? mediaSourceUrl({ sourceFile: path }) : '';
  const [durationMs, setDurationMs] = useState(0);
  const [hasAudio, setHasAudio] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [points, setPoints] = useState<number[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [editing, setEditing] = useState<{ index: number; value: string } | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dragRef = useRef<{ index: number; pointerId: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    probeVideoNodeDuration(nodeId)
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
    };
  }, [nodeId]);

  const ranges = useMemo(() => inlineVideoSplitRanges(points, durationMs), [points, durationMs]);
  const activeIndex =
    selected !== null && selected < points.length ? selected : points.length ? points.length - 1 : null;

  const applyPreset = useCallback(
    (maxSegmentMs: number) => {
      const next = buildInlineVideoFixedChunkSplitPoints(durationMs, maxSegmentMs);
      setPoints(next);
      setSelected(next.length ? next.length - 1 : null);
    },
    [durationMs],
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
      setPoints(result.pointsMs);
      setSelected(result.pointsMs.indexOf(result.addedMs));
    },
    [points, durationMs, message],
  );

  const commitEdit = useCallback(
    (index: number, raw: string) => {
      const parsed = parseInlineVideoTrimTimeMs(raw);
      setEditing(null);
      if (parsed === null) return;
      setPoints((current) => moveInlineVideoSplitPoint(current, index, parsed, durationMs));
    },
    [durationMs],
  );

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const bar = barRef.current;
      const width = bar?.getBoundingClientRect().width ?? 0;
      const raw = msFromPointer(event.clientX);
      const snapped = snapInlineVideoSplitPointMs(raw, points, drag.index, durationMs, width);
      setPoints((current) => moveInlineVideoSplitPoint(current, drag.index, snapped.valueMs, durationMs));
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
  }, [msFromPointer, points, durationMs, seek]);

  async function confirm() {
    if (busy) return;
    if (!ranges.length) {
      void message.info(t('videoSplit.noRange'));
      return;
    }
    setBusy(true);
    try {
      const ids = await splitVideoNode(nodeId, ranges);
      void message.success(t('videoSplit.done', { count: ids.length }));
      onClose();
    } catch (cause) {
      void message.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const percent = (ms: number) => (durationMs > 0 ? `${(ms / durationMs) * 100}%` : '0%');

  return (
    <Modal
      open
      centered
      width={920}
      className="video-split-dialog"
      title={t('videoSplit.titleNamed', { name: source?.title || '' })}
      onCancel={() => {
        if (!busy) onClose();
      }}
      closable={!busy}
      mask={{ closable: !busy }}
      getContainer={surface || false}
      footer={
        <div className="video-split-footer">
          <span className="video-split-hint">{t('videoSplit.hint')}</span>
          <Button disabled={busy} onClick={onClose}>
            {t('imageRecipe.common.cancel')}
          </Button>
          <Button
            type="primary"
            loading={busy}
            disabled={loading || Boolean(error) || !ranges.length}
            onClick={() => void confirm()}
          >
            {t('videoSplit.confirm', { count: ranges.length || 1 })}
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
              aria-label={source?.title || t('videoSplit.label')}
              onTimeUpdate={(event) => setPlayheadMs(Math.round(event.currentTarget.currentTime * 1000))}
            />
          </div>
          <div className="video-split-controls">
            <div className="video-split-presets">
              <span>{t('videoSplit.presets')}</span>
              {INLINE_VIDEO_SPLIT_CHUNK_PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  size="small"
                  disabled={busy || durationMs <= preset.maxSegmentMs}
                  onClick={() => applyPreset(preset.maxSegmentMs)}
                >
                  {t('videoSplit.presetEqual', { seconds: preset.limitLabel })}
                </Button>
              ))}
              <Button
                size="small"
                disabled={busy || !points.length}
                onClick={() => {
                  setPoints([]);
                  setSelected(null);
                }}
              >
                {t('videoSplit.clear')}
              </Button>
            </div>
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
                if (event.target instanceof Element && event.target.closest('[data-split-point]')) return;
                const ms = msFromPointer(event.clientX);
                addPointAt(ms);
                seek(ms);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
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
                    dragRef.current = { index, pointerId: event.pointerId };
                    setSelected(index);
                    seek(point);
                  }}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={() => setPoints((current) => removeInlineVideoSplitPoint(current, index))}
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
                  onChange={(event) => setEditing({ index: activeIndex, value: event.target.value })}
                  onBlur={(event) => commitEdit(activeIndex, event.target.value)}
                  onPressEnter={(event) => commitEdit(activeIndex, event.currentTarget.value)}
                />
                <Button
                  size="small"
                  onClick={() => {
                    setPoints((current) => removeInlineVideoSplitPoint(current, activeIndex));
                    setSelected(null);
                  }}
                >
                  {t('videoSplit.removePoint')}
                </Button>
              </div>
            )}
            {hasAudio && <span className="video-split-hint">{t('videoSplit.audioKept')}</span>}
          </div>
        </div>
      )}
    </Modal>
  );
}
