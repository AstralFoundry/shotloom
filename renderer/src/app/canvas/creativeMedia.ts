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

export async function publishCreativeMedia(actions: WorkflowNodeActions, nodeId: string, data: unknown) {
  if (typeof data !== 'string' || data.length > 128 * 1024 * 1024) throw new Error('Expected media data URL (max 96 MiB)');
  const header = /^data:([\w/-]+);base64,/.exec(data);
  if (!header?.[1] || !Object.hasOwn(formats, header[1])) throw new Error('Unsupported media type');
  const [extension, kind, signature] = formats[header[1] as keyof typeof formats];
  const bytes = data.slice(header[0].length);
  if (bytes.length % 4 || /[^a-zA-Z0-9+/]/.test(bytes.replace(/={1,2}$/, '')) ||
      !signature.test(atob(bytes.slice(0, 32)))) throw new Error('Invalid media data');
  const receipt = await actions.exportDirectorAsset(nodeId, data, `output-${crypto.randomUUID()}.${extension}`, kind);
  if (!receipt?.nodeId) throw new Error('Output registration failed');
  return { nodeId: receipt.nodeId };
}
