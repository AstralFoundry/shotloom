import { connect } from './sdk.js';

const find = (selector) => document.querySelector(selector);
const canvas = find('canvas');
const context = canvas.getContext('2d');
const status = find('output');
const opacity = find('input');
const publish = find('#publish');
const layers = [];
let selected;
let drag;
let revision;
let epoch = 0;
let writes = Promise.resolve();
const sdk = await connect();
const workspace = sdk.ui.surface === 'workspace';
if (sdk.ui.canExpand || workspace) {
  const toggle = find('#expand');
  toggle.hidden = false;
  toggle.textContent = workspace ? '返回画布' : '展开';
  toggle.onclick = async () => {
    toggle.disabled = true;
    try {
      await writes;
      if (workspace) sdk.ui.close();
      else await sdk.ui.expand();
    } catch (error) {
      fail(error);
    } finally {
      toggle.disabled = false;
    }
  };
}

function fail(error) {
  status.textContent = String(error);
}
function resize() {
  const container = find('section');
  const scale = Math.max(
    0,
    Math.min((container.clientWidth - 24) / canvas.width, (container.clientHeight - 24) / canvas.height),
  );
  canvas.style.width = `${canvas.width * scale}px`;
  canvas.style.height = `${canvas.height * scale}px`;
}
new ResizeObserver(resize).observe(find('section'));

function draw() {
  context.clearRect(0, 0, canvas.width, canvas.height);
  for (const layer of layers) {
    context.globalAlpha = layer.alpha;
    context.drawImage(layer.image, layer.left, layer.top);
  }
}

function render() {
  canvas.hidden = !selected;
  find('section span').hidden = Boolean(selected);
  opacity.disabled = publish.disabled = find('#reset').disabled = !selected;
  find('#up').disabled = !selected || selected === layers.at(-1);
  find('#down').disabled = !selected || selected === layers[0];
  opacity.value = (selected?.alpha ?? 1) * 100;
  find('aside').replaceChildren(
    ...layers
      .slice()
      .reverse()
      .map((layer) => {
        const button = document.createElement('button');
        button.textContent = button.title = layer.name;
        button.setAttribute('aria-pressed', String(selected === layer));
        button.onclick = () => {
          selected = layer;
          render();
        };
        return button;
      }),
  );
  resize();
  draw();
}

function save() {
  const state = { layers: layers.map(({ id, alpha, left, top }) => ({ id, alpha, left, top })) };
  status.textContent = '保存中…';
  writes = writes
    .catch(() => {})
    .then(async () => {
      revision = await sdk.project.save(state, revision);
      status.textContent = '已保存';
    });
  writes.catch(fail);
}

async function load() {
  const generation = ++epoch;
  await writes.catch(() => {});
  const [documentState, assets] = await Promise.all([sdk.project.load(), sdk.assets.inputs()]);
  const saved = documentState.state?.layers ?? [];
  const incoming = await Promise.all(
    assets.map(async (asset) => {
      const image = new Image();
      image.src = asset.dataUrl;
      await image.decode();
      const index = saved.findIndex((item) => item.id === asset.id);
      return {
        id: asset.id,
        name: asset.name,
        image,
        left: 0,
        top: 0,
        alpha: 1,
        ...saved[index],
        order: index < 0 ? saved.length : index,
      };
    }),
  );
  if (generation !== epoch) return;
  revision = documentState.revision;
  writes = Promise.resolve();
  canvas.width = assets.length ? incoming[0].image.width : 1;
  canvas.height = assets.length ? incoming[0].image.height : 1;
  layers.splice(0, layers.length, ...incoming.sort((first, second) => first.order - second.order));
  selected = layers.find((layer) => layer.id === selected?.id) ?? layers.at(-1);
  status.textContent = `${layers.length} 个图层`;
  render();
  if (
    layers.length &&
    (saved.length !== layers.length || layers.some((layer) => !saved.some((item) => item.id === layer.id)))
  )
    save();
}

canvas.onpointerdown = (event) => {
  canvas.setPointerCapture(event.pointerId);
  drag = { startX: event.clientX, startY: event.clientY, left: selected.left, top: selected.top };
};
canvas.onpointermove = (event) => {
  if (!drag) return;
  selected.left = Math.round(drag.left + ((event.clientX - drag.startX) * canvas.width) / canvas.clientWidth);
  selected.top = Math.round(drag.top + ((event.clientY - drag.startY) * canvas.height) / canvas.clientHeight);
  draw();
};
canvas.onlostpointercapture = () => {
  drag = null;
  save();
};
opacity.oninput = () => {
  selected.alpha = Number(opacity.value) / 100;
  draw();
};
opacity.onchange = save;
for (const [selector, direction] of [
  ['#up', 1],
  ['#down', -1],
]) {
  find(selector).onclick = () => {
    const index = layers.indexOf(selected);
    layers.splice(index, 1);
    layers.splice(index + direction, 0, selected);
    render();
    save();
  };
}
find('#reset').onclick = () => {
  selected.left = Math.round((canvas.width - selected.image.width) / 2);
  selected.top = Math.round((canvas.height - selected.image.height) / 2);
  draw();
  save();
};
publish.onclick = async () => {
  publish.disabled = true;
  try {
    await writes;
    await sdk.assets.publish(canvas.toDataURL());
    status.textContent = '已添加到画布';
  } catch (error) {
    fail(error);
  } finally {
    publish.disabled = !selected;
  }
};
sdk.assets.onChange(() => load().catch(fail));
load().catch(fail);
