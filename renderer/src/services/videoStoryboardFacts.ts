import { normalizeStoryboardSourceRange, type StoryboardSourceRange } from '../domain/graph/StoryboardScript.ts';
import { parseVideoReverseFacts, VIDEO_REVERSE_SCHEMA, type ReverseShot } from '../domain/graph/VideoReverseFacts.ts';
import { isVideoReversePromptState, type VideoReverseSource } from '../domain/graph/VideoReversePromptState.ts';
import type { ProjectNode, ProjectEdge, ProjectTaskRecord } from '../domain/project/ProjectDocument.ts';
import { createNodeMediaCatalog, mediaSourcePath } from '../utils/nodeMedia.ts';
import { isRecord } from '../utils/typeGuards.ts';

type FactProject = {
  nodes: ProjectNode[];
  edges: ProjectEdge[];
  materials: Record<string, unknown>[];
  tasks?: ProjectTaskRecord[];
};
type Candidate = { analysisNodeId: string; title: string };
type VisualPatch = Partial<Record<'plot' | 'shotSize' | 'camera' | 'motion' | 'characters', string>>;
type ShotPatch = { shotId: string; patch: VisualPatch };
type Unmatched = {
  shotId: string;
  reason:
    | 'missing_source_range'
    | 'unverified_source'
    | 'source_mismatch'
    | 'no_timed_match'
    | 'ambiguous_timed_match'
    | 'no_empty_fields';
};
type UnavailableReason =
  | 'no_source_ranges'
  | 'no_matching_analysis'
  | 'analysis_not_found'
  | 'source_mismatch'
  | 'missing_facts'
  | 'missing_timed_facts';
export type VideoStoryboardFactsPlan = { candidates: Candidate[]; unmatched: Unmatched[] } & (
  | { status: 'ready'; analysisNodeId: string; patches: ShotPatch[] }
  | { status: 'unavailable'; reason: UnavailableReason; patches: [] }
  | { status: 'ambiguous'; reason: 'multiple_analyses'; patches: [] }
);

type Pin = Pick<StoryboardSourceRange, 'nodeId' | 'outputId' | 'materialId'>;
type Media = Record<string, unknown>;
type Source = Pin & { path: string; checksum?: string; checksumAlgorithm?: string };
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const materialKey = (outputId?: string) => (outputId?.startsWith('material:') ? outputId.slice(9) : '');
const revision = (media: Media, material?: Media) => ({
  checksum: text(material?.checksum) || text(media.checksum),
  checksumAlgorithm: text(material?.checksumAlgorithm) || text(media.checksumAlgorithm),
});

/** Use only named records. A mutable node/upload slot is not an output identity by itself. */
function sourceResolver(project: FactProject) {
  const catalog = createNodeMediaCatalog(project);
  const nodes = new Map(project.nodes.filter((node) => !node.archived).map((node) => [node.id, node]));
  const materials = new Map(project.materials.map((item) => [item.id, item]));
  return {
    resolve(pin: Pin): Source | null {
      const node = nodes.get(pin.nodeId);
      if (!node || (node.type !== 'videoGeneration' && node.resourceType !== 'video')) return null;
      const outputs = catalog.outputs(node);
      const idFromOutput = materialKey(pin.outputId);
      if (idFromOutput && pin.materialId && idFromOutput !== pin.materialId) return null;
      const output = pin.outputId ? outputs.find((item) => item.id === pin.outputId) : undefined;
      if (pin.outputId && !output) return null;
      const materialId = pin.materialId || idFromOutput || text(output?.materialId);
      const material = materialId ? materials.get(materialId) : undefined;
      if (materialId && !material) return null;
      const media = output ?? material;
      const path = mediaSourcePath(media);
      if (!media || !path) return null;
      const kind = text(media.resourceType || media.mimeType || media.type);
      if (kind && kind !== 'video' && kind !== 'resource' && !kind.startsWith('video/')) return null;
      if (material && (mediaSourcePath(material) !== path || (output?.materialId && output.materialId !== materialId)))
        return null;
      if (
        material &&
        material.nodeId !== node.id &&
        ![node, node.uploadedFile, ...outputs].some(
          (item) => item && item.materialId === materialId && mediaSourcePath(item) === path,
        )
      )
        return null;
      return {
        nodeId: node.id,
        ...(pin.outputId ? { outputId: pin.outputId } : {}),
        materialId,
        path,
        ...revision(media, material),
      };
    },
    uniqueAtPath(source: Source) {
      // A legacy path is reliable only if there is no competing output at that address.
      // Catalog material entries and their resource aliases are one asset, not duplicates.
      const node = nodes.get(source.nodeId);
      const records = node ? [...catalog.outputs(node), node.uploadedFile, node] : [];
      const aliases = new Set<string>();
      for (const media of records) {
        if (!media || mediaSourcePath(media) !== source.path) continue;
        const materialId = text(media.materialId) || materialKey(text(media.id));
        const version = revision(media, materials.get(materialId));
        if (source.checksum && version.checksum && source.checksum !== version.checksum) return false;
        aliases.add(materialId ? `material:${materialId}` : `output:${media.id}`);
      }
      const materialAliases = project.materials.filter((item) => mediaSourcePath(item) === source.path);
      if (materialAliases.length > 1) return false;
      return aliases.size <= 1;
    },
  };
}

/** Capture IDs and the current project-recorded revision for an explicitly chosen review input. */
export function videoReviewSourceIdentity(project: FactProject, node: ProjectNode, media: Media): VideoReverseSource {
  const path = mediaSourcePath(media);
  const outputId = media === node || media === node.uploadedFile ? '' : text(media.id);
  const byPath = project.materials.filter((item) => mediaSourcePath(item) === path);
  const materialId =
    text(media.materialId) || materialKey(outputId) || (byPath.length === 1 ? text(byPath[0]?.id) : '');
  const source = sourceResolver(project).resolve({ nodeId: node.id, outputId, materialId });
  return source && source.path === path
    ? {
        ...(source.outputId ? { outputId: source.outputId } : {}),
        ...(source.materialId ? { materialId: source.materialId } : {}),
        ...(source.checksum ? { checksum: source.checksum, checksumAlgorithm: source.checksumAlgorithm } : {}),
      }
    : {};
}

function sameSource(a: Source, b: Source) {
  if (a.nodeId !== b.nodeId || a.path !== b.path) return false;
  if (a.outputId && b.outputId && a.outputId !== b.outputId) return false;
  if (a.materialId && b.materialId && a.materialId !== b.materialId) return false;
  return Boolean((a.outputId && a.outputId === b.outputId) || (a.materialId && a.materialId === b.materialId));
}

function receiptMatches(task: ProjectTaskRecord, source: Source, project: FactProject, captured?: VideoReverseSource) {
  const modelInputs = task.requestPayload?.modelInputs;
  if (!isRecord(modelInputs) || !Array.isArray(modelInputs.videos)) return false;
  const images = Array.isArray(modelInputs.images) ? modelInputs.images : [];
  const hasSheet = captured
    ? Boolean(
        captured.evidenceNodeId &&
          captured.evidenceMaterialId &&
          images.some(
            (item) =>
              isRecord(item) &&
              item.nodeId === captured.evidenceNodeId &&
              item.materialId === captured.evidenceMaterialId,
          ),
      )
    : images.some(
        (item) =>
          isRecord(item) &&
          project.edges.some(
            (edge) =>
              edge.target === item.nodeId &&
              edge.source === source.nodeId &&
              edge.data?.derivation === 'video-reverse-prompt' &&
              edge.data.skipTaskInput === true,
          ),
      );
  if (!hasSheet && (captured || !modelInputs.videos.length)) return false;
  return modelInputs.videos.every(
    (item) =>
      isRecord(item) &&
      item.nodeId === source.nodeId &&
      mediaSourcePath(item) === source.path &&
      (!source.materialId || !item.materialId || item.materialId === source.materialId),
  );
}

type Timed = { start: number; end: number; fact: ReverseShot };
function timedFacts(shots: ReverseShot[]): Timed[] {
  return shots.flatMap((fact) => {
    if (typeof fact?.start !== 'number' || typeof fact.end !== 'number') return [];
    const start = Math.round(fact.start * 1000);
    const end = Math.round(fact.end * 1000);
    return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start
      ? [{ start, end, fact }]
      : [];
  });
}

/** Conservative one-to-one alignment: both boundaries must agree, and jitter cannot consume most of a short shot. */
function fits(range: StoryboardSourceRange, timed: Timed) {
  const tolerance = Math.min(250, Math.min(range.endMs - range.startMs, timed.end - timed.start) / 5);
  return Math.abs(range.startMs - timed.start) <= tolerance && Math.abs(range.endMs - timed.end) <= tolerance;
}

/** Read-only planner. New reviews use their exact task receipt and recorded project revision;
 * legacy path-only evidence is accepted only against an unambiguous live pinned record.
 * This does not stat files or detect out-of-band byte edits; those must be reimported as new project assets. */
export function planVideoStoryboardFacts(
  project: FactProject,
  storyboard: { storyboardShots?: unknown },
  analysisNodeId?: string,
): VideoStoryboardFactsPlan {
  const resolver = sourceResolver(project);
  const rows = (Array.isArray(storyboard.storyboardShots) ? storyboard.storyboardShots : []).flatMap((row) => {
    if (!isRecord(row) || !text(row.id)) return [];
    const range = normalizeStoryboardSourceRange(row.sourceRange);
    const source = range && resolver.resolve(range);
    return [{ row, shotId: text(row.id), range, source }];
  });
  const tasks = new Map<string, ProjectTaskRecord[]>();
  for (const task of project.tasks ?? []) {
    if (!task.nodeId) continue;
    const owned = tasks.get(task.nodeId) ?? [];
    owned.push(task);
    tasks.set(task.nodeId, owned);
  }
  const reviews = project.nodes.flatMap((node) => {
    const state = node.videoReversePrompt;
    if (node.archived || node.type !== 'textGeneration' || !isVideoReversePromptState(state)) return [];
    const bindings = project.edges.filter(
      (edge) =>
        edge.source === state.sourceNodeId &&
        edge.target === node.id &&
        edge.data?.derivation === 'video-review-source' &&
        edge.data.skipTaskInput === true,
    );
    const path = bindings.length === 1 ? text(bindings[0]?.data?.sourceMediaPath) : '';
    const declared = state.source && resolver.resolve({ ...state.source, nodeId: state.sourceNodeId });
    const sourceMatches = ({ source }: (typeof rows)[number]) =>
      Boolean(
        source &&
          path &&
          source.path === path &&
          source.nodeId === state.sourceNodeId &&
          (state.source
            ? declared &&
              sameSource(source, declared) &&
              (!state.source.checksum ||
                (declared.checksum === state.source.checksum &&
                  declared.checksumAlgorithm === text(state.source.checksumAlgorithm)))
            : resolver.uniqueAtPath(source)),
      );
    const matched = rows.find(sourceMatches)?.source;
    const history = tasks.get(node.id) ?? [];
    const task = state.source?.taskId
      ? history.find((item) => item.id === state.source?.taskId)
      : !state.source && history.length === 1
        ? history[0]
        : undefined;
    const verifiedReceipt =
      matched && task?.status === 'completed' && receiptMatches(task, matched, project, state.source);
    // With a receipt, use cached facts only if they still agree with the original raw result.
    // A re-run or manually replaced body must never inherit the initial task's provenance.
    const raw = verifiedReceipt ? parseVideoReverseFacts(text(task.result?.text)) : null;
    const cached =
      state.facts?.schema === VIDEO_REVERSE_SCHEMA && Array.isArray(state.facts.shots) ? state.facts : null;
    const sameShots = raw && cached && JSON.stringify(raw.shots) === JSON.stringify(cached.shots);
    const facts = raw
      ? sameShots
        ? cached
        : raw
      : !state.source && history.length === 0 && !['running', 'queued', 'failed'].includes(node.status || '')
        ? cached
        : null;
    const timed = facts ? timedFacts(facts.shots) : [];
    const reason: UnavailableReason | undefined =
      !matched || (task?.status === 'completed' && !verifiedReceipt)
        ? 'source_mismatch'
        : !facts
          ? 'missing_facts'
          : !timed.length
            ? 'missing_timed_facts'
            : undefined;
    return [{ candidate: { analysisNodeId: node.id, title: text(node.title) }, sourceMatches, timed, reason }];
  });
  const candidates = reviews.filter((review) => !review.reason).map((review) => review.candidate);
  const unmatched: Unmatched[] = [];
  const unavailable = (reason: UnavailableReason): VideoStoryboardFactsPlan => ({
    status: 'unavailable',
    reason,
    candidates,
    patches: [],
    unmatched,
  });
  const selected = analysisNodeId
    ? reviews.find((review) => review.candidate.analysisNodeId === analysisNodeId)
    : candidates.length === 1
      ? reviews.find((review) => !review.reason)
      : undefined;
  if (!selected || selected.reason) {
    for (const row of rows) {
      if (!row.range) unmatched.push({ shotId: row.shotId, reason: 'missing_source_range' });
      else if (!row.source) unmatched.push({ shotId: row.shotId, reason: 'unverified_source' });
      else if (selected?.reason === 'source_mismatch')
        unmatched.push({ shotId: row.shotId, reason: 'source_mismatch' });
    }
    if (!rows.some((row) => row.range)) return unavailable('no_source_ranges');
    if (analysisNodeId && !selected) return unavailable('analysis_not_found');
    if (!analysisNodeId && candidates.length > 1)
      return { status: 'ambiguous', reason: 'multiple_analyses', candidates, patches: [], unmatched };
    return unavailable(
      selected?.reason ??
        (reviews.some((review) => review.reason === 'missing_timed_facts')
          ? 'missing_timed_facts'
          : reviews.some((review) => review.reason === 'missing_facts')
            ? 'missing_facts'
            : 'no_matching_analysis'),
    );
  }

  const patches: ShotPatch[] = [];
  const aligned = rows.map((row) =>
    row.range && selected.sourceMatches(row) ? selected.timed.filter((item) => fits(row.range!, item)) : [],
  );
  const uses = new Map<Timed, number>();
  for (const matches of aligned) for (const item of matches) uses.set(item, (uses.get(item) ?? 0) + 1);
  for (const [index, item] of rows.entries()) {
    const { row, shotId, range, source } = item;
    const matches = aligned[index] ?? [];
    const match = matches[0];
    const miss = (reason: Unmatched['reason']) => unmatched.push({ shotId, reason });
    if (!range) {
      miss('missing_source_range');
      continue;
    }
    if (!source) {
      miss('unverified_source');
      continue;
    }
    if (!selected.sourceMatches(item)) {
      miss('source_mismatch');
      continue;
    }
    if (!match) {
      miss('no_timed_match');
      continue;
    }
    if (matches.length !== 1 || uses.get(match) !== 1) {
      miss('ambiguous_timed_match');
      continue;
    }
    const { fact } = match;
    // Deliberately exclude compiled prompts and unstructured audio (including dialogue/sound).
    const visual = {
      plot: fact.visual,
      shotSize: fact.framing,
      camera: fact.camera,
      motion: fact.motion,
      characters: fact.subjects,
    };
    const patch: VisualPatch = {};
    for (const key of Object.keys(visual) as (keyof VisualPatch)[]) {
      const value = text(visual[key]);
      if (value && !text(row[key])) patch[key] = value;
    }
    if (Object.keys(patch).length) patches.push({ shotId, patch });
    else miss('no_empty_fields');
  }
  return { status: 'ready', analysisNodeId: selected.candidate.analysisNodeId, candidates, patches, unmatched };
}
