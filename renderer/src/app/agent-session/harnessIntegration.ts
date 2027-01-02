import { t, localizeNativeError } from '@/i18n';
import { CANVAS_AGENT_ID, EDITOR_AGENT_ID, DIRECTOR_AGENT_ID } from '../../agent/agents/definitions';
import { invoke as nativeInvoke, type InvokeArgs } from '@/desktop/core.ts';
import { listen } from '@/desktop/event.ts';
import { harnessModelConfig } from '../../services/harnessModelConfig';
import { availableAgentSkills } from '../../agent/tools/catalogTools';
import { desktopApi } from '../../services/desktopApi';
import {
  productToolCatalog,
  bindProductSession,
  registerEditorSessionBinder,
  executeProductRequest,
  type ProductBinding,
} from '../../services/harnessProductTools';
import {
  boundHarnessNodeId,
  canvasHarnessSession,
  editorHarnessSession,
  textHarnessSession,
  directorHarnessSession,
} from '../../services/harnessSessionStore';
import { getAgentProjectIdentity, assertAgentProject } from '../../services/agentProjectIdentity';
import { store, touchProject } from '../../store/projectStore';
import { initializeHarnessClient } from './harnessClient';
export { setHarnessSessionsArchived } from '../../services/harnessArchive';

// This integration owns native Harness calls, which bypass desktopApi's IPC boundary.
async function invoke<T>(command: string, args?: InvokeArgs): Promise<T> {
  try {
    return await nativeInvoke<T>(command, args);
  } catch (error) {
    const message = localizeNativeError(error);
    if (message === undefined) throw error;
    throw new Error(message);
  }
}

let startup: Promise<void> | undefined;
let bridgeListening = false;
export function startHarnessIntegration(): Promise<void> {
  if (startup) return startup;
  registerEditorSessionBinder(async (nodeId) => {
    const result = await openHarnessPanel(EDITOR_AGENT_ID, nodeId, undefined, true);
    const conversation = editorHarnessSession(store.project, nodeId);
    return {
      sessionId: result.sessionId,
      projectKey: getAgentProjectIdentity().projectKey,
      conversationId: conversation.id!,
      agentId: EDITOR_AGENT_ID,
      nodeId,
    };
  });
  startup = (async () => {
    if (desktopApi.platform === 'browser') throw new Error(t('agent.desktopRequired'));
    if (!bridgeListening)
      await listen<Parameters<typeof executeProductRequest>[0]>('harness://tool-request', async (event) => {
        try {
          const result = await executeProductRequest(event.payload);
          // 工具目录在绑定会话时一次性下发，所以两类工具必须在返回结果前重新下发，
          // 否则模型按回执去调用时会发现工具不在本轮请求里：
          // - save_skill 保存的新 Skill 要立刻可见；
          // - editor_find_tools 解锁的原生工具要立刻可调用。
          const refreshesCatalog =
            event.payload.toolName === 'save_skill' || event.payload.toolName === 'editor_find_tools';
          if (refreshesCatalog && event.payload.phase !== 'authorize') {
            const receipt = result as { result?: { success?: boolean; activation?: string; warning?: string } };
            if (receipt.result?.success) {
              try {
                const { sessionId, ...binding } = event.payload.binding;
                await invoke('harness_bind_session', {
                  config: {
                    binding,
                    sessionId,
                    tools: productToolCatalog(binding),
                    skills: availableAgentSkills(binding.agentId).map((skill) => ({
                      id: skill.id,
                      description: skill.description,
                      instructions: skill.instructions || '',
                      metadata: skill.metadata,
                      builtIn: skill.builtIn === true,
                    })),
                  },
                });
                // Skill 保存路径对外暴露可观察的激活状态；工具解锁只用同一份刷新，不新增文案。
                if (event.payload.toolName === 'save_skill') receipt.result.activation = 'current-session-refreshed';
              } catch (error) {
                if (event.payload.toolName === 'save_skill') {
                  receipt.result.activation = 'refresh-failed';
                  receipt.result.warning = t('agent.skillRefreshFailed', { error: String(error) });
                } else {
                  // 解锁已写入会话状态，下一轮重新打开面板即生效；这里如实降级，不谎称当轮可用。
                  receipt.result.warning = t('tool.feedback.editor.toolRefreshFailed', { error: String(error) });
                }
              }
            }
          }
          await invoke('harness_tool_respond', { response: { requestId: event.payload.requestId, result } });
        } catch (error) {
          await invoke('harness_tool_respond', {
            response: { requestId: event.payload.requestId, error: String(error) },
          }).catch(() => {});
        }
      });
    bridgeListening = true;
    let status = await invoke<{ running: boolean; ready: boolean; error?: string }>('start_harness_runtime', {
      options: {},
    });
    const deadline = Date.now() + 30_000;
    while (!status.ready) {
      if (!status.running || Date.now() >= deadline)
        throw new Error(localizeNativeError(status.error) ?? status.error ?? t('agent.hostNotReady'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      status = await invoke('harness_runtime_status');
    }
    await initializeHarnessClient();
  })().catch((error) => {
    startup = undefined;
    throw error;
  });
  return startup;
}

export async function openHarnessPanel(
  role: ProductBinding['agentId'],
  nodeId?: string,
  conversationId?: string,
  background = false,
) {
  const identity = getAgentProjectIdentity();
  await startHarnessIntegration();
  assertAgentProject(identity.projectKey, identity.instanceId, identity.generation);
  if (
    role === DIRECTOR_AGENT_ID &&
    !store.project.nodes.some(
      (node: { id: string; type: string; archived?: boolean }) =>
        node.id === nodeId && node.type === 'threeDDirector' && !node.archived,
    )
  )
    throw new Error(t('agent.bindingNodeMissing'));
  const previousActive = store.project.activeHarnessSessionId;
  const selected = store.project.harnessSessions?.find(
    (item: Parameters<typeof boundHarnessNodeId>[0]) =>
      item.id === conversationId && item.agentId === role && boundHarnessNodeId(item) === (nodeId || ''),
  );
  const conversation =
    role === DIRECTOR_AGENT_ID
      ? directorHarnessSession(store.project, nodeId!)
      : (selected ??
        (role === CANVAS_AGENT_ID
          ? canvasHarnessSession(store.project)
          : role === EDITOR_AGENT_ID
            ? editorHarnessSession(store.project, nodeId!)
            : textHarnessSession(store.project, nodeId!)));
  if (background) store.project.activeHarnessSessionId = previousActive;
  if (role === DIRECTOR_AGENT_ID && !conversation.harnessSessionId)
    touchProject({ sessionDelay: 0, coalesceSession: false });
  const binding = {
    projectKey: identity.projectKey,
    conversationId: conversation.id!,
    agentId: role,
    ...(nodeId ? { nodeId } : {}),
  };
  const tools = productToolCatalog(binding);
  if (role === EDITOR_AGENT_ID && background) {
    const required = [
      'video_project_get',
      'video_project_import_media',
      'video_project_actions',
      'video_project_export',
    ];
    const missing = required.filter((name) => !tools.some((tool) => tool.name === name));
    if (missing.length) throw new Error(t('agent.editorToolsUnavailable', { tools: missing.join(', ') }));
  }
  const result = await invoke<{ sessionId: string; tools: string[]; toolTitles: Record<string, string> }>(
    'harness_bind_session',
    {
      config: {
        binding,
        tools,
        skills: availableAgentSkills(role).map((skill) => ({
          id: skill.id,
          description: skill.description,
          instructions: skill.instructions || '',
          metadata: skill.metadata,
          builtIn: skill.builtIn === true,
        })),
        ...harnessModelConfig(),
        ...(conversation.harnessSessionId ? { sessionId: conversation.harnessSessionId } : {}),
        recoverStaleSession: true,
      },
    },
  );
  assertAgentProject(identity.projectKey, identity.instanceId, identity.generation);
  if (!store.project.harnessSessions?.some((item: { id?: string }) => item.id === conversation.id))
    throw new Error(t('agent.bindingChanged'));
  bindProductSession({ ...binding, sessionId: result.sessionId });
  conversation.harnessSessionId = result.sessionId;
  touchProject({ sessionDelay: 0, coalesceSession: false });
  return result;
}
