import { defineCommand } from '../registry';
import { appDataDir } from '../../core/paths';
import { collectStorageUsage, runStorageCleanup, storageCleanupPreview } from '../../core/storageCleanup';

/** 本地存储统计与安全清理：只处理可重建缓存目录，受保护文件由核心服务跳过。 */
defineCommand('storage_usage', () => collectStorageUsage(appDataDir()));
defineCommand('storage_cleanup_preview', () => storageCleanupPreview(appDataDir()));
defineCommand('storage_cleanup', (args) =>
  runStorageCleanup(appDataDir(), Array.isArray(args.categories) ? args.categories.map((item) => String(item)) : []),
);
