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
const needsPlanner = () => currentEngine()?.type !== 'layer';
function updateReady() {
  const engine = currentEngine();
  const needsPlanning = needsPlanner();
  plannerSelect.disabled = !needsPlanning;
  const usable = Boolean(source) && Boolean(engine) && (!needsPlanning || plannerSelect.value !== '');
  start.disabled = !usable;
  if (!usable && !source) setHint('请选择一个图片节点', true);
  else if (!engine) setHint('没有可用的拆层模型，请在插件中心启用支持 AI 拆图层的模型插件，或配置支持参考图的生图模型', true);
  else if (needsPlanning && !plannerSelect.value) setHint('回退生图需要一个支持图片输入的规划模型，请在设置中配置', true);
  else setHint('');
}

function optionList(entries) {
  return entries.map((entry, index) => new Option(entry.label, String(index)));
}

function layerLabel(layer, layers) {
  const provider = layer.pluginName || layer.modelName || layer.title;
  const shared = layers.filter(candidate => (candidate.pluginName || candidate.modelName || candidate.title) === provider).length > 1;
  return shared && layer.modelName && layer.modelName !== provider ? `${provider} · ${layer.modelName}` : provider;
}

function loadEngines(models) {
  const layers = models.layers || [];
  engines = [
    ...layers.map(layer => ({ type: 'layer', layer, label: layerLabel(layer, layers) })),
    ...(models.images || []).map(model => ({ type: 'image', model, label: `回退生图 · ${model.name}` })),
  ];
  engineSelect.replaceChildren(...optionList(engines));
  const nativeIndex = engines.findIndex(entry => entry.type === 'layer');
  engineSelect.value = nativeIndex >= 0 ? String(nativeIndex) : (engines.length ? '0' : '');
}

try {
  const [input] = await sdk.assets.inputs();
  if (!input) throw new Error('请选择一个图片节点');
  source = input;
  const blob = input.bytes
    ? new Blob([input.bytes], { type: input.mime || 'image/png' })
    : await fetch(input.dataUrl).then(response => response.blob());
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
  const planner = planners[Number(plannerSelect.value)];
  if (!engine) return;
  if (engine.type === 'image' && !planner) return;
  start.disabled = true;
  setHint('正在创建拆层任务…');
  try {
    await sdk.tasks.start({
      source,
      section: {
        title: `AI 拆图层 · ${String(source.name || '图层').slice(0, 40)}`,
        label: 'AI 正在拆分', failureLabel: 'AI 拆分失败',
      },
      ...(engine.type === 'image' && planner ? { plannerModel: planner.id } : {}),
      prompt: prompt.value.trim(),
      ...(engine.type === 'layer'
        ? { layer: {
          key: engine.layer.key, connectionId: engine.layer.connectionId,
          modelId: engine.layer.modelId, modelName: engine.layer.modelName, title: engine.layer.title,
        } }
        : { imageModel: engine.model.id }),
    });
    sdk.ui.close();
  } catch (error) {
    setHint(String(error), true);
    start.disabled = false;
  }
};
