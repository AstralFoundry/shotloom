/**
 * 生成失败归类：把上游 HTTP 状态、错误码与错误正文收敛成稳定的类目、是否值得重新提交与下一步提示键。
 *
 * 这是渲染进程唯一的归类器；任务失败时计算一次并随 `task.errorCategory` 保存，
 * 后续读取任务不再按保存后的中文文案重新猜测。类目词表与测试夹具保持一致。
 */

export const GENERATION_ERROR_CATEGORIES = [
  'auth',
  'permission',
  'quota_user',
  'moderation_input',
  'moderation_reference',
  'invalid_params',
  'context_too_long',
  'input_too_large',
  'model_missing',
  'throttled',
  'concurrency',
  'provider_unavailable',
  'network',
  'timeout',
  'submission_uncertain',
  'async_failed',
  'cancelled',
  'download_failed',
  'malformed_response',
  'unknown',
] as const;

export type GenerationErrorCategory = (typeof GENERATION_ERROR_CATEGORIES)[number];

export type GenerationErrorNextStepKey = `generationError.nextStep.${GenerationErrorCategory}`;

export type GenerationErrorInput = {
  status?: number | null;
  code?: string | null;
  message?: string | null;
  /** 失败发生在哪个阶段：submit 阶段网络/超时无法确认请求是否已被上游接单。 */
  phase?: 'submit' | 'poll' | null;
};

export type GenerationErrorInfo = {
  category: GenerationErrorCategory;
  /** 仅供参考：是否值得在修正后重新提交；最终是否允许重试仍由 TaskOutcome 决定。 */
  retryable: boolean;
  nextStepKey: GenerationErrorNextStepKey;
};

const RETRYABLE_CATEGORIES: ReadonlySet<GenerationErrorCategory> = new Set([
  'throttled',
  'concurrency',
  'provider_unavailable',
  'network',
]);

function info(category: GenerationErrorCategory): GenerationErrorInfo {
  return {
    category,
    retryable: RETRYABLE_CATEGORIES.has(category),
    nextStepKey: `generationError.nextStep.${category}`,
  };
}

function matches(patterns: RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

/** 从结构化状态/错误码和脱敏后的正文归类，优先使用结构化信号，不把正文里的数字当 HTTP 状态。 */
export function classifyGenerationError(input: GenerationErrorInput = {}): GenerationErrorInfo {
  const status = Number(input.status);
  const code = String(input.code || '').trim();
  const message = String(input.message || '');
  const lowerCode = code.toLowerCase();
  const lower = message.toLowerCase();
  const phase = input.phase || null;

  if (phase === 'submit' && matches([/submission[_ ]unknown/, /提交结果尚未确认/], lower)) {
    return info('submission_uncertain');
  }
  if (
    matches([/cancelled|canceled|abort/], lowerCode) ||
    /cancel(?:led|ed)?|abort|任务取消|已取消|取消生成/.test(lower)
  ) {
    return info('cancelled');
  }
  if (matches([/submission[_ ]unknown/], lowerCode) || matches([/submission[_ ]unknown/, /提交结果尚未确认/], lower)) {
    return info('submission_uncertain');
  }
  if (
    matches([/invalid_api_key|unauthorized|authentication/], lowerCode) ||
    status === 401 ||
    matches([/invalid api key|unauthori[sz]ed|api key|鉴权失败|身份验证|认证失败/], lower)
  ) {
    return info('auth');
  }
  if (
    matches([/permission_denied|forbidden/], lowerCode) ||
    status === 403 ||
    matches([/permission denied|forbidden|无权限|权限不足|禁止访问/], lower)
  ) {
    return info('permission');
  }
  if (
    matches([/insufficient_user_quota|insufficient_quota|quota|billing|arrearage/], lowerCode) ||
    matches(
      [/余额不足|额度不足|欠费|insufficient_quota|insufficient_user_quota|quota|billing_hard_limit|arrearage/],
      lower,
    )
  ) {
    return info('quota_user');
  }
  if (
    matches([/privacyinformation|deepfake|inputsensitiv/], lowerCode) ||
    matches(
      [
        /(?:input image|input video|input audio|参考图片|参考图|参考视频|参考素材)[^\n]{0,24}(?:审核|sensitive|policy|content)/,
        /privacyinformation|deepfake/,
      ],
      lower,
    )
  ) {
    return info('moderation_reference');
  }
  if (
    matches([/content_policy|sensitive_words|moderation/], lowerCode) ||
    matches(
      [
        /content_policy|content policy|sensitive_words|sensitive content|moderation|审核未通过|内容审核|敏感词|内容安全/,
      ],
      lower,
    )
  ) {
    return info('moderation_input');
  }
  if (
    matches([/context_length_exceeded|context_too_long/], lowerCode) ||
    matches(
      [/context_length|context window|maximum context length|too many tokens|上下文.{0,8}(?:过长|超限|超出|太长)/],
      lower,
    )
  ) {
    return info('context_too_long');
  }
  if (
    matches([/payload_too_large/], lowerCode) ||
    status === 413 ||
    matches([/request entity too large|too large|文件过大|体积过大|超过.{0,8}大小限制/], lower)
  ) {
    return info('input_too_large');
  }
  if (
    matches([/model_not_found/], lowerCode) ||
    status === 404 ||
    matches([/model[^\n]{0,16}not found|模型不存在|unknown model/], lower)
  ) {
    return info('model_missing');
  }
  if (
    matches([/rate_limit|too_many_requests/], lowerCode) ||
    status === 429 ||
    matches([/rate limit|too many requests|请求频繁|限流|requests per minute|\brpm\b|\btpm\b/], lower)
  ) {
    return info('throttled');
  }
  if (matches([/concurrency/], lowerCode) || matches([/concurrency|并发(?:数|上限|超限|限制)|inflight|槽位/], lower)) {
    return info('concurrency');
  }
  if (
    status === 400 ||
    status === 422 ||
    matches([/invalid_request|invalid_param|validation/], lowerCode) ||
    matches([/invalid_request|invalid param|bad request|参数不合法|参数错误|参数无效|格式错误|不支持.{0,8}格式/], lower)
  ) {
    return info('invalid_params');
  }
  if (
    status >= 500 ||
    matches([/bad gateway|service unavailable|overloaded|网关|服务不可用|上游超时/], lower) ||
    /\b50[0234]\b/.test(lower)
  ) {
    return info('provider_unavailable');
  }
  if (
    status === 408 ||
    status === 524 ||
    matches([/timeout|timed out/], lowerCode) ||
    matches([/timeout|timed out|生成超时|请求超时|超时/], lower)
  ) {
    if (phase === 'submit') return info('submission_uncertain');
    return info('timeout');
  }
  if (matches([/下载失败|归档失败|生成结果读取失败|download failed/], lower)) {
    return info('download_failed');
  }
  if (
    matches([/network|econn|dns|socket/], lowerCode) ||
    matches(
      [
        /error sending request|network request failed|模型网络请求失败|fetch failed|connection (?:failed|refused|reset)|socket closed|网络请求失败|网络连接失败|连接失败/,
      ],
      lower,
    )
  ) {
    if (phase === 'submit') return info('submission_uncertain');
    return info('network');
  }
  if (
    matches([/malformed|parse_error/], lowerCode) ||
    matches([/malformed|unexpected token|not valid json|non-json|响应格式|非\s*json|返回了\s*html/], lower)
  ) {
    return info('malformed_response');
  }
  if (
    matches([/remote.?task.*fail|async.?failed|task.?failed/], lowerCode) ||
    /task failed|生成失败|任务失败/.test(lower)
  ) {
    return info('async_failed');
  }
  return info('unknown');
}
