// A transaction compares the last observed value and writes the replacement together.
export function historyReviewStore(
  key: string,
  change?: { expected: string | null; next: string | null },
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("t3-history-reviews", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("reviews");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("reviews", "readwrite", { durability: "strict" });
      const store = tx.objectStore("reviews");
      const get = store.get(key);
      let value: string | null = null;
      let migrated: string | null = null;
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error("Review changed"));
      };
      tx.oncomplete = () => {
        db.close();
        if (migrated !== null) {
          try {
            if (localStorage.getItem(key) === migrated) localStorage.removeItem(key);
          } catch {
            /* Existing copy retained if browser storage is unavailable. */
          }
        }
        resolve(value);
      };
      get.onsuccess = () => {
        try {
          if (get.result === undefined) {
            migrated = localStorage.getItem(key);
            value = migrated;
            if (migrated !== null) store.put(value, key);
          } else value = get.result;
          if (change) {
            if (change.expected !== value) {
              tx.abort();
              return;
            }
            value = change.next;
            store.put(value, key);
          }
        } catch {
          tx.abort();
        }
      };
    };
  });
}
