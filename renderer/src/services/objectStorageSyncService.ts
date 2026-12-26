import { t } from '../i18n/index.ts';
import { desktopApi } from './desktopApi';
import { store, touchProject, writeProjectNow } from '@/store/projectStore';
import { settingsStore } from '@/store/settingsStore';
import { objectStorageSyncStore, resetObjectStorageSyncState } from '@/store/objectStorageSyncStore';
import { loadLocalAssetLibrary, localAssetLibrary, saveLocalAssetLibrary } from '@/store/localAssetLibraryStore';
import { showToast } from '@/store/notificationStore';
import {
  collectObjectStorageCandidates,
  isRemoteMediaAddress,
  markLocalResourceRemoved,
  replaceMediaPathInDocuments,
} from '@/domain/asset/ObjectStorageSync';
import { projectAssetRoot } from '@/utils/assetPaths';
import { objectStorageConfigErrors } from '../../../shared/objectStorage.ts';

/**
 * 对象存储资源同步：启用并配置好对象存储后，把工程与全局素材库里的本地媒体
 * 上传到桶，随后把工程、画布历史、剪辑工程与历史快照中的本地路径替换成公网地址，
 * 保存成功后删除本地副本。新生成或导入的资源落在本地后由同一流程在后台替换。
 *
 * 任何一步失败都保留本地文件与本地路径，下一次调度重试；不截断、不伪造成功。
 */

let running: Promise<void> | null = null;
let scheduledTimer: ReturnType<typeof setTimeout> | null = null;
const failedPaths = new Set<string>();

export function objectStorageSyncReady(): boolean {
  const config = settingsStore.objectStorage;
  return config.enabled === true && objectStorageConfigErrors(config).length === 0;
}

function candidateRecord(library: unknown) {
  return collectObjectStorageCandidates(store.project, library);
}

function collectStringValues(value: unknown, out: string[] = [], seen = new Set<object>()): string[] {
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, out, seen);
    return out;
  }
  for (const item of Object.values(value as Record<string, unknown>)) collectStringValues(item, out, seen);
  return out;
}

function pathStillReferenced(oldPath: string, url: string): boolean {
  const variants = new Set([
    oldPath,
    `shotloom://asset/${encodeURIComponent(oldPath)}`,
    ...(oldPath.startsWith('/') ? [`file://${oldPath}`] : []),
  ]);
  const values = collectStringValues({ project: store.project, library: localAssetLibrary.catalog });
  return values.some((value) => variants.has(value) && value !== url);
}

async function deleteLocalCopies(oldPath: string, roots: string[]): Promise<boolean> {
  if (!roots.length) return false;
  try {
    const result = await desktopApi.objectStorage.deleteLocal(oldPath, roots);
    return result?.deleted === true;
  } catch {
    return false;
  }
}

async function migrateOne(candidate: {
  path: string;
  name: string;
  mimeType: string;
}): Promise<'uploaded' | 'skipped'> {
  const oldPath = candidate.path;
  if (isRemoteMediaAddress(oldPath)) return 'skipped';
  const upload = await desktopApi.objectStorage.upload({
    filePath: oldPath,
    fileName: candidate.name,
    mimeType: candidate.mimeType,
  });
  if (!upload?.url) throw new Error(t('errors.objectStorageUploadMissing'));

  const libraryBefore = JSON.stringify(localAssetLibrary.catalog.materials);
  const replacedProject = replaceMediaPathInDocuments(
    store.project,
    localAssetLibrary.catalog.materials,
    oldPath,
    upload.url,
    upload.key,
  );
  const libraryChanged = JSON.stringify(localAssetLibrary.catalog.materials) !== libraryBefore;
  if (replacedProject > 0 || libraryChanged) touchProject();
  if (libraryChanged) await saveLocalAssetLibrary();

  const directory = store.projectDir;
  if (directory) {
    await desktopApi.objectStorage.replaceMediaPath(directory, oldPath, upload.url);
    // 先把远端地址写入工程文件，再考虑删除本地副本，避免崩溃后工程仍指向已删文件。
    const saved = await writeProjectNow();
    if (!saved) throw new Error(t('settings.objectStorage.syncSaveFailed'));
  } else if (replacedProject > 0) {
    // 工程尚未保存到磁盘时无法持久化新地址，保留本地副本，等保存后再清理。
    return 'uploaded';
  }

  if (pathStillReferenced(oldPath, upload.url)) return 'uploaded';
  const project = store.project as {
    library?: { assetRootDir?: string };
    series?: { assetRootDir?: string };
  };
  const roots = [
    ...new Set(
      [
        String(directory ? projectAssetRoot(store.project, directory) : projectAssetRoot(store.project, '')),
        String(project?.library?.assetRootDir || ''),
        String(project?.series?.assetRootDir || ''),
        String((await desktopApi.file.getGlobalAssetRoot?.().catch(() => '')) || ''),
      ].filter(Boolean),
    ),
  ];
  const deleted = await deleteLocalCopies(oldPath, roots);
  if (deleted) {
    markLocalResourceRemoved(store.project.materials || [], upload.url);
    markLocalResourceRemoved(localAssetLibrary.catalog.materials, upload.url);
    touchProject();
    await saveLocalAssetLibrary().catch(() => undefined);
  }
  return 'uploaded';
}

/** 等待当前同步任务；没有任务时立即返回。 */
export function objectStorageSyncTask(): Promise<void> {
  return running || Promise.resolve();
}

let rescanRequested = false;

/**
 * 盘点并同步所有仍在本地路径上的资源。已运行中的任务直接复用，并在本轮结束后
 * 再补扫一次，避免运行期间新落盘的资源被漏掉；失败项保留在 failedPaths 里，
 * 下一轮调度不会反复重试同一个失败项，也不会抹掉失败记录，直到用户重试或修改存储配置。
 */
export function startObjectStorageSync(): Promise<void> {
  if (running) {
    rescanRequested = true;
    return running;
  }
  if (!objectStorageSyncReady()) return Promise.resolve();
  running = (async () => {
    try {
      await loadLocalAssetLibrary(true);
      const candidates = candidateRecord(localAssetLibrary.catalog.materials).filter(
        (item) => !failedPaths.has(item.path),
      );
      if (!candidates.length) {
        if (objectStorageSyncStore.phase === 'scanning' || objectStorageSyncStore.phase === 'running') {
          resetObjectStorageSyncState({
            phase: 'idle',
            startedAt: objectStorageSyncStore.startedAt,
            finishedAt: new Date().toISOString(),
          });
        } else if (objectStorageSyncStore.phase === 'failed' && failedPaths.size === 0) {
          resetObjectStorageSyncState({ phase: 'idle', finishedAt: new Date().toISOString() });
        }
        return;
      }
      resetObjectStorageSyncState({
        phase: 'running',
        startedAt: new Date().toISOString(),
        total: candidates.length,
        failed: failedPaths.size,
        error: objectStorageSyncStore.error,
      });
      for (const candidate of candidates) {
        if (!objectStorageSyncReady()) {
          // 同步过程中用户关闭或改坏了配置：停止迁移，未处理项下次重新盘点。
          objectStorageSyncStore.finishedAt = new Date().toISOString();
          objectStorageSyncStore.phase = 'idle';
          objectStorageSyncStore.current = '';
          return;
        }
        objectStorageSyncStore.current = candidate.name;
        try {
          const outcome = await migrateOne(candidate);
          if (outcome === 'uploaded') objectStorageSyncStore.uploaded += 1;
          else objectStorageSyncStore.skipped += 1;
        } catch (error) {
          failedPaths.add(candidate.path);
          objectStorageSyncStore.failed += 1;
          objectStorageSyncStore.error = error instanceof Error ? error.message : String(error);
        } finally {
          objectStorageSyncStore.processed += 1;
          objectStorageSyncStore.current = '';
        }
      }
      objectStorageSyncStore.finishedAt = new Date().toISOString();
      objectStorageSyncStore.failed = Math.max(objectStorageSyncStore.failed, failedPaths.size);
      objectStorageSyncStore.phase = failedPaths.size > 0 ? 'failed' : 'completed';
      if (objectStorageSyncStore.uploaded > 0 && failedPaths.size === 0) {
        showToast(t('settings.objectStorage.syncDone', { count: objectStorageSyncStore.uploaded }), 'success');
      }
    } catch (error) {
      objectStorageSyncStore.phase = 'failed';
      objectStorageSyncStore.error = error instanceof Error ? error.message : String(error);
      objectStorageSyncStore.finishedAt = new Date().toISOString();
    } finally {
      running = null;
      if (rescanRequested) {
        rescanRequested = false;
        if (objectStorageSyncReady()) void startObjectStorageSync();
      }
    }
  })();
  return running;
}

/** 资源发生变化后延迟调度一次同步，避免每次保存都立刻扫描。 */
export function scheduleObjectStorageSync(delay = 600): void {
  if (!objectStorageSyncReady()) return;
  if (scheduledTimer) clearTimeout(scheduledTimer);
  scheduledTimer = setTimeout(() => {
    scheduledTimer = null;
    void startObjectStorageSync();
  }, delay);
}

/** 配置或素材变化后重试之前失败的路径。 */
export function retryObjectStorageSync(): Promise<void> {
  failedPaths.clear();
  return startObjectStorageSync();
}

/** 配置被关闭或修改后清空失败记录，下次启用重新扫描。 */
export function resetObjectStorageSyncFailures(): void {
  failedPaths.clear();
  rescanRequested = false;
}
