// Tiny IndexedDB wrapper. Everything is kept in the browser on this device.
const DB_NAME = "filings-desk";
const DB_VERSION = 1;
let dbp = null;

export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("ann")) {
        const s = db.createObjectStore("ann", { keyPath: "id" });
        s.createIndex("ts", "ts");
        s.createIndex("status", "status");
      }
      if (!db.objectStoreNames.contains("actions")) {
        const s = db.createObjectStore("actions", { keyPath: "id" });
        s.createIndex("exDate", "exDate");
      }
      if (!db.objectStoreNames.contains("scrips")) db.createObjectStore("scrips", { keyPath: "key" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "k" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function done(tx) {
  return new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
}
function reqP(r) {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

export async function get(store, key) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).get(key));
}
export async function getMany(store, keys) {
  const db = await openDB();
  const os = db.transaction(store).objectStore(store);
  return Promise.all(keys.map((k) => reqP(os.get(k))));
}
export async function put(store, val) {
  const db = await openDB();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(val);
  return done(tx);
}
export async function putMany(store, vals) {
  if (!vals.length) return;
  const db = await openDB();
  const tx = db.transaction(store, "readwrite");
  const os = tx.objectStore(store);
  for (const v of vals) os.put(v);
  return done(tx);
}
export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).delete(key);
  return done(tx);
}
export async function getAll(store) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).getAll());
}
export async function count(store, index, key) {
  const db = await openDB();
  const os = db.transaction(store).objectStore(store);
  return reqP(index ? os.index(index).count(key) : os.count());
}
export async function clear(store) {
  const db = await openDB();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).clear();
  return done(tx);
}
export async function existingKeys(store, keys) {
  const db = await openDB();
  const os = db.transaction(store).objectStore(store);
  const res = await Promise.all(keys.map((k) => reqP(os.getKey(k))));
  return new Set(res.filter((x) => x != null));
}
// Walk an index between lo..hi (inclusive). cb(value) may return false to stop.
export async function range(store, index, lo, hi, cb, direction = "prev") {
  const db = await openDB();
  const os = db.transaction(store).objectStore(store);
  const src = index ? os.index(index) : os;
  let kr = null;
  if (lo != null && hi != null) kr = IDBKeyRange.bound(lo, hi);
  else if (lo != null) kr = IDBKeyRange.lowerBound(lo);
  else if (hi != null) kr = IDBKeyRange.upperBound(hi);
  return new Promise((resolve, reject) => {
    const r = src.openCursor(kr, direction);
    r.onsuccess = () => {
      const c = r.result;
      if (!c) return resolve();
      if (cb(c.value) === false) return resolve();
      c.continue();
    };
    r.onerror = () => reject(r.error);
  });
}
export async function getByIndex(store, index, key, limit) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).index(index).getAll(key, limit));
}

export async function getMeta(k, dflt = null) {
  const r = await get("meta", k);
  return r ? r.v : dflt;
}
export async function setMeta(k, v) {
  return put("meta", { k, v });
}
