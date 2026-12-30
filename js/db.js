// Tiny IndexedDB wrapper. Everything stays on this device.
const DB_NAME = 'pf-mobile';
const VERSION = 1;
export const STORES = ['txns', 'accounts', 'categories', 'rules', 'budgets', 'bills', 'meta'];

let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s)) {
          db.createObjectStore(s, { keyPath: s === 'meta' ? 'key' : 'id' });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => resolve(out && 'result' in out ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const getAll = (store) => tx(store, 'readonly', (s) => s.getAll());
export const put = (store, value) => tx(store, 'readwrite', (s) => { s.put(value); });
export const del = (store, id) => tx(store, 'readwrite', (s) => { s.delete(id); });
export const putMany = (store, values) => tx(store, 'readwrite', (s) => { for (const v of values) s.put(v); });
export const clear = (store) => tx(store, 'readwrite', (s) => { s.clear(); });

export async function getMeta(key, fallback = null) {
  const v = await tx('meta', 'readonly', (s) => s.get(key));
  return v ? v.value : fallback;
}
export const setMeta = (key, value) => put('meta', { key, value });

export async function dumpAll() {
  const out = {};
  for (const s of STORES) out[s] = await getAll(s);
  return out;
}

export async function restoreAll(data, { replace = false } = {}) {
  for (const s of STORES) {
    if (!Array.isArray(data[s])) continue;
    if (replace) await clear(s);
    await putMany(s, data[s]);
  }
}

/** Ask the browser not to evict our data under storage pressure. */
export async function persist() {
  try { return navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; } catch { return false; }
}
