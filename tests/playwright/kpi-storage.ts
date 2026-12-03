import type { Page } from '@playwright/test';

/** Use the same origin and store as the browser in the publication and migration tests. */
export function kpiStorage(
  page: Page,
  options: {
    action: 'get' | 'put' | 'delete' | 'keys';
    key: string;
    value?: string;
    notify?: boolean;
  },
) {
  return page.evaluate(
    ({ action, key, value, notify = true }) =>
      new Promise<string | string[] | null>((resolve, reject) => {
        const open = indexedDB.open('ep-kpi-local-v1', 1);
        open.onerror = () => reject(open.error);
        open.onupgradeneeded = () => open.result.createObjectStore('records');
        open.onsuccess = () => {
          const db = open.result;
          const write = action === 'put' || action === 'delete';
          const tx = db.transaction('records', write ? 'readwrite' : 'readonly');
          const store = tx.objectStore('records');
          const request =
            action === 'keys'
              ? store.getAllKeys()
              : action === 'put'
                ? store.put(value, key)
                : action === 'delete'
                  ? store.delete(key)
                  : store.get(key);
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
          tx.oncomplete = () => {
            db.close();
            if (write && notify) {
              const channel = new BroadcastChannel('ep-kpi-local-changes');
              channel.postMessage(key);
              channel.close();
            }
            resolve(
              action === 'keys'
                ? request.result.filter((entry: string) => entry.startsWith(key))
                : action === 'get'
                  ? (request.result ?? null)
                  : null,
            );
          };
        };
      }),
    options,
  );
}
