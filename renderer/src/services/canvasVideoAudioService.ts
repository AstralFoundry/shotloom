import { t } from '@/i18n';
import { canvasNodeDimensions } from '@/domain/graph/CanvasNodeDimensions';
import { registerImportedMaterial } from '@/store/assetStore';
import { addCanvasEdge } from '@/store/canvasGraphStore';
import { recordCanvasHistory } from '@/store/canvasHistoryStore';
import { addNode, setSelectedNodeIds } from '@/store/nodeStore';
import { store, touchProject } from '@/store/projectStore';
import { localMediaPath, mediaSourcePath, selectedNodeMedia } from '@/utils/nodeMedia';
import { desktopApi } from './desktopApi';

export interface SeparateCanvasVideoAudioOptions {
  /** 可选：独立音频节点标题；省略时沿用默认命名。 */
  audioTitle?: string;
  /** 可选：无声视频节点标题；省略时沿用默认命名。 */
  mutedVideoTitle?: string;
}

export interface SeparatedCanvasMedia {
  nodeId: string;
  title: string;
  filePath: string;
  size: number;
  mimeType: string;
}

export interface SeparateCanvasVideoAudioResult {
  success: true;
  /** 新增的无声视频节点与独立音频节点，顺序固定为 [无声视频, 音频]。 */
  nodeIds: string[];
  silentVideoNodeId: string;
  audioNodeId: string;
  silentVideo: SeparatedCanvasMedia;
  audio: SeparatedCanvasMedia;
}

/**
 * 把一个画布视频节点分离为无声视频与独立音频两个新节点（本地 FFmpeg，无费用）。
 * 源视频没有音轨时原生命令会抛出明确错误，调用方按真实回执处理，不在这里猜测或兜底。
 */
export async function separateCanvasVideoAudio(
  id: string,
  options: SeparateCanvasVideoAudioOptions = {},
): Promise<SeparateCanvasVideoAudioResult> {
  const source = (store.project.nodes || []).find((item: any) => item.id === id && !item.archived);
  const media = selectedNodeMedia(source, store.project);
  const path = mediaSourcePath(media) || localMediaPath(media);
  if (!source || source.type !== 'videoGeneration' || !path) {
    throw new Error(t('ui.canvasMediaActions.text.0072ae07'));
  }
  const stem = String(source.title || path.split(/[\\/]/).pop() || t('ui.canvasMediaActions.text.fa4e33b6'))
    .replace(/\.[a-z0-9]{1,10}$/i, '')
    .replace(/[\\/:*?"<>|]/g, '-');
  const audioName = t('ui.canvasMediaActions.text.460faab6', { value0: stem });
  const mutedVideoName = t('ui.canvasMediaActions.text.33fd2792', { value0: stem });
  const separated: any = await desktopApi.file.separateAudioToProject(path, audioName, mutedVideoName);
  const audioFile = separated?.audio;
  const videoFile = separated?.video;
  if ((!audioFile?.filePath && !audioFile?.path) || (!videoFile?.filePath && !videoFile?.path)) {
    throw new Error(t('ui.canvasMediaActions.text.ee712175'));
  }
  const registeredAudio = registerImportedMaterial(
    { ...audioFile, type: 'audio/mp4', mimeType: 'audio/mp4' },
    {
      resourceType: 'audio',
      source: 'audio-separation',
      sourceType: 'audio-separation',
      nodeType: 'audioGeneration',
      assetTag: t('ui.canvasMediaActions.assetTag.54fbe1e0'),
    },
  );
  const registeredVideo = registerImportedMaterial(
    { ...videoFile, type: 'video/mp4', mimeType: 'video/mp4' },
    {
      resourceType: 'video',
      source: 'audio-separation',
      sourceType: 'audio-separation',
      nodeType: 'videoGeneration',
      assetTag: t('ui.canvasMediaActions.assetTag.54fbe1e0'),
    },
  );
  if (!registeredAudio.material || !registeredVideo.material) {
    throw new Error(t('ui.canvasMediaActions.text.3c9c8010'));
  }
  recordCanvasHistory(t('ui.canvasMediaActions.text.282214c9'));
  const sourceDimensions = canvasNodeDimensions(source);
  const derivedX = Math.round(Number(source.x) || 0) + sourceDimensions.width + 80;
  const silentVideo: any = addNode('videoGeneration');
  silentVideo.title = options.mutedVideoTitle?.trim() || t('ui.canvasMediaActions.text.625d7a03', { value0: stem });
  silentVideo.prompt = '';
  silentVideo.x = derivedX;
  silentVideo.y = Math.round(Number(source.y) || 0);
  silentVideo.materialId = registeredVideo.material.id;
  silentVideo.assetId = registeredVideo.asset?.id || '';
  silentVideo.resourceType = 'video';
  silentVideo.sourceType = 'audio-separation';
  silentVideo.generatedFrom = { nodeId: source.id, type: 'audio-separation' };
  silentVideo.uploadedFile = {
    name: videoFile.name || mutedVideoName,
    path: videoFile.filePath || videoFile.path,
    filePath: videoFile.filePath || videoFile.path,
    type: 'video/mp4',
    size: videoFile.size || 0,
    materialId: silentVideo.materialId,
    assetId: silentVideo.assetId,
    resourceType: 'video',
    source: 'audio-separation',
  };
  registeredVideo.material.nodeId = silentVideo.id;
  const audio: any = addNode('audioGeneration');
  audio.title = options.audioTitle?.trim() || t('ui.canvasMediaActions.text.35872501', { value0: stem });
  audio.prompt = '';
  audio.x = derivedX;
  audio.y = Math.round(silentVideo.y + canvasNodeDimensions(silentVideo).height + 48);
  audio.materialId = registeredAudio.material.id;
  audio.assetId = registeredAudio.asset?.id || '';
  audio.resourceType = 'audio';
  audio.sourceType = 'audio-separation';
  audio.generatedFrom = { nodeId: source.id, type: 'audio-separation' };
  audio.uploadedFile = {
    name: audioFile.name || audioName,
    path: audioFile.filePath || audioFile.path,
    filePath: audioFile.filePath || audioFile.path,
    type: 'audio/mp4',
    size: audioFile.size || 0,
    materialId: audio.materialId,
    assetId: audio.assetId,
    resourceType: 'audio',
    source: 'audio-separation',
  };
  registeredAudio.material.nodeId = audio.id;
  addCanvasEdge(store.project, source.id, silentVideo.id, {
    touch: false,
    kind: 'derived-output',
    edge: { data: { skipTaskInput: true, derivation: 'audio-separation' } },
  });
  addCanvasEdge(store.project, source.id, audio.id, {
    touch: false,
    kind: 'derived-output',
    edge: { data: { skipTaskInput: true, derivation: 'audio-separation' } },
  });
  setSelectedNodeIds([silentVideo.id, audio.id]);
  touchProject();
  return {
    success: true,
    nodeIds: [silentVideo.id, audio.id],
    silentVideoNodeId: silentVideo.id,
    audioNodeId: audio.id,
    silentVideo: {
      nodeId: silentVideo.id,
      title: silentVideo.title,
      filePath: videoFile.filePath || videoFile.path,
      size: Number(videoFile.size || 0),
      mimeType: 'video/mp4',
    },
    audio: {
      nodeId: audio.id,
      title: audio.title,
      filePath: audioFile.filePath || audioFile.path,
      size: Number(audioFile.size || 0),
      mimeType: 'audio/mp4',
    },
  };
}
