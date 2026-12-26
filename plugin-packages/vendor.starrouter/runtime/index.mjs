import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';

const MAX_INPUT_BYTES = 100 * 1024 * 1024;
function endpoint(context, path) {
  const base = new URL(context.config.baseUrl);
  if (!['https:', 'http:'].includes(base.protocol)) throw new Error('Starrouter requires an HTTP(S) service address');
  return new URL(path, base.origin);
}
async function request(context, path, body, allowEmpty = false) {
  if (!context.config.apiKey) throw new Error('Configure the Starrouter API key in this plugin connection');
  const url = endpoint(context, path);
  const method = body === undefined ? 'GET' : 'POST';
  let response;
  let text;
  try {
    response = await fetch(url, {
      method,
      signal: context.signal,
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${context.config.apiKey}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    text = await response.text();
  } catch (error) {
    if (context.signal?.aborted || error.name === 'AbortError') throw error;
    const cause = error.cause ?? error;
    const codes = [
      ...new Set(
        [cause.code, ...(cause.errors ?? []).map((item) => item.code)].filter(
          (code) => typeof code === 'string' && /^[A-Z0-9_]+$/.test(code),
        ),
      ),
    ];
    const stage = response ? `HTTP ${response.status} 响应读取中断` : '未收到 HTTP 响应';
    const notice = method === 'POST' ? '；请先核对服务端记录再重试，避免重复计费' : '';
    throw new Error(`StarRouter ${method} ${url.host}：${stage}（${codes.join(', ') || '网络错误'}）${notice}`);
  }
  let data;
  try {
    data = allowEmpty && !text.trim() && response.ok ? {} : JSON.parse(text);
  } catch {
    throw new Error(`StarRouter HTTP ${response.status}：服务端未返回有效 JSON`);
  }
  if (!response.ok || data.error || data.success === false || data.starrouter_error_source) {
    throw new Error(`Starrouter HTTP ${response.status}: ${data.error?.message || data.message || 'Request failed'}`);
  }
  return data;
}
async function inputVideo(media) {
  if (media?.filePath) {
    const info = await stat(media.filePath);
    if (!info.isFile() || !info.size || info.size > MAX_INPUT_BYTES)
      throw new Error('Starrouter input video must be a nonempty file no larger than 100 MiB');
    const mime = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska' }[
      extname(media.filePath).toLowerCase()
    ];
    if (!mime) throw new Error('Use an MP4, MOV, WebM or MKV input video');
    const bytes = await readFile(media.filePath);
    if (!bytes.length || bytes.length > MAX_INPUT_BYTES)
      throw new Error('Starrouter input video exceeds the 100 MiB limit');
    return `data:${mime};base64,${bytes.toString('base64')}`;
  }
  const url = new URL(media?.url);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Starrouter requires a public HTTP(S) video URL');
  return url.toString();
}
function normalize(data, input) {
  const id = data.id;
  if (typeof id !== 'string' || !id || (input.remoteTaskId && id !== input.remoteTaskId))
    throw new Error('Starrouter returned an invalid task ID');
  const status = {
    pending: 'queued',
    queued: 'queued',
    running: 'running',
    processing: 'running',
    in_progress: 'running',
    completed: 'completed',
    failed: 'failed',
    canceled: 'cancelled',
    cancelled: 'cancelled',
  }[data.status];
  if (!status) throw new Error(`Unknown Starrouter task status: ${String(data.status)}`);
  return {
    remoteTaskId: id,
    status,
    progress: Number.isFinite(data.progress) ? data.progress : 0,
    ...(data.error ? { error: data.error.message || data.error.code || 'Starrouter task failed' } : {}),
    ...(status === 'completed'
      ? {
          result: {
            outputs: {
              result: [
                {
                  mimeType: 'video/mp4',
                  name: 'upscaled.mp4',
                  metadata: {
                    downloadAuth: {
                      providerId: input.processingContract.connectionId,
                      endpointPath: `/comfly/v1/videos/${encodeURIComponent(id)}/content`,
                      endpointScope: 'origin',
                      endpointMethod: 'GET',
                      auth: { type: 'bearer' },
                    },
                  },
                },
              ],
            },
          },
        }
      : {}),
  };
}
async function splitLayers(contract, context) {
  const sources = contract.inputs.source;
  if (sources?.length !== 1 || sources[0].type !== 'image') throw new Error('Seedream requires one source image');
  const source = sources[0];
  let image = source.url;
  if (source.filePath) {
    const format = extname(source.filePath).slice(1).toLowerCase();
    const mime = format === 'jpg' ? 'jpeg' : format;
    if (!['jpeg', 'png', 'webp', 'bmp', 'tiff', 'gif'].includes(mime))
      throw new Error('Unsupported Seedream image format');
    const info = await stat(source.filePath);
    if (!info.isFile() || !info.size || info.size > MAX_INPUT_BYTES) throw new Error('Invalid Seedream image size');
    image = `data:image/${mime};base64,${(await readFile(source.filePath)).toString('base64')}`;
  } else if (!/^https?:\/\//i.test(image)) throw new Error('Seedream requires an HTTP(S) image URL or local file');
  const prompt = contract.parameters.prompt?.trim();
  const response = await request(context, contract.operation.mode.endpoint.path, {
    model: contract.capability.modelId,
    image,
    layer_decomposition: true,
    output_format: 'png',
    response_format: 'url',
    watermark: false,
    size: contract.parameters.size || 'auto',
    ...(prompt && { prompt }),
  });
  if (
    !Array.isArray(response.data) ||
    !response.data.some((item) => item?.z_index === 0) ||
    !response.data.some((item) => item?.z_index > 0)
  )
    throw new Error('StarRouter did not return a base image and separate layers');
  const layers = response.data.map((item) => {
    if (!/^https?:\/\//i.test(item?.url) || !Number.isInteger(item.z_index)) throw new Error('Invalid Seedream layer');
    const [width, height] = String(item.size || '')
      .split('x')
      .map(Number);
    return {
      url: item.url,
      mimeType: item.output_format === 'jpeg' ? 'image/jpeg' : 'image/png',
      metadata: {
        layer: {
          name: item.name,
          description: item.description,
          zIndex: item.z_index,
          bounds: item.bounding_box?.absolute,
          normalizedBounds: item.bounding_box?.normalized,
          ...(width > 0 && height > 0 && { width, height }),
        },
      },
    };
  });
  return { status: 'completed', result: { outputs: { layers } } };
}
export async function submit(input, context) {
  const contract = input.processingContract;
  if (contract.capability.operation === 'starrouter.audio.stems') {
    const source = contract.inputs.source[0];
    let url = source.url;
    if (source.filePath) {
      const mime = { '.wav': 'wav', '.mp3': 'mpeg' }[extname(source.filePath).toLowerCase()];
      const info = await stat(source.filePath);
      if (!mime || !info.isFile() || !info.size || info.size > 90000000) throw new Error('Use WAV or MP3 up to 90 MB');
      url = `data:audio/${mime};base64,${(await readFile(source.filePath)).toString('base64')}`;
    } else if (!/^https?:\/\//i.test(url)) throw new Error('Invalid audio URL');
    const format = contract.parameters.output_format || 'wav';
    const response = await request(context, contract.operation.mode.endpoint.path, {
      model: contract.capability.modelId,
      output_format: format,
      content: [
        { type: 'text', text: contract.parameters.prompt?.trim() || '所有人声一轨，背景音乐一轨，所有音效一轨。' },
        { type: 'audio_url', audio_url: { url }, role: 'separate_audio' },
      ],
    });
    const tracks = response.content?.audios;
    if (!Array.isArray(tracks) || !tracks.length) throw new Error('No audio stems returned');
    const stems = tracks.map((track) => {
      if (!/^https?:\/\//i.test(track?.url)) throw new Error('Missing audio stem URL');
      return {
        url: track.url,
        mimeType: (response.output_format || format) === 'wav' ? 'audio/wav' : 'audio/mpeg',
        metadata: { stem: { type: track.type, description: track.description, name: track.name } },
      };
    });
    return { status: 'completed', result: { outputs: { stems } } };
  }
  if (contract.capability.operation === 'starrouter.processing.seedream-layers') return splitLayers(contract, context);
  if (contract.capability.id !== 'video-upscale') throw new Error('Unknown Starrouter processing capability');
  const input_video = await inputVideo(contract.inputs.source[0]);
  // Starrouter does not document submission-key idempotency. The native host journals
  // this submission before dispatch and never automatically repeats an uncertain POST.
  return normalize(
    await request(context, '/comfly/v1/videos', { model: 'comfly/1849', metadata: { input_video } }),
    input,
  );
}
export async function poll(input, context) {
  return normalize(await request(context, `/comfly/v1/videos/${encodeURIComponent(input.remoteTaskId)}`), input);
}
export async function cancel(input, context) {
  await request(context, `/comfly/v1/videos/${encodeURIComponent(input.remoteTaskId)}/cancel`, {}, true);
  // An accepted cancellation request is not proof that execution stopped.
  return poll(input, context);
}
