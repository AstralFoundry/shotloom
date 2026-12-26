import { t } from '../i18n/index.ts';
import type { ClipStudioNativeExport } from '@/domain/editor/RuntimeContract';
import { desktopApi } from './desktopApi';
import { listEditorMediaCandidates, resolveEditorMediaAsset, type EditorMediaCandidate } from './editorMediaCatalog';
import { buildAssetPayload } from './editorMediaPayload';
import { createNativeEditorExport } from './openReelNativeExport';
import { createCreativeModelGateway } from './creativeModelGateway';

/**
 * Host-side implementation of the generic creative plugin capabilities.
 *
 * Storage, media access and streamed native export used to live inside the clip studio host.
 * They are now session-scoped capabilities served to any plugin page through the SDK port;
 * the clip studio adapter and the generic node/panel endpoints share this implementation.
 */
export type CreativeHostSessionOptions = {
  nodeId: string;
  permissions: readonly string[];
  assertActive: () => void;
  projectDirectory: () => string;
  nativeExport?: boolean;
};

export type CreativeHostStorage = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
};

export type CreativeHostMedia = {
  listIncoming(): Promise<unknown[]>;
  read(candidate: unknown): Promise<ArrayBuffer>;
  fetch(url: string): Promise<{ bytes: ArrayBuffer; mime: string }>;
  saveFile(filename: string, bytes: ArrayBuffer): Promise<{ filePath: string; filename: string; size: number }>;
  removeOwned(assetKey: string): Promise<void>;
};

export type CreativeHostSession = {
  storage: CreativeHostStorage;
  media: CreativeHostMedia;
  nativeExport?: ClipStudioNativeExport | undefined;
  invoke(method: string, payload: Record<string, unknown>): Promise<unknown>;
  dispose(): Promise<void>;
};

const permissionsByMethod = new Map<string, string>([
  ['storage.get', 'project.storage'],
  ['storage.set', 'project.storage'],
  ['storage.delete', 'project.storage'],
  ['media.listIncoming', 'assets.read'],
  ['media.read', 'assets.read'],
  ['media.fetch', 'assets.create'],
  ['media.saveFile', 'assets.create'],
  ['media.removeOwned', 'assets.create'],
  ['nativeExport.start', 'native.export'],
  ['nativeExport.write', 'native.export'],
  ['nativeExport.finish', 'native.export'],
  ['nativeExport.cancel', 'native.export'],
  ['models.list', 'models.read'],
  ['models.text', 'models.invoke'],
  ['models.image', 'models.invoke'],
  ['models.layerDecompose', 'models.invoke'],
  ['models.cancel', 'models.invoke'],
]);

function requireString(value: unknown, name: string) {
  if (typeof value !== 'string' || !value) throw new Error(`Invalid ${name}`);
  return value;
}

function requireFinite(value: unknown, name: string) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid ${name}`);
  return value;
}

function requireBytes(value: unknown, name: string) {
  if (!(value instanceof ArrayBuffer)) throw new Error(`Invalid ${name}`);
  return value;
}

export function createCreativeHostSession(options: CreativeHostSessionOptions): CreativeHostSession {
  const { nodeId, permissions, assertActive, projectDirectory } = options;
  let nativeEncoder: ReturnType<typeof createNativeEditorExport> | undefined;
  const models = createCreativeModelGateway(nodeId, assertActive);

  const directory = () => {
    const value = projectDirectory();
    if (!value) throw new Error(t('ui.ClipStudioRuntimeHost.text.d602a79a'));
    return value;
  };

  const storage: CreativeHostStorage = {
    get: async (key) => {
      assertActive();
      return desktopApi.project.getEditorRecord(directory(), nodeId, requireString(key, 'storage key'));
    },
    set: async (key, value) => {
      assertActive();
      await desktopApi.project.setEditorRecord(directory(), nodeId, requireString(key, 'storage key'), value);
    },
    delete: async (key) => {
      assertActive();
      await desktopApi.project.setEditorRecord(directory(), nodeId, requireString(key, 'storage key'), null);
    },
  };

  const media: CreativeHostMedia = {
    listIncoming: async () => {
      assertActive();
      return listEditorMediaCandidates();
    },
    read: async (candidate) => {
      assertActive();
      return (await buildAssetPayload(await resolveEditorMediaAsset(candidate as EditorMediaCandidate))).bytes;
    },
    fetch: async (url) => {
      assertActive();
      const parsed = new URL(requireString(url, 'media url'));
      if (parsed.protocol === 'data:' && url.startsWith('data:image/')) {
        const response = await fetch(url);
        return { bytes: await response.arrayBuffer(), mime: response.headers.get('content-type') || 'image/png' };
      }
      if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error(t('ui.ClipStudioRuntimeHost.text.19787dca'));
      if (desktopApi.platform === 'browser') throw new Error(t('ui.ClipStudioRuntimeHost.text.21e6d8eb'));
      const downloaded = await desktopApi.file.downloadUrlToProject(
        url,
        parsed.pathname.split('/').pop() || 'media.bin',
      );
      assertActive();
      const path = downloaded?.filePath || downloaded?.path;
      if (!path) throw new Error(t('ui.ClipStudioRuntimeHost.text.ccbd7543'));
      const bytes = await desktopApi.file.readArrayBuffer(path);
      assertActive();
      return { bytes, mime: String(downloaded.mime || downloaded.contentType || '') };
    },
    saveFile: async (filename, bytes) => {
      assertActive();
      if (desktopApi.platform === 'browser') throw new Error(t('ui.ClipStudioRuntimeHost.text.458e1a76'));
      if (!bytes.byteLength) throw new Error(t('ui.ClipStudioRuntimeHost.text.3422628d'));
      const safeName =
        String(filename)
          .split(/[\\/]/)
          .pop()
          ?.replace(/[\\/:*?"<>|]/g, '-') || 'export.bin';
      const path = `${directory().replace(/[\\/]$/, '')}/assets/${crypto.randomUUID()}-${safeName}`;
      const result = await desktopApi.file.writeFileToPath(path, bytes);
      assertActive();
      if (!result || result.filePath !== path || Number(result.size) !== bytes.byteLength)
        throw new Error(t('ui.ClipStudioRuntimeHost.text.d3f1ae3a'));
      return { filePath: result.filePath, filename: safeName, size: Number(result.size) };
    },
    removeOwned: async () => {
      assertActive();
      throw new Error(t('ui.ClipStudioRuntimeHost.text.df172fa0'));
    },
  };

  const native = () => {
    if (!options.nativeExport) throw new Error('Native export is unavailable');
    nativeEncoder ??= createNativeEditorExport(directory(), assertActive);
    return nativeEncoder.bridge;
  };

  async function invoke(method: string, payload: Record<string, unknown>): Promise<unknown> {
    const permission = permissionsByMethod.get(method);
    if (!permission) throw new Error('Unsupported SDK method');
    if (!permissions.includes(permission)) throw new Error(`Missing plugin permission: ${permission}`);
    assertActive();
    switch (method) {
      case 'storage.get':
        return storage.get(requireString(payload.key, 'storage key'));
      case 'storage.set':
        return storage.set(requireString(payload.key, 'storage key'), payload.value);
      case 'storage.delete':
        return storage.delete(requireString(payload.key, 'storage key'));
      case 'media.listIncoming':
        return media.listIncoming();
      case 'media.read':
        return media.read(payload.candidate);
      case 'media.fetch':
        return media.fetch(requireString(payload.url, 'media url'));
      case 'media.saveFile': {
        const bytes = requireBytes(payload.bytes, 'file bytes');
        return media.saveFile(requireString(payload.filename, 'file name'), bytes);
      }
      case 'media.removeOwned':
        return media.removeOwned(requireString(payload.key, 'asset key'));
      case 'nativeExport.start': {
        const settings = payload.settings;
        if (!settings || typeof settings !== 'object' || Array.isArray(settings))
          throw new Error('Invalid export settings');
        return native().start(settings as Parameters<ClipStudioNativeExport['start']>[0]);
      }
      case 'nativeExport.write': {
        const kind = payload.kind;
        if (kind !== 'frame' && kind !== 'audio') throw new Error('Invalid export stream');
        return native().write(
          requireString(payload.jobId, 'export job'),
          kind,
          requireBytes(payload.bytes, 'export bytes'),
          requireFinite(payload.position, 'export position'),
        );
      }
      case 'nativeExport.finish':
        return native().finish(requireString(payload.jobId, 'export job'));
      case 'nativeExport.cancel':
        return native().cancel(requireString(payload.jobId, 'export job'));
      case 'models.list':
        return models.list();
      case 'models.text':
        return models.text(payload as Parameters<typeof models.text>[0]);
      case 'models.image':
        return models.image(payload as Parameters<typeof models.image>[0]);
      case 'models.layerDecompose':
        return models.layerDecompose(payload as Parameters<typeof models.layerDecompose>[0]);
      case 'models.cancel':
        return models.cancel(requireString(payload.requestId, 'request id'));
    }
    throw new Error('Unsupported SDK method');
  }

  return {
    storage,
    media,
    get nativeExport() {
      if (!options.nativeExport) return undefined;
      return native();
    },
    invoke,
    async dispose() {
      models.dispose();
      const encoder = nativeEncoder;
      nativeEncoder = undefined;
      await encoder?.dispose();
    },
  };
}
