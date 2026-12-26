import { defineCommand } from '../registry';
import { beginMediaTask, finishMediaTask } from '../../core/media';
import { appDataDir } from '../../core/paths';
import { resolveMediaSource } from '../../core/remoteMedia';
import { exportVideoEditorProject, parseVideoEditorProject, type VideoEditorProject } from '../../core/videoExport';

/**
 * 剪辑导出 IPC：file_export_video_project。
 * 命令名与参数形状（requestId/target/project）由渲染进程的 Electron 适配器使用。
 *
 * 取消不在这里另注册命令：Rust 的导出与其它长时媒体任务共用 media_task_cancel +
 * requestId 登记表，Electron 侧同一份登记表在 core/media.ts（media_task_cancel 由媒体命令模块拥有）。
 * 这里只把本次导出登记进去，渲染进程取消时仍走 media_task_cancel 同一个 requestId。
 *
 * Rust 版导出不 emit 任何进度事件，因此这里也不广播事件；调用方通过 Promise 的
 * 完成/拒绝观察结果（取消映射为 native.error.931ead0596）。
 */

/** 素材已迁到对象存储时 sourceFile 是公网地址：导出前先取回本地可读副本。 */
async function resolveEditorProjectAssets(project: VideoEditorProject): Promise<VideoEditorProject> {
  const assets = await Promise.all(
    project.assets.map(async (asset) => {
      const remoteSource = /^https?:\/\//i.test(asset.sourceFile)
        ? asset.sourceFile
        : !asset.sourceFile && /^https?:\/\//i.test(asset.sourceUrl)
          ? asset.sourceUrl
          : '';
      if (!remoteSource) return asset;
      return { ...asset, sourceFile: await resolveMediaSource(remoteSource, appDataDir) };
    }),
  );
  return { ...project, assets };
}

defineCommand('file_export_video_project', async (args) => {
  const requestId = String(args.requestId ?? '');
  const target = String(args.target ?? '');
  const project = await resolveEditorProjectAssets(parseVideoEditorProject(args.project));
  const cancelled = beginMediaTask(requestId);
  try {
    return await exportVideoEditorProject(target, project, cancelled);
  } finally {
    finishMediaTask(requestId);
  }
});
