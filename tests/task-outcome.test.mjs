import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

let env;
let taskOutcome;

before(async () => {
  env = await createRendererEnv({ storage: new Map(), realTimers: true });
  taskOutcome = await env.load('domain/tasks/TaskOutcome');
});

after(async () => {
  await env?.dispose();
});

test('完成、运行中与未开始任务不提供重试或找回', () => {
  assert.deepEqual(taskOutcome.deriveTaskOutcome({ status: 'completed' }), {
    phase: 'succeeded',
    reason: 'succeeded',
    canRetry: false,
    canAdoptRemote: false,
    canRecover: false,
  });
  assert.equal(taskOutcome.deriveTaskOutcome({ status: 'running' }).phase, 'active');
  assert.equal(taskOutcome.deriveTaskOutcome({ status: 'idle' }).reason, 'none');
  assert.equal(taskOutcome.deriveTaskOutcome(null).reason, 'none');
});

test('普通失败按重试次数决定能否重新提交', () => {
  const retryable = taskOutcome.deriveTaskOutcome({ status: 'failed', retryCount: 0, maxRetries: 2 });
  assert.equal(retryable.canRetry, true);
  assert.equal(retryable.reason, 'failed');

  const exhausted = taskOutcome.deriveTaskOutcome({ status: 'failed', retryCount: 2, maxRetries: 2 });
  assert.equal(exhausted.canRetry, false);
  assert.equal(exhausted.reason, 'retry_limit_reached');
});

test('提交结果未知时禁止重试，只允许按厂商任务 ID 找回', () => {
  const uncertain = taskOutcome.deriveTaskOutcome({ status: 'error', submissionUncertain: true });
  assert.equal(uncertain.canRetry, false);
  assert.equal(uncertain.canAdoptRemote, true);
  assert.equal(uncertain.reason, 'submission_uncertain');
});

test('新任务按结构化 failurePhase 判定，不再被错误文案里的“超时”误导', () => {
  const submitFailed = taskOutcome.deriveTaskOutcome({ status: 'error', failurePhase: 'submit' });
  assert.equal(submitFailed.canAdoptRemote, true);
  assert.equal(submitFailed.reason, 'adopt_remote');

  const pollFailed = taskOutcome.deriveTaskOutcome({
    status: 'error',
    failurePhase: 'poll',
    error: 'Generation timed out (15000ms)',
  });
  assert.equal(pollFailed.canAdoptRemote, false);

  const legacy = taskOutcome.deriveTaskOutcome({ status: 'error', error: 'Generation timed out (15000ms)' });
  assert.equal(legacy.canAdoptRemote, true);
});

test('旧模型任务不提供重试与找回', () => {
  const historical = taskOutcome.deriveTaskOutcome(
    { status: 'error', nodeId: 'node-1', model: 'model-a', failurePhase: 'submit' },
    { currentModel: 'model-b' },
  );
  assert.equal(historical.canRetry, false);
  assert.equal(historical.canAdoptRemote, false);
  assert.equal(historical.reason, 'historical_model');
});

test('插件处理任务不重新提交，只恢复原任务', () => {
  const recoverable = taskOutcome.deriveTaskOutcome({
    status: 'error',
    remoteTaskId: 'remote-1',
    requestPayload: { processingContract: {} },
  });
  assert.equal(recoverable.canRetry, true);
  assert.equal(recoverable.canRecover, true);
  assert.equal(recoverable.reason, 'processing_recoverable');

  const failed = taskOutcome.deriveTaskOutcome({ status: 'error', requestPayload: { processingContract: {} } });
  assert.equal(failed.canRetry, false);
  assert.equal(failed.canRecover, false);
  assert.equal(failed.reason, 'processing_failed');
});

test('归档失败的已有结果可直接恢复', () => {
  const archive = taskOutcome.deriveTaskOutcome({
    status: 'failed',
    retryCount: 0,
    maxRetries: 2,
    result: { archiveError: 'disk full', output: { url: 'https://example.test/result.png' } },
  });
  assert.equal(archive.canRecover, true);
  assert.equal(archive.reason, 'recover_archive');
});
