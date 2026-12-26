import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { creativeSessionCapabilities, missingCreativeCapabilities } from '../shared/creativeCapabilities.ts';

test('安装能力校验与当前会话能力按权限和入口分别计算', () => {
  const manifest = {
    entries: { task: 'task.html' },
    permissions: ['assets.read', 'assets.create'],
    capabilities: { required: ['tasks.receipt', 'models.invoke', 'custom.future'], optional: ['tasks.section'] },
  };
  assert.deepEqual(missingCreativeCapabilities(manifest), ['models.invoke', 'custom.future']);
  assert.deepEqual(creativeSessionCapabilities(manifest, 'panel', { selection: true }), [
    'assets.inputs',
    'assets.selection',
    'assets.publish',
    'media.read',
    'media.write',
    'tasks.start',
  ]);
  assert.deepEqual(creativeSessionCapabilities(manifest, 'task'), ['assets.inputs', 'tasks.receipt']);
});

test('任务完成等宿主回执，返回落盘错误并兼容旧宿主', async () => {
  const source = await readFile(new URL('../creative-plugins/sdk/index.js', import.meta.url), 'utf8');
  async function mockHost(capabilities) {
    const window = {
      parent: {},
      listen: undefined,
      addEventListener(_type, listener) {
        this.listen = listener;
      },
      removeEventListener() {
        this.listen = undefined;
      },
    };
    const messages = [];
    const port = {
      postMessage(message) {
        messages.push(message);
      },
    };
    const pending = runInNewContext(`${source.replaceAll('export function ', 'function ')}\nconnect();`, {
      window,
      setTimeout,
      clearTimeout,
      crypto,
      Blob,
    });
    window.listen({
      source: window.parent,
      origin: 'shotloom://app',
      ports: [port],
      data: { type: 'shotloom:connect', api: capabilities ? 2 : 1, capabilities, task: { id: 'task' } },
    });
    return { sdk: await pending, port, messages };
  }
  const { sdk, port, messages } = await mockHost(['tasks.receipt']);
  const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
  let settled = false;
  const completion = sdk.task.complete(dataUrl).then((receipt) => {
    settled = true;
    return receipt;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  port.onmessage({ data: { id: messages[0].id, result: { taskId: 'task', output: 'saved' } } });
  assert.equal((await completion).output, 'saved');
  assert.equal(messages[1].method, 'task.receiptAck');

  const failed = sdk.task.complete(dataUrl);
  const rejection = assert.rejects(failed, { code: 'OPERATION_FAILED', message: 'disk full' });
  await new Promise((resolve) => setImmediate(resolve));
  port.onmessage({ data: { id: messages[2].id, error: 'disk full', code: 'OPERATION_FAILED' } });
  await rejection;

  const legacy = await mockHost();
  assert.equal(legacy.sdk.capabilities.has('tasks.receipt'), false);
  assert.equal(await legacy.sdk.task.complete(dataUrl), undefined);
  assert.equal(legacy.messages[0].id, undefined);
});
