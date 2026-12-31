/**
 * 任务结论单一来源：一个任务能否重试、能否按厂商任务 ID 找回、能否不重新提交直接恢复，
 * 只在 `deriveTaskOutcome` 计算一次。界面与任务中心读取这个结论，不再各自用状态/文案猜。
 *
 * - `canRetry`：重新提交生成，可能再次计费；
 * - `canAdoptRemote`：提交阶段结果未知时，用厂商任务 ID 只查询/归档，不重新提交；
 * - `canRecover`：原任务已有可用结果或可恢复的归档/插件回执，直接取回，不重新提交。
 */

import { isActiveTaskStatus, RETRYABLE_TASK_STATUSES } from './TaskStatus';

export type TaskOutcomePhase = 'active' | 'succeeded' | 'failed' | 'cancelled' | 'none';

export type TaskOutcomeReason =
  | 'none'
  | 'active'
  | 'succeeded'
  | 'cancelled'
  | 'failed'
  | 'submission_uncertain'
  | 'historical_model'
  | 'retry_limit_reached'
  | 'processing_recoverable'
  | 'processing_failed'
  | 'adopt_remote'
  | 'recover_archive';

export type TaskOutcome = {
  phase: TaskOutcomePhase;
  canRetry: boolean;
  canAdoptRemote: boolean;
  canRecover: boolean;
  reason: TaskOutcomeReason;
};

export type TaskOutcomeTask = {
  status?: string;
  nodeId?: string;
  model?: string;
  error?: string;
  submissionUncertain?: boolean;
  /** 失败阶段由任务生命周期写入；缺省的历史任务才回退到错误文案判断。 */
  failurePhase?: string;
  remoteTaskId?: string;
  retryCount?: number;
  maxRetries?: number;
  archiveRecoveryCount?: number;
  requestPayload?: { processingContract?: unknown };
  result?: {
    archiveError?: string;
    archivedFiles?: unknown[];
    output?: unknown;
  } | null;
};

export const DEFAULT_MAX_RETRIES = 2;

/** 旧任务没有 failurePhase 时的兼容兜底；新任务用结构化 failurePhase 判定。 */
export const LEGACY_SUBMIT_STAGE_ERROR_PATTERN =
  /模型网络请求失败|error sending request|远程模型提交失败|提交失败|超时|timeout|timed out|remote model submission failed|model network request failed/i;

function normalizedInteger(value: unknown, fallback: number) {
  const next = Number(value);
  return Number.isFinite(next) && next >= 0 ? Math.round(next) : fallback;
}

function outcome(phase: TaskOutcomePhase, reason: TaskOutcomeReason, flags: Partial<TaskOutcome> = {}): TaskOutcome {
  return {
    phase,
    reason,
    canRetry: flags.canRetry ?? false,
    canAdoptRemote: flags.canAdoptRemote ?? false,
    canRecover: flags.canRecover ?? false,
  };
}

/** 历史任务用的是旧模型：不参与当前节点的失败展示与重试。 */
export function isHistoricalTaskModel(task: TaskOutcomeTask | null | undefined, currentModel?: string): boolean {
  return Boolean(task?.nodeId && task?.model && currentModel && currentModel !== task.model);
}

export function deriveTaskOutcome(
  task: TaskOutcomeTask | null | undefined,
  options: { currentModel?: string } = {},
): TaskOutcome {
  if (!task) return outcome('none', 'none');
  const status = String(task.status || '');
  if (status === 'completed') return outcome('succeeded', 'succeeded');
  if (isActiveTaskStatus(status)) return outcome('active', 'active');
  if (!RETRYABLE_TASK_STATUSES.has(status)) return outcome('none', 'none');

  const phase: TaskOutcomePhase = status === 'cancelled' ? 'cancelled' : 'failed';
  const historical = isHistoricalTaskModel(task, options.currentModel);
  const processing = Boolean(task.requestPayload?.processingContract);
  const processingRecoverable = Boolean(task.remoteTaskId || task.result?.archiveError);
  const archiveRecoverable = Boolean(
    task.result?.archiveError &&
      !(task.result?.archivedFiles || []).length &&
      task.result?.output &&
      Number(task.archiveRecoveryCount || 0) < 2,
  );

  const canRetry = processing
    ? processingRecoverable
    : task.submissionUncertain !== true &&
      !historical &&
      Number(task.retryCount || 0) < normalizedInteger(task.maxRetries, DEFAULT_MAX_RETRIES);

  const submitStage = task.failurePhase
    ? task.failurePhase === 'submit'
    : LEGACY_SUBMIT_STAGE_ERROR_PATTERN.test(String(task.error || ''));
  const canAdoptRemote = Boolean(
    !task.remoteTaskId && !historical && (task.submissionUncertain === true || submitStage),
  );

  const canRecover = Boolean((processing && processingRecoverable) || archiveRecoverable);

  let reason: TaskOutcomeReason = 'failed';
  if (processing) reason = canRecover ? 'processing_recoverable' : 'processing_failed';
  else if (task.submissionUncertain === true) reason = 'submission_uncertain';
  else if (historical) reason = 'historical_model';
  else if (canAdoptRemote) reason = 'adopt_remote';
  else if (canRecover) reason = 'recover_archive';
  else if (phase === 'cancelled') reason = 'cancelled';
  else if (!canRetry && Number(task.retryCount || 0) >= normalizedInteger(task.maxRetries, DEFAULT_MAX_RETRIES)) {
    reason = 'retry_limit_reached';
  }

  return outcome(phase, reason, { canRetry, canAdoptRemote, canRecover });
}
