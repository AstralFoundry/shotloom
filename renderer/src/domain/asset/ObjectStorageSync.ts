/**
 * 对象存储资源迁移的纯规则：盘点项目与本地素材库里的本地媒体文件，
 * 以及把某个本地路径在整个工程文档中替换为对象存储地址。
 *
 * 这里只操作真实存在的字符串路径，不猜测用途；上传、保存与删除由服务层执行。
 */

type LooseRecord = Record<string, unknown>;

export interface ObjectStorageCandidate {
  path: string;
  name: string;
  mimeType: string;
  resourceType: string;
}

export function isRemoteMediaAddress(value: unknown): boolean {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

function localPath(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  if (/^(?:https?:|data:|blob:|file:|shotloom:|shotloom-plugin:)/i.test(text)) return '';
  return text;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

function extension(path: string): string {
  const match = /\.([a-z0-9]{1,10})$/i.exec(path.split(/[?#]/)[0] || '');
  return match?.[1]?.toLowerCase() || '';
}

function mimeFor(path: string, hint = ''): string {
  const explicit = String(hint || '').toLowerCase();
  if (explicit.includes('/')) return explicit;
  const ext = extension(path);
  const known: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    bmp: 'image/bmp',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    heic: 'image/heic',
    heif: 'image/heif',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    m4v: 'video/x-m4v',
    mkv: 'video/x-matroska',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    txt: 'text/plain',
    md: 'text/markdown',
    markdown: 'text/markdown',
    json: 'application/json',
    csv: 'text/csv',
  };
  return known[ext] || 'application/octet-stream';
}

function resourceTypeFor(path: string, hint = ''): string {
  const mime = mimeFor(path, hint);
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('text/') || mime === 'application/json') return 'text';
  return 'file';
}

/**
 * 盘点工程与全局素材库里仍指向本机文件的媒体资源。
 * 快照历史、任务回执里的副本不需要单独上传：它们引用同一个本地路径，
 * 上传成功后由路径替换统一改写；但只存在于撤销历史或剪辑台工作区里的
 * 本地素材仍要单独列出，否则路径改写后文件会被留在本地。
 */
export function collectObjectStorageCandidates(
  project: LooseRecord | null | undefined,
  libraryMaterials: unknown = [],
): ObjectStorageCandidate[] {
  const found = new Map<string, ObjectStorageCandidate>();
  const add = (value: unknown, options: { name?: unknown; mimeType?: unknown; resourceType?: unknown } = {}) => {
    const path = localPath(value);
    if (!path || found.has(path)) return;
    found.set(path, {
      path,
      name: typeof options.name === 'string' && options.name.trim() ? options.name.trim() : baseName(path),
      mimeType: mimeFor(path, typeof options.mimeType === 'string' ? options.mimeType : ''),
      resourceType:
        typeof options.resourceType === 'string' && options.resourceType.trim()
          ? options.resourceType.trim()
          : resourceTypeFor(path, typeof options.mimeType === 'string' ? options.mimeType : ''),
    });
  };
  const addEditorAssets = (editor: unknown) => {
    const record = editor as LooseRecord | undefined;
    for (const asset of Array.isArray(record?.assets) ? (record.assets as LooseRecord[]) : []) {
      add(asset?.sourceFile || asset?.sourceUrl, {
        name: asset?.name,
        resourceType: typeof asset?.type === 'string' ? asset?.type : undefined,
      });
    }
  };
  const scanCanvas = (canvas: LooseRecord | null | undefined) => {
    if (!canvas || typeof canvas !== 'object') return;
    for (const material of Array.isArray(canvas.materials) ? (canvas.materials as LooseRecord[]) : []) {
      add(material?.path || material?.filePath, {
        name: material?.name,
        mimeType: material?.mimeType,
        resourceType: material?.resourceType,
      });
    }
    for (const node of Array.isArray(canvas.nodes) ? (canvas.nodes as LooseRecord[]) : []) {
      if (!node || typeof node !== 'object') continue;
      const uploaded = node.uploadedFile as LooseRecord | undefined;
      add(node.filePath, { name: node.fileName, mimeType: node.mimeType, resourceType: node.resourceType });
      if (uploaded) {
        add(uploaded.path || uploaded.filePath, {
          name: uploaded.name,
          mimeType: uploaded.type || uploaded.mimeType,
          resourceType: uploaded.resourceType,
        });
      }
      for (const output of Array.isArray(node.generatedOutputs) ? (node.generatedOutputs as LooseRecord[]) : []) {
        add(output?.filePath || output?.path, {
          name: output?.fileName || output?.name || output?.title,
          mimeType: output?.mimeType,
          resourceType: output?.resourceType,
        });
      }
      add(node.annotationImagePath, { name: node.title, mimeType: 'image/png', resourceType: 'image' });
      addEditorAssets(node.videoEditProject);
    }
  };
  scanCanvas(project);
  const sessionEditor = (project?.videoEditorSession as LooseRecord | undefined)?.project;
  addEditorAssets(sessionEditor);
  for (const stack of [project?.canvasHistory, project?.canvasRedoStack]) {
    for (const entry of Array.isArray(stack) ? (stack as LooseRecord[]) : []) scanCanvas(entry);
  }
  for (const material of Array.isArray(libraryMaterials) ? (libraryMaterials as LooseRecord[]) : []) {
    const path = material?.path || material?.filePath;
    add(path, { name: material?.name, mimeType: material?.mimeType, resourceType: material?.resourceType });
  }
  return [...found.values()];
}

function variantStrings(path: string): string[] {
  const values = new Set([path]);
  values.add(`shotloom://asset/${encodeURIComponent(path)}`);
  if (path.startsWith('/')) values.add(`file://${path}`);
  return [...values];
}

function replaceStrings(value: unknown, mapping: Map<string, string>): number {
  if (typeof value === 'string') return 0;
  if (Array.isArray(value)) {
    let count = 0;
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index];
      if (typeof item === 'string' && mapping.has(item)) {
        value[index] = mapping.get(item)!;
        count += 1;
      } else {
        count += replaceStrings(item, mapping);
      }
    }
    return count;
  }
  if (!value || typeof value !== 'object') return 0;
  let count = 0;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const item = record[key];
    if (typeof item === 'string' && mapping.has(item)) {
      record[key] = mapping.get(item)!;
      count += 1;
    } else {
      count += replaceStrings(item, mapping);
    }
  }
  return count;
}

function markMaterial(record: LooseRecord, oldPath: string, url: string, key: string): boolean {
  const path = String(record.path || record.filePath || '');
  if (path !== oldPath) return false;
  record.path = url;
  record.filePath = url;
  record.objectKey = key;
  record.remoteUrl = url;
  record.storageProvider = 'object-storage';
  record.storageUrl = url;
  record.localPathRemoved = false;
  return true;
}

/**
 * 把工程文档（含画布历史与任务回执里的副本）和全局素材库里指向 oldPath 的
 * 字符串全部替换为对象存储地址，并给对应素材记录补上对象键与来源标记。
 * 返回被改写的字符串数；没有匹配时不做任何修改。
 */
export function replaceMediaPathInDocuments(
  project: LooseRecord | null | undefined,
  libraryMaterials: unknown,
  oldPath: string,
  url: string,
  key: string,
): number {
  if (!oldPath || !url) return 0;
  const mapping = new Map(variantStrings(oldPath).map((item) => [item, url] as const));
  let count = 0;
  if (project && typeof project === 'object') {
    for (const material of Array.isArray(project.materials) ? (project.materials as LooseRecord[]) : []) {
      if (material && typeof material === 'object' && markMaterial(material, oldPath, url, key)) count += 1;
    }
    for (const node of Array.isArray(project.nodes) ? (project.nodes as LooseRecord[]) : []) {
      const uploaded = node?.uploadedFile as LooseRecord | undefined;
      if (uploaded && typeof uploaded === 'object' && markMaterial(uploaded, oldPath, url, key)) count += 1;
    }
    count += replaceStrings(project, mapping);
  }
  if (Array.isArray(libraryMaterials)) {
    for (const material of libraryMaterials as LooseRecord[]) {
      if (material && typeof material === 'object' && markMaterial(material, oldPath, url, key)) count += 1;
    }
    count += replaceStrings(libraryMaterials, mapping);
  }
  return count;
}

/** 上传并落库成功后清除本地路径，标记该素材已只存在于对象存储。 */
export function markLocalResourceRemoved(records: LooseRecord[], url: string): void {
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    if (String(record.path || record.filePath || '') !== url) continue;
    record.localPathRemoved = true;
    record.storageProvider = 'object-storage';
  }
}
