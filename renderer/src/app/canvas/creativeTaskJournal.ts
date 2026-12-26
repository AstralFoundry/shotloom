export type PendingTask = {
  id: string;
  projectKey: string;
  digest: string;
  nodeId: string;
  input: unknown;
  attempts: number;
  created: number;
  sourceIds?: string[];
  modelReplayGuard?: true;
  modelStarted?: true;
};

let database: Promise<IDBDatabase> | undefined;

async function transaction<T>(operation: (tasks: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('shotloom-creative-tasks', 1);
    request.onupgradeneeded = () => {
      const tasks = request.result.createObjectStore('pending', { keyPath: 'id' });
      tasks.createIndex('project', 'projectKey');
      tasks.createIndex('created', 'created');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      database = undefined;
      reject(request.error);
    };
  });
  const db = await database;
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('pending', 'readwrite', { durability: 'strict' });
    const request = operation(tx.objectStore('pending'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? new Error('任务记录写入失败'));
  });
}

export const saveTask = (task: PendingTask) => transaction((tasks) => tasks.put(task));
export const forgetTask = (id: string) => transaction((tasks) => tasks.delete(id));
export const readTask = (id: string): Promise<PendingTask | undefined> => transaction((tasks) => tasks.get(id));

export async function pendingIds(projectKey: string) {
  return transaction((tasks) => {
    const expired = tasks.index('created').openKeyCursor(IDBKeyRange.upperBound(Date.now() - 7 * 86400_000));
    expired.onsuccess = () => {
      const cursor = expired.result;
      if (!cursor) return;
      tasks.delete(cursor.primaryKey);
      cursor.continue();
    };
    return tasks.index('project').getAllKeys(projectKey);
  });
}

export function lockTask(id: string) {
  return new Promise<(() => void) | undefined>((resolve, reject) => {
    navigator.locks
      .request(`shotloom-task:${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) return resolve(undefined);
        return new Promise<void>((unlock) => resolve(unlock));
      })
      .catch(reject);
  });
}
