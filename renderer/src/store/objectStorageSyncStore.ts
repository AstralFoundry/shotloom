import { reactive } from './domainReactivity';

/**
 * 对象存储同步任务的进度状态。只保存在本次进程内：未完成项由本地路径是否已替换
 * 为远端地址自然恢复，重启后重新盘点即可继续，不需要单独的任务数据库。
 */
export interface ObjectStorageSyncState {
  phase: 'idle' | 'scanning' | 'running' | 'completed' | 'failed';
  total: number;
  processed: number;
  uploaded: number;
  skipped: number;
  failed: number;
  current: string;
  error: string;
  startedAt: string;
  finishedAt: string;
}

export const objectStorageSyncStore = reactive<ObjectStorageSyncState>({
  phase: 'idle',
  total: 0,
  processed: 0,
  uploaded: 0,
  skipped: 0,
  failed: 0,
  current: '',
  error: '',
  startedAt: '',
  finishedAt: '',
});

export function resetObjectStorageSyncState(patch: Partial<ObjectStorageSyncState> = {}) {
  Object.assign(objectStorageSyncStore, {
    phase: 'idle',
    total: 0,
    processed: 0,
    uploaded: 0,
    skipped: 0,
    failed: 0,
    current: '',
    error: '',
    startedAt: '',
    finishedAt: '',
    ...patch,
  });
}
