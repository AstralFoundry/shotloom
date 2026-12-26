/** Animated Agent pet catalog contributed by a creative plugin manifest. */
export const AGENT_PET_STATES = ['idle', 'thinking', 'working', 'completed'] as const;
export type AgentPetState = (typeof AGENT_PET_STATES)[number];

export const AGENT_PET_PLUGIN_ID = 'shotloom.pets';

export interface AgentPetCatalogEntry {
  id: string;
  name: string;
  poster: string;
  clips: Record<AgentPetState, string>;
}

export interface AgentPetCatalog {
  pets: AgentPetCatalogEntry[];
}

export interface AgentPetPreset {
  id: string;
  name: string;
  poster: string;
  clips: Record<AgentPetState, string>;
}

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const imageExtension = /\.(png|webp|jpe?g)$/i;
const videoExtension = /\.webm$/i;

function safeMediaPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 240 &&
    !value.startsWith('/') &&
    !/[\\:\x00-\x1f\x7f]/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

export function isAgentPetCatalog(value: unknown): value is AgentPetCatalog {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const pets = (value as { pets?: unknown }).pets;
  if (!Array.isArray(pets) || !pets.length || pets.length > 64) return false;
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const pet of pets) {
    if (!pet || typeof pet !== 'object' || Array.isArray(pet)) return false;
    const { id, name, poster, clips } = pet as Record<string, unknown>;
    if (
      typeof id !== 'string' ||
      !idPattern.test(id) ||
      ids.has(id) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 80 ||
      !safeMediaPath(poster) ||
      !imageExtension.test(poster) ||
      !clips ||
      typeof clips !== 'object' ||
      Array.isArray(clips)
    )
      return false;
    ids.add(id);
    paths.add(poster);
    for (const state of AGENT_PET_STATES) {
      const clip = (clips as Record<string, unknown>)[state];
      if (!safeMediaPath(clip) || !videoExtension.test(clip)) return false;
      paths.add(clip);
    }
  }
  return paths.size >= 2;
}

export function agentPetCatalogPaths(catalog: AgentPetCatalog): string[] {
  return catalog.pets.flatMap((pet) => [pet.poster, ...AGENT_PET_STATES.map((state) => pet.clips[state])]);
}

/** Rewrite catalog-relative media paths to the installed plugin's protocol origin. */
export function agentPetPresetsFromCatalog(digest: string, catalog: AgentPetCatalog): AgentPetPreset[] {
  const base = `shotloom-plugin://${digest}/`;
  return catalog.pets.map((pet) => ({
    id: pet.id,
    name: pet.name,
    poster: base + pet.poster,
    clips: Object.fromEntries(AGENT_PET_STATES.map((state) => [state, base + pet.clips[state]])) as Record<
      AgentPetState,
      string
    >,
  }));
}
