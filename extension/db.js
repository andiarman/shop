// @ts-check
// CekHarga ID — Pure JS IndexedDB Wrapper (extension/db.js)
// Database: cekharga_db_v1, Store: price_history (keyPath: normalizedUrl, max 5000 products)

const DB_NAME = "cekharga_db_v1";
const DB_VERSION = 1;
const STORE_NAME = "price_history";
const MAX_PRODUCTS = 5000;
const MAX_SNAPSHOTS_PER_PRODUCT = 30;
const SNAPSHOT_INTERVAL_MS = 12 * 60 * 60 * 1000;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "normalizedUrl" });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function migrateLegacyHistoryIfNeeded() {
  const flag = await chrome.storage.local.get(["migrated_idb_v1", "price_history_v1"]);
  if (flag.migrated_idb_v1) return;

  const legacy = Array.isArray(flag.price_history_v1) ? flag.price_history_v1 : [];
  if (legacy.length > 0) {
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    for (const item of legacy) {
      if (!item?.url) continue;
      const snaps = Array.isArray(item.snapshots) ? item.snapshots : [];
      const lastTs = snaps.length > 0 ? snaps[snaps.length - 1].ts : Date.now();
      store.put({
        normalizedUrl: item.url,
        marketplace: item.marketplace || "tokopedia",
        title: item.title || "",
        snapshots: snaps.slice(-MAX_SNAPSHOTS_PER_PRODUCT),
        updatedAt: lastTs
      });
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  await chrome.storage.local.set({ migrated_idb_v1: true });
}

export async function upsertPriceSnapshotIdb({ normalizedUrl, title, price, marketplace }) {
  await migrateLegacyHistoryIfNeeded();
  const db = await openDb();
  const numericPrice = Math.round(Number(price) || 0);
  const now = Date.now();

  const txRead = db.transaction(STORE_NAME, "readonly");
  const existing = await reqToPromise(txRead.objectStore(STORE_NAME).get(normalizedUrl));

  const snapshots = Array.isArray(existing?.snapshots) ? [...existing.snapshots] : [];
  const lastSnap = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
  const previousPrice = lastSnap ? lastSnap.price : numericPrice;

  const shouldAppend =
    !lastSnap ||
    lastSnap.price !== numericPrice ||
    now - lastSnap.ts >= SNAPSHOT_INTERVAL_MS;

  if (shouldAppend) {
    snapshots.push({ price: numericPrice, ts: now });
    while (snapshots.length > MAX_SNAPSHOTS_PER_PRODUCT) {
      snapshots.shift();
    }
  }

  const record = {
    normalizedUrl,
    marketplace: marketplace || existing?.marketplace || "tokopedia",
    title: String(title || existing?.title || "").slice(0, 140),
    snapshots,
    updatedAt: now
  };

  const txWrite = db.transaction(STORE_NAME, "readwrite");
  const store = txWrite.objectStore(STORE_NAME);
  store.put(record);

  const count = await reqToPromise(store.count());
  if (count > MAX_PRODUCTS) {
    const idx = store.index("updatedAt");
    let toDelete = count - MAX_PRODUCTS;
    await new Promise((resolve) => {
      const cursorReq = idx.openCursor();
      cursorReq.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor && toDelete > 0) {
          cursor.delete();
          toDelete -= 1;
          cursor.continue();
        } else {
          resolve();
        }
      };
      cursorReq.onerror = () => resolve();
    });
  }

  await new Promise((resolve, reject) => {
    txWrite.oncomplete = resolve;
    txWrite.onerror = () => reject(txWrite.error);
  });

  const allPrices = snapshots.map((s) => s.price);
  const minPrice = allPrices.length > 0 ? Math.min(...allPrices) : numericPrice;
  const diffFromLast = lastSnap ? numericPrice - previousPrice : 0;
  const isLowestRecorded = snapshots.length >= 2 && numericPrice <= minPrice;

  return {
    ok: true,
    snapshotCount: snapshots.length,
    snapshots,
    minPrice,
    previousPrice,
    diffFromLast,
    isLowestRecorded
  };
}

export async function getAllHistoryIdb() {
  await migrateLegacyHistoryIfNeeded();
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, "readonly");
  return await reqToPromise(tx.objectStore(STORE_NAME).getAll());
}

export async function importHistoryIdb(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  await migrateLegacyHistoryIfNeeded();
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const store = tx.objectStore(STORE_NAME);
  for (const item of items.slice(0, MAX_PRODUCTS)) {
    const key = item.normalizedUrl || item.url;
    if (!key) continue;
    const snaps = Array.isArray(item.snapshots) ? item.snapshots.slice(-MAX_SNAPSHOTS_PER_PRODUCT) : [];
    store.put({
      normalizedUrl: key,
      marketplace: item.marketplace || "tokopedia",
      title: String(item.title || "").slice(0, 140),
      snapshots: snaps,
      updatedAt: item.updatedAt || (snaps.length > 0 ? snaps[snaps.length - 1].ts : Date.now())
    });
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
