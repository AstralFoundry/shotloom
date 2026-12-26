import { connect } from './sdk.js';

const sdk = await connect();
document.body.style.color = sdk.ui.theme.text || '#252629';
document.body.style.fontFamily = sdk.ui.theme.font || 'system-ui';
const plannerSelect = document.querySelector('#planner');
const engineSelect = document.querySelector('#engine');
const prompt = document.querySelector('#prompt');
const start = document.querySelector('#start');
const hint = document.querySelector('#hint');
const meta = document.querySelector('#meta');
const preview = document.querySelector('#preview');
let source;
let engines = [];
let planners = [];

function setHint(value, error = false) {
  hint.textContent = value;
  hint.dataset.tone = error ? 'error' : '';
}
const currentEngine = () => engines[Number(engineSelect.value)];
const currentPlanner = () => planners[Number(plannerSelect.value)];
function updateReady() {
  const engine = currentEngine();
  const planner = currentPlanner();
  plannerSelect.disabled = !planners.length;
  const usable = Boolean(source && engine && planner);
  start.disabled = !usable;
  if (!usable && !source) setHint('请选择一个图片节点', true);
  else if (!engine)
    setHint('没有可用的拆层模型，请在插件中心启用支持 AI 拆图层的模型插件，或配置支持参考图的生图模型', true);
  else if (!planner) setHint('拆层需要先分析原图，请在设置中配置支持图片输入的规划模型', true);
  else setHint('');
}

function optionList(entries) {
  return entries.map((entry, index) => new Option(entry.label, String(index)));
}

function layerLabel(layer, layers) {
  const provider = layer.pluginName || layer.modelName || layer.title;
  const shared =
    layers.filter((candidate) => (candidate.pluginName || candidate.modelName || candidate.title) === provider).length >
    1;
  return shared && layer.modelName && layer.modelName !== provider ? `${provider} · ${layer.modelName}` : provider;
}

function loadEngines(models) {
  const layers = models.layers || [];
  engines = [
    ...layers.map((layer) => ({ type: 'layer', layer, label: layerLabel(layer, layers) })),
    ...(models.images || []).map((model) => ({ type: 'image', model, label: `回退生图 · ${model.name}` })),
  ];
  engineSelect.replaceChildren(...optionList(engines));
  const nativeIndex = engines.findIndex((entry) => entry.type === 'layer');
  engineSelect.value = nativeIndex >= 0 ? String(nativeIndex) : engines.length ? '0' : '';
}

try {
  if (!sdk.capabilities.has('tasks.section')) throw new Error('当前画布不支持任务分区，请使用兼容的 Shotloom 桌面版');
  const [input] = await sdk.assets.inputs();
  if (!input) throw new Error('请选择一个图片节点');
  source = input;
  const blob = input.bytes
    ? new Blob([input.bytes], { type: input.mime || 'image/png' })
    : await fetch(input.dataUrl).then((response) => response.blob());
  const image = await createImageBitmap(blob);
  const width = image.width;
  const height = image.height;
  image.close();
  if (width * height > 16_777_216) throw new Error('图片分辨率过大，无法拆层（最多 1677 万像素）');
  preview.src = URL.createObjectURL(blob);
  preview.hidden = false;
  meta.hidden = true;
  meta.textContent = '';
  const models = await sdk.models.list();
  planners = models.planners || [];
  plannerSelect.replaceChildren(...planners.map((model, index) => new Option(model.name, String(index))));
  plannerSelect.value = planners.length ? '0' : '';
  loadEngines(models);
  updateReady();
} catch (error) {
  preview.hidden = true;
  meta.hidden = false;
  meta.textContent = '无法读取图片';
  setHint(String(error), true);
  start.disabled = true;
}

plannerSelect.onchange = updateReady;
engineSelect.onchange = updateReady;
start.onclick = async () => {
  if (!source) return;
  const engine = engines[Number(engineSelect.value)];
  const planner = currentPlanner();
  if (!engine || !planner) return;
  start.disabled = true;
  setHint('正在创建拆层任务…');
  try {
    await sdk.tasks.start({
      sourceId: source.id,
      section: {
        title: `AI 拆图层 · ${String(source.name || '图层').slice(0, 40)}`,
        label: '正在读取原图…',
        failureLabel: 'AI 拆分失败',
      },
      plannerModel: planner.id,
      prompt: String(prompt.value || '').trim(),
      userPrompt: String(prompt.value || '').trim(),
      ...(engine.type === 'layer'
        ? {
            layer: {
              key: engine.layer.key,
              connectionId: engine.layer.connectionId,
              modelId: engine.layer.modelId,
              modelName: engine.layer.modelName,
              title: engine.layer.title,
            },
          }
        : { imageModel: engine.model.id }),
    });
    sdk.ui.close();
  } catch (error) {
    setHint(String(error), true);
    start.disabled = false;
  }
};
