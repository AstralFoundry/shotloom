import { connect } from './sdk.js';

const { task, models, storage } = await connect();
const status = document.querySelector('#status');
const MAX_PLAN_LAYERS = 8;
const MAX_LAYERS = 32;
const MAX_PIXELS = 16_777_216;
const MAX_GROUP_PIXELS = 67_108_864;
const ASPECT_TOLERANCE = 0.04;
const PLAN_KEY = 'layer-plan';
const PLAN_TTL = 7 * 24 * 60 * 60 * 1000;

const PLAN_PROMPT = `你是图像分层规划器。根据用户提供的原图，把画面拆成可独立编辑、可重新合成的完整画布图层。只返回一个 JSON 对象，不要 Markdown、代码围栏或解释。

JSON 结构：
{
  "layout": "continuous | composition | mixed",
  "layers": [
    {
      "name": "图层名称",
      "description": "这层包含什么",
      "kind": "background | object",
      "extraction": {
        "method": "source | source-region | generate",
        "region": { "bbox": [left, top, right, bottom], "shape": "rect | rounded-rect | ellipse", "radiusRatio": 0.1 }
      },
      "generation": { "prompt": "仅用于 generate 或背景修补的图层内容描述" },
      "removeFromBackground": true
    }
  ]
}

规则：
1. 图层数量为 2 到 8 个，按从底到顶排列。第 1 层必须是完整的不透明背景（kind 必须为 background）；其余图层是独立对象（kind 为 object，背景透明）。
2. extraction.region.bbox 使用 0 到 1000 的归一化坐标 [左, 上, 右, 下]，左<右、上<下；shape 只能是 rect、rounded-rect、ellipse。
3. extraction.method 只能取以下三种之一：
   - "source"：只在没有任何前景需要从背景移除时用于第 1 层背景，表示原样保留完整原图。
   - "source-region"：只用于第 2 层起的嵌入式画面、海报、卡片、显示器等完整面板，必须给出 region；它按 region 从原图复制像素，不重新生成。
   - "generate"：用于需要抠出的前景对象，或需要移除、修补对象的背景；可给出 region 和 generation.prompt。
4. 连续场景中的普通物体、人物、家具不要当作嵌入式面板；不要把整张图拆成多个重复副本。背景层去掉被拆出的对象并补全被遮挡部分；前景层只保留对象，其余区域透明。需要从背景移除前景时，第 1 层背景必须使用 "generate"，并在 generation.prompt 中写明要移除的对象和需要保留的环境。
5. 保持原图的完整画幅、比例、位置和细节，不裁切、不缩放、不重新构图。尽量少拆，只有确实有独立编辑或复用价值的对象才单独成层。
6. 如果用户要求、或画面中已有明确的完整面板/照片，优先使用 source-region 保留原像素；需要真正的透明前景或背景修补时才使用 generate。`;

function report(message) { if (status) status.textContent = message; }
function progress(value) { task.progress(Math.max(0, Math.min(1, value))); }

async function sourceBlob(source) {
  if (source?.bytes) return new Blob([source.bytes], { type: source.mime || 'image/png' });
  if (source?.dataUrl) return (await fetch(source.dataUrl)).blob();
  throw new Error('源图不存在');
}

async function blobDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('读取图层失败'));
    reader.readAsDataURL(blob);
  });
}

async function bitmapFromDataUrl(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  return { blob, bitmap: await createImageBitmap(blob) };
}

function parseJson(text) {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('规划模型没有返回 JSON');
  try { return JSON.parse(cleaned.slice(start, end + 1)); }
  catch { throw new Error('规划模型返回了无效 JSON'); }
}

function normalizeRegion(region, width, height) {
  if (!region) return null;
  const bbox = Array.isArray(region.bbox) ? region.bbox : region.bbox ? null : region;
  if (!Array.isArray(bbox) || bbox.length !== 4) throw new Error('图层区域 bbox 无效');
  let [left, top, right, bottom] = bbox.map(Number);
  if (![left, top, right, bottom].every(Number.isFinite)) throw new Error('图层区域 bbox 无效');
  if (Math.min(left, top) < 0) throw new Error('图层区域不能超出原图');
  const pixel = Math.max(left, top, right, bottom) > 1000;
  if (pixel) {
    if (right > width || bottom > height) throw new Error('图层区域超出原图');
    left = left / width * 1000;
    top = top / height * 1000;
    right = right / width * 1000;
    bottom = bottom / height * 1000;
  } else if (right > 1000 || bottom > 1000) throw new Error('图层区域超出原图');
  if (left >= right || top >= bottom) throw new Error('图层区域 bbox 无效');
  const shape = ['rect', 'rounded-rect', 'ellipse'].includes(region.shape) ? region.shape : 'rect';
  const radiusRatio = Number(region.radiusRatio);
  return {
    bbox: [left, top, right, bottom], shape,
    ...(Number.isFinite(radiusRatio) ? { radiusRatio: Math.max(0, Math.min(0.5, radiusRatio)) } : {}),
  };
}

function parsePlan(text, width, height) {
  const raw = parseJson(text);
  if (!Array.isArray(raw?.layers)) throw new Error('规划结果缺少图层列表');
  if (raw.layers.length < 2 || raw.layers.length > MAX_PLAN_LAYERS) {
    throw new Error(`规划结果需要包含 2 到 ${MAX_PLAN_LAYERS} 个图层`);
  }
  const layers = raw.layers.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`第 ${index + 1} 个图层无效`);
    const kind = String(item.kind || (index === 0 ? 'background' : 'object'));
    if (index === 0 && kind !== 'background') throw new Error('第 1 个图层必须是背景');
    if (index > 0 && kind === 'background') throw new Error('只有第 1 个图层可以是不透明背景');
    const extractionRaw = item.extraction;
    const extraction = typeof extractionRaw === 'string' ? { method: extractionRaw } : (extractionRaw || {});
    let method = String(extraction.method || (index === 0 ? 'source' : 'generate'));
    if (!['source', 'source-region', 'generate'].includes(method)) throw new Error(`图层 ${index + 1} 的拆分方式无效`);
    if (method === 'source' && index !== 0) throw new Error('只有背景层可以使用 source');
    if (method === 'source-region' && index === 0) throw new Error('背景层不能使用 source-region');
    let region = normalizeRegion(
      extraction.region || item.region || (extraction.bbox ? extraction : item.bbox ? item : null),
      width, height,
    );
    if (method === 'source-region' && !region) throw new Error(`图层 ${index + 1} 的 source-region 缺少区域`);
    if (method === 'source') region = null;
    const generation = item.generation && typeof item.generation === 'object' ? item.generation : {};
    return {
      kind, method, region,
      name: String(item.name || `图层 ${index + 1}`).slice(0, 120),
      description: String(item.description || '').slice(0, 500),
      generationPrompt: String(generation.prompt || item.prompt || item.description || '').slice(0, 2000),
      removeFromBackground: item.removeFromBackground !== false,
    };
  });
  if (layers[0].method === 'source' && layers.slice(1).some(layer => layer.removeFromBackground)) {
    layers[0] = {
      ...layers[0],
      method: 'generate',
      generationPrompt: `移除被拆出的前景对象，补全背景被遮挡的部分，保留原图的环境、底色与设计结构。${layers[0].generationPrompt || layers[0].description || layers[0].name}`,
    };
  }
  return layers;
}

function regionPath(context, region, width, height) {
  const [left, top, right, bottom] = region.bbox;
  const x = left * width / 1000;
  const y = top * height / 1000;
  const w = (right - left) * width / 1000;
  const h = (bottom - top) * height / 1000;
  context.beginPath();
  if (region.shape === 'ellipse') context.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (region.shape === 'rounded-rect' && typeof context.roundRect === 'function') {
    const radius = Math.min(w, h) * Number(region.radiusRatio ?? 0.08);
    context.roundRect(x, y, w, h, radius);
  } else context.rect(x, y, w, h);
}

function layerInstruction(layer, index, width, height, userPrompt) {
  const role = index === 0
    ? '这是最底部的背景层，必须完全不透明。移除被拆出的前景对象，并自然补全被遮挡的背景内容。'
    : '这是独立的前景图层，除了指定对象以外的所有区域都必须是透明的（alpha 为 0），不要保留背景。';
  const region = layer.region
    ? `该图层对应的归一化区域是 [${layer.region.bbox.map(value => Math.round(value)).join(', ')}]（0–1000，左/上/右/下）。`
    : '';
  const request = layer.generationPrompt || layer.description || layer.name;
  return `原图尺寸为 ${width}×${height} 像素。请以参考原图为基础，输出一个与原图尺寸相同、位置和构图完全对齐的 PNG 图层。不要裁切、缩放、移动或重新排版画面。${role}${region}具体内容：${request}${userPrompt ? `。用户要求：${userPrompt}` : ''}`;
}

async function makeBlobDataUrl(canvas) {
  return blobDataUrl(await canvas.convertToBlob({ type: 'image/png' }));
}

async function extractLocal(bitmap, width, height, layer, index) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, width, height);
  if (layer.region) {
    context.save();
    regionPath(context, layer.region, width, height);
    context.clip();
    context.drawImage(bitmap, 0, 0, width, height);
    context.restore();
  } else {
    context.drawImage(bitmap, 0, 0, width, height);
  }
  return makeBlobDataUrl(canvas);
}

async function normalizeRaster(dataUrl, width, height, index, expectTransparent, expectOpaque = false) {
  const { bitmap } = await bitmapFromDataUrl(dataUrl);
  try {
    const sourceRatio = bitmap.width / bitmap.height;
    const targetRatio = width / height;
    if (!Number.isFinite(sourceRatio) || Math.abs(sourceRatio - targetRatio) / targetRatio > ASPECT_TOLERANCE) {
      throw new Error(`第 ${index + 1} 个图层尺寸与原图比例不一致`);
    }
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    if (expectTransparent || expectOpaque) {
      const probeSize = 96;
      const probe = new OffscreenCanvas(probeSize, probeSize);
      const probeContext = probe.getContext('2d');
      probeContext.drawImage(bitmap, 0, 0, probeSize, probeSize);
      const pixels = probeContext.getImageData(0, 0, probeSize, probeSize).data;
      let clear = 0;
      for (let offset = 3; offset < pixels.length; offset += 4) if (pixels[offset] < 250) clear += 1;
      if (expectTransparent && !clear) throw new Error(`第 ${index + 1} 个图层没有透明背景`);
      if (expectOpaque && clear) throw new Error(`第 ${index + 1} 个图层背景不是完全不透明`);
    }
    return { dataUrl: await makeBlobDataUrl(canvas), width: bitmap.width, height: bitmap.height };
  } finally { bitmap.close(); }
}

async function runNative(input, engine, width, height) {
  report('正在调用原生拆层模型…');
  progress(0.15);
  const result = await models.layerDecompose({
    key: engine.key, connectionId: engine.connectionId,
    ...(input.prompt ? { prompt: input.prompt } : {}),
    requestId: `${task.id}:native`,
  });
  const files = Array.isArray(result?.files) ? result.files : [];
  if (files.length < 2) throw new Error('原生拆层模型返回的图层不足两个');
  if (files.length > MAX_LAYERS) throw new Error(`图层数量超过上限 ${MAX_LAYERS}`);
  if (files.length * width * height > MAX_GROUP_PIXELS) throw new Error('图层总像素超出限制');
  const entries = files.map((file, index) => {
    const meta = file?.metadata?.layer && typeof file.metadata.layer === 'object' ? file.metadata.layer : {};
    return { file, meta, index, zIndex: Number.isFinite(Number(meta.zIndex)) ? Number(meta.zIndex) : index };
  }).sort((first, second) => first.zIndex - second.zIndex || first.index - second.index);
  const layers = [];
  for (let position = 0; position < entries.length; position += 1) {
    const { file, meta, index } = entries[position];
    if (!file?.dataUrl) throw new Error(`第 ${index + 1} 个图层缺少图片`);
    const raster = await normalizeRaster(file.dataUrl, width, height, index, position > 0, position === 0);
    const name = String(meta.name || file.name || `图层 ${position + 1}`).slice(0, 120);
    const description = String(meta.description || '').slice(0, 500);
    layers.push({
      name, description, zIndex: position, dataUrl: raster.dataUrl,
      metadata: {
        ...meta, name, description, zIndex: position,
        ...(file.name ? { sourceName: file.name } : {}), modelId: engine.modelId || undefined,
      },
    });
    progress(0.3 + (position + 1) / entries.length * 0.55);
  }
  return layers;
}

async function cachedPlan(width, height) {
  try {
    const cached = await storage.get(PLAN_KEY);
    if (!cached || typeof cached !== 'object' || cached.taskId !== task.id || typeof cached.text !== 'string') return null;
    if (!Number.isFinite(cached.created) || Date.now() - cached.created > PLAN_TTL) return null;
    return parsePlan(cached.text, width, height);
  } catch { return null; }
}

async function rememberPlan(text) {
  try { await storage.set(PLAN_KEY, { taskId: task.id, text, created: Date.now() }); } catch { /* 规划缓存失败不阻塞拆层 */ }
}

async function runFallback(input, sourceBitmap, width, height) {
  if (!input.plannerModel) throw new Error('需要一个规划模型');
  if (!input.imageModel) throw new Error('需要一个回退生图模型');
  report('正在规划图层…');
  progress(0.06);
  let plan = await cachedPlan(width, height);
  if (!plan) {
    const planResult = await models.text({
      model: input.plannerModel,
      prompt: `${PLAN_PROMPT}\n\n用户要求：${input.prompt || '自动拆分，保留完整背景与必要前景。'}`,
      requestId: `${task.id}:plan`,
    });
    await rememberPlan(planResult.text);
    plan = parsePlan(planResult.text, width, height);
  }
  if (plan.length * width * height > MAX_GROUP_PIXELS) throw new Error('图层总像素超出限制');
  progress(0.2);
  const layers = [];
  for (let index = 0; index < plan.length; index += 1) {
    const layer = plan[index];
    report(`正在处理图层 ${index + 1}/${plan.length}：${layer.name}`);
    let dataUrl;
    if (layer.method === 'source' || layer.method === 'source-region') {
      dataUrl = await extractLocal(sourceBitmap, width, height, layer, index);
    } else {
      const result = await models.image({
        model: input.imageModel,
        prompt: layerInstruction(layer, index, width, height, input.prompt),
        requestId: `${task.id}:layer:${index}`,
      });
      const file = Array.isArray(result?.files) ? result.files[0] : null;
      if (!file?.dataUrl) throw new Error(`图层 ${index + 1} 没有生成图片`);
      const raster = await normalizeRaster(file.dataUrl, width, height, index, index > 0, index === 0);
      dataUrl = raster.dataUrl;
    }
    layers.push({
      name: layer.name, description: layer.description, zIndex: index, dataUrl,
      metadata: {
        name: layer.name, description: layer.description, zIndex: index,
        extraction: layer.method,
        ...(layer.region ? { bbox: layer.region.bbox, shape: layer.region.shape } : {}),
        ...(layer.region?.radiusRatio !== undefined ? { radiusRatio: layer.region.radiusRatio } : {}),
        ...(layer.method === 'generate' ? { modelId: input.imageModel } : {}),
      },
    });
    progress(0.25 + (index + 1) / plan.length * 0.6);
  }
  return layers;
}

try {
  report('正在准备拆层…');
  progress(0.02);
  const input = task.input || {};
  if (!input.source) throw new Error('源图不存在');
  const blob = await sourceBlob(input.source);
  const sourceBitmap = await createImageBitmap(blob);
  try {
    const width = sourceBitmap.width;
    const height = sourceBitmap.height;
    if (width * height > MAX_PIXELS) throw new Error('图片分辨率过大，无法拆层');
    const layers = input.layer
      ? await runNative(input, input.layer, width, height)
      : await runFallback(input, sourceBitmap, width, height);
    if (layers.length < 2) throw new Error('拆分结果不足两个图层');
    if (layers.length > MAX_LAYERS) throw new Error(`图层数量超过上限 ${MAX_LAYERS}`);
    progress(0.95);
    report(`已生成 ${layers.length} 个图层，正在添加到画布…`);
    const title = `AI 拆图层 · ${String(input.source?.name || '图层').slice(0, 40)}`;
    await task.completeLayers(title, layers);
  } finally { sourceBitmap.close(); }
} catch (error) {
  task.fail(error);
}
