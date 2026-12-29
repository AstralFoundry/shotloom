import { useEffect, useMemo, useState } from 'react';
import { App, Button, Input, Select, Switch } from 'antd';
import { getModelIdsByType } from '@/domain/catalog/ModelCatalog';
import {
  VIDEO_REVERSE_OUTPUT_MODES,
  compileVideoReverseFacts,
  inferVideoReverseDialect,
  precheckVideoReversePrompt,
  type VideoReverseOutputMode,
} from '@/domain/graph/VideoReverseCompiler';
import { parseVideoReverseFacts } from '@/domain/graph/VideoReverseFacts';
import { isVideoReversePromptState, type VideoReversePromptState } from '@/domain/graph/VideoReversePromptState';
import { t } from '@/i18n';
import { isModelAvailable } from '@/store/settingsStore';
import { store } from '@/store/projectStore';
import { buildReversePromptResultTitle } from '../adapters/canvas/videoReversePromptActions';
import { focusCanvasNodes } from '../adapters/canvasAdapter';
import { createVideoReverseCloneGroup } from '../adapters/canvas/videoReverseCloneGroup';
import { IconSymbol } from '../components/IconSymbol';
import type { WorkflowNodeActions, WorkflowNodeData } from './WorkflowCanvas';
import './VideoReversePromptBar.css';

/**
 * Compact result-node bar matching BeefTV's canvas-reverse-prompt-bar:
 * target-model dialect, output mode, replacement inputs, one-click clone group
 * and a collapsible advanced row. All model-specific text is compiled locally
 * from the cached facts (zero-cost), so changing options never re-reads the video.
 */
export function VideoReversePromptBar({ node, actions }: { node: WorkflowNodeData; actions: WorkflowNodeActions }) {
  const { message } = App.useApp();
  const textContent = String(node.textContent || '');
  const saved = isVideoReversePromptState(node.videoReversePrompt)
    ? (node.videoReversePrompt as VideoReversePromptState)
    : null;
  // Facts are cached on the node after the first successful analysis; while the
  // model is still running / returning raw JSON, parse them from the text.
  const facts = useMemo(() => saved?.facts ?? parseVideoReverseFacts(textContent), [saved?.facts, textContent]);
  const pending = node.status === 'running' || node.status === 'queued';

  const videoModels = useMemo(() => {
    const all = getModelIdsByType('videoGeneration');
    const available = all.filter((model) => isModelAvailable(model));
    return available.length ? available : all;
  }, []);
  const [targetModel, setTargetModel] = useState(saved?.targetModel || '');
  const [outputMode, setOutputMode] = useState<VideoReverseOutputMode>(saved?.outputMode || 'video_prompt');
  const [includeNegative, setIncludeNegative] = useState(saved?.includeNegative !== false);
  const [includeAudio, setIncludeAudio] = useState(saved?.includeAudio !== false);
  const [preserveComposition, setPreserveComposition] = useState(saved?.preserveComposition === true);
  const [replacementSubject, setReplacementSubject] = useState(saved?.replacementSubject || '');
  const [replacementSetting, setReplacementSetting] = useState(saved?.replacementSetting || '');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const model = targetModel || videoModels[0] || '';
  const dialect = inferVideoReverseDialect(model);
  const showTargetModel = outputMode === 'video_prompt' || outputMode === 'frame_and_video';
  const showReplacement =
    showTargetModel && (dialect === 'happywan' || dialect === 'minimax-h3' || dialect === 'seedance-2.5');

  const options = useMemo(
    () => ({
      outputMode,
      targetModel: model,
      preserveComposition,
      replacementSubject,
      replacementSetting,
      includeAudio,
      includeNegative,
    }),
    [outputMode, model, preserveComposition, replacementSubject, replacementSetting, includeAudio, includeNegative],
  );
  const compiled = useMemo(() => (facts ? compileVideoReverseFacts(facts, options) : null), [facts, options]);

  /**
   * BeefTV recompiles in place: every option change writes the new compiled
   * prompt back to the node content (and renames the result node), keeping the
   * cached facts so switching model/mode never re-reads the video.
   */
  const persist = (patch: Partial<VideoReversePromptState>) => {
    if (!facts) return;
    const next: VideoReversePromptState = {
      ...(saved ?? {
        sourceNodeId: '',
        outputMode,
        targetModel: model,
        includeNegative,
        includeAudio,
      }),
      ...patch,
      facts,
    };
    const nextCompiled = compileVideoReverseFacts(facts, {
      outputMode: next.outputMode,
      targetModel: next.targetModel || model,
      preserveComposition: next.preserveComposition === true,
      replacementSubject: next.replacementSubject || '',
      replacementSetting: next.replacementSetting || '',
      includeAudio: next.includeAudio,
      includeNegative: next.includeNegative,
    });
    const sourceTitle = saved?.sourceNodeId
      ? String((store.project.nodes || []).find((item: any) => item.id === saved.sourceNodeId)?.title || '')
      : '';
    actions.update(node.id, {
      videoReversePrompt: next,
      textContent: nextCompiled.text,
      title: buildReversePromptResultTitle(sourceTitle, next.outputMode, next.targetModel || model),
    });
  };

  // First successful analysis: cache the facts on the node and replace the raw
  // JSON content with the compiled video prompt.
  const hasCachedFacts = Boolean(saved?.facts);
  useEffect(() => {
    if (!facts || hasCachedFacts) return;
    persist({ facts });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facts, hasCachedFacts]);
  const warnings = useMemo(
    () => (facts && compiled ? precheckVideoReversePrompt(facts, compiled, options) : []),
    [facts, compiled, options],
  );

  if (!textContent && pending) {
    return (
      <div className="video-reverse-bar-state" role="status">
        {t('videoReview.running')}
      </div>
    );
  }
  if (!textContent) {
    return (
      <div className="video-reverse-bar-state" role="status">
        {t('videoReview.waiting')}
      </div>
    );
  }
  if (!facts) {
    return (
      <div className="video-reverse-bar-state video-reverse-bar-invalid" role="alert">
        {t('videoReverse.invalid')}
      </div>
    );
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

  function createGroup() {
    if (!facts || !compiled) return;
    try {
      const ids = createVideoReverseCloneGroup(node.id, facts, options);
      focusCanvasNodes([ids[0]!]);
      void message.success(t('videoCompile.groupReady', { count: ids.length }));
    } catch (error) {
      void message.error(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div className="video-reverse-bar" data-video-reverse-bar>
      <div className="video-reverse-bar-row">
        {showTargetModel ? (
          <Select
            size="small"
            className="video-reverse-bar-select"
            aria-label={t('videoCompile.targetModel')}
            value={model}
            options={videoModels.map((item) => ({ value: item, label: item }))}
            onChange={(value) => {
              setTargetModel(value);
              persist({ targetModel: value });
            }}
            showSearch
            getPopupContainer={(trigger) => trigger.parentElement || trigger}
          />
        ) : (
          <Select
            size="small"
            className="video-reverse-bar-select"
            aria-label={t('videoCompile.outputMode')}
            value={outputMode}
            options={VIDEO_REVERSE_OUTPUT_MODES.map((value) => ({
              value,
              label: t(`videoCompile.mode.${value}`),
            }))}
            onChange={(value) => {
              const next = value as VideoReverseOutputMode;
              setOutputMode(next);
              persist({ outputMode: next });
            }}
            getPopupContainer={(trigger) => trigger.parentElement || trigger}
          />
        )}
        <Button size="small" type="primary" onClick={createGroup} disabled={!compiled?.text.trim()}>
          {t('videoCompile.createGroup')}
        </Button>
        <Button
          size="small"
          aria-expanded={advancedOpen}
          aria-pressed={advancedOpen}
          onClick={() => setAdvancedOpen((open) => !open)}
        >
          {t('videoCompile.advanced')}
        </Button>
        <Button
          size="small"
          type="text"
          icon={<IconSymbol name="copy" />}
          aria-label={t('videoCompile.copy')}
          onClick={() => void copyCompiled()}
        />
      </div>

      {showReplacement && (
        <div className="video-reverse-bar-row">
          <Input
            size="small"
            aria-label={t('videoCompile.replacementSubject')}
            placeholder={t('videoCompile.replacementSubject')}
            value={replacementSubject}
            onChange={(event) => setReplacementSubject(event.target.value)}
            onBlur={() => persist({ replacementSubject: replacementSubject.trim() })}
          />
          <Input
            size="small"
            aria-label={t('videoCompile.replacementSetting')}
            placeholder={t('videoCompile.replacementSetting')}
            value={replacementSetting}
            onChange={(event) => setReplacementSetting(event.target.value)}
            onBlur={() => persist({ replacementSetting: replacementSetting.trim() })}
          />
        </div>
      )}

      {compiled && compiled.partCount > 1 && (
        <p className="video-reverse-bar-hint">
          {t('videoCompile.splitHint', { count: compiled.partCount, seconds: compiled.maxClipSeconds })}
        </p>
      )}

      {compiled && compiled.text.trim() && (
        <pre className="video-reverse-preview-text" aria-label={t('videoReverse.compiledPreview')}>
          {compiled.text}
        </pre>
      )}

      {advancedOpen && (
        <div className="video-reverse-bar-advanced">
          {showTargetModel && (
            <Select
              size="small"
              className="video-reverse-bar-select"
              aria-label={t('videoCompile.outputMode')}
              value={outputMode}
              options={VIDEO_REVERSE_OUTPUT_MODES.map((value) => ({
                value,
                label: t(`videoCompile.mode.${value}`),
              }))}
              onChange={(value) => {
                const next = value as VideoReverseOutputMode;
                setOutputMode(next);
                persist({ outputMode: next });
              }}
              getPopupContainer={(trigger) => trigger.parentElement || trigger}
            />
          )}
          <div className="video-reverse-bar-toggles">
            <label className="video-reverse-bar-toggle">
              <Switch
                size="small"
                checked={includeNegative}
                onChange={(checked) => {
                  setIncludeNegative(checked);
                  persist({ includeNegative: checked });
                }}
              />
              <span>{t('videoCompile.includeNegative')}</span>
            </label>
            <label className="video-reverse-bar-toggle">
              <Switch
                size="small"
                checked={includeAudio}
                onChange={(checked) => {
                  setIncludeAudio(checked);
                  persist({ includeAudio: checked });
                }}
              />
              <span>{t('videoCompile.includeAudio')}</span>
            </label>
            {showTargetModel && (
              <label className="video-reverse-bar-toggle">
                <Switch
                  size="small"
                  checked={preserveComposition}
                  onChange={(checked) => {
                    setPreserveComposition(checked);
                    persist({ preserveComposition: checked });
                  }}
                />
                <span>{t('videoCompile.preserveComposition')}</span>
              </label>
            )}
          </div>
          <p className="video-reverse-bar-hint">
            {t('videoReview.shotCount', { count: facts.shots.length })} ·{' '}
            {t('videoCompile.cachedFacts', { count: compiled?.parts.length || 1 })}
          </p>
          {warnings.length > 0 && (
            <ul className="video-reverse-bar-warnings">
              {warnings.map((warning) => (
                <li key={warning.code} className={warning.severity === 'high' ? 'is-high' : undefined}>
                  {warning.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
