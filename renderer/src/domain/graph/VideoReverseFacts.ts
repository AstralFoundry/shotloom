import { isRecord } from '../../utils/typeGuards.ts';
import { createStoryboardShot, type StoryboardShot } from './StoryboardScript.ts';

export const VIDEO_REVERSE_SCHEMA_V1 = 'shotloom.video-facts.v1';
export const VIDEO_REVERSE_SCHEMA = 'shotloom.video-facts.v2';
export const VIDEO_REVERSE_SCHEMA_V2 = VIDEO_REVERSE_SCHEMA;

/** Old projects carry v1 facts; both generations render the same review node. */
export function isVideoReverseSchema(value: unknown): boolean {
  return value === VIDEO_REVERSE_SCHEMA_V1 || value === VIDEO_REVERSE_SCHEMA_V2;
}
export const VIDEO_REVERSE_JSON_EXAMPLE = {
  schema: VIDEO_REVERSE_SCHEMA_V2,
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
      cameraAngle: '',
      blocking: '',
      startPose: '',
      endPose: '',
      audioCue: '',
      locationId: '',
    },
  ],
  videoPrompt: '',
  openingFramePrompt: '',
  entities: [{ id: '', role: '', appearance: '', costumeAndProps: '' }],
  locations: [{ id: '', name: '', details: '' }],
  style: { palette: '', lighting: '', texture: '', composition: '', camera: '', editing: '', prompt: '' },
  audio: { dialogue: '', music: '', effects: '', hasSpeech: false, speechLanguage: '', voiceProfile: '' },
  textOverlays: { hasHardSubtitles: false, hasWatermark: false, notes: '' },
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
  cameraAngle: string;
  blocking: string;
  startPose: string;
  endPose: string;
  audioCue: string;
  locationId: string;
};

export type VideoReverseEntity = {
  id: string;
  role: string;
  appearance: string;
  costumeAndProps: string;
};

export type VideoReverseLocation = {
  id: string;
  name: string;
  details: string;
};

const styleFields = ['palette', 'lighting', 'texture', 'composition', 'camera', 'editing', 'prompt'] as const;
export type VideoReverseFacts = {
  schema: string;
  shots: ReverseShot[];
  videoPrompt: string;
  openingFramePrompt: string;
  entities: VideoReverseEntity[];
  locations: VideoReverseLocation[];
  style: Record<(typeof styleFields)[number], string>;
  audio: {
    dialogue: string;
    music: string;
    effects: string;
    hasSpeech: boolean;
    speechLanguage: string;
    voiceProfile: string;
  };
  textOverlays: { hasHardSubtitles: boolean; hasWatermark: boolean; notes: string };
  limitations: string;
};

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const time = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const flag = (value: unknown) => value === true;

export function parseVideoReverseFacts(content: string): VideoReverseFacts | null {
  let value: unknown;
  try {
    value = JSON.parse(content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
  } catch {
    return null;
  }
  if (!isRecord(value) || !Array.isArray(value.shots)) return null;
  if (!isVideoReverseSchema(value.schema)) return null;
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
        cameraAngle: text(shot.cameraAngle),
        blocking: text(shot.blocking),
        startPose: text(shot.startPose),
        endPose: text(shot.endPose),
        audioCue: text(shot.audioCue),
        locationId: text(shot.locationId),
      },
    ];
  });
  const style = isRecord(value.style) ? value.style : {};
  const audio = isRecord(value.audio) ? value.audio : {};
  const overlays = isRecord(value.textOverlays) ? value.textOverlays : {};
  const entities = (Array.isArray(value.entities) ? value.entities : [])
    .filter(isRecord)
    .map((entity, index) => ({
      id: text(entity.id) || `e${index + 1}`,
      role: text(entity.role),
      appearance: text(entity.appearance),
      costumeAndProps: text(entity.costumeAndProps),
    }))
    .filter((entity) => entity.role || entity.appearance || entity.costumeAndProps);
  const locations = (Array.isArray(value.locations) ? value.locations : [])
    .filter(isRecord)
    .map((location, index) => ({
      id: text(location.id) || `l${index + 1}`,
      name: text(location.name),
      details: text(location.details),
    }))
    .filter((location) => location.name || location.details);
  return {
    schema: value.schema === VIDEO_REVERSE_SCHEMA_V2 ? VIDEO_REVERSE_SCHEMA_V2 : VIDEO_REVERSE_SCHEMA_V1,
    shots,
    videoPrompt: text(value.videoPrompt),
    openingFramePrompt: text(value.openingFramePrompt),
    entities,
    locations,
    style: {
      palette: text(style.palette),
      lighting: text(style.lighting),
      texture: text(style.texture),
      composition: text(style.composition),
      camera: text(style.camera),
      editing: text(style.editing),
      prompt: text(style.prompt),
    },
    audio: {
      dialogue: text(audio.dialogue),
      music: text(audio.music),
      effects: text(audio.effects),
      hasSpeech: flag(audio.hasSpeech),
      speechLanguage: text(audio.speechLanguage),
      voiceProfile: text(audio.voiceProfile),
    },
    textOverlays: {
      hasHardSubtitles: flag(overlays.hasHardSubtitles),
      hasWatermark: flag(overlays.hasWatermark),
      notes: text(overlays.notes),
    },
    limitations: text(value.limitations),
  };
}

export function reverseShotTime(shot: ReverseShot): string {
  if (shot.start === null) return '';
  return shot.end === null || shot.end === shot.start ? `~${shot.start}s` : `~${shot.start}–${shot.end}s`;
}

export function reverseShotDuration(shot: ReverseShot): number | null {
  if (shot.start === null || shot.end === null || shot.end <= shot.start) return null;
  return shot.end - shot.start;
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
      camera: [shot.camera, shot.cameraAngle].filter(Boolean).join(' · '),
      motion: [shot.motion, shot.blocking].filter(Boolean).join(' · '),
      imagePrompt: shot.imagePrompt,
      videoPrompt: shot.videoPrompt,
      dialogue: shot.dialogue,
      sound: [shot.sound, shot.audioCue].filter(Boolean).join(' · '),
    }),
  );
}
