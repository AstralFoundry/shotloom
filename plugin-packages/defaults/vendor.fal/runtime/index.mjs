import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

async function request(context, path, body) {
  const base = context.config.baseUrl.replace(/\/+$/, '');
  const response = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET', signal: context.signal, redirect: 'error',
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
  if (!['png', 'jpeg', 'gif', 'webp', 'avif', 'heif', 'heic'].includes(mime)) throw new Error('Unsupported source image format');
  const bytes = await readFile(source.filePath);
  return `data:image/${mime};base64,${bytes.toString('base64')}`;
}

export async function submit({ processingContract: contract }, context) {
  const image_url = await inputImage(contract.inputs.source[0]);
  const result = await request(context, contract.operation.mode.endpoint.path,
    { ...contract.parameters, image_url, output_format: 'png' });
  if (!result.request_id) throw new Error('Missing fal.ai request_id');
  return { status: 'queued', remoteTaskId: result.request_id };
}

export async function poll({ processingContract: contract, remoteTaskId }, context) {
  const path = contract.operation.mode.taskEndpoint.path.replace('{taskId}', encodeURIComponent(remoteTaskId));
  const state = await request(context, path);
  if (state.status === 'IN_QUEUE') return { status: 'queued', remoteTaskId };
  if (state.status === 'IN_PROGRESS') return { status: 'running', remoteTaskId };
  if (state.status !== 'COMPLETED' || state.error) return { status: 'failed', remoteTaskId, error: String(state.error || state.status) };
  const result = await request(context, path.replace(/\/status$/, ''));
  const layers = contract.capability.layerOutput.metadata ? result.layers : result.images?.map(image => ({ image }));
  if (!Array.isArray(layers) || !layers.length) throw new Error('No layers returned by fal.ai');
  const files = layers.map(layer => {
    const image = layer.image;
    if (!image?.url || !/^https?:\/\//.test(image.url)) throw new Error('Missing layer image URL');
    return { url: image.url, mimeType: image.content_type || 'image/png', metadata: {
      layer: { name: layer.name, description: layer.description, zIndex: layer.z_index,
        bounds: layer.bounding_box?.absolute, width: image.width, height: image.height },
    } };
  });
  return { status: 'completed', remoteTaskId, result: { outputs: { layers: files } } };
}
