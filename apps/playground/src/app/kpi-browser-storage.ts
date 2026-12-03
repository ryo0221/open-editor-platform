// The transaction owns the comparison and write. A Web Lock alone does not synchronize
// localStorage caches across renderer processes.
const database = 'ep-kpi-local-v1';
const records = 'records';
const channelName = 'ep-kpi-local-changes';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(records);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export const browserKpiStorage = {
  async getItem(key: string): Promise<string | null> {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction(records).objectStore(records).get(key);
        request.onsuccess = () => {
          const value: unknown = request.result;
          if (value === undefined || typeof value === 'string') resolve(value ?? null);
          else reject(new Error('Invalid KPI storage record'));
        };
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  },
  async compareAndSet(
    key: string,
    expected: string | null,
    value: string,
    guard?: () => void,
  ): Promise<boolean> {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(records, 'readwrite');
        const store = tx.objectStore(records);
        let written = false;
        let failure: unknown;
        tx.oncomplete = () => resolve(written);
        tx.onabort = () =>
          reject(failure ?? tx.error ?? new Error('KPI storage transaction aborted'));
        const request = store.get(key);
        request.onsuccess = () => {
          if ((request.result ?? null) !== expected) return;
          try {
            guard?.();
            store.put(value, key);
            written = true;
          } catch (error) {
            failure = error;
            tx.abort();
          }
        };
      });
    } finally {
      db.close();
    }
  },
};

export function subscribeKpiBrowserRecord(key: string, invalidate: () => void) {
  if (typeof BroadcastChannel !== 'function') return;
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    if (event.data === key) invalidate();
  };
  return () => channel.close();
}
