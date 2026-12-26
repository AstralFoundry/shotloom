import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';

async function request(context, path, body) {
  const base = context.config.baseUrl.replace(/\/+$/, '');
  const response = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    signal: context.signal,
    redirect: 'error',
    headers: { Authorization: `Key ${context.config.apiKey}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`fal.ai HTTP ${response.status}: ${response.statusText}`);
  return response.json();
}

async function inputImage(source) {
  if (!source.filePath) return source.url;
  const extension = extname(source.filePath).slice(1).toLowerCase();
  const mime = extension === 'jpg' ? 'jpeg' : extension;
  if (!['png', 'jpeg', 'gif', 'webp', 'avif', 'heif', 'heic'].includes(mime))
    throw new Error('Unsupported source image format');
  const bytes = await readFile(source.filePath);
  return `data:image/${mime};base64,${bytes.toString('base64')}`;
}

export async function submit({ processingContract: contract }, context) {
  if (contract.capability.capability === 'audio.stemSeparation') {
    const source = contract.inputs.source[0];
    let audio_url = source.url;
    if (source.filePath) {
      const mime = { '.mp3': 'mpeg', '.wav': 'wav' }[extname(source.filePath).toLowerCase()];
      const info = await stat(source.filePath);
      if (!mime || !info.isFile() || !info.size || info.size > 90000000) throw new Error('Use WAV or MP3 up to 90 MB');
      audio_url = `data:audio/${mime};base64,${(await readFile(source.filePath)).toString('base64')}`;
    } else if (!/^https?:\/\//i.test(audio_url)) throw new Error('Invalid audio URL');
    const prompt = contract.parameters.prompt?.trim();
    if (contract.capability.id === 'sam-stems' && !prompt) throw new Error('Describe the target sound');
    const result = await request(context, contract.operation.mode.endpoint.path, {
      audio_url,
      prompt: prompt || undefined,
      output_format: contract.parameters.output_format || 'wav',
    });
    if (!result.request_id) throw new Error('Missing fal.ai request_id');
    return { status: 'queued', remoteTaskId: result.request_id };
  }
  const image_url = await inputImage(contract.inputs.source[0]);
  const result = await request(context, contract.operation.mode.endpoint.path, {
    ...contract.parameters,
    image_url,
    output_format: 'png',
  });
  if (!result.request_id) throw new Error('Missing fal.ai request_id');
  return { status: 'queued', remoteTaskId: result.request_id };
}

export async function poll({ processingContract: contract, remoteTaskId }, context) {
  const path = contract.operation.mode.taskEndpoint.path.replace('{taskId}', encodeURIComponent(remoteTaskId));
  const state = await request(context, path);
  if (state.status === 'IN_QUEUE') return { status: 'queued', remoteTaskId };
  if (state.status === 'IN_PROGRESS') return { status: 'running', remoteTaskId };
  if (state.status !== 'COMPLETED' || state.error)
    return { status: 'failed', remoteTaskId, error: String(state.error || state.status) };
  const result = await request(context, path.replace(/\/status$/, ''));
  if (contract.capability.capability === 'audio.stemSeparation') {
    const tracks =
      contract.capability.id === 'sam-stems'
        ? [
            { type: 'target', audio: result.target },
            { type: 'residual', audio: result.residual },
          ]
        : result.stems;
    if (!Array.isArray(tracks) || !tracks.length) throw new Error('Missing audio stems');
    const stems = tracks.map((track) => {
      if (!/^https?:\/\//i.test(track?.audio?.url)) throw new Error('Missing audio stem URL');
      return {
        url: track.audio.url,
        mimeType: contract.parameters.output_format === 'mp3' ? 'audio/mpeg' : 'audio/wav',
        metadata: { stem: { type: track.type, description: track.description } },
      };
    });
    return { status: 'completed', remoteTaskId, result: { outputs: { stems } } };
  }
  const layers = contract.capability.layerOutput.metadata ? result.layers : result.images?.map((image) => ({ image }));
  if (!Array.isArray(layers) || !layers.length) throw new Error('No layers returned by fal.ai');
  const files = layers.map((layer) => {
    const image = layer.image;
    if (!image?.url || !/^https?:\/\//.test(image.url)) throw new Error('Missing layer image URL');
    return {
      url: image.url,
      mimeType: image.content_type || 'image/png',
      metadata: {
        layer: {
          name: layer.name,
          description: layer.description,
          zIndex: layer.z_index,
          bounds: layer.bounding_box?.absolute,
          width: image.width,
          height: image.height,
        },
      },
    };
  });
  return { status: 'completed', remoteTaskId, result: { outputs: { layers: files } } };
}
