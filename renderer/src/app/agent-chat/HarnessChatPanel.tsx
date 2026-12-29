import { getLocale, t } from '@/i18n';
import { DIRECTOR_AGENT_ID } from '../../agent/agents/definitions';
import { convertFileSrc } from '@/desktop/core.ts';
import { selectedNodeMedia, mediaSourcePath } from '../../utils/nodeMedia';
import { inferMediaType } from '../../utils/mediaType';
import { openMediaViewer } from '../store/overlayStore';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { subscribeDomain, getDomainRevision } from '../../store/domainReactivity';
import { getAgentProjectIdentity } from '../../services/agentProjectIdentity';
import { openHarnessPanel, setHarnessSessionsArchived } from '../agent-session/harnessIntegration';
import { readHarnessCanvasReference, type ProductBinding } from '../../services/harnessProductTools';
import { store, touchProject } from '../../store/projectStore';
import {
  createHarnessSession,
  deleteHarnessSession,
  harnessSessionOptions,
  harnessSessionScope,
  scopedHarnessSessions,
} from '../../services/harnessSessionStore';
import { focusCanvasNodes } from '../adapters/canvasAdapter';
import { useAppStore } from '../store/appStore';
import { mountHarnessClient } from '../agent-session/harnessClient';
import type { AgentPetState } from '../../services/agentPetArchive';
import { HarnessSessionToolbar } from './HarnessSessionToolbar';

/** Official chat keeps its own React and state engines inside a ShadowRoot. */
export function HarnessChatPanel({
  agentId,
  nodeId,
  onClose,
  onStatusChange,
  onTurnStart,
  onActivityChange,
  hidden,
}: {
  hidden?: boolean;
  onActivityChange?: (phase: AgentPetState) => void;
  onTurnStart?: () => void;
  agentId: ProductBinding['agentId'];
  nodeId?: string;
  onClose?: () => void;
  onStatusChange?: (status: 'loading' | 'ready' | 'error') => void;
}) {
  useSyncExternalStore(subscribeDomain, getDomainRevision, getDomainRevision);
  const identity = getAgentProjectIdentity();
  const surface = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLElement>(null);
  const [selectedId, setSelectedId] = useState('');
  const [retry, setRetry] = useState(0);
  const [frameError, setFrameError] = useState('');
  const turnStartRef = useRef(onTurnStart);
  turnStartRef.current = onTurnStart;
  const scope = harnessSessionScope(agentId);
  const sessions = scopedHarnessSessions(store.project, scope, nodeId);
  const selected =
    sessions.find((item) => item.id === selectedId) ??
    sessions.find((item) => item.id === store.project.activeHarnessSessionId) ??
    sessions[0];
  const [panel, setPanel] = useState<{
    key: string;
    sessionId?: string;
    tools?: string[];
    toolTitles?: Record<string, string>;
    error?: string;
  }>();
  const key = `${identity.fenceKey}:${agentId}:${nodeId ?? ''}:${selected?.id ?? ''}`;
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const update = () => {
      const title = root.querySelector('.harness-session-trigger')?.getBoundingClientRect();
      const actions = root.querySelector('.harness-session-actions')?.getBoundingClientRect();
      const toolbar = root.querySelector('.harness-chat-toolbar')?.getBoundingClientRect();
      if (!title || !actions || !toolbar || !surface.current) return;
      const bounds = root.getBoundingClientRect();
      surface.current.style.setProperty('--shotloom-header-left', `${title.right - bounds.left + 10}px`);
      surface.current.style.setProperty('--shotloom-header-right', `${bounds.right - actions.left + 8}px`);
      surface.current.style.setProperty('--shotloom-header-height', `${toolbar.height}px`);
    };
    const observer = new ResizeObserver(update);
    for (const target of root.querySelectorAll(
      '.harness-chat-toolbar, .harness-session-trigger, .harness-session-actions',
    ))
      observer.observe(target);
    update();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    onStatusChange?.('loading');
    onActivityChange?.('idle');
    setPanel({ key });
    setFrameError('');
    const timeout = window.setTimeout(() => {
      if (active) {
        setFrameError(t('agent.connectionTimeout'));
        onStatusChange?.('error');
      }
    }, 45_000);
    void openHarnessPanel(agentId, nodeId, selected?.id)
      .then((result) => {
        if (active) {
          window.clearTimeout(timeout);
          setPanel({ key, sessionId: result.sessionId, tools: result.tools, toolTitles: result.toolTitles });
        }
      })
      .catch((error) => {
        if (active) {
          window.clearTimeout(timeout);
          setPanel({ key, error: String(error) });
          onStatusChange?.('error');
        }
      });
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [key, agentId, nodeId, selected?.id, retry, onStatusChange, onActivityChange]);
  useEffect(() => {
    if (panel?.key !== key || !panel.sessionId || !surface.current) return;
    let active = true;
    let mounted: { dispose(): void } | undefined;
    const sessionId = panel.sessionId;
    const mentions = new Set<(nodeId: string) => void>();
    const drafts = new Set<(request: { text: string; nodeId?: string }) => void>();
    const mention = (event: Event) => {
      const nodeId = (event as CustomEvent<unknown>).detail;
      if (typeof nodeId === 'string' && store.project.nodes.some((node: { id: string }) => node.id === nodeId))
        for (const listener of mentions) listener(nodeId);
    };
    const draft = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: unknown; nodeId?: unknown }>).detail;
      if (!detail || typeof detail.text !== 'string' || !detail.text) return;
      const nodeId = typeof detail.nodeId === 'string' && detail.nodeId ? detail.nodeId : undefined;
      for (const listener of drafts) listener({ text: detail.text, ...(nodeId ? { nodeId } : {}) });
    };
    if (agentId !== DIRECTOR_AGENT_ID) {
      window.addEventListener('shotloom:mention-node', mention);
      window.addEventListener('shotloom:assistant-draft', draft);
    }
    void mountHarnessClient(surface.current, {
      onTurnStart: () => turnStartRef.current?.(),
      ...(onActivityChange && {
        onActivityChange: (phase: AgentPetState) => {
          if (active) onActivityChange(phase);
        },
      }),
      sessionId,
      agentId,
      locale: getLocale(),
      tools: panel.tools ?? [],
      toolTitles: panel.toolTitles ?? {},
      readReference: (nodeId, withImage) => readHarnessCanvasReference(sessionId, nodeId, withImage),
      preview(nodeId) {
        void readHarnessCanvasReference(sessionId, nodeId)
          .then(() => {
            const node = store.project.nodes.find((item: { id: string; title?: string }) => item.id === nodeId);
            const media = selectedNodeMedia(node, store.project);
            const kind = media && inferMediaType(media);
            const path = mediaSourcePath(media);
            if (media && path && (kind === 'image' || kind === 'video'))
              openMediaViewer({
                src: /^https?:\/\//i.test(path) ? path : convertFileSrc(path),
                kind,
                filePath: path,
                title: String(media.fileName || media.name || node?.title || t('canvas.media')),
              });
          })
          .catch(console.error);
      },
      navigate(kind, ids) {
        if (kind === 'nodes')
          focusCanvasNodes(ids.filter((id) => store.project.nodes.some((node: { id: string }) => node.id === id)));
        if (kind === 'tasks' && ids.some((id) => store.project.tasks?.some((task: { id: string }) => task.id === id)))
          useAppStore.getState().setRoute('tasks');
      },
      status(phase, error) {
        if (active) {
          setFrameError(error ?? '');
          onStatusChange?.(phase);
        }
      },
      subscribeMention(listener) {
        mentions.add(listener);
        return () => {
          mentions.delete(listener);
        };
      },
      subscribeDraft(listener) {
        drafts.add(listener);
        return () => {
          drafts.delete(listener);
        };
      },
    })
      .then((result) => {
        if (active) mounted = result;
        else result.dispose();
      })
      .catch((error) => {
        if (active) {
          setFrameError(String(error));
          onStatusChange?.('error');
        }
      });
    return () => {
      active = false;
      mounted?.dispose();
      window.removeEventListener('shotloom:mention-node', mention);
      window.removeEventListener('shotloom:assistant-draft', draft);
    };
  }, [panel, key, agentId, onStatusChange, onActivityChange]);
  return (
    <section ref={container} className="harness-chat-panel" hidden={hidden}>
      <HarnessSessionToolbar
        single={agentId === DIRECTOR_AGENT_ID}
        sessions={sessions}
        selectedId={selected?.id}
        onSelect={setSelectedId}
        onClose={onClose}
        onDelete={async (id) => {
          const target = sessions.find((session) => session.id === id);
          if (!target) return;
          if (target.harnessSessionId)
            await setHarnessSessionsArchived(identity.projectKey, [target.harnessSessionId], true);
          if (getAgentProjectIdentity().fenceKey !== identity.fenceKey) return;
          deleteHarnessSession(store.project, id);
          const remaining = store.project.harnessSessions?.length
            ? scopedHarnessSessions(store.project, scope, nodeId)
            : [];
          const next =
            remaining.find((session) => session.id === selected?.id) ||
            remaining[0] ||
            createHarnessSession(store.project, harnessSessionOptions(scope, nodeId));
          setSelectedId(next.id!);
          touchProject({ sessionDelay: 0, coalesceSession: false });
        }}
        onCreate={() => {
          const created = createHarnessSession(store.project, harnessSessionOptions(scope, nodeId));
          setSelectedId(created.id!);
          touchProject();
        }}
      />
      <div ref={surface} className="harness-chat-frame" />
      {panel?.key === key && !panel.sessionId && !panel.error && <p role="status">{t('agent.connecting')}</p>}
      {panel?.key === key && panel.error && <p role="alert">{panel.error}</p>}
      {(frameError || (panel?.key === key && panel.error)) && (
        <div className="harness-connection-error" role="alert">
          {frameError && <span>{frameError}</span>}
          <button type="button" className="button ghost" onClick={() => setRetry((value) => value + 1)}>
            {t('agent.retryConnection')}
          </button>
        </div>
      )}
    </section>
  );
}
