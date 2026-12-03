// The transaction owns the comparison and write. A Web Lock alone does not synchronize
// localStorage caches across renderer processes.
const database = 'ep-kpi-local-v1';
const records = 'records';
const channelName = 'ep-kpi-local-changes';

interface RecordWrite {
  key: string;
  expected: string | null;
  value: string;
}

interface RecordCheck {
  key: string;
  /** Throw to abort the transaction without writing. */
  validate(current: string | null): void;
}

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
    const [value] = await browserKpiStorage.getItems([key]);
    return value;
  },
  async getItems(keys: readonly string[]): Promise<(string | null)[]> {
    const db = await open();
    try {
      const store = db.transaction(records).objectStore(records);
      return await Promise.all(
        keys.map(
          (key) =>
            new Promise<string | null>((resolve, reject) => {
              const request = store.get(key);
              request.onsuccess = () => {
                const value: unknown = request.result;
                if (value === undefined || typeof value === 'string') resolve(value ?? null);
                else reject(new Error('Invalid KPI storage record'));
              };
              request.onerror = () => reject(request.error);
            }),
        ),
      );
    } finally {
      db.close();
    }
  },
  compareAndSet(
    key: string,
    expected: string | null,
    value: string,
    guard?: () => void,
  ): Promise<boolean> {
    return browserKpiStorage.compareAndSetAll([{ key, expected, value }], guard);
  },
  async compareAndSetAll(
    entries: readonly [RecordWrite, ...(RecordWrite | RecordCheck)[]],
    guard?: () => void,
  ): Promise<boolean> {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(records, 'readwrite');
        const store = tx.objectStore(records);
        let matching = 0;
        let written = false;
        let failure: unknown;
        tx.oncomplete = () => resolve(written);
        tx.onabort = () =>
          reject(failure ?? tx.error ?? new Error('KPI storage transaction aborted'));
        for (const entry of entries) {
          const request = store.get(entry.key);
          request.onsuccess = () => {
            try {
              const current = request.result ?? null;
              if ('validate' in entry) entry.validate(current);
              else if (current !== entry.expected) return;
              if (++matching !== entries.length) return;
              guard?.();
              for (const write of entries) if ('value' in write) store.put(write.value, write.key);
              written = true;
            } catch (error) {
              failure = error;
              tx.abort();
            }
          };
        }
      });
    } finally {
      db.close();
    }
  },
};

export function subscribeKpiBrowserRecords(keys: readonly string[], invalidate: () => void) {
  if (typeof BroadcastChannel !== 'function') return;
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    if (typeof event.data === 'string' && keys.includes(event.data)) invalidate();
  };
  return () => channel.close();
}
