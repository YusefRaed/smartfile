// Passes one file from one page to the next (home -> tool, result -> editor) through IndexedDB.
// The file never leaves the browser and is removed as soon as the next page takes it.
const DB = "smartfile-handoff", STORE = "file", KEY = "current";

function run(access, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction(STORE, access);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(req?.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

export const putHandoff = (file) => run("readwrite", (s) => s.put({ file, name: file.name, type: file.type, ts: Date.now() }, KEY));

// Returns the waiting File (or null) and clears it. Files older than an hour are ignored.
export async function takeHandoff(maxAgeMs = 3600000) {
  try {
    const item = await run("readonly", (s) => s.get(KEY));
    await run("readwrite", (s) => s.delete(KEY));
    if (!item?.file || Date.now() - item.ts > maxAgeMs) return null;
    return item.file instanceof File ? item.file : new File([item.file], item.name || "file", { type: item.type || "" });
  } catch { return null; }
}
