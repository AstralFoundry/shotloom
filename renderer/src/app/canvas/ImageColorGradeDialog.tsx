import { Modal, Button, Select, Slider } from 'antd';
import { useMemo, useState } from 'react';
import { t, type MessageKey } from '@/i18n';
import {
  DEFAULT_IMAGE_COLOR_GRADE,
  IMAGE_COLOR_GRADE_PRESETS,
  imageColorGradeCssFilter,
  normalizeImageColorGrade,
  type ImageColorGradeOptions,
} from '../../../../shared/imageColorGrade';
import { useMediaPreviewCache } from './useMediaPreviewCache';

const PRESET_OPTIONS = [
  ...IMAGE_COLOR_GRADE_PRESETS.map((preset) => ({ value: preset.id, label: t(preset.labelKey) })),
  { value: 'custom', label: t('imageColorGrade.preset.custom') },
];

/**
 * 图片本地调色弹窗：预设与亮度/对比度/饱和度/色相滑杆，按住按钮对比原图。
 * 应用后由动作层生成新的图片节点，不覆盖原图。
 */
export function ImageColorGradeDialog({
  path,
  onClose,
  onApply,
}: {
  path: string;
  onClose: () => void;
  onApply: (options: ImageColorGradeOptions, presetId: string) => Promise<boolean> | boolean;
}) {
  const { url } = useMediaPreviewCache({ path, kind: 'image', enabled: true });
  const [presetId, setPresetId] = useState('original');
  const [draft, setDraft] = useState<ImageColorGradeOptions>(() => ({ ...DEFAULT_IMAGE_COLOR_GRADE }));
  const [comparing, setComparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const normalized = useMemo(() => normalizeImageColorGrade(draft), [draft]);
  const previewFilter = comparing ? 'none' : imageColorGradeCssFilter(normalized);

  function patch(next: Partial<ImageColorGradeOptions>) {
    setError('');
    setPresetId('custom');
    setDraft((current) => ({ ...current, ...next }));
  }

  function applyPreset(id: string) {
    setError('');
    setPresetId(id);
    const preset = IMAGE_COLOR_GRADE_PRESETS.find((item) => item.id === id);
    if (preset) setDraft({ ...preset.options });
  }

  async function apply() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const ok = await onApply(normalized, presetId);
      if (ok) onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      centered
      width={720}
      title={t('imageColorGrade.title')}
      onCancel={onClose}
      footer={
        <div className="image-color-grade-footer">
          <Button
            onPointerDown={() => setComparing(true)}
            onPointerUp={() => setComparing(false)}
            onPointerLeave={() => setComparing(false)}
            onPointerCancel={() => setComparing(false)}
          >
            {t('imageColorGrade.compare')}
          </Button>
          <Button onClick={onClose} disabled={busy}>
            {t('imageColorGrade.cancel')}
          </Button>
          <Button type="primary" loading={busy} onClick={() => void apply()}>
            {t('imageColorGrade.apply')}
          </Button>
        </div>
      }
    >
      <div className="image-color-grade-body">
        <div className="image-color-grade-preview">
          {url ? (
            <img src={url} alt={t('imageColorGrade.title')} style={{ filter: previewFilter }} draggable={false} />
          ) : (
            <span>{t('imageColorGrade.previewPending')}</span>
          )}
        </div>
        <label className="image-color-grade-field">
          <span>{t('imageColorGrade.preset')}</span>
          <Select
            value={presetId}
            options={PRESET_OPTIONS}
            onChange={(value) => applyPreset(String(value))}
            popupMatchSelectWidth={false}
          />
        </label>
        {(
          [
            ['brightness', -100, 100],
            ['contrast', -100, 100],
            ['saturation', -100, 100],
            ['hue', -180, 180],
          ] as const
        ).map(([key, min, max]) => (
          <label key={key} className="image-color-grade-field">
            <span>
              {t(`imageColorGrade.${key}` as MessageKey)}
              <em>{draft[key]}</em>
            </span>
            <Slider
              min={min}
              max={max}
              value={draft[key]}
              onChange={(value) => patch({ [key]: Number(value) } as Partial<ImageColorGradeOptions>)}
            />
          </label>
        ))}
        {error && <p className="image-color-grade-error">{error}</p>}
      </div>
    </Modal>
  );
}
