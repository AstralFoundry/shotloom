import type { WorkflowNodeActions } from './WorkflowCanvas';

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
  if (typeof data !== 'string' || data.length > 128 * 1024 * 1024) throw new Error('Expected media data URL (max 96 MiB)');
  const header = /^data:([\w/-]+);base64,/.exec(data);
  if (!header?.[1] || !Object.hasOwn(formats, header[1])) throw new Error('Unsupported media type');
  const [extension, kind, signature] = formats[header[1] as keyof typeof formats];
  const bytes = data.slice(header[0].length);
  if (bytes.length % 4 || /[^a-zA-Z0-9+/]/.test(bytes.replace(/={1,2}$/, '')) ||
      !signature.test(atob(bytes.slice(0, 32)))) throw new Error('Invalid media data');
  return { data, kind, name: `output-${crypto.randomUUID()}.${extension}`, mime: header[1] };
}

export async function publishCreativeGroup(actions: WorkflowNodeActions, nodeId: string, payload: Record<string, unknown>, check: () => void) {
  const { title, items } = payload;
  if (typeof title !== 'string' || !title.trim() || !Array.isArray(items) || !items.length || !actions.publishCreativeGroup)
    throw new Error('Expected a group title and media array');
  const media = Array.from(items, validateMedia);
  if (media.reduce((total, item) => total + item.data.length, 0) > 128 * 1024 ** 2) throw new Error('Group exceeds 96 MiB');
  return actions.publishCreativeGroup(nodeId, title.trim(), media, check);
}

export async function publishCreativeMedia(actions: WorkflowNodeActions, nodeId: string, data: unknown) {
  const media = validateMedia(data);
  const receipt = await actions.exportDirectorAsset(nodeId, media.data, media.name, media.kind);
  if (!receipt?.nodeId) throw new Error('Output registration failed');
  return { nodeId: receipt.nodeId };
}
