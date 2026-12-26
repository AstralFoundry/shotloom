import { isRecord } from '../../utils/typeGuards.ts';
import { createStoryboardShot, type StoryboardShot } from './StoryboardScript.ts';

export const VIDEO_REVERSE_SCHEMA = 'shotloom.video-facts.v1';
export const VIDEO_REVERSE_JSON_EXAMPLE = {
  schema: VIDEO_REVERSE_SCHEMA,
  shots: [
    {
      start: null,
      end: null,
      visual: '',
      framing: '',
      camera: '',
      motion: '',
      dialogue: '',
      sound: '',
      imagePrompt: '',
      videoPrompt: '',
      uncertainty: '',
      subjects: '',
      setting: '',
    },
  ],
  videoPrompt: '',
  openingFramePrompt: '',
  style: { palette: '', lighting: '', texture: '', composition: '', camera: '', editing: '', prompt: '' },
  audio: { dialogue: '', music: '', effects: '' },
  limitations: '',
};

export type ReverseShot = {
  start: number | null;
  end: number | null;
  visual: string;
  framing: string;
  camera: string;
  motion: string;
  dialogue: string;
  sound: string;
  imagePrompt: string;
  videoPrompt: string;
  uncertainty: string;
  subjects: string;
  setting: string;
};

const styleFields = ['palette', 'lighting', 'texture', 'composition', 'camera', 'editing', 'prompt'] as const;
export type VideoReverseFacts = {
  schema: typeof VIDEO_REVERSE_SCHEMA;
  shots: ReverseShot[];
  videoPrompt: string;
  openingFramePrompt: string;
  style: Record<(typeof styleFields)[number], string>;
  audio: { dialogue: string; music: string; effects: string };
  limitations: string;
};

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const time = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

export function parseVideoReverseFacts(content: string): VideoReverseFacts | null {
  let value: unknown;
  try {
    value = JSON.parse(content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
  } catch {
    return null;
  }
  if (!isRecord(value) || value.schema !== VIDEO_REVERSE_SCHEMA || !Array.isArray(value.shots)) return null;
  const shots = value.shots.filter(isRecord).flatMap((shot): ReverseShot[] => {
    const visual = text(shot.visual);
    if (!visual) return [];
    const start = time(shot.start);
    const end = time(shot.end);
    return [
      {
        start,
        end: start !== null && end !== null && end >= start ? end : null,
        visual,
        framing: text(shot.framing),
        camera: text(shot.camera),
        motion: text(shot.motion),
        dialogue: text(shot.dialogue),
        sound: text(shot.sound),
        imagePrompt: text(shot.imagePrompt),
        videoPrompt: text(shot.videoPrompt),
        uncertainty: text(shot.uncertainty),
        subjects: text(shot.subjects),
        setting: text(shot.setting),
      },
    ];
  });
  const style = isRecord(value.style) ? value.style : {};
  const audio = isRecord(value.audio) ? value.audio : {};
  return {
    schema: VIDEO_REVERSE_SCHEMA,
    shots,
    videoPrompt: text(value.videoPrompt),
    openingFramePrompt: text(value.openingFramePrompt),
    style: {
      palette: text(style.palette),
      lighting: text(style.lighting),
      texture: text(style.texture),
      composition: text(style.composition),
      camera: text(style.camera),
      editing: text(style.editing),
      prompt: text(style.prompt),
    },
    audio: { dialogue: text(audio.dialogue), music: text(audio.music), effects: text(audio.effects) },
    limitations: text(value.limitations),
  };
}

export function reverseShotTime(shot: ReverseShot): string {
  if (shot.start === null) return '';
  return shot.end === null || shot.end === shot.start ? `~${shot.start}s` : `~${shot.start}–${shot.end}s`;
}

export function storyboardFromVideoFacts(facts: VideoReverseFacts): StoryboardShot[] {
  return facts.shots.map((shot, index) =>
    createStoryboardShot(index + 1, {
      ...(shot.start !== null && shot.end !== null && shot.end > shot.start
        ? { durationSeconds: shot.end - shot.start }
        : {}),
      plot: [reverseShotTime(shot), shot.visual, shot.setting, shot.uncertainty].filter(Boolean).join('\n'),
      characters: shot.subjects,
      shotSize: shot.framing,
      camera: shot.camera,
      motion: shot.motion,
      imagePrompt: shot.imagePrompt,
      videoPrompt: shot.videoPrompt,
      dialogue: shot.dialogue,
      sound: shot.sound,
    }),
  );
}
