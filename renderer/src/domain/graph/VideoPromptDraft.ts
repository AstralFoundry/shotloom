import { t } from '../../i18n/index.ts';
import { defaultPromptMaxChars } from '../catalog/ModelCatalog.ts';

/**
 * 视频提示词素材稿与客观校验。
 *
 * 素材稿把分镜行的镜头时间码、逐字台词、镜内动作、真实参考素材标签和上镜承接
 * 编译成一份确定性文本，供 Agent 或文本模型撰写最终提示词；校验只检查可以客观
 * 核对的事实（台词是否逐字保留、引用是否超出真实输入、时间码是否覆盖、篇幅是否
 * 超过模型上限），不判断写作质量或创作语义。
 */

export const DEFAULT_VIDEO_PROMPT_MAX_CHARS = defaultPromptMaxChars('videoGeneration');

export interface VideoPromptShotInput {
  shotNumber: number;
  durationSeconds: number;
  plot?: string;
  shotSize?: string;
  camera?: string;
  motion?: string;
  imagePrompt?: string;
  videoPrompt?: string;
  dialogue?: string;
  sound?: string;
  characters?: string;
  negativePrompt?: string;
}

export interface VideoPromptReferenceInput {
  /** 本次请求实际编译出的引用标签，例如 @图片1 / @视频1 / @音频1 */
  label: string;
  title: string;
  /** 槽位、角色或主体卡名称等可核对信息 */
  detail?: string;
}

export interface VideoPromptDraftInput {
  title?: string;
  aspectRatio?: string;
  generateAudio?: boolean;
  soundMode?: string;
  style?: string;
  worldDirection?: string;
  shots: VideoPromptShotInput[];
  references?: VideoPromptReferenceInput[];
  /** 上一镜段尾的文字记录，只陈述已发生事实 */
  previousEnding?: string;
}

/** 素材稿超出模型上限时按固定顺序省略的可选字段；时间码、台词与承接记录始终保留。 */
const DRAFT_OPTIONAL_FIELDS: Array<keyof VideoPromptShotInput> = [
  'negativePrompt',
  'sound',
  'characters',
  'imagePrompt',
  'motion',
  'camera',
  'shotSize',
];

export interface VideoPromptDraftBudget {
  draft: string;
  chars: number;
  maxChars: number;
  /** 为满足上限而省略的可选字段 */
  omitted: string[];
}

/** 给运行时注入的参考素材清单、主体卡与上游文本留出余量后的素材稿预算。 */
export function videoPromptDraftBudget(maxChars: number): number {
  const limit = Number(maxChars) > 0 ? Math.round(Number(maxChars)) : 0;
  if (!limit) return 0;
  const reserve = Math.min(800, Math.floor(limit * 0.15));
  return Math.max(400, limit - reserve);
}

export interface VideoPromptTimelineShot {
  shotNumber: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
}

export function videoPromptTimeline(shots: Array<{ shotNumber?: number; durationSeconds?: number }>): {
  shots: VideoPromptTimelineShot[];
  totalSeconds: number;
} {
  let cursor = 0;
  const timeline = shots.map((shot, index) => {
    const duration = Math.max(0, Number(shot.durationSeconds) || 0);
    const start = cursor;
    cursor += duration;
    return {
      shotNumber: Number(shot.shotNumber) > 0 ? Number(shot.shotNumber) : index + 1,
      startSeconds: start,
      endSeconds: cursor,
      durationSeconds: duration,
    };
  });
  return { shots: timeline, totalSeconds: cursor };
}

export function formatShotClock(seconds: number): string {
  return Math.max(0, Number(seconds) || 0)
    .toFixed(2)
    .padStart(5, '0');
}

export function formatShotSeconds(seconds: number): string {
  const value = Math.round((Number(seconds) || 0) * 100) / 100;
  return String(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function soundLabel(input: VideoPromptDraftInput): string {
  if (input.generateAudio === false || input.soundMode === 'silent') return '静音画面（只生成口型与表演）';
  return '同期声与镜头声音字段';
}

/** 单个镜头的客观文字记录，可用作下一镜的承接记录。 */
export function compileVideoPromptShotRecord(shot: VideoPromptShotInput): string {
  const lines = [
    text(shot.shotSize) ? `景别：${text(shot.shotSize)}` : '',
    text(shot.camera) ? `机位：${text(shot.camera)}` : '',
    text(shot.motion) ? `运动：${text(shot.motion)}` : '',
    text(shot.plot) ? `画面：${text(shot.plot)}` : '',
    text(shot.imagePrompt) ? `起幅：${text(shot.imagePrompt)}` : '',
    text(shot.videoPrompt) ? `动作：${text(shot.videoPrompt)}` : '',
    text(shot.characters) ? `角色：${text(shot.characters)}` : '',
    text(shot.dialogue) ? `台词：${text(shot.dialogue)}` : '',
    text(shot.sound) ? `声音：${text(shot.sound)}` : '',
  ].filter(Boolean);
  return lines.join('\n');
}

/** 把分镜行与真实输入编译成确定性素材稿；不改写原文，不补造未提供的镜头事实。 */
export function compileVideoPromptDraft(input: VideoPromptDraftInput): string {
  const shots = Array.isArray(input.shots) ? input.shots : [];
  const { shots: timeline, totalSeconds } = videoPromptTimeline(shots);
  const title = text(input.title) || '未命名视频';
  const lines: string[] = [`# 视频提示词素材稿：${title}`];
  const params = [
    `${formatShotSeconds(totalSeconds)}秒`,
    text(input.aspectRatio),
    shots.length ? `${shots.length}个镜头` : '',
    soundLabel(input),
  ].filter(Boolean);
  lines.push(`参数：${params.join('｜')}`);
  if (text(input.style)) lines.push(`画风：${text(input.style)}`);
  if (text(input.worldDirection)) lines.push(`创作设定：${text(input.worldDirection)}`);
  lines.push('');
  const references = Array.isArray(input.references) ? input.references : [];
  lines.push('【参考素材职责】');
  if (references.length) {
    for (const reference of references) {
      const detail = text(reference.detail);
      lines.push(
        `- ${text(reference.label)}：${text(reference.title) || '未命名素材'}${detail ? `（${detail}）` : ''}`,
      );
    }
    lines.push('正文只能使用上述真实编号；每个编号写清锁定项与不继承项，不得补造编号。');
  } else {
    lines.push('本请求没有真实媒体输入，正文不得写 @图片N / @视频N / @音频N。');
  }
  if (text(input.previousEnding)) {
    lines.push('');
    lines.push('【上镜段尾承接】');
    lines.push(text(input.previousEnding));
  }
  lines.push('');
  lines.push('【镜头时间线】');
  timeline.forEach((entry, index) => {
    const shot = shots[index]!;
    lines.push(
      `【${formatShotClock(entry.startSeconds)}—${formatShotClock(entry.endSeconds)}秒｜镜头 ${entry.shotNumber}｜${formatShotSeconds(entry.durationSeconds)}秒】`,
    );
    if (text(shot.shotSize)) lines.push(`景别：${text(shot.shotSize)}`);
    if (text(shot.camera)) lines.push(`机位：${text(shot.camera)}`);
    if (text(shot.motion)) lines.push(`运动：${text(shot.motion)}`);
    if (text(shot.characters)) lines.push(`出场角色：${text(shot.characters)}`);
    if (text(shot.plot)) lines.push(`画面：${text(shot.plot)}`);
    if (text(shot.imagePrompt)) lines.push(`起幅：${text(shot.imagePrompt)}`);
    if (text(shot.videoPrompt)) lines.push(`视频动作：${text(shot.videoPrompt)}`);
    if (text(shot.dialogue)) lines.push(`台词/旁白（逐字保留，不得改写）：${text(shot.dialogue)}`);
    if (text(shot.sound)) lines.push(`声音：${text(shot.sound)}`);
    if (text(shot.negativePrompt)) lines.push(`避免：${text(shot.negativePrompt)}`);
    if (index < timeline.length - 1) lines.push('');
  });
  lines.push('');
  lines.push(
    `【时长核对】镜头时间码从 0.00 秒连续覆盖到 ${formatShotClock(totalSeconds)} 秒，合计 ${formatShotSeconds(totalSeconds)} 秒；正文时间码必须与参数行时长一致。`,
  );
  return lines.join('\n').trim();
}

/**
 * 在字符预算内编译素材稿：优先省略最低优先级的可选描述字段，始终保留时间码、
 * 定稿台词、已发送参考标签与上镜承接，不做破坏内容的截断。
 */
export function compileVideoPromptDraftWithBudget(
  input: VideoPromptDraftInput,
  maxChars: number,
): VideoPromptDraftBudget {
  const limit = Number(maxChars) > 0 ? Math.round(Number(maxChars)) : 0;
  const omitted: string[] = [];
  let draft = compileVideoPromptDraft(input);
  if (!limit || draft.length <= limit) {
    return { draft, chars: draft.length, maxChars: limit, omitted };
  }
  const shots = input.shots.map((shot) => ({ ...shot }));
  const fieldLabels: Record<string, string> = {
    negativePrompt: '避免',
    sound: '声音',
    characters: '出场角色',
    imagePrompt: '起幅',
    motion: '运动',
    camera: '机位',
    shotSize: '景别',
  };
  for (const field of DRAFT_OPTIONAL_FIELDS) {
    if (!shots.some((shot) => text(shot[field]))) continue;
    for (const shot of shots) delete shot[field];
    omitted.push(fieldLabels[field] || field);
    draft = compileVideoPromptDraft({ ...input, shots });
    if (draft.length <= limit) break;
  }
  return { draft, chars: draft.length, maxChars: limit, omitted };
}

export type VideoPromptIssueCode =
  | 'code_fence'
  | 'external_placeholder'
  | 'reference_out_of_range'
  | 'dialogue_missing'
  | 'timeline_start'
  | 'timeline_gap'
  | 'timeline_end'
  | 'over_budget';

export interface VideoPromptIssue {
  code: VideoPromptIssueCode;
  message: string;
}

export interface VideoPromptReferenceCounts {
  image?: number;
  video?: number;
  audio?: number;
}

export interface VideoPromptValidationInput {
  prompt: string;
  /** 需要逐字保留台词的镜头行；按镜序检查 */
  shots?: Array<{ shotNumber?: number; dialogue?: string }>;
  /** 本次请求实际编译出的媒体数量，按下标上限核对 @图片N / @视频N / @音频N */
  referenceCounts?: VideoPromptReferenceCounts;
  /** 目标时长；仅当正文包含可识别的镜头时间码标题时核对覆盖 */
  durationSeconds?: number;
  /** 模型提示词字符上限；0 或省略表示不检查篇幅 */
  maxChars?: number;
}

export interface VideoPromptValidation {
  ok: boolean;
  chars: number;
  maxChars: number;
  issues: VideoPromptIssue[];
}

const REFERENCE_TOKEN_KIND: Record<string, { key: keyof VideoPromptReferenceCounts; label: string }> = {
  图片: { key: 'image', label: '图片' },
  视频: { key: 'video', label: '视频' },
  音频: { key: 'audio', label: '音频' },
};

const SHOT_TIME_HEADER =
  /(?:^|\n)[ \t]*(?:【\s*(\d+(?:\.\d+)?)\s*[—–-]\s*(\d+(?:\.\d+)?)\s*秒[^】\n]*】|镜头\s*\d+[^\n]*?[｜|]\s*(\d+(?:\.\d+)?)\s*[—–-]\s*(\d+(?:\.\d+)?)\s*秒)/g;

function compactText(value: string): string {
  return value.replace(/\s+/g, '');
}

function shortLine(value: string, max = 55): string {
  const chars = [...value];
  return chars.length <= max ? value : `${chars.slice(0, max).join('')}…`;
}

function referenceIssues(prompt: string, counts?: VideoPromptReferenceCounts): VideoPromptIssue[] {
  if (!counts) return [];
  const issues: VideoPromptIssue[] = [];
  const seen = new Set<string>();
  for (const match of prompt.matchAll(/@(图片|视频|音频)\s*(\d+)/g)) {
    const kind = REFERENCE_TOKEN_KIND[match[1]!];
    if (!kind) continue;
    const number = Number(match[2]);
    const available = Math.max(0, Number(counts[kind.key]) || 0);
    if (number >= 1 && number <= available) continue;
    const token = `@${match[1]}${match[2]}`;
    const dedupe = `${kind.key}:${number}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    issues.push({
      code: 'reference_out_of_range',
      message: t('videoPrompt.validation.referenceOutOfRange', {
        token,
        kind: kind.label,
        count: available,
      }),
    });
  }
  return issues;
}

function dialogueIssues(
  prompt: string,
  shots: Array<{ shotNumber?: number; dialogue?: string }> = [],
): VideoPromptIssue[] {
  const issues: VideoPromptIssue[] = [];
  const haystack = compactText(prompt);
  let cursor = 0;
  shots.forEach((shot, index) => {
    const line = text(shot.dialogue);
    if (!line) return;
    const needle = compactText(line);
    const found = haystack.indexOf(needle, cursor);
    if (found < 0) {
      issues.push({
        code: 'dialogue_missing',
        message: t('videoPrompt.validation.dialogueMissing', {
          index: Number(shot.shotNumber) > 0 ? Number(shot.shotNumber) : index + 1,
          line: shortLine(line),
        }),
      });
      return;
    }
    cursor = found + needle.length;
  });
  return issues;
}

function timelineIssues(prompt: string, durationSeconds?: number): VideoPromptIssue[] {
  const issues: VideoPromptIssue[] = [];
  const blocks: Array<{ start: number; end: number }> = [];
  for (const match of prompt.matchAll(SHOT_TIME_HEADER)) {
    const start = Number(match[1] ?? match[3]);
    const end = Number(match[2] ?? match[4]);
    if (Number.isFinite(start) && Number.isFinite(end)) blocks.push({ start, end });
  }
  if (!blocks.length) return issues;
  if (Math.abs(blocks[0]!.start) > 0.06) {
    issues.push({
      code: 'timeline_start',
      message: t('videoPrompt.validation.timelineStart', { start: formatShotSeconds(blocks[0]!.start) }),
    });
  }
  for (let index = 1; index < blocks.length; index += 1) {
    const previous = blocks[index - 1]!;
    const current = blocks[index]!;
    if (Math.abs(current.start - previous.end) > 0.06) {
      issues.push({
        code: 'timeline_gap',
        message: t('videoPrompt.validation.timelineGap', {
          index: index + 1,
          previous: formatShotSeconds(previous.end),
          start: formatShotSeconds(current.start),
        }),
      });
    }
  }
  const target = Number(durationSeconds) || 0;
  const lastEnd = blocks[blocks.length - 1]!.end;
  if (target > 0 && Math.abs(lastEnd - target) > 0.06) {
    issues.push({
      code: 'timeline_end',
      message: t('videoPrompt.validation.timelineEnd', {
        end: formatShotSeconds(lastEnd),
        duration: formatShotSeconds(target),
      }),
    });
  }
  return issues;
}

/** 对最终视频提示词做客观核对；返回可展示、可恢复的具体问题。 */
export function validateVideoPrompt(input: VideoPromptValidationInput): VideoPromptValidation {
  const prompt = String(input.prompt || '');
  const chars = prompt.length;
  const maxChars = Number(input.maxChars) > 0 ? Math.round(Number(input.maxChars)) : 0;
  const issues: VideoPromptIssue[] = [];
  if (/```/.test(prompt)) {
    issues.push({ code: 'code_fence', message: t('videoPrompt.validation.codeFence') });
  }
  const placeholder = /(\{\{[^{}\n]+\}\})/.exec(prompt);
  if (placeholder) {
    issues.push({
      code: 'external_placeholder',
      message: t('videoPrompt.validation.externalPlaceholder', { token: placeholder[1]! }),
    });
  }
  issues.push(...referenceIssues(prompt, input.referenceCounts));
  issues.push(...dialogueIssues(prompt, input.shots));
  issues.push(...timelineIssues(prompt, input.durationSeconds));
  if (maxChars > 0 && chars > maxChars) {
    issues.push({
      code: 'over_budget',
      message: t('videoPrompt.validation.overBudget', { chars, maxChars }),
    });
  }
  return { ok: issues.length === 0, chars, maxChars, issues };
}

/** 去掉模型偶尔包裹的代码围栏与“第一行：”前缀；不改写正文内容。 */
export function normalizeVideoPrompt(text: string): string {
  let value = String(text || '').trim();
  if (value.startsWith('```')) {
    const newline = value.indexOf('\n');
    if (newline >= 0) value = value.slice(newline + 1);
    value = value.replace(/\s*```\s*$/u, '').trim();
  }
  value = value.replace(/^第一行[：:]\s*/u, '').trim();
  return value;
}

export function buildVideoCondenseInstruction(prompt: string, maxChars: number): { system: string; user: string } {
  const original = String(prompt || '').trim();
  const chars = original.length;
  const limit = Math.max(1, Math.round(Number(maxChars) || 0));
  const target = Math.max(1, Math.floor((limit * 9) / 10));
  const system =
    '你是短视频提示词编辑。你只做精简：在不改变镜头结构、时间码、台词与表演的前提下删去重复和冗余描述，让提示词符合视频模型的字符上限。只输出精简后的提示词正文，不要解释、标题前缀或代码块。';
  const user = [
    `下面这段视频提示词共 ${chars} 个字符，正文上限为 ${limit} 个字符（含标点、空格与换行）。请精简到 ${target} 个字符左右，最多 ${limit} 个字符。`,
    '',
    '【必须保留】',
    '1. 沿用原稿结构，原样保留各镜头的起止时间码、镜头数量与顺序。',
    '2. 每句台词和旁白连同说话人逐字留在原镜头，保留声音策略、表演节拍和世界设定。',
    '3. 保留参考素材编号及其绑定对象、各镜机位、动作结果、切点和段尾承接。',
    '',
    '【优先删减】',
    '1. 重复的画风、环境与质感修饰只留一处。',
    '2. 合并重复的站位、服装、外貌和光线描述，保留镜头内的变化。',
    '3. 相同的音色与语气只交代一次，同一动作的细分时码可并为连续表演。',
    '',
    '不要新增内容，不要改写剧情。',
    '',
    '<prompt>',
    original,
    '</prompt>',
  ].join('\n');
  return { system, user };
}

export function parseVideoCondenseResult(text: string): string {
  return normalizeVideoPrompt(text);
}
