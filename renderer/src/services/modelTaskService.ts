import { callPluginAction } from './pluginActionService';
import type { ProcessingContract } from '../domain/provider/plugins/PluginCapabilities';
import { resolvePluginProvider } from '../domain/provider/plugins/ProviderPlugins';
import { t } from '../i18n/index.ts';
/**
 * modelTaskService — 生成任务的薄入口。
 *
 * 请求编译、提交、轮询全部委托给 domain/provider/adapters 下的厂商适配器。
 * 本文件只负责：校验设置 → 解析模型契约 → 取适配器 → 调用管道。
 */

import { getModelCredentialStatus } from '@/store/settingsStore';
import { settingsStore } from '@/store/settingsStore';
import { getProviderAdapter } from '@/domain/provider/adapters';
import { desktopApi } from './desktopApi';
import { objectStorageConfigured, objectStorageKeyPrefix } from '../../../shared/objectStorage.ts';
import type { ModelRuntimeContract } from '@/domain/catalog/ModelCatalog';
import type {
  CompileContext,
  ModelInputs,
  ProviderTask,
  ProviderTaskState,
  ResourceRef,
} from '@/domain/provider/ProviderAdapter';

// 请求载荷是画布与任务记录里持久化的松散 JSON：字段是否出现取决于节点类型与厂商。
type AnyRecord = Record<string, any>;

function requireModelContract(payload: AnyRecord = {}): ModelRuntimeContract {
  const contract = payload.modelContract;
  if (!contract || contract.catalogVersion !== 2 || contract.modelId !== payload.model) {
    throw new Error(t('errors.980e7976d6', { value0: payload.model || t('errors.8b2303608f') }));
  }
  return contract as ModelRuntimeContract;
}

/**
 * 启用对象存储时，先把本地参考素材上传到用户配置的 S3 桶并改用公网地址；
 * 要求内嵌 data URL 的模型（google-inline / inline-data）、已有公网地址的引用与
 * 模块插件（自行上传）保持原样。上传失败直接抛错，不退回体积巨大的内嵌数据。
 */
async function withObjectStorageInputs(
  contract: ModelRuntimeContract,
  modelInputs: ModelInputs | undefined,
): Promise<ModelInputs | undefined> {
  if (!modelInputs || !objectStorageConfigured(settingsStore.objectStorage)) return modelInputs;
  if (contract.pluginRef && resolvePluginProvider(contract.pluginRef)?.engine === 'module') return modelInputs;
  const upload = async (ref: ResourceRef, inline: boolean): Promise<ResourceRef> => {
    if (inline || !ref?.filePath) return ref;
    // 已迁移到公网地址（本地路径已被替换）或已上传过的对象直接复用。
    if (/^https?:\/\//i.test(ref.filePath)) return ref;
    const existing = String(ref.remoteUrl || ref.url || '');
    if (existing.includes(`/${objectStorageKeyPrefix()}/`)) return ref;
    const result = await desktopApi.objectStorage.upload({
      filePath: ref.filePath,
      ...(ref.fileName ? { fileName: ref.fileName } : {}),
      ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
    });
    if (!result?.url) throw new Error(t('errors.objectStorageUploadMissing'));
    return { ...ref, remoteUrl: result.url, url: result.url };
  };
  const imageInline = contract.requestFields?.imageContentFormat === 'google-inline';
  const audioInline = contract.requestFields?.audioContentFormat === 'inline-data';
  const [images, videos, audios] = await Promise.all([
    Promise.all((modelInputs.images || []).map((ref: ResourceRef) => upload(ref, imageInline))),
    Promise.all((modelInputs.videos || []).map((ref: ResourceRef) => upload(ref, false))),
    Promise.all((modelInputs.audios || []).map((ref: ResourceRef) => upload(ref, audioInline))),
  ]);
  return { ...modelInputs, images, videos, audios };
}

/**
 * 提交远程生成任务。编译 → 提交 → 归一化 管道。
 */
export async function submitRemoteGenerationTask({
  task,
  payload,
  signal,
}: {
  task: AnyRecord;
  payload: AnyRecord;
  signal: AbortSignal;
}): Promise<ProviderTask> {
  if (payload.processingContract) {
    task.submissionUncertain = true;
    const result = await callPluginAction(
      'submit',
      payload.processingContract,
      { submissionId: task.submissionId },
      signal,
    );
    task.submissionUncertain = false;
    return result;
  }
  const contract = requireModelContract(payload);
  const credentialStatus = getModelCredentialStatus(contract.modelId);
  if (!credentialStatus.available) {
    throw new Error(t('errors.1c827b494a', { value0: credentialStatus.message }));
  }
  const adapter = getProviderAdapter(contract.provider, contract.pluginRef);
  const modelInputs = await withObjectStorageInputs(contract, payload.modelInputs);

  const context = {
    submissionId: String(task.id || crypto.randomUUID()),
    taskType: task.type,
    model: payload.model,
    prompt: payload.prompt || payload.content || '',
    modelContract: contract,
    ...(modelInputs ? { modelInputs } : {}),
    params: payload,
    signal,
    timeoutMs: task.timeoutMs,
    upstreamContext: payload.upstreamContext,
    imageEdit: payload.imageEdit || null,
    resolution: payload.resolution,
    duration: payload.duration,
    aspectRatio: payload.aspectRatio,
    ratio: payload.ratio,
    inputStrategy: payload.inputStrategy,
    style: payload.style,
    instrumental: payload.instrumental,
    multipart: contract.inputFormat === 'multipart',
  } satisfies CompileContext;

  const compiled = adapter.compileRequest(context);
  const codePlugin = contract.pluginRef && resolvePluginProvider(contract.pluginRef)?.engine === 'module';
  // Mark uncertainty before dispatch; a thrown call cannot prove the provider did not accept it.
  if (codePlugin) task.submissionUncertain = true;
  const result = await adapter.submit(compiled);
  if (codePlugin) task.submissionUncertain = false;

  // Async task validation
  if (result.remoteTaskId) {
    if (!contract.isAsync || !contract.taskEndpoint?.path) {
      throw new Error(t('errors.6762a72817', { value0: contract.modelId, value1: contract.modeId }));
    }
  }

  return result;
}

/**
 * 轮询远程异步任务状态。
 */
export async function pollRemoteGenerationTask({
  remoteTaskId,
  modelContract,
  processingContract,
  signal,
}: {
  remoteTaskId?: string;
  modelContract?: ModelRuntimeContract;
  processingContract?: ProcessingContract;
  signal?: AbortSignal;
}): Promise<ProviderTaskState> {
  if (!remoteTaskId) throw new Error(t('errors.53dbed9ae9'));
  if (signal?.aborted) throw new DOMException(t('errors.b94b06f3ae'), 'AbortError');
  if (processingContract) return callPluginAction('poll', processingContract, { remoteTaskId }, signal);
  if (!modelContract?.isAsync || !modelContract.taskEndpoint?.path) {
    throw new Error(t('errors.6a97d63d1f'));
  }
  return getProviderAdapter(modelContract.provider, modelContract.pluginRef).poll(
    { remoteTaskId, status: 'running', progress: 0 },
    modelContract,
    signal,
  );
}

/**
 * 取消远程生成任务。
 *
 * 同步（非 async）模型请求由调用方通过 AbortSignal 中止，AbortSignal 会一路传到
 * 桌面网关，由主进程的 generation_cancel 终止上游 HTTP 请求。
 *
 * 异步任务（remoteTaskId 非空）只能在目录声明了 cancel 端点时才能通知上游；
 * 协议未声明 cancelEndpoint 时返回 false，让调用方如实
 * 提示用户“仅取消本地等待，上游任务仍在运行”，而不是假装成功。
 */
export async function cancelRemoteGenerationTask({
  remoteTaskId,
  modelContract,
  processingContract,
}: {
  remoteTaskId?: string;
  modelContract?: AnyRecord;
  processingContract?: ProcessingContract;
} = {}): Promise<boolean> {
  if (!remoteTaskId) return true;
  if (processingContract) {
    if (!processingContract.capability.supportsCancel) return false;
    const result = await callPluginAction('cancel', processingContract, { remoteTaskId });
    return result.status === 'cancelled';
  }
  const cancelEndpoint = modelContract?.cancelEndpoint;
  const moduleProvider = modelContract?.pluginRef ? resolvePluginProvider(modelContract.pluginRef) : undefined;
  if (!cancelEndpoint?.path && !(moduleProvider?.engine === 'module' && moduleProvider.supportsCancel)) return false;
  const adapter = getProviderAdapter(modelContract?.provider, modelContract?.pluginRef);
  if (!adapter.cancel) return false;
  await adapter.cancel({ remoteTaskId, modelContract } as Parameters<NonNullable<typeof adapter.cancel>>[0]);
  return true;
}
