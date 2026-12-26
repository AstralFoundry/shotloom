import { defineCommand } from '../registry';
import { appDataDir, appDataFile, APP_DATABASE } from '../../core/paths';
import {
  testObjectStorage,
  uploadToStoredObjectStorage,
  type ObjectStorageEnvironment,
} from '../../core/objectStorage';

/**
 * 对象存储命令：使用设置中保存的 S3 配置测试连接或上传本地参考素材。
 * 端点、存储桶与访问密钥只在主进程读取，渲染进程只提交要上传的文件路径。
 */

function objectStorageEnvironment(): ObjectStorageEnvironment {
  return { appData: appDataDir(), settingsFile: appDataFile(APP_DATABASE) };
}

defineCommand('object_storage_test', () => testObjectStorage(objectStorageEnvironment()));

defineCommand('object_storage_upload', (args) =>
  uploadToStoredObjectStorage(objectStorageEnvironment(), {
    filePath: String(args.filePath ?? ''),
    ...(args.fileName !== undefined ? { fileName: String(args.fileName) } : {}),
    ...(args.mimeType !== undefined ? { mimeType: String(args.mimeType) } : {}),
  }),
);
