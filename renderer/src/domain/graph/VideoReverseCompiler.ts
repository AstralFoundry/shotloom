import { reverseShotDuration, type ReverseShot, type VideoReverseFacts } from './VideoReverseFacts.ts';

/**
 * Deterministic compiler for video-reverse facts. It takes the cached reverse
 * analysis (VideoReverseFacts) and formats it for a chosen target video model /
 * output shape without calling any model. Text transforms live here so the
 * result is reproducible and testable; the Agent-facing skill can recommend
 * which mode to use, but this module never guesses user intent.
 *
 * Dialects mirror BeefTV's tested prompt compilers:
 * - generic: locked style/entity/scene + timed shot lines + audio + negative
 * - Seedance 2.5: reference-replacement header + timed shots
 * - Seedance 2.0: no timestamps, "镜头 N：" sequence
 * - Kling 4.5: multi-prompt "Shot N (Xs):" lines
 * - Wan 3.0: compact timed sequence
 * - HappyWan: numbered 4-step replace/world-swap instructions
 * - MiniMax H3: Ref2VA 6-section (with <Video 1> + <Picture 1>) or I2VA base-en
 */

export type VideoReverseOutputMode =
  | 'video_prompt'
  | 'storyboard_table'
  | 'frame_and_video'
  | 'style_dna'
  | 'fact_json';

export const VIDEO_REVERSE_OUTPUT_MODES: readonly VideoReverseOutputMode[] = [
  'video_prompt',
  'storyboard_table',
  'frame_and_video',
  'style_dna',
  'fact_json',
];

export type VideoReverseDialect =
  | 'generic'
  | 'seedance-2.5'
  | 'seedance-2.0'
  | 'happywan'
  | 'kling-4.5'
  | 'wan-3.0'
  | 'minimax-h3';

export function normalizeVideoReverseOutputMode(value: unknown): VideoReverseOutputMode {
  switch (String(value ?? '').trim()) {
    case 'storyboard_table':
      return 'storyboard_table';
    case 'frame_and_video':
      return 'frame_and_video';
    case 'style_dna':
      return 'style_dna';
    case 'fact_json':
      return 'fact_json';
    default:
      return 'video_prompt';
  }
}

/** Model ids look like `vendor/model`, `provider::model` or plain names in Shotloom. */
export function inferVideoReverseDialect(model: string): VideoReverseDialect {
  const raw = String(model || '')
    .trim()
    .toLowerCase();
  const name = raw.includes('::') ? raw.slice(raw.lastIndexOf('::') + 2) : raw;
  const short = name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name;
  if (!short) return 'generic';
  if (short.includes('happywan') || short.includes('happy-wan')) return 'happywan';
  if (short.includes('seedance'))
    return short.includes('2.5') || short.includes('2-5') ? 'seedance-2.5' : 'seedance-2.0';
  if (short.includes('kling')) return 'kling-4.5';
  if (short.includes('wan3') || short.includes('wan-3')) return 'wan-3.0';
  if (short.includes('minimax') || short.includes('hailuo') || /\bh3\b/.test(short)) return 'minimax-h3';
  return 'generic';
}

/** Maximum source reference clip seconds accepted per generated clip, per dialect. */
export function videoReverseMaxClipSeconds(dialect: VideoReverseDialect): number {
  switch (dialect) {
    case 'seedance-2.5':
      return 29;
    case 'seedance-2.0':
      return 15;
    case 'happywan':
      return 44;
    case 'kling-4.5':
      return 45;
    case 'wan-3.0':
      return 15;
    case 'minimax-h3':
      return 14;
    default:
      return 15;
  }
}

const STUDIO_TRADEMARK_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:disney\s*\/\s*pixar|pixar\s*\/\s*disney)\b/gi, 'stylized 3D animated cinema'],
  [/\bpixar(?:-style|\s+style)?\b/gi, 'stylized 3D animated feature'],
  [/\bdisney(?:-style|\s+style)?\b/gi, 'classic expressive 3D animated'],
  [/\bdreamworks(?:-style|\s+style)?\b/gi, 'dynamic stylized 3D animated'],
  [/\bstudio\s+ghibli(?:-style|\s+style)?\b|\bghibli(?:-style|\s+style)?\b/gi, 'hand-painted whimsical cel animation'],
  [/皮克斯(?:风格|风)?/g, '细腻质感 3D 动画电影风'],
  [/迪士尼(?:风格|风)?/g, '精致戏剧感 3D 动画风'],
  [/梦工厂(?:风格|风)?/g, '高动态 3D 卡通动画风'],
  [/吉卜力(?:风格|风)?/g, '手绘水彩治愈系二维动画风'],
];

/** Studio names can trip upstream copyright checks; replace with neutral art directions. */
export function sanitizePromptTrademarks(text: string): string {
  let out = text;
  for (const [pattern, replacement] of STUDIO_TRADEMARK_REPLACEMENTS) out = out.replace(pattern, replacement);
  return out;
}

export type CompileVideoReverseOptions = {
  outputMode?: VideoReverseOutputMode;
  targetModel?: string;
  /** Lock original camera angle/framing and redraw the first frame (I2VA). */
  preserveComposition?: boolean;
  /** Explicit new subject description, or empty to keep the original. */
  replacementSubject?: string;
  /** Explicit new setting/style description, or empty to keep the original. */
  replacementSetting?: string;
  includeAudio?: boolean;
  includeNegative?: boolean;
};

export type CompiledVideoPart = {
  partIndex: number;
  startSec: number;
  endSec: number;
  prompt: string;
};

export type CompiledVideoStoryboardRow = {
  shotNumber: number;
  startSec: number;
  endSec: number;
  timeRange: string;
  durationSec: number;
  shotSize: string;
  cameraMovement: string;
  visualDescription: string;
  audioNote: string;
  imagePrompt: string;
  videoPrompt: string;
};

export type CompiledVideoReverse = {
  outputMode: VideoReverseOutputMode;
  dialect: VideoReverseDialect;
  maxClipSeconds: number;
  partCount: number;
  parts: CompiledVideoPart[];
  framePrompt: string;
  videoPrompt: string;
  text: string;
  storyboardRows: CompiledVideoStoryboardRow[];
};

export type VideoReversePrecheckWarning = {
  code: string;
  severity: 'high' | 'medium';
  message: string;
  fixHint?: string;
};

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                              */
/* -------------------------------------------------------------------------- */

const compact = (...values: Array<string | undefined | null>) =>
  values.map((value) => String(value ?? '').trim()).filter(Boolean);

const round = (value: number) => Math.round(value * 100) / 100;

const noneTokens = new Set(['', 'none', 'n/a', 'na', '无', '无。', '-', 'null', '无特别', '无信息']);

function clean(value: unknown): string {
  const trimmed = String(value ?? '').trim();
  return noneTokens.has(trimmed.toLowerCase()) ? '' : trimmed;
}

function prefixIf(prefix: string, value: string): string {
  return value ? `${prefix}${value}` : '';
}

function roleLabel(role: string): string {
  switch (role.trim().toLowerCase()) {
    case 'protagonist':
    case '主角':
    case 'hero':
      return '主角';
    case 'antagonist_group':
    case '群像/对手':
      return '群像/对手';
    case 'supporting':
    case '配角':
      return '配角';
    default:
      return role.trim() || '主体';
  }
}

function entityLine(entity: { role: string; appearance: string; costumeAndProps: string }): string {
  return compact(clean(entity.appearance), clean(entity.costumeAndProps)).join('，');
}

function entitySummary(facts: VideoReverseFacts): string {
  return facts.entities
    .map((entity) => {
      const desc = entityLine(entity);
      return desc ? `${roleLabel(entity.role)}：${desc}` : '';
    })
    .filter(Boolean)
    .join('；');
}

function locationLine(location: { name: string; details: string }): string {
  return compact(clean(location.name), clean(location.details)).join('：');
}

function locationSummary(facts: VideoReverseFacts): string {
  return facts.locations.map(locationLine).filter(Boolean).join('；');
}

function locationFor(facts: VideoReverseFacts, shot: ReverseShot): string {
  if (shot.locationId) {
    const found = facts.locations.find((location) => location.id.toLowerCase() === shot.locationId.toLowerCase());
    if (found) return locationLine(found);
  }
  const first = facts.locations[0];
  return first ? locationLine(first) : clean(shot.setting);
}

function styleSummary(facts: VideoReverseFacts): string {
  return compact(
    clean(facts.style.palette),
    clean(facts.style.lighting),
    clean(facts.style.texture),
    clean(facts.style.composition),
    clean(facts.style.camera),
    clean(facts.style.editing),
  ).join('，');
}

function styleParts(facts: VideoReverseFacts): string[] {
  return compact(
    prefixIf('画面风格：', clean(facts.style.texture)),
    prefixIf('色彩：', clean(facts.style.palette)),
    prefixIf('光影：', clean(facts.style.lighting)),
    prefixIf('镜头语言：', clean(facts.style.camera)),
  );
}

type ShotTiming = { start: number; end: number; duration: number };

/**
 * Shots may omit or partially fill timecodes. Fill them sequentially so the
 * compiler can always segment without inventing content.
 */
export function videoReverseShotTimings(facts: VideoReverseFacts): ShotTiming[] {
  const result: ShotTiming[] = [];
  let cursor = 0;
  for (const shot of facts.shots) {
    const explicit = reverseShotDuration(shot);
    const start = shot.start !== null && shot.start >= cursor ? shot.start : cursor;
    const duration = explicit ?? 3;
    const end = start + duration;
    result.push({ start: Math.max(cursor, start), end, duration });
    cursor = end;
  }
  return result;
}

export function videoReverseTotalSeconds(facts: VideoReverseFacts): number {
  const timings = videoReverseShotTimings(facts);
  const last = timings[timings.length - 1];
  return last ? last.end : 0;
}

type WindowShot = { shot: ReverseShot; timing: ShotTiming; continued: boolean };
type Window = { start: number; end: number; shots: WindowShot[] };

function planWindows(facts: VideoReverseFacts, timings: ShotTiming[], maxClipSeconds: number): Window[] {
  if (!timings.length) return [];
  const max = Math.max(1, maxClipSeconds);
  const windows: Window[] = [];
  let current: Window | null = null;
  for (let index = 0; index < timings.length; index += 1) {
    const timing = timings[index];
    const shot = facts.shots[index];
    if (!timing || !shot) continue;
    if (timing.duration > max) {
      if (current) {
        windows.push(current);
        current = null;
      }
      const chunks = Math.ceil(timing.duration / max);
      const chunk = timing.duration / chunks;
      for (let part = 0; part < chunks; part += 1) {
        const start = timing.start + chunk * part;
        const slice: ShotTiming = { start, end: start + chunk, duration: chunk };
        windows.push({
          start,
          end: start + chunk,
          shots: [{ shot, timing: slice, continued: part > 0 }],
        });
      }
      continue;
    }
    if (current && timing.end - current.start <= max) {
      current.end = timing.end;
      current.shots.push({ shot, timing, continued: false });
      continue;
    }
    if (current) windows.push(current);
    current = { start: timing.start, end: timing.end, shots: [{ shot, timing, continued: false }] };
  }
  if (current) windows.push(current);
  return windows;
}

function replacementClause(options: CompileVideoReverseOptions): string {
  const subject = sanitizePromptTrademarks(clean(options.replacementSubject));
  const setting = sanitizePromptTrademarks(clean(options.replacementSetting));
  return compact(
    subject ? `将原视频中的主体替换为：${subject}` : '',
    setting ? `将场景与背景替换为：${setting}` : '',
  ).join('；');
}

const WORLD_SWAP_RETENTION_RE =
  /(?:保留原?(?:场景|背景|环境)|(?:原?(?:场景|背景|环境))不变|只换(?:角色|主角|人物)|仅换(?:角色|主角|人物)|keep(?:ing)?\s+(?:the\s+)?(?:original\s+)?(?:background|scene|environment)|(?:background|scene|environment)\s+(?:unchanged|intact)|character\s+only)/i;
const WORLD_SWAP_EXPLICIT_RE =
  /(?:世界观|整个世界|全场景|整片画风|画风迁移|风格迁移|整体(?:换|替换|重塑|改)|world[\s-]*swap|scene[\s-]*swap|background[\s-]*swap|style[\s-]*transfer|entire\s+(?:world|scene|setting|environment)|new\s+(?:world|setting|environment|universe))/i;
const WORLD_SWAP_VERB_NOUN_RE =
  /(?:换|替换|更换|改|重塑|切换|变成|转为|replace|swap|change|transform\s+into|turn\s+into).{0,12}(?:场景|背景|环境|画风|世界|scene|background|environment|universe|setting)|(?:场景|背景|环境|画风|世界|scene|background|environment|universe|setting).{0,10}(?:换成|替换为|更换为|改为|改成|重塑为|切换为|变成|转为|replaced|swapped|changed|transformed)/i;
const WORLD_SWAP_STYLE_NOUN_RE = /(?:换成|替换为|改为|改成|切换为|重塑为|变成).{0,16}(?:风格|画风|style)/i;

function isWorldSwapReplacement(subject: string, setting: string): boolean {
  if (setting.trim()) return !WORLD_SWAP_RETENTION_RE.test(setting);
  const trimmed = subject.trim();
  if (!trimmed || WORLD_SWAP_RETENTION_RE.test(trimmed)) return false;
  return (
    WORLD_SWAP_EXPLICIT_RE.test(trimmed) ||
    WORLD_SWAP_VERB_NOUN_RE.test(trimmed) ||
    WORLD_SWAP_STYLE_NOUN_RE.test(trimmed)
  );
}

function audioSummary(facts: VideoReverseFacts): string {
  const parts = compact(
    facts.audio.hasSpeech && (clean(facts.audio.dialogue) || clean(facts.audio.voiceProfile))
      ? `人声对白（${
          compact(clean(facts.audio.speechLanguage), clean(facts.audio.voiceProfile)).join('，') || '有'
        }）：${clean(facts.audio.dialogue) || '未听清'}`
      : '',
    clean(facts.audio.effects) ? `音效：${clean(facts.audio.effects)}` : '',
    clean(facts.audio.music) ? `配乐：${clean(facts.audio.music)}` : '',
  );
  return parts.length ? `【声音设计】${parts.join('；')}` : '';
}

const NEGATIVE_LINE =
  '负向与合规约束：无文字、无字幕、无水印、无台标、无画中画 UI；保持主体外貌与服装跨镜头稳定不漂移。';

function lockBlock(facts: VideoReverseFacts): string {
  const lines: string[] = [];
  const style = styleParts(facts);
  if (style.length) lines.push(`【风格锁定】${style.join('；')}`);
  for (const entity of facts.entities) {
    const desc = entityLine(entity);
    if (desc) lines.push(`【${roleLabel(entity.role)}锁定】${desc}`);
  }
  const locations = locationSummary(facts);
  if (locations) lines.push(`【场景锁定】${locations}`);
  return lines.join('\n');
}

function shotBody(shot: ReverseShot, includeAudio: boolean): string {
  const action = compact(clean(shot.motion), clean(shot.visual)).join('，');
  return compact(
    clean(shot.framing),
    prefixIf('运镜：', compact(clean(shot.camera), clean(shot.cameraAngle)).join('，')),
    action,
    includeAudio ? prefixIf('声音：', clean(shot.audioCue) || clean(shot.sound)) : '',
  ).join('；');
}

/** Mirrors BeefTV's formatShotLine with per-dialect line styles. */
function formatShotLine(
  dialect: VideoReverseDialect,
  index: number,
  relStart: number,
  relEnd: number,
  shot: ReverseShot,
  includeAudio: boolean,
): string {
  const body = shotBody(shot, includeAudio);
  if (dialect === 'seedance-2.0') return `镜头 ${index}：${body}`;
  if (dialect === 'kling-4.5') {
    const duration = Math.max(1, Math.round(relEnd - relStart));
    return `Shot ${index} (${duration}s): ${body}`;
  }
  const start = Math.floor(relStart);
  const end = Math.max(start + 1, Math.round(relEnd));
  return `${start}-${end}s：${body}`;
}

function framePromptForShot(
  facts: VideoReverseFacts,
  shot: ReverseShot,
  options: CompileVideoReverseOptions,
  includeNegative: boolean,
): string {
  const replaced = replacementClause(options);
  if (options.preserveComposition) {
    const subject = sanitizePromptTrademarks(clean(options.replacementSubject));
    const setting = sanitizePromptTrademarks(clean(options.replacementSetting));
    const parts = compact(
      '图1严格复刻参考原片关键帧的机位角度、景别构图、地平线高度、透视关系与主体站位、起幅姿态（同机位重绘，不改镜头角度）',
      '若接入更多参考图（如角色卡或纯空景场景卡），统一锁定主体外貌服饰、场景固定地标与光影基线，严禁中途切换昼夜、室内外或道具材质',
      prefixIf('景别：', clean(shot.framing)),
      prefixIf('机位仰俯角/焦段：', clean(shot.cameraAngle)),
      prefixIf('运镜与机位：', clean(shot.camera)),
      prefixIf('左右站位与朝向：', clean(shot.blocking)),
      prefixIf('起幅姿态：', clean(shot.startPose)),
      subject ? `将主体替换为：${subject}` : entitySummary(facts) ? `主体特征保持：${entitySummary(facts)}` : '',
      prefixIf('画面瞬间：', compact(clean(shot.motion), clean(shot.visual)).join('，')),
      prefixIf('目标场景固定地标：', setting || locationFor(facts, shot)),
      prefixIf(
        '统一光影基线与质感：',
        [clean(facts.style.texture), clean(facts.style.palette), clean(facts.style.lighting)]
          .filter(Boolean)
          .join('，'),
      ),
      includeNegative
        ? subject
          ? '彻底清除原片旧人物外貌、旧服饰与原背景穿帮元素；静态高清定格首帧，无文字、无字幕、无水印'
          : '静态高清定格首帧，无文字、无字幕、无水印'
        : '',
    );
    return sanitizePromptTrademarks(parts.join('；'));
  }
  if (clean(shot.imagePrompt) && !replaced) return sanitizePromptTrademarks(clean(shot.imagePrompt));
  return sanitizePromptTrademarks(
    compact(
      clean(shot.framing),
      compact(clean(shot.motion), clean(shot.visual)).join('，'),
      shot.subjects,
      shot.setting || locationFor(facts, shot),
      replaced,
      styleSummary(facts),
      includeNegative ? '静态定格构图，高清细节，无文字，无字幕，无水印' : '',
    ).join('；'),
  );
}

function openingFrame(facts: VideoReverseFacts, options: CompileVideoReverseOptions, includeNegative: boolean): string {
  const replaced = replacementClause(options);
  const first = facts.shots[0];
  if (clean(facts.openingFramePrompt) && !replaced && !options.preserveComposition) {
    return sanitizePromptTrademarks(
      includeNegative
        ? compact(clean(facts.openingFramePrompt), '静态定格构图，高清细节，无文字，无字幕，无水印').join('；')
        : clean(facts.openingFramePrompt),
    );
  }
  if (first) {
    const frame = framePromptForShot(facts, first, options, includeNegative);
    if (replaced && !options.preserveComposition) {
      return sanitizePromptTrademarks(compact(replaced, frame).join('；'));
    }
    return frame;
  }
  if (clean(facts.openingFramePrompt)) return sanitizePromptTrademarks(clean(facts.openingFramePrompt));
  return sanitizePromptTrademarks(
    compact(
      replaced,
      entitySummary(facts).replace(/；/g, '，'),
      locationSummary(facts),
      styleSummary(facts),
      includeNegative ? '静态定格构图，高清细节，无文字，无字幕，无水印' : '',
    ).join('；'),
  );
}

/* -------------------------------------------------------------------------- */
/* MiniMax H3                                                                 */
/* -------------------------------------------------------------------------- */

function detectLanguageTag(text: string, hint: string): string {
  if (/[\u3040-\u30ff]/.test(text)) return 'Japanese';
  if (/[\uac00-\ud7af]/.test(text)) return 'Korean';
  if (/[\u4e00-\u9fff]/.test(text)) return 'Chinese';
  const h = hint.toLowerCase();
  if (h.includes('日语') || h.includes('japanese') || h.startsWith('ja')) return 'Japanese';
  if (h.includes('韩语') || h.includes('korean') || h.startsWith('ko')) return 'Korean';
  if (h.includes('中文') || h.includes('chinese') || h.startsWith('zh')) return 'Chinese';
  if (/[a-zA-Z]/.test(text)) return 'English';
  return 'Chinese';
}

function h3DialogueLine(raw: string, facts: VideoReverseFacts, speaker: string): string {
  const trimmed = raw.trim();
  const sepMatch = /^([^:：\n]{1,24})[:：]\s*(.+)$/.exec(trimmed);
  const speakerName = sepMatch?.[1] ?? '';
  const line = (sepMatch?.[2] ?? trimmed).trim();
  const who = sepMatch && !/[。！？.!?,，;；]/.test(speakerName) ? speakerName.trim() : speaker;
  const tag = detectLanguageTag(line, facts.audio.speechLanguage ?? '');
  return `${who} (S1) says: <d>[${tag}] ${line}</d>`;
}

function h3MusicValue(facts: VideoReverseFacts, includeAudio: boolean, multiPart: boolean): string {
  if (!includeAudio || multiPart) return 'N/A';
  const music = clean(facts.audio.music);
  if (!music || /无配乐|no\s*(background\s*)?music|none|n\/a/i.test(music)) return 'N/A';
  return music;
}

function h3SoundSections(
  facts: VideoReverseFacts,
  foley: string[],
  hasDialogue: boolean,
  includeAudio: boolean,
  multiPart: boolean,
) {
  if (!includeAudio) {
    return {
      soundscape: 'Silent (generateAudio disabled; audio handled externally).',
      music: 'N/A',
    };
  }
  const foleyItems = [...new Set(foley.map(clean).filter(Boolean))];
  let soundscape = foleyItems.length
    ? `Foley and ambience: ${foleyItems.join('; ')}.`
    : 'Subtle grounded environmental ambience and physical foley matching the visible action.';
  if (!hasDialogue) soundscape += ' No human voices, no speech, no whispering, no dialogue.';
  return { soundscape, music: h3MusicValue(facts, includeAudio, multiPart) };
}

function h3Ref2vaPrompt(
  facts: VideoReverseFacts,
  window: Window,
  options: CompileVideoReverseOptions,
  includeNegative: boolean,
  multiPart: boolean,
): string {
  const subject = sanitizePromptTrademarks(clean(options.replacementSubject)) || 'the new subject';
  const setting = sanitizePromptTrademarks(clean(options.replacementSetting));
  const style = styleSummary(facts) || '电影感的连贯画面，光线与色彩保持一致';
  const includeAudio = options.includeAudio !== false;
  const detail: string[] = [`${style}。`];
  if (setting) detail.push(`本段场景与背景统一为：${setting}。`);
  const foley: string[] = [];
  let hasDialogue = false;
  window.shots.forEach((entry, position) => {
    const relStart = Math.max(0, entry.timing.start - window.start);
    const bits = compact(
      entry.continued ? '延续上一段的动作' : '',
      clean(entry.shot.framing),
      prefixIf('机位：', compact(clean(entry.shot.camera), clean(entry.shot.cameraAngle)).join('，')),
      entry.shot.blocking,
      compact(clean(entry.shot.startPose), clean(entry.shot.motion), clean(entry.shot.visual)).join('，'),
      entry.shot.endPose ? `落幅：${clean(entry.shot.endPose)}` : '',
      locationFor(facts, entry.shot),
    );
    const dialogue = includeAudio ? clean(entry.shot.dialogue) : '';
    if (dialogue) {
      hasDialogue = true;
      bits.push(h3DialogueLine(dialogue, facts, '<Subject 1>'));
    } else if (includeAudio) {
      bits.push('嘴唇闭合，不说话。');
    }
    if (includeAudio) foley.push(clean(entry.shot.audioCue) || clean(entry.shot.sound));
    const lead = position === 0 ? '' : `第 ${relStart.toFixed(1)} 秒切至：`;
    detail.push(`[Shot ${position + 1}] ${lead}${bits.join('；').replace(/。+$/, '')}。`);
  });
  if (options.replacementSubject || options.replacementSetting) {
    detail.push(`替换要求：${replacementClause(options)}。`);
  }
  if (includeNegative) detail.push('不出现字幕、无水印、无原主角残留。');
  const sound = h3SoundSections(facts, foley, hasDialogue, includeAudio, multiPart);
  return [
    'subject_definitions:',
    `<Subject 1> is ${subject} in <Picture 1>, maintaining locked identity, costume, and props.`,
    '<Video 1> is the source reference video providing camera motion, framing, cut rhythm, and blocking.',
    '',
    'summary:',
    '[video editing + reference generation] Replace the original protagonist in <Video 1> with <Subject 1> from <Picture 1> while preserving camera angles, cut rhythm, blocking, and action trajectory.',
    '',
    'retention_analysis:',
    '<Subject 1>: fully_preserved (identity, costume, and props locked from <Picture 1>).',
    '<Video 1>: partially_preserved (camera motion, shot cuts, and blocking preserved; original protagonist identity purged).',
    '',
    'detailed_description:',
    detail.join(' '),
    '',
    'overall_soundscape:',
    sound.soundscape,
    '',
    'non_diegetic_music:',
    sound.music,
  ].join('\n');
}

/** Official MiniMax-H3 `base-en.txt` I2VA/T2VA shot prompt. */
function h3I2vaPrompt(
  facts: VideoReverseFacts,
  shot: ReverseShot,
  options: CompileVideoReverseOptions,
  includeNegative: boolean,
  multiPart: boolean,
): string {
  const includeAudio = options.includeAudio !== false;
  const style = compact(clean(facts.style.texture), clean(facts.style.palette), clean(facts.style.lighting)).join(', ');
  const cameraParts = compact(clean(shot.framing), clean(shot.cameraAngle), clean(shot.camera)).join(', ');
  const descParts: string[] = [
    style ? `${style}, 24fps cinematic look.` : 'Cinematic live-action look, consistent motivated lighting, 24fps.',
    `Camera: ${cameraParts || 'Static Shot matching the opening framing'}.`,
  ];
  const stage = compact(
    sanitizePromptTrademarks(clean(options.replacementSubject)) || entitySummary(facts),
    prefixIf('Fixed landmarks & setting: ', locationFor(facts, shot)),
    clean(shot.blocking),
  );
  if (stage.length) descParts.push(`${stage.join('; ')}.`);
  descParts.push(
    'Continuity handoff: begin directly from <Picture 1> and preserve start-frame character identity, costume, props, fixed landmarks, and lighting baseline without flipping day/night or setting.',
  );
  const beat = compact(
    prefixIf('From ', clean(shot.startPose)),
    compact(clean(shot.motion), clean(shot.visual)).join(', '),
    clean(shot.endPose) ? `ending at ${clean(shot.endPose)}` : '',
  );
  if (beat.length) descParts.push(`${beat.join('; ')}.`);
  let hasDialogue = false;
  if (includeAudio) {
    const dialogue = clean(shot.dialogue);
    if (dialogue) {
      hasDialogue = true;
      descParts.push(h3DialogueLine(dialogue, facts, 'Speaker'));
    } else {
      descParts.push('Lips remain closed; no words are spoken.');
    }
  }
  if (includeNegative) {
    descParts.push('No subtitles, no captions, no on-screen text, no watermark, no extra limbs or duplicate props.');
  }
  const sound = h3SoundSections(
    facts,
    [clean(shot.audioCue) || clean(shot.sound)],
    hasDialogue,
    includeAudio,
    multiPart,
  );
  return [
    'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.',
    '',
    `integrated_multimodal_description: [Shot 1] ${descParts.join(' ')}`,
    '',
    'overall_soundscape:',
    sound.soundscape,
    '',
    'non_diegetic_music:',
    sound.music,
  ].join('\n');
}

/* -------------------------------------------------------------------------- */
/* Other dialects                                                             */
/* -------------------------------------------------------------------------- */

function happyWanPrompt(
  facts: VideoReverseFacts,
  options: CompileVideoReverseOptions,
  includeNegative: boolean,
): string {
  const subject = sanitizePromptTrademarks(clean(options.replacementSubject));
  const setting = sanitizePromptTrademarks(clean(options.replacementSetting));
  const targetSubj = compact(subject, setting).join('，') || '目标图中的目标主角';
  const worldSwap = isWorldSwapReplacement(subject, setting);
  const protagonist = facts.entities.find((entity) => /protagonist|主角/i.test(entity.role)) ?? facts.entities[0];
  const purge = (protagonist && clean(protagonist.appearance)) || '原主角的脸部五官、发型、身形与妆容';
  const costumeNote =
    protagonist && clean(protagonist.costumeAndProps)
      ? `；服饰与道具按目标图处理（原造型：${clean(protagonist.costumeAndProps)}）`
      : '';
  const origDesc = protagonist ? roleLabel(protagonist.role) : '原视频主角';
  const others = facts.entities
    .filter((entity) => entity !== protagonist)
    .map((entity) => entityLine(entity))
    .filter(Boolean);
  const locations = locationSummary(facts);
  const includeAudio = options.includeAudio !== false;
  const audio = includeAudio ? audioSummary(facts) : '';
  const lines: string[] = [];
  let step = 1;
  if (worldSwap) {
    lines.push(
      `${step++}. 世界观与主体全替换（reference_to_video）：以 @视频1 为动作与运镜参考，将${origDesc}与原环境整体重塑为：${targetSubj}${costumeNote}。`,
    );
    lines.push(
      `${step++}. 保留运镜与动作节拍：严格保留 @视频1 的机位景别、运镜轨迹、切镜拍点与角色肢体动作节奏${
        styleSummary(facts) ? `；${styleSummary(facts)}` : ''
      }。`,
    );
    lines.push(
      `${step++}. 彻底清除原片视觉残留：不得残留原主角特征（${purge}），也不得残留原背景地标（${locations || '原视频背景与环境地标'}）。`,
    );
  } else {
    lines.push(
      `${step++}. 替换主体与清除原特征：将 @视频1 中的${origDesc}替换为 ${targetSubj}；只换角色不换动作，严格保留原视频全部走位、肢体动作、表情节奏与镜头轨迹；彻底清除原主角身份与外貌特征（${purge}）${costumeNote}。`,
    );
    lines.push(
      `${step++}. 锁定环境、背景群像与特效：严格保留原画面不变——${compact(
        prefixIf('场景：', locations),
        prefixIf('背景群像与配角：', others.join('；')),
        prefixIf('运镜与光影：', compact(clean(facts.style.camera), clean(facts.style.lighting)).join('；')),
      ).join('；')}。`,
    );
  }
  if (includeAudio) {
    lines.push(
      audio
        ? `${step++}. 声音与节奏落点：保留原片声音节奏与动作同步（${audio.replace(/^【声音设计】/, '')}）。`
        : `${step++}. 声音与节奏落点：保留原视频动作剪辑节奏与音画同步，不随意改写语速与节拍。`,
    );
  }
  if (includeNegative) {
    lines.push(
      worldSwap
        ? `${step++}. 负向兜底：不出现原片人物或旧场景穿帮，不新增字幕、水印或台标。`
        : `${step++}. 负向兜底：不出现原主角残留（${purge}）；不丢失背景环境、群像配角与特效元素；不新增字幕、水印或台标。`,
    );
  }
  return lines.join('\n\n');
}

const SEEDANCE25_HEADER =
  '【全能参考替换指令】参考 @视频1 的全部运镜、景别切换、剪辑节拍与肢体走位，将原主体/场景完整替换为：';

function seedance25Prompt(
  facts: VideoReverseFacts,
  window: Window,
  windowIndex: number,
  windowCount: number,
  options: CompileVideoReverseOptions,
  includeNegative: boolean,
): string {
  const subject = sanitizePromptTrademarks(clean(options.replacementSubject));
  const setting = sanitizePromptTrademarks(clean(options.replacementSetting));
  const replacement = compact(subject, setting).join('，');
  const includeAudio = options.includeAudio !== false;
  const style = compact(
    prefixIf('光影基线：', clean(facts.style.lighting)),
    prefixIf('镜头语言：', clean(facts.style.camera)),
  );
  const lines: string[] = [];
  if (windowCount > 1) {
    lines.push(`PART ${windowIndex + 1}（原片 ${Math.round(window.start)}–${Math.round(window.end)}s）`);
  }
  if (replacement && !options.preserveComposition) {
    lines.push(
      `${SEEDANCE25_HEADER}${replacement}；彻底清除原片角色五官、服装与旧地标残留。`,
      style.length ? `【保留摄影与节奏】${style.join('；')}` : '',
    );
  } else {
    const lock = lockBlock(facts);
    if (lock) lines.push(lock);
  }
  window.shots.forEach((entry, position) => {
    lines.push(
      formatShotLine(
        'seedance-2.5',
        position + 1,
        entry.timing.start - window.start,
        entry.timing.end - window.start,
        entry.shot,
        includeAudio,
      ),
    );
  });
  if (includeAudio) {
    const audio = audioSummary(facts);
    if (audio) lines.push(audio);
  }
  if (includeNegative) lines.push(NEGATIVE_LINE);
  return lines.filter(Boolean).join('\n');
}

function sequenceDialectPrompt(
  facts: VideoReverseFacts,
  dialect: 'generic' | 'seedance-2.0' | 'kling-4.5' | 'wan-3.0',
  window: Window,
  windowIndex: number,
  windowCount: number,
  options: CompileVideoReverseOptions,
  includeNegative: boolean,
): string {
  const includeAudio = options.includeAudio !== false;
  const replacement = replacementClause(options);
  const lines: string[] = [];
  if (windowCount > 1 && (dialect === 'generic' || dialect === 'wan-3.0')) {
    lines.push(`PART ${windowIndex + 1}（原片 ${Math.round(window.start)}–${Math.round(window.end)}s）`);
  }
  const lock = lockBlock(facts);
  if (lock) lines.push(lock);
  if (replacement) lines.push(`【替换要求】${replacement}`);
  if (includeAudio) {
    const audio = audioSummary(facts);
    if (audio) lines.push(audio);
  }
  switch (dialect) {
    case 'seedance-2.0':
      lines.push('【分镜动作序列（按镜头顺序衔接，不含时间戳）】');
      break;
    case 'kling-4.5':
      lines.push('【多镜分拍（Kling multi_prompt 物理运镜结构）】');
      break;
    case 'wan-3.0':
      lines.push('【连贯镜头动作序列】');
      break;
    default:
      lines.push('【逐拍时序镜头】');
  }
  window.shots.forEach((entry, position) => {
    lines.push(
      formatShotLine(
        dialect,
        position + 1,
        entry.timing.start - window.start,
        entry.timing.end - window.start,
        entry.shot,
        includeAudio,
      ),
    );
  });
  if (includeNegative) lines.push(NEGATIVE_LINE);
  return lines.filter(Boolean).join('\n');
}

function compileStyleDna(facts: VideoReverseFacts, includeAudio: boolean, includeNegative: boolean): string {
  const steps: string[] = [];
  const push = (title: string, body: string) => {
    if (body.trim()) steps.push(`${steps.length + 1}. ${title}：${body}`);
  };
  push('画面风格与质感', compact(clean(facts.style.texture), clean(facts.style.prompt)).join('；'));
  push(
    '色彩与打光规范',
    compact(prefixIf('色彩：', clean(facts.style.palette)), prefixIf('打光：', clean(facts.style.lighting))).join('；'),
  );
  push(
    '运镜与剪辑节奏',
    compact(prefixIf('运镜语法：', clean(facts.style.camera)), prefixIf('节奏节拍：', clean(facts.style.editing))).join(
      '；',
    ),
  );
  if (includeAudio) {
    push(
      '声音设计规范',
      compact(
        prefixIf('常见音效层次：', clean(facts.audio.effects)),
        prefixIf('配乐风格：', clean(facts.audio.music)),
      ).join('；'),
    );
  }
  if (includeNegative) {
    push('统一负向红线', '禁用与主色调冲突的硬光或廉价塑料感，禁止出现无动机跳切、意外硬字幕、水印或台标。');
  }
  return ['《视觉与视听风格 DNA 规范（已剥离原片人物与剧情，可直接写入设定集）》', '', ...steps].join('\n');
}

function compileStoryboardRows(
  facts: VideoReverseFacts,
  options: CompileVideoReverseOptions,
  includeNegative: boolean,
): CompiledVideoStoryboardRow[] {
  const timings = videoReverseShotTimings(facts);
  const includeAudio = options.includeAudio !== false;
  return facts.shots.flatMap((shot, index) => {
    const timing = timings[index];
    if (!timing) return [];
    const imagePrompt = framePromptForShot(facts, shot, options, includeNegative);
    const videoPrompt = sanitizePromptTrademarks(
      compact(
        clean(shot.videoPrompt),
        compact(clean(shot.motion), clean(shot.visual)).join('，'),
        compact(clean(shot.framing), clean(shot.camera), clean(shot.cameraAngle)).join('，'),
        includeAudio ? clean(shot.audioCue) || clean(shot.sound) : '',
        styleSummary(facts),
      ).join('；'),
    );
    return [
      {
        shotNumber: index + 1,
        startSec: round(timing.start),
        endSec: round(timing.end),
        timeRange: `${timing.start.toFixed(2)}–${timing.end.toFixed(2)}s`,
        durationSec: round(timing.duration),
        shotSize: clean(shot.framing),
        cameraMovement: compact(clean(shot.camera), clean(shot.cameraAngle)).join('，'),
        visualDescription: compact(clean(shot.motion), clean(shot.visual), shot.subjects).join('；'),
        audioNote: includeAudio
          ? compact(
              clean(shot.dialogue) ? `对白：${clean(shot.dialogue)}` : '',
              clean(shot.audioCue) || clean(shot.sound),
            ).join('；')
          : '',
        imagePrompt,
        videoPrompt,
      },
    ];
  });
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function storyboardTableText(rows: CompiledVideoStoryboardRow[]): string {
  const header =
    '| 镜号 | 时间段 | 时长 | 景别 | 运镜 | 画面与动作描述 | 声音与音效 |\n| --- | --- | --- | --- | --- | --- | --- |';
  const lines = rows.map(
    (row) =>
      `| ${row.shotNumber} | ${row.timeRange} | ${row.durationSec.toFixed(1)}s | ${escapeCell(row.shotSize)} | ${escapeCell(row.cameraMovement)} | ${escapeCell(row.visualDescription)} | ${escapeCell(row.audioNote)} |`,
  );
  return [header, ...lines].join('\n');
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

export function compileVideoReverseFacts(
  facts: VideoReverseFacts,
  rawOptions: CompileVideoReverseOptions = {},
): CompiledVideoReverse {
  const outputMode = normalizeVideoReverseOutputMode(rawOptions.outputMode);
  const dialect = inferVideoReverseDialect(rawOptions.targetModel || '');
  const preserveComposition = rawOptions.preserveComposition === true;
  const includeAudio = rawOptions.includeAudio !== false;
  const includeNegative = rawOptions.includeNegative !== false;
  const options: CompileVideoReverseOptions = {
    ...rawOptions,
    outputMode,
    preserveComposition,
    includeAudio,
    includeNegative,
  };
  // H3 Ref2VA uses strictly <=14.8s reference windows; the rest use whole seconds.
  const maxClipSeconds = dialect === 'minimax-h3' ? 14.8 : videoReverseMaxClipSeconds(dialect);
  const timings = videoReverseShotTimings(facts);
  const windows = planWindows(facts, timings, dialect === 'minimax-h3' ? 14.8 : videoReverseMaxClipSeconds(dialect));
  const isH3Ref2va =
    dialect === 'minimax-h3' &&
    !preserveComposition &&
    outputMode === 'video_prompt' &&
    Boolean(clean(options.replacementSubject));

  const parts: CompiledVideoPart[] = windows.map((window, index) => {
    const startSec = round(window.start);
    const endSec = round(window.end);
    let prompt: string;
    if (dialect === 'minimax-h3') {
      prompt = isH3Ref2va
        ? h3Ref2vaPrompt(facts, window, options, includeNegative, windows.length > 1)
        : window.shots
            .map((entry) => h3I2vaPrompt(facts, entry.shot, options, includeNegative, windows.length > 1))
            .join('\n\n---\n\n');
    } else if (dialect === 'happywan') {
      prompt = happyWanPrompt(facts, options, includeNegative);
    } else if (dialect === 'seedance-2.5') {
      prompt = seedance25Prompt(facts, window, index, windows.length, options, includeNegative);
    } else {
      prompt = sequenceDialectPrompt(facts, dialect, window, index, windows.length, options, includeNegative);
    }
    return { partIndex: index + 1, startSec, endSec, prompt: sanitizePromptTrademarks(prompt) };
  });
  const framePrompt = openingFrame(facts, options, includeNegative);
  const joinedParts = parts.map((part) => part.prompt).join('\n\n---\n\n');
  const audio = includeAudio ? audioSummary(facts) : '';
  let videoPrompt: string;
  if (dialect === 'generic' && !replacementClause(options) && !preserveComposition && clean(facts.videoPrompt)) {
    videoPrompt = sanitizePromptTrademarks(compact(clean(facts.videoPrompt), audio).join('\n\n'));
  } else if (isH3Ref2va) {
    videoPrompt = joinedParts;
  } else {
    videoPrompt = sanitizePromptTrademarks(joinedParts);
  }
  const rows = compileStoryboardRows(facts, options, includeNegative);

  let text = videoPrompt;
  if (outputMode === 'frame_and_video') {
    text = [
      '【首帧静态图提示词（先锁定画面与角色）】',
      framePrompt,
      '',
      '【动态视频提示词（图生视频动画指令）】',
      videoPrompt,
    ].join('\n');
  } else if (outputMode === 'storyboard_table') {
    text = storyboardTableText(rows);
  } else if (outputMode === 'style_dna') {
    text = sanitizePromptTrademarks(compileStyleDna(facts, includeAudio, includeNegative));
  } else if (outputMode === 'fact_json') {
    text = JSON.stringify(facts, null, 2);
  }

  return {
    outputMode,
    dialect,
    maxClipSeconds,
    partCount: parts.length,
    parts,
    framePrompt,
    videoPrompt,
    text,
    storyboardRows: rows,
  };
}

/** Zero-cost, non-blocking hints to review before submitting a paid generation. */
export function precheckVideoReversePrompt(
  facts: VideoReverseFacts,
  compiled: CompiledVideoReverse,
  options: CompileVideoReverseOptions = {},
): VideoReversePrecheckWarning[] {
  const warnings: VideoReversePrecheckWarning[] = [];
  const text = compiled.text.toLowerCase();
  const replacement = replacementClause(options);

  if (!facts.shots.length && !clean(facts.videoPrompt)) {
    warnings.push({
      code: 'empty-facts',
      severity: 'high',
      message: '没有可用的镜头或全片描述，编译结果可能是空的。',
      fixHint: '重新运行拉片，或直接填写全片提示词。',
    });
  }

  if (compiled.dialect === 'minimax-h3' && /no background music|无背景音乐|没有背景音乐/.test(text)) {
    warnings.push({
      code: 'h3-music-negative',
      severity: 'high',
      message: 'MiniMax H3 不接受“无背景音乐 / no background music”这类表述，容易反向带出配乐。',
      fixHint:
        '无配乐时只写 non_diegetic_music: N/A；无对白时写 No human voices, no speech, no whispering, no dialogue.',
    });
  }

  if (options.preserveComposition && !clean(options.replacementSubject) && !clean(options.replacementSetting)) {
    warnings.push({
      code: 'locked-frame-no-replacement',
      severity: 'medium',
      message: '已选择锁定机位重绘首帧，但没有填写替换主体或场景。',
      fixHint: '填写要替换的主体/场景，或关闭“锁定机位重绘”。',
    });
  }

  if (options.preserveComposition && !compiled.framePrompt) {
    warnings.push({
      code: 'missing-frame-prompt',
      severity: 'high',
      message: '锁定机位重绘需要首帧提示词，但当前拉片结果没有可用的首帧描述。',
      fixHint: '先补全首帧描述，或改用原片首帧。',
    });
  }

  const total = videoReverseTotalSeconds(facts);
  if (compiled.outputMode === 'video_prompt' && total > compiled.maxClipSeconds) {
    warnings.push({
      code: 'split-required',
      severity: 'medium',
      message: `源视频约 ${total.toFixed(1)} 秒，超过该模型单段上限 ${compiled.maxClipSeconds} 秒，已自动切分为 ${compiled.partCount} 段。`,
      fixHint: '逐段生成后按原镜头时长衔接，或改用支持更长单段的模型。',
    });
  }

  if (compiled.outputMode === 'video_prompt' && compiled.partCount === 1 && total > 0 && facts.shots.length > 1) {
    warnings.push({
      code: 'single-part-multi-shot',
      severity: 'medium',
      message: '多镜头素材被合并为单段生成，跨镜头的一致性可能下降。',
      fixHint: '如需逐镜控制，可改用分镜表或逐镜生成。',
    });
  }

  if (facts.textOverlays.hasHardSubtitles || facts.textOverlays.hasWatermark) {
    warnings.push({
      code: 'source-overlays',
      severity: 'medium',
      message: '原片包含字幕或水印，生成结果可能复现这些元素。',
      fixHint: '在提示词或后期中明确清除字幕、水印，或裁切掉对应区域。',
    });
  }

  if (replacement && replacement !== sanitizePromptTrademarks(replacement)) {
    warnings.push({
      code: 'trademark-sanitized',
      severity: 'medium',
      message: '替换描述里的工作室商标词已改写为中性美术描述（原始事实 JSON 保持不变）。',
    });
  }

  if (options.includeAudio === false && (facts.audio.hasSpeech || clean(facts.audio.dialogue))) {
    warnings.push({
      code: 'audio-dropped',
      severity: 'medium',
      message: '已关闭声音，但原片包含对白或人声，生成结果将无声。',
      fixHint: '如果需要人声，请开启声音或在后期单独配声。',
    });
  }

  return warnings;
}
