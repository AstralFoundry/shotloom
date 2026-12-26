import type { CreativeLayerPlacement, WorkflowNodeActions } from './WorkflowCanvas';

const formats = {
  'image/png': ['png', 'image', /^\x89PNG\r\n\x1a\n/],
  'image/jpeg': ['jpg', 'image', /^\xff\xd8\xff/],
  'image/webp': ['webp', 'image', /^RIFF.{4}WEBP/s],
  'audio/wav': ['wav', 'audio', /^RIFF.{4}WAVE/s],
  'audio/mpeg': ['mp3', 'audio', /^(ID3|\xff[\xe0-\xff])/],
  'audio/ogg': ['ogg', 'audio', /^OggS/],
  'audio/webm': ['webm', 'audio', /^\x1a\x45\xdf\xa3/],
  'video/webm': ['webm', 'video', /^\x1a\x45\xdf\xa3/],
  'video/mp4': ['mp4', 'video', /^.{4}ftyp/s],
} as const;

function validateMedia(data: unknown) {
  if (typeof data !== 'string' || data.length > 128 * 1024 * 1024)
    throw new Error('Expected media data URL (max 96 MiB)');
  const header = /^data:([\w/-]+);base64,/.exec(data);
  if (!header?.[1] || !Object.hasOwn(formats, header[1])) throw new Error('Unsupported media type');
  const [extension, kind, signature] = formats[header[1] as keyof typeof formats];
  const bytes = data.slice(header[0].length);
  if (
    bytes.length % 4 ||
    /[^a-zA-Z0-9+/]/.test(bytes.replace(/={1,2}$/, '')) ||
    !signature.test(atob(bytes.slice(0, 32)))
  )
    throw new Error('Invalid media data');
  return { data, kind, name: `output-${crypto.randomUUID()}.${extension}`, mime: header[1] };
}

export async function publishCreativeGroup(
  actions: WorkflowNodeActions,
  nodeId: string,
  payload: Record<string, unknown>,
  check: () => void,
  options?: { sectionId?: string | undefined },
) {
  const { title, items } = payload;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    !Array.isArray(items) ||
    !items.length ||
    !actions.publishCreativeGroup
  )
    throw new Error('Expected a group title and media array');
  const media = Array.from(items, validateMedia);
  if (media.reduce((total, item) => total + item.data.length, 0) > 128 * 1024 ** 2)
    throw new Error('Group exceeds 96 MiB');
  return actions.publishCreativeGroup(nodeId, title.trim(), media, check, options);
}

const layerMetadataKeys = [
  'name',
  'description',
  'zIndex',
  'bbox',
  'bounds',
  'normalizedBounds',
  'width',
  'height',
  'editUnit',
  'kind',
  'modelId',
] as const;

function layerMetadata(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const metadata: Record<string, unknown> = {};
  for (const key of layerMetadataKeys) {
    const item = record[key];
    if (item === undefined || item === null) continue;
    if (typeof item === 'string') metadata[key] = item.slice(0, key === 'description' ? 1200 : 256);
    else if (typeof item === 'number' && Number.isFinite(item)) metadata[key] = item;
    else if (
      Array.isArray(item) &&
      item.length &&
      item.every((number) => typeof number === 'number' && Number.isFinite(number))
    ) {
      metadata[key] = item.slice(0, 4);
    }
  }
  return metadata;
}

export async function publishCreativeLayers(
  actions: WorkflowNodeActions,
  nodeId: string,
  payload: Record<string, unknown>,
  check: () => void,
  options?: CreativeLayerPlacement,
) {
  const { title, layers } = payload;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    !Array.isArray(layers) ||
    !layers.length ||
    !actions.publishCreativeLayers
  )
    throw new Error('Expected a layer title and media array');
  const media = Array.from(layers, (layer, index) => {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer)) throw new Error('Invalid layer media');
    const record = layer as Record<string, unknown>;
    const base = validateMedia(record.dataUrl ?? record.data);
    if (base.kind !== 'image') throw new Error('Layers must be images');
    const zIndex = Number.isFinite(Number(record.zIndex)) ? Number(record.zIndex) : index;
    const metadata = layerMetadata({ ...layerMetadata(record.metadata), ...record });
    const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim().slice(0, 80) : base.name;
    return {
      ...base,
      ...metadata,
      kind: 'image' as const,
      name,
      zIndex,
      ...(typeof record.description === 'string' && record.description.trim()
        ? { description: record.description.trim().slice(0, 1200) }
        : {}),
    };
  }).sort((first, second) => first.zIndex - second.zIndex);
  if (media.reduce((total, item) => total + item.data.length, 0) > 128 * 1024 ** 2)
    throw new Error('Group exceeds 96 MiB');
  return actions.publishCreativeLayers(nodeId, title.trim(), media, check, options);
}

export async function publishCreativeMedia(actions: WorkflowNodeActions, nodeId: string, data: unknown) {
  const media = validateMedia(data);
  const receipt = await actions.exportDirectorAsset(nodeId, media.data, media.name, media.kind);
  if (!receipt?.nodeId) throw new Error('Output registration failed');
  return { nodeId: receipt.nodeId };
}
