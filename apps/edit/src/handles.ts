// Browser file handles are structured-cloneable in IndexedDB. Source buffers
// remain in synchronous recovery storage so a sudden close cannot race an IO.
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('sprig-standalone-handles', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('handles');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Handle storage unavailable'));
  });
}
export async function rememberHandle(id: string, handle: unknown, parent?: unknown): Promise<void> {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('handles', 'readwrite');
      transaction.objectStore('handles').put({ handle, parent }, id);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Handle could not be stored'));
      transaction.onerror = () => reject(transaction.error ?? new Error('Handle could not be stored'));
    });
  } finally {
    db.close();
  }
}
export async function recallHandle(id: string): Promise<unknown> {
  const db = await database();
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const request = db.transaction('handles').objectStore('handles').get(id);
      request.onsuccess = () => resolve(request.result as unknown);
      request.onerror = () => reject(request.error ?? new Error('Handle could not be restored'));
    });
  } finally {
    db.close();
  }
}
