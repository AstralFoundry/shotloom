import { toolDefs } from "@openreel/agent/registry";
import { shotloomMessage } from "../shotloom-mode";
import type {
  ClipStudioRuntimeController,
  EditorAgentHostCall,
  EditorAgentInvocation,
  EditorAgentToolCatalog,
  OpenReelAssetPayload,
  OpenReelBridgeState,
} from "./runtime-types";

type AnyRecord = Record<string, any>;

export type { EditorAgentHostCall, EditorAgentInvocation, EditorAgentToolCatalog };
export type EditorAgentToolEnvironment = {
  agentTools?: EditorAgentToolCatalog | null;
  desktopProject?: boolean;
  callHost?: EditorAgentHostCall;
};

const MEDIA_HINT = "video_project_import_media 用上面的 id 作为 assetId。alreadyAdded 为真表示该产物已经在剪辑工程媒体库里，不要重复导入。省略 atSec 时片段追加到目标轨道末尾，一次提交多段即按顺序首尾相接；缺少媒体信息的来源不会出现在这里。";
const IMPORT_HINT = "把 mediaId 用作 clip/add 的 mediaId；目标 trackId 从 video_project_get 读取。";
const SNAPSHOT_HINT = "以上 id 都是 OpenReel 原生 id。先调用 video_project_action_catalog 查看可用动作，再用 video_project_actions 提交。";
const UNLOCK_HINT = "这些工具已在本会话解锁，可直接调用；参数以各自 schema 为准。";

const asRecord = (value: unknown): AnyRecord => value && typeof value === "object" && !Array.isArray(value) ? value as AnyRecord : {};
const asList = (value: unknown): AnyRecord[] => Array.isArray(value)
  ? value.filter(item => item && typeof item === "object" && !Array.isArray(item)) as AnyRecord[]
  : [];
const number = (value: unknown, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value: unknown, min: number, max: number) => Math.min(max, Math.max(min, number(value, min)));

function nativeSnapshot(state: OpenReelBridgeState, nodeId: string) {
  const native = asRecord(state.native);
  const timeline = asRecord(native.timeline);
  const media = asList(asRecord(native.mediaLibrary).items);
  return {
    nodeId,
    name: native.name,
    settings: native.settings,
    duration: Number(timeline.duration) || 0,
    media: media.map(item => ({
      id: item.id,
      assetId: item.shotloomAssetId,
      name: item.name,
      type: item.type,
      metadata: item.metadata,
    })),
    tracks: timeline.tracks || [],
    textClips: native.textClips || [],
    shapeClips: native.shapeClips || [],
    svgClips: native.svgClips || [],
    stickerClips: native.stickerClips || [],
    playhead: state.playhead,
    selectedClipIds: Array.isArray(state.selectedClipIds) ? state.selectedClipIds : [],
    canUndo: state.canUndo,
    canRedo: state.canRedo,
    hint: SNAPSHOT_HINT,
  };
}

/**
 * Diagnostics and frame lookup use the same loose project summary the editor UI
 * uses. OpenReel's serialized project is the source of truth; this projection
 * only reads ids, ranges and asset references.
 */
function summaryFromNative(state: OpenReelBridgeState) {
  const native = asRecord(state.native);
  const timeline = asRecord(native.timeline);
  const mediaItems = asList(asRecord(native.mediaLibrary).items);
  const mediaById = new Map<string, AnyRecord>();
  const assets: AnyRecord[] = [];
  const seenAssets = new Set<string>();
  for (const item of mediaItems) {
    const key = String(item.shotloomAssetId || item.id || "");
    if (!key) continue;
    mediaById.set(String(item.id || ""), item);
    if (seenAssets.has(key)) continue;
    seenAssets.add(key);
    const metadata = asRecord(item.metadata);
    assets.push({
      id: key,
      name: String(item.name || key),
      type: String(item.type || "video"),
      duration: Number(metadata.duration) || 0,
      width: Number(metadata.width) || 0,
      height: Number(metadata.height) || 0,
    });
  }
  const tracks: AnyRecord[] = [];
  const nativeTracks = asList(timeline.tracks);
  for (const track of nativeTracks) {
    const trackType = String(track.type || "video");
    if (trackType !== "video" && trackType !== "audio" && trackType !== "image" && trackType !== "graphics") continue;
    const summaryType = trackType === "audio" ? "audio" : trackType === "video" ? "video" : "overlay";
    tracks.push({
      id: String(track.id || ""),
      type: summaryType,
      name: String(track.name || ""),
      clips: asList(track.clips).map(clip => {
        const mediaItem = mediaById.get(String(clip.mediaId || ""));
        return {
          id: String(clip.id || ""),
          type: summaryType === "audio" ? "audio" : summaryType === "video" ? "video" : "image",
          assetId: String(mediaItem?.shotloomAssetId || clip.mediaId || ""),
          timelineStart: Math.max(0, Number(clip.startTime) || 0),
          duration: Math.max(0.01, Number(clip.duration) || 0.01),
          trimStart: Math.max(0, Number(clip.inPoint) || 0),
          trimEnd: Math.max(0, Number(clip.outPoint) || 0),
          speed: Number(clip.speed) || 1,
        };
      }),
    });
  }
  const textClips = asList(native.textClips);
  if (textClips.length) {
    tracks.push({
      id: "track-text-openreel",
      type: "text",
      name: "text",
      clips: textClips.map(clip => ({
        id: String(clip.id || ""),
        type: "text",
        timelineStart: Math.max(0, Number(clip.startTime) || 0),
        duration: Math.max(0.01, Number(clip.duration) || 0.01),
      })),
    });
  }
  const transitionClips: AnyRecord[] = [];
  for (const track of nativeTracks) {
    const trackClips = asList(track.clips);
    for (const transition of asList(track.transitions)) {
      const target = trackClips.find(clip => clip.id === transition.clipBId);
      if (!target) continue;
      transitionClips.push({
        id: String(transition.id || ""),
        type: "transition",
        timelineStart: Math.max(0, (Number(target.startTime) || 0) - (Number(transition.duration) || 0.6) / 2),
        duration: Number(transition.duration) || 0.6,
        fromClipId: String(transition.clipAId || ""),
        toClipId: String(transition.clipBId || ""),
      });
    }
  }
  if (transitionClips.length) {
    tracks.push({ id: "track-transition-openreel", type: "transition", name: "transition", clips: transitionClips });
  }
  return { assets, tracks };
}

function editorClipDuration(clip: AnyRecord) {
  return clip.type === "video" || clip.type === "audio"
    ? Math.max(0, number(clip.trimEnd) - number(clip.trimStart)) / clamp(clip.speed || 1, 0.5, 2)
    : Math.max(0, number(clip.duration));
}

function summaryDuration(project: AnyRecord) {
  let duration = 0;
  for (const track of asList(project.tracks)) {
    for (const clip of asList(track.clips)) {
      duration = Math.max(duration, number(clip.timelineStart) + editorClipDuration(clip));
    }
  }
  return duration;
}

export function editorAgentDiagnostics(project: AnyRecord) {
  const assets = new Set<string>(asList(project.assets).map(asset => String(asset.id)));
  const gaps: AnyRecord[] = [];
  const overlaps: AnyRecord[] = [];
  const missingAssets: AnyRecord[] = [];
  const invalidTransitions: AnyRecord[] = [];
  const clipById = new Map<string, AnyRecord>();
  for (const track of asList(project.tracks)) {
    for (const clip of asList(track.clips)) clipById.set(String(clip.id), clip);
  }
  for (const track of asList(project.tracks)) {
    // Only the primary video/audio tracks are expected to be contiguous.
    if (track.type !== "video" && track.type !== "audio") continue;
    let previousEnd = 0;
    const clips = [...asList(track.clips)].sort((a, b) => number(a.timelineStart) - number(b.timelineStart));
    for (const clip of clips) {
      const start = number(clip.timelineStart);
      const end = start + editorClipDuration(clip);
      if (start > previousEnd + 0.001) gaps.push({ trackId: track.id, fromSec: previousEnd, toSec: start });
      if (start < previousEnd - 0.001) overlaps.push({ trackId: track.id, fromSec: start, toSec: Math.min(end, previousEnd) });
      if (clip.assetId && !assets.has(String(clip.assetId))) {
        missingAssets.push({ trackId: track.id, clipId: clip.id, assetId: clip.assetId });
      }
      previousEnd = Math.max(previousEnd, end);
    }
  }
  for (const track of asList(project.tracks)) {
    for (const clip of asList(track.clips)) {
      if (clip.type !== "transition") continue;
      const from = clipById.get(String(clip.fromClipId || ""));
      const to = clipById.get(String(clip.toClipId || ""));
      if (!from || !to) {
        invalidTransitions.push({
          trackId: track.id, clipId: clip.id,
          fromClipId: clip.fromClipId || "", toClipId: clip.toClipId || "",
          reason: "转场引用的片段不存在",
        });
        continue;
      }
      const fromEnd = number(from.timelineStart) + editorClipDuration(from);
      if (Math.abs(number(to.timelineStart) - fromEnd) > 0.05) {
        invalidTransitions.push({
          trackId: track.id, clipId: clip.id, fromClipId: from.id, toClipId: to.id,
          reason: "转场两端片段不相邻",
        });
        continue;
      }
      const transitionCenter = number(clip.timelineStart) + editorClipDuration(clip) / 2;
      if (Math.abs(transitionCenter - number(to.timelineStart)) > 0.05) {
        invalidTransitions.push({
          trackId: track.id, clipId: clip.id, fromClipId: from.id, toClipId: to.id,
          reason: "转场未以接缝为中心",
          expectedStartSec: Math.max(0, number(to.timelineStart) - editorClipDuration(clip) / 2),
        });
      }
    }
  }
  return { durationSec: summaryDuration(project), gaps, overlaps, missingAssets, invalidTransitions };
}

function findSummaryClip(project: AnyRecord, clipId: string) {
  for (const track of asList(project.tracks)) {
    for (const clip of asList(track.clips)) {
      if (String(clip.id || "") === clipId) return { track, clip };
    }
  }
  return undefined;
}

function imageDataUrl(bytes: ArrayBuffer | ArrayBufferView) {
  const view = bytes instanceof ArrayBuffer
    ? new Uint8Array(bytes)
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < view.length; index += chunk) {
    binary += String.fromCharCode(...view.subarray(index, index + chunk));
  }
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

export async function invokeEditorAgentTool(
  runtime: ClipStudioRuntimeController,
  method: string,
  args: unknown[],
  environment: EditorAgentToolEnvironment = {},
): Promise<unknown> {
  const input = asRecord(args[0]);
  const context = asRecord(args[1]);
  const toolId = String(context.toolId || method);
  const nodeId = String(context.nodeId || "");
  const desktopProject = environment.desktopProject === true;
  const descriptors = new Map<string, AnyRecord>();
  for (const descriptor of asList(environment.agentTools?.tools)) {
    if (typeof descriptor.id === "string") descriptors.set(descriptor.id, descriptor);
  }
  const nativeTools = new Map<string, AnyRecord>();
  for (const tool of toolDefs()) nativeTools.set(`openreel_${tool.name}`, tool);
  const callHost = async (name: string, payload: Record<string, unknown>) => {
    if (!environment.callHost) throw new Error("Host capability unavailable");
    return environment.callHost(name, payload);
  };

  if (toolId.startsWith("openreel_")) {
    const nativeName = method.startsWith("openreel_") ? method.slice("openreel_".length) : method;
    const id = `openreel_${nativeName}`;
    const tool = nativeTools.get(id);
    if (!tool || id !== toolId) throw new Error(`Unknown editor tool: ${toolId}`);
    const descriptor = descriptors.get(id);
    if (!descriptor) throw new Error(`Tool unavailable: ${toolId}`);
    const result = await runtime.executeNativeTool(nativeName, input) as AnyRecord;
    const { image, ...base } = result;
    const receipt: AnyRecord = { ...base };
    if (receipt.data && typeof receipt.data === "object" && !Array.isArray(receipt.data)) {
      const data = { ...(receipt.data as AnyRecord) };
      for (const key of ["coreWorkflow", "recoveryWorkflow", "suggestedNextTools"]) {
        if (!Array.isArray(data[key])) continue;
        data[key] = (data[key] as unknown[]).filter(name => {
          if (typeof name !== "string") return false;
          const candidateId = name.startsWith("openreel_") ? name : `openreel_${name}`;
          if (!nativeTools.has(candidateId)) return false;
          const candidate = descriptors.get(candidateId);
          return Boolean(candidate) && !(candidate?.requiresDesktopProject && !desktopProject);
        });
      }
      receipt.data = data;
    }
    return {
      ...receipt,
      success: result.ok,
      applied: result.ok && (!tool.readOnly || Boolean(result.outputs?.length)),
      ...(image ? {
        __toolAttachments: [{
          type: "file", mime: image.mimeType || "image/png",
          filename: "openreel-preview.png", url: image.dataUrl,
        }],
      } : {}),
    };
  }

  switch (toolId) {
    case "video_project_media": {
      const candidates = asRecord(await callHost("media.candidates", {}));
      return { assets: asList(candidates.assets), hint: MEDIA_HINT };
    }
    case "video_project_get":
      return nativeSnapshot(await runtime.getState(), nodeId);
    case "video_project_action_catalog":
      return runtime.getActionCatalog() || { error: shotloomMessage("tool.feedback.editor.catalogNotReady") };
    case "video_project_actions": {
      const catalog = runtime.getActionCatalog();
      if (!catalog) return { success: false, error: shotloomMessage("tool.feedback.editor.catalogNotReady") };
      const allowed = new Set(catalog.actions.map(action => action.type));
      const denied = new Set(catalog.denylist);
      const actions = asList(input.actions) as Array<{ type?: string; params?: Record<string, unknown> }>;
      for (const action of actions) {
        if (!action?.type || denied.has(action.type) || !allowed.has(action.type)) {
          return { success: false, error: shotloomMessage("tool.feedback.actionDenied", { type: action?.type || "" }) };
        }
      }
      const result = await runtime.executeActions(actions as never, {
        validateOnly: input.validateOnly === true,
        description: String(input.description || shotloomMessage("tool.feedback.editor.actions")),
      });
      const next = result.state || await runtime.getState();
      return {
        success: result.success,
        applied: result.success && input.validateOnly !== true,
        validated: result.success,
        appliedCount: input.validateOnly === true ? 0 : result.results.filter(item => item.success).length,
        results: result.results,
        error: result.error,
        summary: nativeSnapshot(next, nodeId),
      };
    }
    case "video_project_import_media": {
      const result = asRecord(await callHost("media.payload", { assetId: String(input.assetId || "") }));
      if (result.success !== true) {
        return {
          success: false,
          error: result.code === "missingAsset"
            ? shotloomMessage("tool.feedback.editor.missingAsset")
            : String(result.error || shotloomMessage("tool.feedback.editor.missingAsset")),
        };
      }
      const payload = asRecord(result.payload) as OpenReelAssetPayload;
      const imported = await runtime.importAssets([payload]);
      const first = imported[0];
      if (!first) return { success: false, error: shotloomMessage("tool.feedback.editor.noMediaId") };
      return {
        success: true,
        mediaId: first.mediaId,
        assetId: String(result.id || payload.key || ""),
        name: String(result.name || first.name || payload.name || ""),
        hint: IMPORT_HINT,
      };
    }
    case "video_project_view": {
      const state = await runtime.getState();
      const time = Number(input.timeSec);
      const native = asRecord(state.native);
      const duration = Number(asRecord(native.timeline).duration) || summaryDuration(summaryFromNative(state));
      if (!Number.isFinite(time) || time < 0 || time > duration) {
        return { success: false, error: shotloomMessage("tool.feedback.editor.playheadRange") };
      }
      await runtime.seek(time);
      return { success: true, playheadSec: time };
    }
    case "video_project_diagnostics": {
      const state = await runtime.getState();
      return editorAgentDiagnostics(summaryFromNative(state));
    }
    case "video_project_frame": {
      const state = await runtime.getState();
      const project = summaryFromNative(state);
      const found = findSummaryClip(project, String(input.clipId || ""));
      if (!found || found.clip.type !== "video") {
        return { success: false, error: shotloomMessage("tool.feedback.editor.missingClip") };
      }
      const { clip } = found;
      const start = number(clip.timelineStart);
      const end = start + editorClipDuration(clip);
      const timeSec = Number(input.timeSec);
      if (!Number.isFinite(timeSec) || timeSec < start || timeSec >= end) {
        return { success: false, error: shotloomMessage("tool.feedback.clipRange", { start, end }) };
      }
      const sourceSec = number(clip.trimStart) + (timeSec - start) * number(clip.speed || 1, 1);
      try {
        const frame = asRecord(await callHost("media.frame", {
          assetId: String(clip.assetId || ""),
          sourceSec,
          filename: `agent-frame-${clip.id}.png`,
        }));
        if (frame.success !== true) {
          if (frame.code === "noSourceFile" || frame.code === "invalidRequest") {
            return { success: false, error: shotloomMessage("tool.feedback.editor.noSourceFile") };
          }
          if (frame.code === "noFile") return { success: false, error: shotloomMessage("tool.feedback.frame.noFile") };
          if (frame.code === "unreadable") return { success: false, error: shotloomMessage("tool.feedback.frame.unreadable") };
          return { success: false, error: String(frame.error || shotloomMessage("tool.feedback.frame.noFile")) };
        }
        const bytes = frame.bytes as ArrayBuffer | ArrayBufferView | undefined;
        if (!bytes || !bytes.byteLength) {
          return { success: false, error: shotloomMessage("tool.feedback.frame.unreadable") };
        }
        return {
          success: true,
          clipId: clip.id,
          projectTimeSec: timeSec,
          sourceTimeSec: sourceSec,
          evidence: "源视频帧；不含时间线合成效果",
          __toolAttachments: [{ type: "file", mime: "image/jpeg", filename: "frame.jpg", url: imageDataUrl(bytes) }],
        };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    case "video_project_export": {
      try {
        const result = await callHost("node.export", { requestKey: String(context.turnId || "") }) as AnyRecord | null;
        if (!result) return { success: false, applied: false, canceled: true, error: "用户取消保存，未导出视频" };
        const path = String(result.filePath || result.path || "");
        if (!path) return { success: false, applied: false, error: "导出未返回文件路径，不能确认成片已生成" };
        return {
          success: true,
          applied: result.applied ?? true,
          filePath: path,
          name: result.name || "",
          durationSec: result.duration,
          ...(result.deliveryId ? { deliveryId: result.deliveryId } : {}),
          ...(result.nodeId ? { nodeId: result.nodeId } : {}),
          ...(result.materialId ? { materialId: result.materialId } : {}),
          ...(result.revision ? { revision: result.revision } : {}),
          ...(result.replayed ? { replayed: true } : {}),
        };
      } catch (error) {
        return { success: false, applied: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    case "video_project_history": {
      const state = await runtime.getState();
      if (input.action === "undo" && !state.canUndo) {
        return { success: false, applied: false, error: shotloomMessage("tool.feedback.editor.noUndo") };
      }
      if (input.action === "redo" && !state.canRedo) {
        return { success: false, applied: false, error: shotloomMessage("tool.feedback.editor.noRedo") };
      }
      try {
        const next = input.action === "undo" ? await runtime.undo() : await runtime.redo();
        return { success: true, applied: true, action: input.action, summary: nativeSnapshot(next, nodeId) };
      } catch {
        return { success: false, applied: false, error: shotloomMessage("tool.feedback.editor.historyFailed") };
      }
    }
    case "editor_find_tools": {
      const limit = Math.min(Math.max(Number(input.limit) || 12, 1), 40);
      const terms = String(input.query || "").toLowerCase().split(/\s+/).filter(Boolean);
      const scored: Array<{ tool: AnyRecord; hits: number }> = [];
      for (const tool of nativeTools.values()) {
        const id = `openreel_${tool.name}`;
        if (!descriptors.has(id)) continue;
        const haystack = `${tool.name} ${tool.title} ${tool.description} ${tool.domain}`.toLowerCase();
        const hits = terms.filter(term => haystack.includes(term)).length;
        if (hits > 0) scored.push({ tool, hits });
      }
      scored.sort((a, b) => b.hits - a.hits);
      const available = scored.slice(0, limit).filter(({ tool }) => {
        const descriptor = descriptors.get(`openreel_${tool.name}`);
        return !(descriptor?.requiresDesktopProject && !desktopProject);
      });
      return {
        success: true,
        tools: available.map(({ tool }) => ({
          name: `openreel_${tool.name}`, title: tool.title, description: tool.description,
        })),
        unlockedTools: available.map(({ tool }) => `openreel_${tool.name}`),
        unlockedCount: available.length,
        hint: available.length
          ? UNLOCK_HINT
          : `目录中没有匹配「${String(input.query || "")}」的原生工具；改用已有工具或向用户说明该能力不可用。`,
      };
    }
    default:
      throw new Error(`Unknown editor tool: ${toolId}`);
  }
}
