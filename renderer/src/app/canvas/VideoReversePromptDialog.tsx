import { useEffect, useMemo, useState } from 'react';
import { Button, Input, Modal, Select, Switch } from 'antd';
import { resolveProjectDefaultModel } from '@/config/projectModelDefaults';
import { getModelIdsByType } from '@/domain/catalog/ModelCatalog';
import {
  VIDEO_REVERSE_OUTPUT_MODES,
  inferVideoReverseDialect,
  type VideoReverseOutputMode,
} from '@/domain/graph/VideoReverseCompiler';
import { t } from '@/i18n';
import { isModelAvailable } from '@/store/settingsStore';
import { store } from '@/store/projectStore';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import {
  videoReverseAnalysisCandidates,
  type CreateVideoReversePromptOptions,
} from '../adapters/canvas/videoReversePromptActions';
import './VideoReversePromptDialog.css';

/** Mirrors BeefTV's CanvasVideoReversePromptDialog: one modal that starts the reverse pass. */
export function VideoReversePromptDialog({
  nodeId,
  onClose,
  onConfirm,
}: {
  nodeId: string;
  onClose: () => void;
  onConfirm: (options: CreateVideoReversePromptOptions) => Promise<void> | void;
}) {
  const surface = useWorkbenchSurfaceRoot();
  const source = useMemo(
    () => (store.project.nodes || []).find((item: any) => item.id === nodeId && !item.archived),
    [nodeId],
  );
  const durationSec = Math.max(0, Math.round(Number(source?.duration || source?.uploadedFile?.duration || 0)));
  const videoModels = useMemo(() => {
    const all = getModelIdsByType('videoGeneration');
    const available = all.filter((model) => isModelAvailable(model));
    return available.length ? available : all;
  }, []);
  const defaultTarget = useMemo(() => {
    const preferred = resolveProjectDefaultModel(store.project.settings, 'videoGeneration');
    return videoModels.includes(preferred) ? preferred : (videoModels[0] ?? '');
  }, [videoModels]);

  const analysisCandidates = useMemo(() => videoReverseAnalysisCandidates(), []);
  const [analysisModel, setAnalysisModel] = useState(analysisCandidates[0]?.model || '');
  const selectedAnalysis = analysisCandidates.find((item) => item.model === analysisModel);
  const [outputMode, setOutputMode] = useState<VideoReverseOutputMode>('video_prompt');
  const [targetModel, setTargetModel] = useState(defaultTarget);
  const [includeNegative, setIncludeNegative] = useState(true);
  const [includeAudio, setIncludeAudio] = useState(true);
  const [preserveComposition, setPreserveComposition] = useState(false);
  const [replacementSubject, setReplacementSubject] = useState('');
  const [replacementSetting, setReplacementSetting] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setTargetModel(defaultTarget);
  }, [defaultTarget]);

  const model = targetModel || defaultTarget;
  const dialect = inferVideoReverseDialect(model);
  const showTargetModel = outputMode === 'video_prompt' || outputMode === 'frame_and_video';
  const showReplacement =
    showTargetModel && (dialect === 'happywan' || dialect === 'minimax-h3' || dialect === 'seedance-2.5');

  async function submit() {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm({
        reviewModel: analysisModel,
        outputMode,
        targetModel: model,
        includeNegative,
        includeAudio,
        preserveComposition: showTargetModel ? preserveComposition : false,
        replacementSubject: showReplacement ? replacementSubject.trim() : '',
        replacementSetting: showReplacement ? replacementSetting.trim() : '',
      });
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      centered
      width={620}
      className="video-reverse-dialog"
      title={t('videoReverse.dialogTitle')}
      onCancel={() => {
        if (!busy) onClose();
      }}
      closable={!busy}
      mask={{ closable: !busy }}
      getContainer={surface || false}
      footer={
        <div className="video-reverse-dialog-footer">
          <span className="video-reverse-dialog-engine">
            {analysisCandidates.length
              ? t('videoReverse.engine', { model: analysisModel || analysisCandidates[0]!.model })
              : t('videoReverse.noReviewModel')}
          </span>
          <Button disabled={busy} onClick={onClose}>
            {t('videoReverse.cancel')}
          </Button>
          <Button type="primary" loading={busy} disabled={!analysisCandidates.length} onClick={() => void submit()}>
            {t('videoReverse.start')}
          </Button>
        </div>
      }
    >
      <div className="video-reverse-dialog-body">
        <p className="video-reverse-dialog-notice">{t('videoReverse.notice')}</p>
        {durationSec > 0 && (
          <p className="video-reverse-dialog-notice">{t('videoReverse.durationHint', { seconds: durationSec })}</p>
        )}

        <section className="video-reverse-dialog-section">
          <strong>{t('videoReverse.analysisModel')}</strong>
          {analysisCandidates.length ? (
            <>
              <Select
                className="video-reverse-dialog-select"
                value={analysisModel}
                options={analysisCandidates.map((item) => ({
                  value: item.model,
                  label: `${item.model}${item.supportsVideo ? ' · video' : ''}`,
                }))}
                onChange={setAnalysisModel}
                showSearch
                getPopupContainer={(trigger) => trigger.parentElement || trigger}
              />
              <small className="video-reverse-dialog-hint">
                {selectedAnalysis?.supportsVideo
                  ? t('videoReverse.analysisModelHintVideo')
                  : t('videoReverse.analysisModelHintImages')}
              </small>
            </>
          ) : (
            <small className="video-reverse-dialog-hint">{t('videoReverse.noVideoModel')}</small>
          )}
        </section>

        <section className="video-reverse-dialog-section">
          <strong>{t('videoReverse.outputMode')}</strong>
          <div className="video-reverse-mode-grid">
            {VIDEO_REVERSE_OUTPUT_MODES.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={outputMode === value}
                className={`video-reverse-mode-card${outputMode === value ? ' is-active' : ''}`}
                onClick={() => setOutputMode(value)}
              >
                <strong>{t(`videoCompile.mode.${value}`)}</strong>
                <small>{t(`videoCompile.modeDesc.${value}`)}</small>
              </button>
            ))}
          </div>
        </section>

        {showTargetModel && (
          <section className="video-reverse-dialog-section">
            <strong>{t('videoReverse.targetModel')}</strong>
            <Select
              className="video-reverse-dialog-select"
              value={model}
              options={videoModels.map((item) => ({ value: item, label: item }))}
              onChange={setTargetModel}
              showSearch
              getPopupContainer={(trigger) => trigger.parentElement || trigger}
            />
            <small className="video-reverse-dialog-hint">{t('videoReverse.targetModelHint')}</small>
          </section>
        )}

        {showReplacement && (
          <section className="video-reverse-dialog-section">
            <strong>{t('videoReverse.replacementTitle')}</strong>
            <div className="video-reverse-dialog-row">
              <Input
                value={replacementSubject}
                onChange={(event) => setReplacementSubject(event.target.value)}
                placeholder={t('videoReverse.replacementSubjectPlaceholder')}
                aria-label={t('videoCompile.replacementSubject')}
              />
              <Input
                value={replacementSetting}
                onChange={(event) => setReplacementSetting(event.target.value)}
                placeholder={t('videoReverse.replacementSettingPlaceholder')}
                aria-label={t('videoCompile.replacementSetting')}
              />
            </div>
          </section>
        )}

        <section className="video-reverse-dialog-switches">
          <label>
            <Switch size="small" checked={includeNegative} onChange={setIncludeNegative} />
            <span>{t('videoReverse.negative')}</span>
          </label>
          <label>
            <Switch size="small" checked={includeAudio} onChange={setIncludeAudio} />
            <span>{t('videoReverse.includeAudio')}</span>
          </label>
          {showTargetModel && (
            <label title={t('videoReverse.preserveHint')}>
              <Switch size="small" checked={preserveComposition} onChange={setPreserveComposition} />
              <span>{t('videoReverse.preserveComposition')}</span>
            </label>
          )}
        </section>
      </div>
    </Modal>
  );
}
