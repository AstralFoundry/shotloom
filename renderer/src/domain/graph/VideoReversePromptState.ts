import type { VideoReverseOutputMode } from './VideoReverseCompiler.ts';
import type { VideoReverseFacts } from './VideoReverseFacts.ts';

/**
 * Reverse-prompt state stored on the result text node (`node.videoReversePrompt`),
 * mirroring BeefTV's `CanvasVideoReversePromptState`: the source video, the
 * chosen output mode and target video model, and the replacement/lock options.
 * The structured facts are cached in `facts` (BeefTV's `factIR`), while the
 * node's text content holds the compiled prompt for the chosen model/mode;
 * switching options recompiles locally from the cached facts (zero-cost).
 */
export type VideoReverseSource = {
  outputId?: string;
  materialId?: string;
  /** Recorded project asset revision, when the import/archive provides one. */
  checksum?: string;
  checksumAlgorithm?: string;
  /** The exact initial review task. A later re-run may have different inputs. */
  taskId?: string;
  evidenceNodeId?: string;
  evidenceMaterialId?: string;
};

export type VideoReversePromptState = {
  sourceNodeId: string;
  source?: VideoReverseSource;
  reviewModel?: string;
  outputMode: VideoReverseOutputMode;
  targetModel: string;
  includeNegative: boolean;
  includeAudio: boolean;
  preserveComposition?: boolean;
  replacementSubject?: string;
  replacementSetting?: string;
  facts?: VideoReverseFacts;
};

export function isVideoReversePromptState(value: unknown): value is VideoReversePromptState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<VideoReversePromptState>;
  return typeof state.sourceNodeId === 'string' && state.sourceNodeId !== '';
}
