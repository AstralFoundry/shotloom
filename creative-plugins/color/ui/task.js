import { connect } from './sdk.js';

const { task } = await connect();
try {
  const { source, filter } = task.input;
  const image = await createImageBitmap(new Blob([source.bytes], { type: source.mime }));
  task.progress(0.3);
  const canvas = new OffscreenCanvas(image.width, image.height);
  const brush = canvas.getContext('2d');
  brush.filter = filter;
  brush.drawImage(image, 0, 0);
  image.close();
  task.progress(0.7);
  await task.complete(await canvas.convertToBlob());
} catch (error) {
  task.fail(error);
}
