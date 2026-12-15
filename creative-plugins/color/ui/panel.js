import { connect } from './sdk.js';

const sdk = await connect();
const status = document.querySelector('[role=status]');
const canvas = document.querySelector('canvas');
const brush = canvas.getContext('2d');
const controls = [...document.querySelectorAll('input')];
const apply = document.querySelector('#apply');
document.body.style.color = sdk.ui.theme.text;
document.body.style.fontFamily = sdk.ui.theme.font;
try {
  const [source] = await sdk.assets.inputs();
  const image = await createImageBitmap(new Blob([source.bytes], { type: source.mime }));
  canvas.width = image.width;
  canvas.height = image.height;
  function draw() {
    const [brightness, contrast, saturation] = controls.map(control => {
      control.nextElementSibling.textContent = `${control.value}%`;
      return control.value;
    });
    brush.clearRect(0, 0, canvas.width, canvas.height);
    brush.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
    brush.drawImage(image, 0, 0);
  }
  draw();
  status.textContent = `${image.width} × ${image.height} · 保留原图`;
  document.querySelector('form').oninput = draw;
  document.querySelector('#reset').onclick = () => {
    document.querySelector('form').reset();
    draw();
  };
  apply.disabled = false;
  apply.onclick = async () => {
    apply.disabled = true;
    try {
      await sdk.assets.publish(canvas.toDataURL());
      sdk.ui.close();
    } catch (error) {
      status.textContent = String(error);
      apply.disabled = false;
    }
  };
} catch (error) { status.textContent = String(error); }
