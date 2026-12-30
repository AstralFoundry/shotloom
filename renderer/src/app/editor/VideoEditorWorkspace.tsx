import { useCreativeLayout, useCreativeState } from '@/app/canvas/CreativeLayout';
import { t } from '@/i18n';
import { ClipExportMenu } from './ClipExportMenu';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useWorkbenchSurfaceRoot } from '../layout/workbenchSurface';
import { AssetPickerDialog } from './AssetPickerDialog';
import { useEditorMount } from './openReel/useEditorMount';
import { ClipStudioRuntimeHost } from './openReel/ClipStudioRuntimeHost';
import { CLIP_NODE_LAYOUT } from '../../utils/clipNodeLayout';
import { useOpenReelBridge } from './openReel/useOpenReelBridge';
import { useAgentPetSurface } from '../agent-chat/AgentPetWorkspace';
import { OpenReelAgentPanel } from './openReel/OpenReelAgentPanel';
import type { VideoEditorWorkspaceProps } from './openReel/types';
import {
  planTimelineBeatAlignment,
  sourceBeatSecondsByAsset,
  type BeatAlignProject,
} from '@/domain/graph/TimelineBeatAlign';
import { store as projectStore } from '@/store/projectStore';
import { showToast } from '@/store/notificationStore';

export type { VideoEditorAsset } from './videoEditorTypes';
export type { VideoEditorController } from './openReel/types';

const AGENT_WIDTH_MIN = 320;
const AGENT_WIDTH_MAX = 720;
/** 剪辑台至少要留这么宽：再窄一点，素材列 + 播放器 + 时间线就摆不下了。 */
const STAGE_MIN_WIDTH = 520;
const AGENT_WIDTH_STORAGE_KEY = 'shotloom:clip-agent-width-v1';

function clampAgentWidth(nextWidth: number, available: number): number {
  const maxWidth = Math.max(AGENT_WIDTH_MIN, Math.min(AGENT_WIDTH_MAX, available - STAGE_MIN_WIDTH));
  return Math.round(Math.min(maxWidth, Math.max(AGENT_WIDTH_MIN, nextWidth)));
}

function readStoredAgentWidth(): number {
  const stored = Number(window.localStorage.getItem(AGENT_WIDTH_STORAGE_KEY));
  return clampAgentWidth(Number.isFinite(stored) && stored > 0 ? stored : 360, window.innerWidth);
}

import { CreativeBoundary } from '../canvas/CreativeBoundary';

export function VideoEditorWorkspace(props: VideoEditorWorkspaceProps) {
  if (props.canvasNode) return <WorkspaceSession {...props} />;
  return (
    <CreativeBoundary type="clipStudio">
      <WorkspaceSession {...props} />
    </CreativeBoundary>
  );
}

function WorkspaceSession({
  nodeId,
  expanded = true,
  canvasNode = false,
  selected = true,
  background = false,
  intent,
  title = t('ui.ReactWorkbench.text.3d65ff77'),
  project,
  assets,
  controller,
  agentPanel,
}: VideoEditorWorkspaceProps) {
  const layout = useCreativeLayout();
  const surface = useWorkbenchSurfaceRoot();
  const { mount, active } = useEditorMount(surface, canvasNode ? nodeId : undefined, expanded, selected, background);
  const [agent, sendAgent] = useCreativeState('agent');
  const agentVisible = agent === 'open';
  const [agentWidth, setAgentWidth] = useState(readStoredAgentWidth);
  const [resizingAgent, setResizingAgent] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const bridge = useOpenReelBridge({
    nodeId,
    title,
    project,
    assets,
    controller,
    active: active && !background,
    expanded,
    canvasNode,
  });
  // Inline canvas timelines must not mount a chat Session for every clip node.
  const hasAgent = Boolean(!background && expanded && agentPanel && bridge.loaded);
  const agentOpen = hasAgent && agentVisible;

  const resizeAgentPanel = useCallback((nextWidth: number) => {
    const width = clampAgentWidth(nextWidth, stageRef.current?.clientWidth ?? window.innerWidth);
    setAgentWidth(width);
    window.localStorage.setItem(AGENT_WIDTH_STORAGE_KEY, String(width));
  }, []);

  const startAgentResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = agentWidth;
      setResizingAgent(true);
      const move = (moveEvent: PointerEvent) => resizeAgentPanel(startWidth + startX - moveEvent.clientX);
      const finish = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        setResizingAgent(false);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    },
    [agentWidth, resizeAgentPanel],
  );

  const resizeAgentWithKeyboard = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      resizeAgentPanel(agentWidth + (event.key === 'ArrowLeft' ? 16 : -16));
    },
    [agentWidth, resizeAgentPanel],
  );

  useEffect(() => {
    // 窗口变窄后必须按当前舞台宽度重新夹取，否则上次记住的宽面板会把剪辑台挤成一条缝。
    const onResize = () => resizeAgentPanel(agentWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [agentWidth, resizeAgentPanel]);

  const toggleAgent = useCallback(() => sendAgent('toggle'), [sendAgent]);
  const setPetPhase = useAgentPetSurface('editor', !background && expanded && Boolean(surface), {
    expanded: agentOpen,
    ...(hasAgent && { onToggle: toggleAgent }),
    inset: agentOpen ? agentWidth : 0,
  });

  useEffect(() => {
    if (background) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || bridge.exporting) return;
      if (bridge.exportAnchor) {
        event.preventDefault();
        event.stopPropagation();
        bridge.closeExportMenu();
        return;
      }
      // 选择器打开时 Escape 只关选择器；画布卡片里也能用它退出挑选。
      if (bridge.pickerOpen) {
        event.preventDefault();
        bridge.closeMediaPicker();
        return;
      }
      if (!expanded) return;
      if (
        event
          .composedPath()
          .some((item) => item instanceof HTMLElement && item.classList.contains('clip-studio-runtime-host'))
      )
        return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('.ov-openreel-agent')) return;
      event.preventDefault();
      void bridge.handleClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [background, bridge, expanded]);

  const consumedIntent = useRef<typeof intent>(undefined);
  useEffect(() => {
    if (background || !bridge.loaded || !intent || consumedIntent.current === intent) return;
    consumedIntent.current = intent;
    controller.consumeIntent?.();
    if (intent.type === 'import') bridge.openMediaPicker();
    else if (intent.type === 'play') bridge.play();
    else void bridge.handleExport(intent).catch(() => {});
  }, [background, bridge, controller, intent]);

  const alignToBeats = useCallback(async () => {
    if (!bridge.loaded || bridge.exporting) return;
    try {
      const state = await bridge.requestState(true);
      const native = (state?.native || null) as Record<string, any> | null;
      if (!native) {
        showToast(t('timeline.beatAlign.unavailable'));
        return;
      }
      const items = (native.mediaLibrary?.items || []) as Array<Record<string, any>>;
      const assetByMedia = new Map(items.map((item) => [String(item.id || ''), String(item.shotloomAssetId || '')]));
      const tracks = (native.timeline?.tracks || []) as Array<Record<string, any>>;
      const project: BeatAlignProject = {
        tracks: tracks
          .filter((track) => track.type === 'video' || track.type === 'image')
          .map((track) => ({
            id: String(track.id || ''),
            type: String(track.type),
            locked: track.locked === true,
            clips: ((track.clips || []) as Array<Record<string, any>>).map((clip) => ({
              id: String(clip.id || ''),
              type: track.type === 'video' ? 'video' : 'image',
              assetId: assetByMedia.get(String(clip.mediaId || '')) || '',
              timelineStart: Number(clip.startTime) || 0,
              duration: Number(clip.duration) || 0,
              trimStart: Number(clip.inPoint) || 0,
              trimEnd: Number(clip.outPoint) || 0,
              speed: Number(clip.speed) || 1,
              fadeIn: Number(clip.fade?.fadeIn) || 0,
              fadeOut: Number(clip.fade?.fadeOut) || 0,
            })),
          })),
      };
      const assetIds = [
        ...new Set(project.tracks.flatMap((track) => track.clips.map((clip) => clip.assetId || ''))),
      ].filter(Boolean);
      const beats = sourceBeatSecondsByAsset(assetIds, projectStore.project.nodes as Array<Record<string, any>>);
      const plan = planTimelineBeatAlignment(project, beats);
      if (!plan.actions.length) {
        showToast(t('timeline.beatAlign.noop'));
        return;
      }
      const result = await bridge.executeActions(plan.actions, { description: t('timeline.beatAlign.title') });
      if (!result.success) throw new Error(result.error || t('timeline.beatAlign.title'));
      showToast(t('timeline.beatAlign.done', { trimmed: plan.trimmedCount, faded: plan.fadedCount }));
    } catch (cause) {
      showToast(t('timeline.beatAlign.failed', { error: cause instanceof Error ? cause.message : String(cause) }));
    }
  }, [bridge]);

  const exportLabel = useMemo(() => {
    if (!bridge.exporting) return t('ui.VideoEditorWorkspace.text.4616dc6f');
    return t('ui.VideoEditorWorkspace.text.db87887a', { value0: Math.round(bridge.progress * 100) });
  }, [bridge.exporting, bridge.progress]);

  if (!surface) return null;
  return createPortal(
    layout('VideoEditorWorkspace.section', {
      'section.className': `ov-openreel${expanded ? '' : ' is-canvas'}`,
      'section.role': expanded ? 'dialog' : 'region',
      'section.aria-label': t('ui.VideoEditorWorkspace.arialabel.4058ca7f'),
      'ov-openreel-back.onClick': () => void bridge.handleClose(),
      'ov-openreel-back.disabled': bridge.exporting,
      'ov-openreel-back.content1': t('ui.VideoEditorWorkspace.text.6e0bad77'),
      'strong.content0': title,
      'ov-openreel-title.content2':
        bridge.error &&
        layout('VideoEditorWorkspace.ov-openreel-error', {
          'ov-openreel-error.title': bridge.error,
          'ov-openreel-error.content0': bridge.error,
        }),
      'ov-openreel-icon.aria-label': t('ui.BottomModeBar.title.9fcefd8d'),
      'ov-openreel-icon.title': t('ui.BottomModeBar.title.9fcefd8d'),
      'ov-openreel-icon.disabled': !bridge.canUndo || bridge.exporting,
      'ov-openreel-icon.onClick': () => bridge.undo(),
      'ov-openreel-icon2.aria-label': t('ui.BottomModeBar.title.1238f0d3'),
      'ov-openreel-icon2.title': t('ui.BottomModeBar.title.1238f0d3'),
      'ov-openreel-icon2.disabled': !bridge.canRedo || bridge.exporting,
      'ov-openreel-icon2.onClick': () => bridge.redo(),
      'beatAlign.onClick': () => void alignToBeats(),
      'beatAlign.disabled': !bridge.loaded || bridge.exporting,
      'beatAlign.title': t('timeline.beatAlign.tooltip'),
      'beatAlign.aria-label': t('timeline.beatAlign.title'),
      'button.onClick': () => bridge.openMediaPicker(),
      'button.disabled': !bridge.loaded || bridge.exporting,
      'button.content1': t('ui.AssetPickerDialog.arialabel.9d557f2a'),
      'ov-openreel-actions.content4':
        expanded &&
        agentPanel &&
        layout('VideoEditorWorkspace.button2', {
          'button2.aria-pressed': agentVisible,
          'button2.onClick': toggleAgent,
          'button2.disabled': bridge.exporting,
          'button2.content1': t('ui.VideoEditorWorkspace.text.61b7624d'),
        }),
      'primary.onClick': () => bridge.openExportMenu(),
      'primary.disabled': bridge.exporting || !bridge.loaded,
      'primary.content1': exportLabel,
      'div.className': `ov-openreel-stage${agentOpen ? ' agent-open' : ''}`,
      'div.ref': stageRef,
      'div.data-resizing': resizingAgent || undefined,
      'div.content0': (
        <ClipStudioRuntimeHost
          nodeId={nodeId}
          presentation={expanded ? 'editor' : 'canvas'}
          active={active}
          layout={canvasNode && !expanded ? CLIP_NODE_LAYOUT : undefined}
          callbacks={bridge.runtimeCallbacks}
          bindRuntime={bridge.bindRuntime}
          flushSnapshot={bridge.flushSnapshot}
        />
      ),
      'div.content1':
        agentOpen &&
        layout('VideoEditorWorkspace.ov-openreel-agent-divider', {
          'ov-openreel-agent-divider.style': { right: agentWidth },
          'ov-openreel-agent-divider.aria-label': t('ui.VideoEditorWorkspace.arialabel.a7fd53a7'),
          'ov-openreel-agent-divider.aria-valuemin': AGENT_WIDTH_MIN,
          'ov-openreel-agent-divider.aria-valuemax': AGENT_WIDTH_MAX,
          'ov-openreel-agent-divider.aria-valuenow': agentWidth,
          'ov-openreel-agent-divider.tabIndex': 0,
          'ov-openreel-agent-divider.onPointerDown': startAgentResize,
          'ov-openreel-agent-divider.onKeyDown': resizeAgentWithKeyboard,
        }),
      'div.content2': (
        <>
          {/* The plugin runtime is an iframe, so the host cannot receive
              pointer events from the preview. Keep host select/drag surfaces
              over it so selecting and moving a clip node does not depend on
              the embedded editor's activation state or the tiny label. */}
          {canvasNode && !expanded && !selected && (
            <div className="clip-studio-select-overlay" title={t('ui.ClipStudioNode.dragTitle')} aria-hidden="true" />
          )}
          {canvasNode && !expanded && selected && (
            <div className="clip-studio-drag-overlay" title={t('ui.ClipStudioNode.dragTitle')} aria-hidden="true" />
          )}
          {hasAgent && (
            <OpenReelAgentPanel
              nodeId={nodeId}
              width={agentWidth}
              hidden={!agentOpen}
              onActivityChange={setPetPhase}
              onClose={() => sendAgent('close')}
            />
          )}
        </>
      ),
      'section.content2': !background && bridge.exportAnchor && (
        <ClipExportMenu
          anchor={bridge.exportAnchor}
          project={bridge.exportProject}
          onClose={bridge.closeExportMenu}
          onExport={bridge.handleExport}
        />
      ),
      'section.content3':
        !background &&
        bridge.exporting &&
        createPortal(
          layout('VideoEditorWorkspace.clip-export-progress', {
            'span.content0': bridge.status,
            'span.content1': Math.round(bridge.progress * 100),
            'button3.onClick': bridge.cancelExport,
            'button3.content0': t('ui.VideoEditorWorkspace.text.56afa043'),
          }),
          surface,
        ),
      'section.content4':
        !background &&
        (bridge.saveError || bridge.loadError) &&
        createPortal(
          layout('VideoEditorWorkspace.clip-persistence-error', {
            'span2.content0': bridge.loadError || bridge.saveError,
            'button4.disabled': bridge.retrying,
            'button4.onClick': () => void bridge.retryPersistence(),
            'button4.content0': bridge.retrying
              ? t('ui.VideoEditorWorkspace.text.46fbe12e')
              : bridge.loadError
                ? t('ui.VideoEditorWorkspace.text.7784972f')
                : t('ui.VideoEditorWorkspace.text.c47e2636'),
          }),
          surface,
        ),
      'section.content5':
        canvasNode &&
        !expanded &&
        selected &&
        bridge.error &&
        !bridge.saveError &&
        !bridge.loadError &&
        bridge.exportRecoveries.length === 0 &&
        createPortal(
          layout('VideoEditorWorkspace.clip-persistence-error2', {
            'span3.content0': bridge.error,
            'button5.onClick': bridge.dismissError,
            'button5.content0': t('ui.CanvasToolbarCustomizeDialog.arialabel.6c14bd7f'),
          }),
          surface,
        ),
      'section.content6':
        !background &&
        bridge.offlineMedia.length > 0 &&
        (selected || expanded) &&
        createPortal(
          layout('VideoEditorWorkspace.clip-offline-media', {
            'clip-offline-media.content0':
              bridge.relinkError && layout('VideoEditorWorkspace.span4', { 'span4.content0': bridge.relinkError }),
            'clip-offline-media.content1': bridge.offlineMedia.map((item) =>
              layout('VideoEditorWorkspace.div2', {
                'div2.key': item.id,
                'span5.content0': t('ui.VideoEditorWorkspace.text.51a91315'),
                'span5.content1': item.name,
                'span5.content2': item.reason ? `。${item.reason}` : '',
                'button6.disabled': bridge.relinking || bridge.exporting,
                'button6.onClick': () => void bridge.recoverMedia(item.id),
                'button6.content0': bridge.relinking
                  ? t('ui.VideoEditorWorkspace.text.0654d3fc')
                  : t('ui.VideoEditorWorkspace.text.d3009d56'),
              }),
            ),
          }),
          surface,
        ),
      'section.content7':
        !background &&
        bridge.exportRecoveries.length > 0 &&
        createPortal(
          layout('VideoEditorWorkspace.clip-export-recovery', {
            'clip-export-recovery.content0': bridge.exportRecoveries.map((delivery) =>
              layout('VideoEditorWorkspace.div3', {
                'div3.key': delivery.id,
                'span6.content0': delivery.nodeId
                  ? t('ui.VideoEditorWorkspace.text.76ec3c5f')
                  : delivery.materialId
                    ? t('ui.VideoEditorWorkspace.text.470ab65a')
                    : t('ui.VideoEditorWorkspace.text.74548a92'),
                'span6.content2': delivery.name,
                'span6.content4': delivery.error || t('ui.VideoEditorWorkspace.text.06ec76cb'),
                'button7.disabled': bridge.deliveryBusy,
                'button7.onClick': () => void bridge.retryExportDelivery(delivery.id),
                'button7.content0': bridge.deliveryBusy
                  ? t('ui.VideoEditorWorkspace.text.6dcd1118')
                  : t('ui.VideoEditorWorkspace.text.c795d233'),
                'button8.disabled': bridge.deliveryBusy,
                'button8.onClick': () => bridge.endExportRecovery(delivery.id),
                'button8.content0': t('ui.VideoEditorWorkspace.text.10645c03'),
                'small.content0': t('ui.VideoEditorWorkspace.text.ef9d7032'),
                'small.content1': delivery.filePath,
              }),
            ),
          }),
          surface,
        ),
      'section.content8': (
        <AssetPickerDialog
          nodeId={nodeId}
          open={!background && bridge.pickerOpen}
          project={project}
          busy={bridge.mediaBusy}
          onClose={bridge.closeMediaPicker}
          onConfirm={bridge.confirmMediaPicker}
          onLocalUpload={bridge.uploadLocalMedia}
        />
      ),
    }),
    mount,
  );
}
