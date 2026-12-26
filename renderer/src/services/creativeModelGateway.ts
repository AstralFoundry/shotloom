import {
  getModelIdsByType,
  getModelInfo,
  resolveModelRuntimeContract,
  type ModelRuntimeContract,
} from '@/domain/catalog/ModelCatalog';
import {
  capabilityConnections,
  preparePluginAction,
  registeredCapabilities,
} from '@/domain/provider/plugins/PluginCapabilities';
import type { ProviderTask } from '@/domain/provider/ProviderAdapter';
import type { ResourceRef } from '@/domain/provider/ProviderAdapter';
import { getModelCredentialStatus, settingsStore } from '@/store/settingsStore';
import { store } from '@/store/projectStore';
import { mediaSourcePath, selectedNodeMedia } from '@/utils/nodeMedia';
import { extractGeneratedFiles, extractGeneratedText } from '@/utils/generatedOutputParsing';
import { t } from '../i18n/index.ts';
import { desktopApi } from './desktopApi';
import { callPluginAction } from './pluginActionService';
import { pollRemoteGenerationTask, submitRemoteGenerationTask } from './modelTaskService';

type AnyRecord = Record<string, any>;

export type CreativeModelFile = {
  dataUrl: string;
  mime: string;
  name: string;
  metadata?: Record<string, unknown>;
};

export type CreativeLayerCapability = {
  key: string;
  connectionId: string;
  title: string;
  modelId: string;
  modelName: string;
  pluginName: string;
};

export type CreativeModelList = {
  planners: Array<{ id: string; name: string }>;
  images: Array<{ id: string; name: string }>;
  layers: CreativeLayerCapability[];
};

export type CreativeModelGateway = {
  list(): Promise<CreativeModelList>;
  text(input: {
    model: string;
    prompt: string;
    parameters?: Record<string, unknown>;
    requestId?: string;
  }): Promise<{ text: string }>;
  image(input: {
    model: string;
    prompt: string;
    parameters?: Record<string, unknown>;
    requestId?: string;
  }): Promise<{ files: CreativeModelFile[] }>;
  layerDecompose(input: {
    key: string;
    connectionId: string;
    prompt?: string;
    parameters?: Record<string, unknown>;
    requestId?: string;
  }): Promise<{ files: CreativeModelFile[] }>;
  cancel(requestId: string): Promise<{ cancelled: boolean }>;
  dispose(): void;
};

const MAX_WAIT_MS = 30 * 60_000;
const DEFAULT_TIMEOUT_MS = 900_000;

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const cancel = () => {
      cleanup();
      reject(abortError());
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    };
    signal.addEventListener('abort', cancel, { once: true });
  });
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

function bytesToDataUrl(bytes: ArrayBuffer, mime: string) {
  return `data:${mime || 'image/png'};base64,${bytesToBase64(new Uint8Array(bytes))}`;
}

function imageSource(nodeId: string) {
  const project = store.project;
  const node = project.nodes.find((item: AnyRecord) => item.id === nodeId && !item.archived);
  if (!node) throw new Error('Source node unavailable');
  const media = selectedNodeMedia(node, project);
  if (!media) throw new Error('Selected node has no image source');
  const type =
    ({ imageGeneration: 'image', videoGeneration: 'video', audioGeneration: 'audio' } as Record<string, string>)[
      node.type
    ] || String(media.resourceType || media.type || '');
  if (type !== 'image') throw new Error('层拆分需要一个图片节点');
  const filePath = mediaSourcePath(media);
  const url = String(media.url || media.remoteUrl || media.previewUrl || '');
  if (!filePath && !url) throw new Error('Selected node has no image source');
  const reference: ResourceRef = {
    nodeId: node.id,
    title: String(node.title || media.name || media.fileName || 'source'),
    resourceType: 'image',
    fileName: String(media.name || media.fileName || node.title || 'source.png'),
    ...(filePath ? { filePath } : {}),
    ...(url ? { url } : {}),
    mimeType: String(media.mimeType || media.type || 'image/png'),
    inputRole: 'referenceImage',
    inputSlot: 'reference',
    required: true,
  };
  return { project, node, media, reference };
}

function modelName(modelId: string) {
  return getModelInfo(modelId)?.name || modelId;
}

function configuredModels(type: 'textGeneration' | 'imageGeneration') {
  return getModelIdsByType(type)
    .filter((modelId) => getModelCredentialStatus(modelId).available)
    .filter((modelId) => Boolean(resolveModelRuntimeContract(type, modelId, ['referenceImage'])))
    .map((modelId) => ({ id: modelId, name: modelName(modelId) }));
}

async function outputFile(file: AnyRecord, index: number): Promise<CreativeModelFile> {
  const mime = String(file.mimeType || file.type || 'image/png');
  const name = String(file.name || `layer-${index + 1}.png`);
  const directData = file.dataUrl || (typeof file.url === 'string' && file.url.startsWith('data:') ? file.url : '');
  if (directData) {
    return {
      dataUrl: directData,
      mime,
      name,
      ...(file.metadata?.layer ? { metadata: { layer: file.metadata.layer } } : {}),
    };
  }
  if (file.b64Json && typeof file.b64Json === 'string') {
    return {
      dataUrl: `data:${mime};base64,${file.b64Json}`,
      mime,
      name,
      ...(file.metadata?.layer ? { metadata: { layer: file.metadata.layer } } : {}),
    };
  }
  const url = String(file.url || file.previewUrl || file.remoteUrl || '');
  if (!url) throw new Error('Model returned no usable image');
  if (/^https?:/i.test(url)) {
    const downloaded = await desktopApi.file.downloadUrlToProject(url, name, file.metadata?.downloadAuth || null);
    const path = downloaded?.filePath || downloaded?.path;
    if (!path) throw new Error('Generated image could not be downloaded');
    const bytes = await desktopApi.file.readArrayBuffer(path);
    return {
      dataUrl: bytesToDataUrl(bytes, mime),
      mime,
      name,
      ...(file.metadata?.layer ? { metadata: { layer: file.metadata.layer } } : {}),
    };
  }
  throw new Error('Model returned no usable image');
}

async function filesFromResult(result: unknown): Promise<CreativeModelFile[]> {
  const files = extractGeneratedFiles(result);
  if (!files.length) {
    const raw = (result as AnyRecord)?.raw;
    if (raw) files.push(...extractGeneratedFiles(raw));
  }
  if (!files.length) throw new Error('Model completed without an image');
  return Promise.all(files.map((file, index) => outputFile(file, index)));
}

function taskError(task: ProviderTask) {
  return new Error(String(task.error || `Model task ${task.status}`));
}

async function waitForTask(
  initial: ProviderTask,
  contract: ModelRuntimeContract | undefined,
  processingContract: ReturnType<typeof preparePluginAction>['contract'],
  signal: AbortSignal,
): Promise<ProviderTask> {
  let current = initial;
  const deadline = Date.now() + MAX_WAIT_MS;
  while (current.status === 'queued' || current.status === 'running') {
    if (Date.now() > deadline) throw new Error('Model task timed out');
    if (!current.remoteTaskId) throw new Error('Model task has no remote id');
    await wait(Math.max(250, Number(settingsStore.modelPollIntervalMs) || 1500), signal);
    const poll: Parameters<typeof pollRemoteGenerationTask>[0] = { remoteTaskId: current.remoteTaskId, signal };
    if (contract) poll.modelContract = contract;
    if (processingContract) poll.processingContract = processingContract;
    const state = await pollRemoteGenerationTask(poll);
    current = {
      ...current,
      remoteTaskId: state.remoteTaskId || current.remoteTaskId,
      status: state.status as ProviderTask['status'],
      progress: state.progress,
      result: state.result,
      ...(state.error ? { error: String(state.error) } : {}),
    };
    if (
      current.status === 'failed' ||
      current.status === 'cancelled' ||
      current.status === 'timeout' ||
      current.status === 'error'
    )
      throw taskError(current);
  }
  if (current.status !== 'completed') throw taskError(current);
  return current;
}

async function runTextImageTask(options: {
  type: 'textGeneration' | 'imageGeneration';
  model: string;
  prompt: string;
  parameters?: Record<string, unknown>;
  nodeId: string;
  signal: AbortSignal;
}): Promise<ProviderTask> {
  const source = imageSource(options.nodeId);
  const contract = resolveModelRuntimeContract(options.type, options.model, ['referenceImage']);
  if (!contract) throw new Error(`Model does not accept a reference image: ${options.model}`);
  const credential = getModelCredentialStatus(options.model);
  if (!credential.available) throw new Error(t('errors.1c827b494a', { value0: credential.message }));
  const task = {
    id: crypto.randomUUID(),
    type: options.type,
    submissionId: crypto.randomUUID(),
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };
  const payload = {
    ...(options.parameters || {}),
    model: options.model,
    prompt: options.prompt,
    modelContract: contract,
    modelInputs: { images: [source.reference] },
  };
  const submitted = await submitRemoteGenerationTask({ task, payload, signal: options.signal });
  if (submitted.status === 'failed') throw taskError(submitted);
  return waitForTask(submitted, contract, undefined, options.signal);
}

export function createCreativeModelGateway(nodeId: string, assertActive: () => void): CreativeModelGateway {
  const controllers = new Map<string, AbortController>();
  let disposed = false;

  const request = async <T>(requestId: string | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    if (disposed) throw new Error('Plugin session unavailable');
    const id = requestId || crypto.randomUUID();
    controllers.get(id)?.abort();
    const controller = new AbortController();
    controllers.set(id, controller);
    try {
      assertActive();
      return await run(controller.signal);
    } finally {
      if (controllers.get(id) === controller) controllers.delete(id);
    }
  };

  return {
    async list() {
      assertActive();
      const layers: CreativeLayerCapability[] = [];
      for (const entry of registeredCapabilities()) {
        if (entry.capability.capability !== 'image.layerDecomposition') continue;
        for (const connection of capabilityConnections(entry.reference.id, entry.modelId)) {
          layers.push({
            key: entry.key,
            connectionId: connection.id,
            title: entry.capability.view?.title || 'AI 拆图层',
            modelId: entry.modelId || '',
            modelName: entry.capability.name,
            pluginName: entry.pluginName,
          });
        }
      }
      return { planners: configuredModels('textGeneration'), images: configuredModels('imageGeneration'), layers };
    },
    async text(input) {
      const prompt = String(input?.prompt || '').trim();
      if (!prompt) throw new Error('Prompt is required');
      if (!input?.model) throw new Error('Planner model is required');
      return request(input.requestId, async (signal) => {
        assertActive();
        console.info('[creative-gateway] text submit', input.model, input.requestId || '');
        const result = await runTextImageTask({
          type: 'textGeneration',
          model: input.model,
          prompt,
          ...(input.parameters ? { parameters: input.parameters } : {}),
          nodeId,
          signal,
        });
        const text =
          extractGeneratedText(result.result) ||
          extractGeneratedText((result.result as AnyRecord)?.raw) ||
          extractGeneratedText(result.raw);
        if (!text) throw new Error('Planner returned no text');
        return { text };
      });
    },
    async image(input) {
      const prompt = String(input?.prompt || '').trim();
      if (!prompt) throw new Error('Prompt is required');
      if (!input?.model) throw new Error('Image model is required');
      return request(input.requestId, async (signal) => {
        assertActive();
        const result = await runTextImageTask({
          type: 'imageGeneration',
          model: input.model,
          prompt,
          ...(input.parameters ? { parameters: input.parameters } : {}),
          nodeId,
          signal,
        });
        return { files: await filesFromResult(result.result) };
      });
    },
    async layerDecompose(input) {
      if (!input?.key || !input?.connectionId) throw new Error('Layer capability and connection are required');
      return request(input.requestId, async (signal) => {
        assertActive();
        console.info('[creative-gateway] layer submit', input.key, input.requestId || '');
        const registered = registeredCapabilities().find((entry) => entry.key === input.key);
        if (!registered || registered.capability.capability !== 'image.layerDecomposition')
          throw new Error('Layer capability is unavailable');
        const source = imageSource(nodeId);
        const imageSlots = registered.capability.inputs.filter((slot) => slot.type === 'image');
        const inputs = Object.fromEntries(imageSlots.map((slot) => [slot.id, [nodeId]]));
        if (!imageSlots.length) throw new Error('Layer capability has no image input');
        const parameters = { ...(input.parameters || {}) };
        if (
          input.prompt !== undefined &&
          registered.capability.parameters.some((parameter) => parameter.id === 'prompt')
        ) {
          parameters.prompt = String(input.prompt);
        }
        const prepared = preparePluginAction(
          { key: input.key, connectionId: input.connectionId, inputs, parameters },
          source.project,
        );
        if (!prepared.ready || !prepared.contract)
          throw new Error(prepared.errors.join('; ') || 'Layer capability is not ready');
        const submissionId = input.requestId || crypto.randomUUID();
        const submitted = await callPluginAction('submit', prepared.contract, { submissionId }, signal);
        const finished = await waitForTask(submitted, undefined, prepared.contract, signal);
        return { files: await filesFromResult(finished.result) };
      });
    },
    async cancel(requestId) {
      const controller = controllers.get(requestId);
      if (!controller) return { cancelled: false };
      controller.abort();
      return { cancelled: true };
    },
    dispose() {
      disposed = true;
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    },
  };
}
