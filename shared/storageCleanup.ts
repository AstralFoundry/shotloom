/** 本地存储统计与安全清理的共享契约：清理范围固定为可重建缓存目录，永远不碰工程与数据库。 */

export const STORAGE_PROTECTION_WINDOW_MS = 15 * 60 * 1000;

/** 允许清理的本地目录（相对于应用数据目录），其余目录只统计不清理。 */
export const STORAGE_CLEANUP_CATEGORY_IDS = ['preview-cache', 'tmp'] as const;
export type StorageCleanupCategoryId = (typeof STORAGE_CLEANUP_CATEGORY_IDS)[number];

export function isStorageCleanupCategoryId(value: unknown): value is StorageCleanupCategoryId {
  return typeof value === 'string' && (STORAGE_CLEANUP_CATEGORY_IDS as readonly string[]).includes(value);
}

export type StorageDirectoryUsage = {
  id: string;
  bytes: number;
  files: number;
  cleanable: boolean;
};

export type StorageUsage = {
  dataDir: string;
  totalBytes: number;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  directories: StorageDirectoryUsage[];
};

export type StorageCleanupCategoryPreview = {
  id: StorageCleanupCategoryId;
  bytes: number;
  files: number;
  deletableBytes: number;
  deletableFiles: number;
  protectedFiles: number;
};

export type StorageCleanupPreview = {
  protectionWindowMs: number;
  categories: StorageCleanupCategoryPreview[];
};

export type StorageCleanupResult = {
  removedFiles: number;
  freedBytes: number;
  skippedProtected: number;
  categories: StorageCleanupCategoryPreview[];
};
