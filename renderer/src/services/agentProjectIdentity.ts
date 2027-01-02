import { t } from '../i18n/index.ts';
import { store } from '@/store/projectStore';

export interface AgentProjectIdentity {
  projectKey: string;
  instanceId: string;
  generation: number;
  fenceKey: string;
}

const ephemeralProjectIdentities = new WeakMap<object, { identity: AgentProjectIdentity; persisted: boolean }>();
let ephemeralProjectSequence = 0;
let projectGeneration = 0;

function newInstanceId() {
  return (
    globalThis.crypto?.randomUUID?.() || `instance-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

export function getAgentProjectIdentity(): AgentProjectIdentity {
  if (!store.project || typeof store.project !== 'object') {
    return { projectKey: 'no-project', instanceId: 'none', generation: 0, fenceKey: 'no-project:none:0' };
  }
  const project = store.project;
  // 新工程落盘前只有 projectDir/project.id；身份缓存不能在此时固化，
  // 否则 filePath 写入后会话可能绑到临时键，重启后按 filePath 重算即与绑定不符。
  const persistedPath = store.filePath;
  const cached = ephemeralProjectIdentities.get(project);
  if (cached && (cached.persisted || !persistedPath)) return cached.identity;
  const persisted = persistedPath || store.projectDir || project?.id;
  const projectKey = persisted ? String(persisted) : `untitled:${++ephemeralProjectSequence}`;
  const identity = {
    projectKey,
    instanceId: newInstanceId(),
    generation: ++projectGeneration,
    fenceKey: '',
  };
  identity.fenceKey = `${identity.projectKey}:${identity.instanceId}:${identity.generation}`;
  ephemeralProjectIdentities.set(project, { identity, persisted: Boolean(persistedPath) });
  return identity;
}

/** Return the stable identity of the project currently mounted in the renderer. */
export function getAgentProjectKey(): string {
  return getAgentProjectIdentity().projectKey;
}

export function getAgentProjectFenceKey(): string {
  return getAgentProjectIdentity().fenceKey;
}

export function assertAgentProject(
  expectedProjectKey?: string,
  expectedInstanceId?: string,
  expectedGeneration?: number,
): string {
  const current = getAgentProjectIdentity();
  if (
    (expectedProjectKey && expectedProjectKey !== current.projectKey) ||
    (expectedInstanceId && expectedInstanceId !== current.instanceId) ||
    (expectedGeneration != null && expectedGeneration !== current.generation)
  ) {
    const error = new Error(t('errors.f4bbd06a54'));
    error.name = 'AgentProjectChangedError';
    throw error;
  }
  return current.projectKey;
}
