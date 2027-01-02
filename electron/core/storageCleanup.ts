/**
 * 本地存储统计与安全清理。
 *
 * 只清理可重建的缓存目录（preview-cache、tmp），不触碰数据库、工程文件、插件与
 * 账号配置；清理前执行只读扫描，最近 15 分钟内新建或修改的文件按保护窗跳过。
 * 符号链接不跟随也不计入可删文件，清理目标必须落在应用数据目录内。
 */
import { lstat, readdir, rm, statfs } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import {
  STORAGE_CLEANUP_CATEGORY_IDS,
  STORAGE_PROTECTION_WINDOW_MS,
  isStorageCleanupCategoryId,
  type StorageCleanupCategoryId,
  type StorageCleanupCategoryPreview,
  type StorageCleanupPreview,
  type StorageCleanupResult,
  type StorageDirectoryUsage,
  type StorageUsage,
} from '../../shared/storageCleanup.ts';

type ScannedFile = { path: string; size: number; mtimeMs: number };

async function scanTree(root: string): Promise<{ files: ScannedFile[]; bytes: number; symlinks: number }> {
  const files: ScannedFile[] = [];
  let bytes = 0;
  let symlinks = 0;
  const stack = [root];
  while (stack.length) {
    const directory = stack.pop()!;
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch {
      continue;
    }
    for (const name of entries) {
      const absolute = join(directory, name);
      let info;
      try {
        info = await lstat(absolute);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) {
        symlinks += 1;
        continue;
      }
      if (info.isDirectory()) {
        stack.push(absolute);
      } else if (info.isFile()) {
        files.push({ path: absolute, size: info.size, mtimeMs: info.mtimeMs });
        bytes += info.size;
      }
    }
  }
  return { files, bytes, symlinks };
}

async function diskSpace(dataDir: string): Promise<{ free: number | null; total: number | null }> {
  try {
    const info = await statfs(dataDir);
    const blockSize = Number(info.bsize);
    const free = Number(info.bavail ?? info.bfree) * blockSize;
    const total = Number(info.blocks) * blockSize;
    if (!Number.isFinite(free) || !Number.isFinite(total)) return { free: null, total: null };
    return { free, total };
  } catch {
    return { free: null, total: null };
  }
}

function categoryDirectory(dataDir: string, id: StorageCleanupCategoryId): string {
  const root = resolve(dataDir);
  const target = resolve(root, id);
  if (target !== join(root, id) || !target.startsWith(`${root}${sep}`)) {
    throw new Error('存储清理目标越界');
  }
  return target;
}

export async function collectStorageUsage(dataDir: string): Promise<StorageUsage> {
  const root = resolve(dataDir);
  let entries: string[] = [];
  try {
    entries = await readdir(root);
  } catch {
    entries = [];
  }
  const directories: StorageDirectoryUsage[] = [];
  let totalBytes = 0;
  for (const name of entries) {
    const absolute = join(root, name);
    let info;
    try {
      info = await lstat(absolute);
    } catch {
      continue;
    }
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      const scan = await scanTree(absolute);
      totalBytes += scan.bytes;
      directories.push({
        id: name,
        bytes: scan.bytes,
        files: scan.files.length,
        cleanable: isStorageCleanupCategoryId(name),
      });
    } else if (info.isFile()) {
      totalBytes += info.size;
      directories.push({ id: name, bytes: info.size, files: 1, cleanable: false });
    }
  }
  directories.sort((left, right) => right.bytes - left.bytes || left.id.localeCompare(right.id));
  const disk = await diskSpace(root);
  return {
    dataDir: root,
    totalBytes,
    diskFreeBytes: disk.free,
    diskTotalBytes: disk.total,
    directories,
  };
}

async function previewCategory(
  dataDir: string,
  id: StorageCleanupCategoryId,
  now: number,
): Promise<{ preview: StorageCleanupCategoryPreview; oldFiles: ScannedFile[] }> {
  const directory = categoryDirectory(dataDir, id);
  const scan = await scanTree(directory);
  const cutoff = now - STORAGE_PROTECTION_WINDOW_MS;
  const oldFiles = scan.files.filter((file) => file.mtimeMs <= cutoff);
  const oldBytes = oldFiles.reduce((sum, file) => sum + file.size, 0);
  const oldPaths = new Set(oldFiles.map((file) => file.path));
  const protectedFiles = scan.files.filter((file) => !oldPaths.has(file.path)).length;
  return {
    preview: {
      id,
      bytes: scan.bytes,
      files: scan.files.length,
      deletableBytes: oldBytes,
      deletableFiles: oldFiles.length,
      protectedFiles,
    },
    oldFiles,
  };
}

export async function storageCleanupPreview(dataDir: string, now: number = Date.now()): Promise<StorageCleanupPreview> {
  const categories: StorageCleanupCategoryPreview[] = [];
  for (const id of STORAGE_CLEANUP_CATEGORY_IDS) {
    categories.push((await previewCategory(dataDir, id, now)).preview);
  }
  return { protectionWindowMs: STORAGE_PROTECTION_WINDOW_MS, categories };
}

export async function runStorageCleanup(
  dataDir: string,
  categoryIds: readonly string[],
  now: number = Date.now(),
): Promise<StorageCleanupResult> {
  const selected = [...new Set(categoryIds.filter(isStorageCleanupCategoryId))];
  let removedFiles = 0;
  let freedBytes = 0;
  let skippedProtected = 0;
  for (const id of selected) {
    const { oldFiles, preview } = await previewCategory(dataDir, id, now);
    skippedProtected += preview.protectedFiles;
    for (const file of oldFiles) {
      try {
        await rm(file.path, { force: true });
        removedFiles += 1;
        freedBytes += file.size;
      } catch {
        /* 单个文件被占用或已删除时继续清理其它文件。 */
      }
    }
  }
  const after = await storageCleanupPreview(dataDir, now);
  return { removedFiles, freedBytes, skippedProtected, categories: after.categories };
}
