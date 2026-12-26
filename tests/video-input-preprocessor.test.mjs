import assert from 'node:assert/strict';

import test from 'node:test';
import { readSource } from './helpers/sourceContract.mjs';

const taskService = readSource('renderer/src/services/modelTaskService.ts');

test('视频任务直接提交用户连接或上传的原始图片输入', () => {
  assert.doesNotMatch(taskService, /preprocessVideoModelInputs|videoInputPreprocessing/);
  assert.doesNotMatch(taskService, /applyColoredPencil|colored.?pencil|彩铅/i);
  // 原始模型输入只经过对象存储上传替换公网地址，不交给任何视频预处理。
  assert.match(taskService, /withObjectStorageInputs\(contract, payload\.modelInputs\)/);
  assert.match(taskService, /modelInputs,/);
  assert.ok(
    taskService.indexOf('const contract = requireModelContract(payload)') <
      taskService.indexOf('adapter.compileRequest(context)'),
  );
});

test('自动视频输入预处理模块已移除，手动彩铅不进入生成任务入口', () => {
  assert.doesNotMatch(taskService, /videoInputPreprocessor/);
  assert.doesNotMatch(taskService, /mimeType:\s*['"]image\/png['"]/);
  assert.doesNotMatch(taskService, /remoteUrl:\s*['"]{2}/);
});
