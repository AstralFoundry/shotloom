import { connect } from './sdk.js';

const sdk = await connect();
const status = document.querySelector('[role=status]');
const canvas = document.querySelector('canvas');
const brush = canvas.getContext('2d');
const apply = document.querySelector('#apply');
document.body.style.color = sdk.ui.theme.text;
document.body.style.fontFamily = sdk.ui.theme.font;
try {
  const [source] = await sdk.assets.inputs();
  const image = await createImageBitmap(new Blob([source.bytes], { type: source.mime }));
  canvas.width = image.width;
  canvas.height = image.height;
  const fields = [
    ['brightness', '亮度'],
    ['contrast', '对比度'],
    ['saturation', '饱和度'],
  ].map(([name, label]) => ({ name, label, type: 'range', min: 0, max: 200, value: 100, unit: '%' }));
  function draw({ brightness, contrast, saturation }) {
    brush.clearRect(0, 0, canvas.width, canvas.height);
    brush.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
    brush.drawImage(image, 0, 0);
  }
  function reset() {
    const form = sdk.ui.form(document.querySelector('form'), fields, draw);
    draw(form.read());
  }
  reset();
  status.textContent = `${image.width} × ${image.height} · 保留原图`;
  document.querySelector('#reset').onclick = reset;
  apply.disabled = false;
  apply.onclick = async () => {
    apply.disabled = true;
    try {
      await sdk.tasks.start({ source, filter: brush.filter });
      sdk.ui.close();
    } catch (error) {
      status.textContent = String(error);
      apply.disabled = false;
    }
  };
} catch (error) {
  status.textContent = String(error);
}
