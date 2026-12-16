import { t } from '../i18n/index.ts';
import type { VideoEditorAsset } from '../app/editor/videoEditorTypes';
import type { OpenReelAssetPayload } from '@/domain/editor/RuntimeContract';
import { desktopApi } from './desktopApi.ts';

/** Media descriptor and byte readers shared by the editor bridge and generic plugin capabilities. */

export function mimeForAsset(asset: VideoEditorAsset) {
  const name = String(asset.name || asset.sourceFile || asset.sourceUrl || "").toLowerCase();
  if (asset.type === "video") return "video/mp4";
  if (asset.type === "audio") return name.endsWith(".wav") ? "audio/wav" : "audio/mpeg";
  if (name.endsWith(".webp")) return "image/webp";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  return "image/png";
}

export async function readAssetBytes(asset: VideoEditorAsset) {
  const sourceFile = String(asset.sourceFile || "");
  if (sourceFile) {
    try {
      const buffer = await desktopApi.file.readArrayBuffer(sourceFile);
      if (buffer?.byteLength) return buffer;
    } catch {
      // 本地路径读不到时再尝试 sourceUrl。
    }
  }
  const sourceUrl = String(asset.sourceUrl || "");
  if (sourceUrl) {
    const response = await fetch(sourceUrl);
    if (!response.ok) throw new Error(t("ui.projectBridge.text.0da86ee8", { value0: asset.name }));
    return await response.arrayBuffer();
  }
  throw new Error(t("ui.projectBridge.text.a869d7d5", { value0: asset.name }));
}

export function assetDescriptor(asset: VideoEditorAsset): OpenReelAssetPayload {
  return {
    key: asset.id,
    name: String(asset.name || asset.sourceFile || asset.id),
    type: asset.type,
    mime: mimeForAsset(asset),
    bytes: new ArrayBuffer(0),
    duration: Number(asset.duration) || 0,
    width: Number(asset.width) || 0,
    height: Number(asset.height) || 0,
  };
}

export async function buildAssetPayload(asset: VideoEditorAsset): Promise<OpenReelAssetPayload> {
  const payload = assetDescriptor(asset);
  payload.bytes = await readAssetBytes(asset);
  return payload;
}
