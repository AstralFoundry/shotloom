import { getResolvedAppTheme, subscribeAppTheme } from '../../../services/appTheme';
import { getLocale, t } from '@/i18n';
import { useEffect, useRef } from 'react';
import { showToast } from '../../../store/notificationStore';
import { getAgentProjectKey } from '../../../services/agentProjectIdentity';
import { getAgentProjectIdentity, assertAgentProject } from '../../../services/agentProjectIdentity';
import { store } from '../../../store/projectStore';
import { desktopApi } from '../../../services/desktopApi';
import { creativeBindingEntry, creativeBindingPlugin } from '../../../store/creativePluginStore';
import { createCreativeHostSession } from '../../../services/creativePluginHost';
import { registerCreativeSessionFrame } from '../../../services/creativeInvocation';
import { reportVideoEditorStartupFailure, WORKSPACE_VIDEO_EDITOR_ID } from '../../../services/videoEditorSession';
import { isolatedEditor } from './isolatedEditor';
import type {
  ClipStudioHost,
  ClipStudioLayout,
  ClipStudioRuntimeController,
  ClipStudioRuntimeEvents,
} from './runtimeTypes';

type RuntimeUI = Omit<ClipStudioHost['ui'], 'notify' | 'saveAgentFile'>;
type Props = {
  nodeId: string;
  presentation: 'canvas' | 'editor';
  active: boolean;
  layout?: ClipStudioLayout | undefined;
  callbacks: ClipStudioRuntimeEvents & RuntimeUI;
  bindRuntime: (runtime: ClipStudioRuntimeController | null) => void;
  flushSnapshot: () => Promise<void>;
};

/** The local factory owns one module graph, DOM scope and React root per session. */
export function ClipStudioRuntimeHost(props: Props) {
  const elementRef = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    const shadowRoot = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const root = document.createElement('div');
    root.className = 'clip-studio-root';
    shadowRoot.append(root);
    const persistenceKey = `${getAgentProjectKey()}:${props.nodeId}`;
    const owner = getAgentProjectIdentity();
    const projectDirectory = store.projectDir;
    const plugin = creativeBindingPlugin('clipStudio');
    const flushers = new Set<() => Promise<void>>();
    let runtime: ClipStudioRuntimeController | undefined;
    let cancelled = false;
    const session = createCreativeHostSession({
      nodeId: props.nodeId,
      permissions: plugin?.manifest.permissions ?? [],
      nativeExport: desktopApi.platform !== 'browser' && Boolean(projectDirectory),
      projectDirectory: () => projectDirectory ?? '',
      assertActive: () => {
        assertAgentProject(owner.projectKey, owner.instanceId, owner.generation);
        const exists =
          props.nodeId === WORKSPACE_VIDEO_EDITOR_ID
            ? Boolean(store.project.videoEditorSession)
            : store.project.nodes.some(
                (node) => node.id === props.nodeId && node.type === 'clipStudio' && !node.archived,
              );
        if (cancelled || !exists) throw new Error(t('ui.ClipStudioRuntimeHost.text.7554a1c0'));
      },
    });
    const host: ClipStudioHost = {
      ...(session.nativeExport ? { nativeExport: session.nativeExport } : {}),
      ready: Promise.resolve(),
      persistenceKey,
      app: {
        locale: getLocale(),
        theme: getResolvedAppTheme(),
        onChange: (listener) => subscribeAppTheme(() => listener({ theme: getResolvedAppTheme() })),
      },
      project: {
        changed: () => {
          void runtime?.getState().catch(props.callbacks.onError);
        },
        bindFlush: (flush) => {
          flushers.add(flush);
          return () => {
            flushers.delete(flush);
          };
        },
      },
      storage: session.storage,
      media: {
        fetchAgentMedia: session.media.fetch,
        listIncoming: session.media.listIncoming,
        read: session.media.read,
        removeOwned: session.media.removeOwned,
      },
      ui: {
        ...props.callbacks,
        notify: (message) => {
          showToast(message);
        },
        saveAgentFile: session.media.saveFile,
      },
    };
    void (async () => {
      const entry = creativeBindingEntry('clipStudio', 'node');
      if (!entry || !plugin) throw new Error(t('plugins.creativeRequired'));
      if (cancelled) return;
      runtime = isolatedEditor(
        entry,
        {
          host,
          root,
          shadowRoot,
          presentation: latest.current.presentation,
          active: latest.current.active,
          ...(latest.current.layout ? { layout: latest.current.layout } : {}),
          events: props.callbacks,
        },
        session.invoke,
        (frame) => registerCreativeSessionFrame(plugin.manifest.id, props.nodeId, frame),
      );
      await runtime.ready;
      if (cancelled) return;
      props.bindRuntime(runtime);
    })().catch((error: unknown) => {
      if (cancelled) return;
      const cause = error instanceof Error ? error : new Error(String(error));
      props.callbacks.onError(cause);
      reportVideoEditorStartupFailure(props.nodeId, owner.fenceKey, cause);
    });
    return () => {
      cancelled = true;
      // Capture before detach, then release the engine even when persistence fails.
      const release = async () => {
        try {
          if (runtime) {
            await runtime.ready.catch(() => {});
            await latest.current.flushSnapshot();
          }
          if (!root.isConnected && desktopApi.creativePlugins.supported) return;
          for (const flush of flushers) await flush();
        } catch (error) {
          props.callbacks.onError(error instanceof Error ? error : new Error(String(error)));
        } finally {
          props.bindRuntime(null);
          await runtime?.dispose();
          void session.dispose();
          root.remove();
        }
      };
      void release();
    };
  }, [props.nodeId, props.bindRuntime, props.callbacks]);
  return (
    <div
      className="clip-studio-runtime-host"
      ref={elementRef}
      aria-label={t('ui.ClipStudioRuntimeHost.arialabel.d65719d8')}
    />
  );
}
