import { connect } from './sdk.js';

const status = document.querySelector('[role=status]');
const start = document.querySelector('button');
const title = '素材联系表';

try {
  const context = await connect();
  const { assets, capabilities } = context;
  if ('task' in context) {
    const { task } = context;
    try {
      const images = (await assets.selection()).filter((input) => input.type === 'image' && input.bytes);
      if (!images.length) throw new Error('没有可用的本地图片');
      const size = 180;
      const columns = Math.min(images.length, 6);
      const canvas = document.createElement('canvas');
      canvas.width = columns * size;
      canvas.height = Math.ceil(images.length / columns) * size;
      const graphics = canvas.getContext('2d');
      graphics.fillStyle = '#222';
      graphics.fillRect(0, 0, canvas.width, canvas.height);
      for (const [index, { bytes, mime }] of images.entries()) {
        const image = await createImageBitmap(new Blob([bytes], { type: mime }));
        const scale = Math.min((size - 12) / image.width, (size - 12) / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        graphics.drawImage(
          image,
          (index % columns) * size + (size - width) / 2,
          Math.floor(index / columns) * size + (size - height) / 2,
          width,
          height,
        );
        image.close();
        task.progress((index + 1) / images.length);
      }
      await task.completeGroup(title, [canvas.toDataURL('image/png')]);
    } catch (error) {
      task.fail(error);
    }
  } else {
    status.textContent = '在画布选中一张或多张本地图片，再点击生成。';
    start.hidden = false;
    start.onclick = async () => {
      start.disabled = true;
      try {
        await context.tasks.start(
          capabilities.has('tasks.section')
            ? { section: { title, label: '正在生成联系表', failureLabel: '联系表生成失败' } }
            : {},
        );
        context.ui.close();
      } catch (error) {
        status.textContent = error.message;
        start.disabled = false;
      }
    };
  }
} catch (error) {
  status.textContent = error.message;
}
