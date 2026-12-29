import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Input,
  Modal,
  Popover,
  Radio,
  Segmented,
  Select,
  Space,
  Switch,
  Tabs,
} from 'antd';
import {
  createReviewProduction,
  createVideoReverseCloneGroup,
  reviewReferenceOptions,
  type ReviewProduction,
} from '../adapters/canvas/videoReviewProduction';
import { focusCanvasNodes } from '../adapters/canvasAdapter';
import { getModelIdsByType } from '@/domain/catalog/ModelCatalog';
import {
  VIDEO_REVERSE_OUTPUT_MODES,
  compileVideoReverseFacts,
  precheckVideoReversePrompt,
  type VideoReverseOutputMode,
} from '@/domain/graph/VideoReverseCompiler';
import { parseVideoReverseFacts, reverseShotTime } from '@/domain/graph/VideoReverseFacts';
import { t } from '@/i18n';
import { isModelAvailable } from '@/store/settingsStore';
import {
  captureVideoReviewFrame,
  createStoryboardFromVideoReverse,
  saveVideoReverseStyle,
  videoReviewSource,
} from '../adapters/canvas/videoReversePromptActions';
import { mediaSourceUrl } from '@/services/mediaPoster';
import { getDomainRevision, subscribeDomain } from '@/store/domainReactivity';
import { IconSymbol } from '../components/IconSymbol';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import './VideoReverseResultDialog.css';

export function VideoReverseResultDialog({
  nodeId,
  content,
  onClose,
}: {
  nodeId: string;
  content: string;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const surface = useWorkbenchSurfaceRoot();
  const [tab, setTab] = useState('shots');
  const [showJson, setShowJson] = useState(false);
  const [creating, setCreating] = useState(false);
  const [mode, setMode] = useState<ReviewProduction['mode'] | null>(null);
  const [scope, setScope] = useState<'clip' | 'shots'>('clip');
  const [frame, setFrame] = useState<'source' | 'redraw' | 'none'>('source');
  const [ideas, setIdeas] = useState({ adapt: '', style: '' });
  const [references, setReferences] = useState<string[]>([]);
  const keepOptions = [
    t('videoReverse.composition'),
    t('videoReverse.camera'),
    t('videoReview.motion'),
    t('videoReverse.lighting'),
    t('videoReverse.styleDNA'),
    t('videoReview.setting'),
  ];
  const [preserve, setPreserve] = useState(keepOptions);
  const [styleName, setStyleName] = useState(t('videoReverse.styleDNA'));
  const [styleOpen, setStyleOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [duration, setDuration] = useState(0);
  const [unplayable, setUnplayable] = useState(false);
  const [activeShot, setActiveShot] = useState(0);
  const [compileTarget, setCompileTarget] = useState('');
  const [outputMode, setOutputMode] = useState<VideoReverseOutputMode>('video_prompt');
  const [preserveComposition, setPreserveComposition] = useState(false);
  const [replacementSubject, setReplacementSubject] = useState('');
  const [replacementSetting, setReplacementSetting] = useState('');
  const [includeAudio, setIncludeAudio] = useState(true);
  const player = useRef<HTMLVideoElement>(null);
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const videoModels = useMemo(() => {
    const all = getModelIdsByType('videoGeneration');
    const available = all.filter((model) => isModelAvailable(model));
    return available.length ? available : all;
  }, []);
  const targetModel = compileTarget || videoModels[0] || '';
  const source = videoReviewSource(nodeId);
  const sourceUrl = source ? mediaSourceUrl({ sourceFile: source.path }) : '';
  const playable = Boolean(sourceUrl && !unplayable && Number.isFinite(duration) && duration > 0);
  useEffect(() => {
    setDuration(0);
    setUnplayable(false);
    setActiveShot(0);
  }, [sourceUrl]);
  const facts = parseVideoReverseFacts(content);
  const compileOptions = useMemo(
    () => ({
      outputMode,
      targetModel,
      preserveComposition,
      replacementSubject,
      replacementSetting,
      includeAudio,
    }),
    [outputMode, targetModel, preserveComposition, replacementSubject, replacementSetting, includeAudio],
  );
  const compiled = facts ? compileVideoReverseFacts(facts, compileOptions) : null;
  const warnings = facts && compiled ? precheckVideoReversePrompt(facts, compiled, compileOptions) : [];
  const canCapture =
    source?.verified &&
    playable &&
    (scope === 'clip' || facts?.shots.every((shot) => shot.start !== null && shot.start < duration));
  const canRedraw = scope === 'shots' || Boolean(facts?.openingFramePrompt);
  const idea = mode === 'adapt' || mode === 'style' ? ideas[mode] : '';
  const disabled =
    mode === 'recreate'
      ? (scope === 'shots' ? !facts?.shots.length : !facts?.videoPrompt) ||
        (frame === 'source' && !canCapture) ||
        (frame === 'redraw' && !canRedraw)
      : !idea.trim();

  async function makeDraft() {
    if (!mode || !facts || creating || disabled) return;
    setCreating(true);
    try {
      const ids = await createReviewProduction(
        nodeId,
        facts,
        mode === 'recreate' ? { mode, scope, frame } : { mode, idea, preserve, references },
        duration,
      );
      onClose();
      focusCanvasNodes(ids);
      void message.success(t('videoCreate.ready'));
    } catch (error) {
      void message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setCreating(false);
    }
  }
  const json = facts ? JSON.stringify(facts, null, 2) : content;
  const block = (value: string) =>
    value ? (
      <p className="video-reverse-result-text">{value}</p>
    ) : (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('videoReverse.empty')} />
    );
  const fields = (items: [string, string][]) => {
    const entries = items.filter(([, value]) => value);
    return entries.length ? (
      <dl className="video-review-fields">
        {entries.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    ) : null;
  };
  const copyValue = !facts
    ? content
    : showJson
      ? json
      : tab === 'video'
        ? facts.videoPrompt
        : tab === 'frame'
          ? [facts.openingFramePrompt, facts.videoPrompt].filter(Boolean).join('\n\n')
          : tab === 'style'
            ? facts.style.prompt
            : '';

  async function capture() {
    const video = player.current;
    if (!video || video.seeking || !duration || capturing) return;
    setCapturing(true);
    try {
      video.pause();
      await captureVideoReviewFrame(nodeId, video.currentTime >= duration ? 'last' : video.currentTime);
    } catch (error) {
      void message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setCapturing(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(copyValue);
      void message.success(t('videoReverse.copied'));
    } catch {
      void message.error(t('videoReverse.copyFailed'));
    }
  }

  async function copyCompiled() {
    if (!compiled) return;
    try {
      await navigator.clipboard.writeText(compiled.text);
      void message.success(t('videoCompile.copied'));
    } catch {
      void message.error(t('videoReverse.copyFailed'));
    }
  }

  function makeCloneGroup() {
    if (!facts || !compiled || creating) return;
    try {
      const ids = createVideoReverseCloneGroup(nodeId, facts, compileOptions);
      onClose();
      focusCanvasNodes(ids);
      void message.success(t('videoCompile.groupReady', { count: ids.length }));
    } catch (error) {
      void message.error(error instanceof Error ? error.message : String(error));
    }
  }

  async function saveStyle() {
    if (!facts || saving) return;
    setSaving(true);
    try {
      if (await saveVideoReverseStyle(styleName, facts)) {
        setStyleOpen(false);
        void message.success(t('videoReverse.styleSaved'));
      }
    } catch {
      void message.error(t('canvas.imageTools.styleSaveFailed'));
    } finally {
      setSaving(false);
    }
  }

  function downloadJson() {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'video-facts.json';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <Modal
      open
      title={t('videoReview.workspace')}
      classNames={{ header: 'video-review-hidden-heading' }}
      width={1160}
      footer={null}
      onCancel={() => {
        if (!creating) onClose();
      }}
      closable={!creating}
      modalRender={(dialog) => <div onClick={(event) => event.stopPropagation()}>{dialog}</div>}
      getContainer={surface || false}
    >
      <div className="video-review-layout">
        <section className="video-review-source" aria-label={t('videoReview.source')}>
          {sourceUrl && !unplayable ? (
            <>
              <div className="video-review-monitor">
                <video
                  key={sourceUrl}
                  ref={player}
                  src={sourceUrl}
                  controls
                  playsInline
                  preload="metadata"
                  aria-label={source?.title || t('videoReview.source')}
                  onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
                  onError={() => setUnplayable(true)}
                />
              </div>
              <div className="video-review-source-actions">
                <Button
                  size="small"
                  type="text"
                  icon={<IconSymbol name="camera" />}
                  disabled={!playable || creating}
                  loading={capturing}
                  onClick={() => void capture()}
                >
                  {t('videoReview.capture')}
                </Button>
              </div>
              {!source?.verified && <p className="video-review-muted">{t('videoReview.legacySource')}</p>}
            </>
          ) : (
            <Alert type="warning" showIcon message={t('videoReview.noSource')} />
          )}
        </section>
        <section className="video-review-notes" aria-label={t('videoReverse.results')} tabIndex={0}>
          {!content ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('videoReview.waiting')} />
          ) : !facts ? (
            <Space direction="vertical" className="video-reverse-result-stack">
              <Alert type="warning" showIcon message={t('videoReverse.invalid')} />
              {block(content)}
            </Space>
          ) : (
            <>
              {mode ? (
                <div className="video-review-create">
                  <strong>{t('videoCreate.open')}</strong>
                  <Segmented<ReviewProduction['mode']>
                    block
                    disabled={creating}
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: 'recreate', label: t('videoCreate.recreate') },
                      { value: 'adapt', label: t('videoCreate.adapt') },
                      {
                        value: 'style',
                        label: t('videoCreate.style'),
                        disabled: !Object.values(facts.style).some(Boolean),
                      },
                    ]}
                  />
                  {mode === 'recreate' ? (
                    <>
                      <div>
                        <strong>{t('videoCreate.scope')}</strong>
                        <Radio.Group
                          disabled={creating}
                          value={scope}
                          onChange={(event) => setScope(event.target.value)}
                        >
                          <Radio value="clip" disabled={!facts.videoPrompt}>
                            {t('videoCreate.clip')}
                          </Radio>
                          <Radio value="shots" disabled={!facts.shots.length}>
                            {t('videoCreate.shots')} · {facts.shots.length}
                          </Radio>
                        </Radio.Group>
                      </div>
                      <div>
                        <strong>{t('videoCreate.frame')}</strong>
                        <Radio.Group
                          disabled={creating}
                          value={frame}
                          onChange={(event) => setFrame(event.target.value)}
                        >
                          <Radio value="source" disabled={!canCapture}>
                            {t('videoCreate.source')}
                          </Radio>
                          <Radio value="redraw" disabled={!canRedraw}>
                            {t('videoCreate.redraw')}
                          </Radio>
                          <Radio value="none">{t('videoCreate.none')}</Radio>
                        </Radio.Group>
                        {!canCapture && <span className="video-review-muted">{t('videoCreate.noFrames')}</span>}
                      </div>
                    </>
                  ) : (
                    <>
                      <Input.TextArea
                        disabled={creating}
                        aria-label={t('videoCreate.idea')}
                        value={idea}
                        onChange={(event) => setIdeas({ ...ideas, [mode]: event.target.value })}
                        autoSize={{ minRows: 4, maxRows: 8 }}
                        placeholder={t(mode === 'style' ? 'videoCreate.story' : 'videoCreate.change')}
                      />
                      {mode === 'adapt' && (
                        <div>
                          <strong>{t('videoCreate.keep')}</strong>
                          <Checkbox.Group<string>
                            disabled={creating}
                            options={keepOptions}
                            value={preserve}
                            onChange={setPreserve}
                          />
                        </div>
                      )}
                      <Select
                        mode="multiple"
                        disabled={creating}
                        aria-label={t('videoCreate.references')}
                        placeholder={t('videoCreate.references')}
                        options={reviewReferenceOptions()}
                        value={references}
                        onChange={setReferences}
                        optionFilterProp="label"
                        getPopupContainer={(trigger) => trigger.parentElement || trigger}
                      />
                    </>
                  )}
                  <span className="video-review-muted">
                    {t(mode === 'recreate' ? 'videoCreate.safe' : 'videoCreate.next')}
                  </span>
                </div>
              ) : showJson ? (
                <div className="video-review-json">
                  <h3>{t('videoReverse.json')}</h3>
                  <pre tabIndex={0} aria-label={t('videoReverse.json')}>
                    {json}
                  </pre>
                </div>
              ) : (
                <Tabs
                  size="small"
                  activeKey={tab}
                  onChange={setTab}
                  items={[
                    {
                      key: 'shots',
                      label: t('videoReverse.storyboard'),
                      children: (
                        <>
                          {!facts.shots.length && (
                            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('videoReverse.empty')} />
                          )}
                          <ol className="video-review-shots">
                            {facts.shots.map((shot, index) => {
                              const number = index + 1;
                              const start = shot.start;
                              const time = reverseShotTime(shot);
                              return (
                                <li
                                  key={number}
                                  className={`video-review-shot${number === activeShot ? ' is-active' : ''}`}
                                >
                                  <header className="video-review-shot-header">
                                    <strong>{t('videoReview.shotNumber', { count: number })}</strong>
                                    {time &&
                                      (playable && start !== null && start < duration ? (
                                        <Button
                                          size="small"
                                          type="text"
                                          className="video-review-time"
                                          aria-pressed={number === activeShot}
                                          aria-label={t('videoReview.seek', { time })}
                                          onClick={() => {
                                            if (!player.current) return;
                                            player.current.pause();
                                            player.current.currentTime = start;
                                            setActiveShot(number);
                                          }}
                                        >
                                          {time}
                                        </Button>
                                      ) : (
                                        <span className="video-review-time">{time}</span>
                                      ))}
                                  </header>
                                  <p className="video-reverse-result-text">{shot.visual}</p>
                                  {fields([
                                    [t('videoReview.subjects'), shot.subjects],
                                    [t('videoReview.setting'), shot.setting],
                                    [t('videoReverse.composition'), shot.framing],
                                    [t('videoReverse.camera'), shot.camera],
                                    [t('videoReview.motion'), shot.motion],
                                    [t('videoReverse.dialogue'), shot.dialogue],
                                    [t('videoReverse.audioTrack'), shot.sound],
                                    [t('videoReverse.uncertainty'), shot.uncertainty],
                                  ])}
                                </li>
                              );
                            })}
                          </ol>
                          {fields([
                            [t('videoReverse.dialogue'), facts.audio.dialogue],
                            [t('videoReverse.music'), facts.audio.music],
                            [t('videoReverse.effects'), facts.audio.effects],
                          ])}
                        </>
                      ),
                    },
                    { key: 'video', label: t('videoReverse.videoPrompt'), children: block(facts.videoPrompt) },
                    {
                      key: 'frame',
                      label: t('videoReverse.frameAndVideo'),
                      children: (
                        <>
                          <h4>{t('videoReverse.openingFrame')}</h4>
                          {block(facts.openingFramePrompt)}
                          <h4>{t('videoReverse.videoPrompt')}</h4>
                          {block(facts.videoPrompt)}
                        </>
                      ),
                    },
                    {
                      key: 'style',
                      label: t('videoReverse.styleDNA'),
                      children: (
                        <>
                          {fields([
                            [t('videoReverse.palette'), facts.style.palette],
                            [t('videoReverse.lighting'), facts.style.lighting],
                            [t('videoReverse.texture'), facts.style.texture],
                            [t('videoReverse.composition'), facts.style.composition],
                            [t('videoReverse.camera'), facts.style.camera],
                            [t('videoReverse.editing'), facts.style.editing],
                          ])}
                          {block(facts.style.prompt)}
                        </>
                      ),
                    },
                    {
                      key: 'compile',
                      label: t('videoCompile.title'),
                      children: compiled ? (
                        <div className="video-compile-panel">
                          <label className="video-compile-field">
                            <span>{t('videoCompile.targetModel')}</span>
                            <Select
                              value={targetModel}
                              options={videoModels.map((model) => ({ value: model, label: model }))}
                              onChange={setCompileTarget}
                              placeholder={t('videoCompile.targetModel')}
                              getPopupContainer={(trigger) => trigger.parentElement || trigger}
                              showSearch
                            />
                          </label>
                          <label className="video-compile-field">
                            <span>{t('videoCompile.outputMode')}</span>
                            <Select
                              value={outputMode}
                              options={VIDEO_REVERSE_OUTPUT_MODES.map((mode) => ({
                                value: mode,
                                label: t(`videoCompile.mode.${mode}`),
                              }))}
                              onChange={(value) => setOutputMode(value as VideoReverseOutputMode)}
                              getPopupContainer={(trigger) => trigger.parentElement || trigger}
                            />
                          </label>
                          <div className="video-compile-row">
                            <label className="video-compile-switch">
                              <Switch size="small" checked={preserveComposition} onChange={setPreserveComposition} />
                              <span>{t('videoCompile.preserveComposition')}</span>
                            </label>
                            <label className="video-compile-switch">
                              <Switch size="small" checked={includeAudio} onChange={setIncludeAudio} />
                              <span>{t('videoCompile.includeAudio')}</span>
                            </label>
                          </div>
                          <Input
                            aria-label={t('videoCompile.replacementSubject')}
                            placeholder={t('videoCompile.replacementSubject')}
                            value={replacementSubject}
                            onChange={(event) => setReplacementSubject(event.target.value)}
                          />
                          <Input
                            aria-label={t('videoCompile.replacementSetting')}
                            placeholder={t('videoCompile.replacementSetting')}
                            value={replacementSetting}
                            onChange={(event) => setReplacementSetting(event.target.value)}
                          />
                          {warnings.length > 0 && (
                            <div className="video-compile-warnings">
                              <strong>{t('videoCompile.warnings')}</strong>
                              {warnings.map((warning) => (
                                <Alert
                                  key={warning.code}
                                  type={warning.severity === 'high' ? 'warning' : 'info'}
                                  showIcon
                                  message={warning.message}
                                  description={warning.fixHint}
                                />
                              ))}
                            </div>
                          )}
                          <div className="video-compile-result">
                            <div className="video-compile-result-head">
                              <strong>{t('videoCompile.preview')}</strong>
                              <Button size="small" onClick={() => void copyCompiled()}>
                                {t('videoCompile.copy')}
                              </Button>
                            </div>
                            <pre tabIndex={0} aria-label={t('videoCompile.preview')}>
                              {compiled.text}
                            </pre>
                          </div>
                          <span className="video-review-muted">{t('videoCompile.groupNotice')}</span>
                        </div>
                      ) : null,
                    },
                  ]}
                />
              )}
            </>
          )}
        </section>
      </div>
      <div className="video-reverse-result-actions">
        {mode ? (
          <>
            <Button type="text" disabled={creating} onClick={() => setMode(null)}>
              {t('videoReview.backToNotes')}
            </Button>
            <Button type="primary" loading={creating} disabled={disabled} onClick={() => void makeDraft()}>
              {t('videoCreate.draft')}
            </Button>
          </>
        ) : (
          <>
            <Space wrap>
              {copyValue && (
                <Button type="text" onClick={() => void copy()}>
                  {t('videoReverse.copy')}
                </Button>
              )}
              {facts && !showJson && tab === 'shots' && (
                <Button
                  disabled={!facts.shots.length}
                  onClick={() => {
                    if (createStoryboardFromVideoReverse(nodeId, facts)) onClose();
                  }}
                >
                  {t('videoReverse.makeStoryboard')}
                </Button>
              )}
              {facts && !showJson && tab === 'style' && facts.style.prompt && (
                <Popover
                  trigger="click"
                  open={styleOpen}
                  onOpenChange={setStyleOpen}
                  getPopupContainer={(trigger) => trigger.parentElement || trigger}
                  content={
                    <Space>
                      <Input
                        aria-label={t('videoReverse.styleName')}
                        value={styleName}
                        onChange={(event) => setStyleName(event.target.value)}
                        onPressEnter={() => {
                          if (styleName.trim()) void saveStyle();
                        }}
                      />
                      <Button
                        type="primary"
                        loading={saving}
                        disabled={!styleName.trim()}
                        onClick={() => void saveStyle()}
                      >
                        {t('ui.MediaViewer.text.fadf24db')}
                      </Button>
                    </Space>
                  }
                >
                  <Button>{t('videoReverse.saveStyle')}</Button>
                </Popover>
              )}
              {facts && showJson && (
                <Button type="text" icon={<IconSymbol name="download" />} onClick={downloadJson}>
                  {t('videoReverse.downloadJson')}
                </Button>
              )}
              {facts && compiled && !showJson && (
                <Button
                  type="primary"
                  disabled={creating || !compiled.text.trim()}
                  onClick={makeCloneGroup}
                  title={t('videoCompile.groupNotice')}
                >
                  {t('videoCompile.createGroup')}
                </Button>
              )}
            </Space>
            {facts && (
              <Space wrap>
                <Button type="text" aria-pressed={showJson} onClick={() => setShowJson(!showJson)}>
                  {showJson ? t('videoReview.backToNotes') : t('videoReverse.json')}
                </Button>
                {!showJson && (
                  <Button
                    type="primary"
                    disabled={capturing}
                    onClick={() => {
                      setStyleOpen(false);
                      setMode(tab === 'style' && Object.values(facts.style).some(Boolean) ? 'style' : 'recreate');
                      setScope((tab === 'shots' && facts.shots.length) || !facts.videoPrompt ? 'shots' : 'clip');
                      setFrame(
                        tab === 'video'
                          ? 'none'
                          : tab === 'frame' && facts.openingFramePrompt
                            ? 'redraw'
                            : source?.verified && playable
                              ? 'source'
                              : 'none',
                      );
                    }}
                  >
                    {t('videoCreate.open')}
                  </Button>
                )}
              </Space>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
