/**
 * 视频提示词超长时的自动精简。
 *
 * 复用现有文本模型契约与厂商适配器，不创建画布任务。最多尝试两次：每次把完整提示词
 * 与上限交给文本模型精简，再做客观校验（台词、时间码、参考编号与字符上限）；不截断原文，
 * 精简后仍超限就如实返回失败，由调用方决定是否手动重写。
 */

import { resolveModelRuntimeContract } from '@/domain/catalog/ModelCatalog';
import { getProviderAdapter } from '@/domain/provider/adapters';
import {
  buildVideoCondenseInstruction,
  normalizeVideoPrompt,
  parseVideoCondenseResult,
  validateVideoPrompt,
  type VideoPromptReferenceCounts,
} from '@/domain/graph/VideoPromptDraft';
import { extractGeneratedText } from '@/utils/generatedOutputParsing';
import { getModelCredentialStatus, settingsStore } from '@/store/settingsStore';

type AnyRecord = Record<string, any>;

export interface CondenseVideoPromptInput {
  prompt: string;
  maxChars: number;
  model?: string;
  signal?: AbortSignal;
  shots?: Array<{ shotNumber?: number; dialogue?: string }>;
  referenceCounts?: VideoPromptReferenceCounts;
  durationSeconds?: number;
  maxAttempts?: number;
}

export interface CondenseVideoPromptResult {
  prompt: string;
  chars: number;
  maxChars: number;
  attempts: number;
  ok: boolean;
  issues: string[];
}

export async function condenseVideoPrompt(input: CondenseVideoPromptInput): Promise<CondenseVideoPromptResult> {
  const maxChars = Number(input.maxChars) > 0 ? Math.round(Number(input.maxChars)) : 0;
  if (!maxChars) throw new Error('videoPromptCondense.noLimit');
  let current = normalizeVideoPrompt(input.prompt);
  if (!current) throw new Error('videoPromptCondense.empty');
  const validationInput = () => ({
    prompt: current,
    ...(input.shots ? { shots: input.shots } : {}),
    ...(input.referenceCounts ? { referenceCounts: input.referenceCounts } : {}),
    ...(input.durationSeconds ? { durationSeconds: input.durationSeconds } : {}),
    maxChars,
  });
  let validation = validateVideoPrompt(validationInput());
  if (validation.ok) {
    return { prompt: current, chars: current.length, maxChars, attempts: 0, ok: true, issues: [] };
  }

  const model = String(input.model || settingsStore.agentPreferredTextModel || '').trim();
  if (!model) throw new Error('videoPromptCondense.noModel');
  const credential = getModelCredentialStatus(model);
  if (!credential.available) throw new Error('videoPromptCondense.noCredential');
  const contract = resolveModelRuntimeContract('textGeneration', model);
  if (!contract) throw new Error('videoPromptCondense.noContract');
  const adapter = getProviderAdapter(contract.provider, contract.pluginRef);
  const limit = Math.max(1, Math.min(2, Math.round(Number(input.maxAttempts) || 2)));

  let attempts = 0;
  for (let attempt = 1; attempt <= limit; attempt += 1) {
    attempts = attempt;
    const instruction = buildVideoCondenseInstruction(current, maxChars);
    const compiled = adapter.compileRequest({
      taskType: 'textGeneration',
      model,
      prompt: `${instruction.system}\n\n${instruction.user}`,
      modelContract: contract,
      params: {},
      signal: input.signal ?? new AbortController().signal,
      timeoutMs: 120000,
    });
    const task = await adapter.submit(compiled);
    if (task.status === 'failed') throw new Error(task.error || 'videoPromptCondense.failed');
    const text =
      extractGeneratedText(task.result) ||
      extractGeneratedText((task.result as AnyRecord)?.raw) ||
      extractGeneratedText(task.raw);
    const candidate = parseVideoCondenseResult(text || '');
    if (!candidate) continue;
    current = candidate;
    validation = validateVideoPrompt(validationInput());
    if (validation.ok) break;
  }
  return {
    prompt: current,
    chars: current.length,
    maxChars,
    attempts,
    ok: validation.ok,
    issues: validation.issues.map((issue) => issue.message),
  };
}
