// CekHarga ID — Standalone MV3 Service Worker (extension/background.js)
// Direct marketplace fetching + Pure JS 4-Layer Matcher + Circuit Breaker + Coalescing + History + Watchlist

import { searchLazada, searchShopee, searchTokopedia } from "./fetcher.js";
import { matchProductsWithTelemetry } from "./matcher.js";

const DEFAULT_SETTINGS = {
  userLocation: "",
  githubRepo: "andiarman/shop"
};

const SESSION_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const SELECTORS_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PRICE_SNAPSHOT_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_RECOVERY_MS = 5 * 60 * 1000; // 5 minutes

const UPDATE_ALARM_NAME = "cekharga_daily_update_check";
const WATCHLIST_ALARM_NAME = "cekharga_watchlist_check";

const PRICE_HISTORY_KEY = "price_history_v1";
const MAX_HISTORY_PRODUCTS = 500;
const MAX_SNAPSHOTS_PER_PRODUCT = 30;

const WATCHLIST_KEY = "watchlist_v1";
const MAX_WATCHLIST_ITEMS = 25;
const NOTIFICATION_URLS_KEY = "notification_urls_v1";

const FALLBACK_SELECTORS = {
  tokopedia: {
    title: ['[data-testid="lblPDPDetailProductName"]', "h1"],
    active_price: ['[data-testid="lblPDPDetailProductPrice"]'],
    variant_label: ['[data-testid="lblPDPSelectedVariant"]']
  },
  shopee: {
    title: ["h1", '[data-sqe="name"]', ".attM6y"],
    active_price: [".pqTWkA", ".G27FPf", '[data-testid="pdp-price"]'],
    variant_label: [".product-variation--selected"]
  },
  lazada: {
    title: ["h1.pdp-mod-product-badge-title", "h1"],
    active_price: [".pdp-price_type_normal", ".pdp-product-price span"],
    variant_label: [".sku-prop-content .sku-variable-name-selected"]
  }
};

// In-flight request coalescing & in-memory Circuit Breaker per marketplace
const inFlightRequests = new Map();
const circuitState = {
  tokopedia: { failures: 0, openedAt: 0, halfOpenInFlight: false },
  shopee: { failures: 0, openedAt: 0, halfOpenInFlight: false },
  lazada: { failures: 0, openedAt: 0, halfOpenInFlight: false }
};

function getCircuitStatus(mp) {
  const entry = circuitState[mp];
  if (!entry || entry.openedAt === 0) return "CLOSED";
  if (Date.now() - entry.openedAt >= CIRCUIT_RECOVERY_MS) return "HALF_OPEN";
  return "OPEN";
}

function allowCircuitRequest(mp) {
  const status = getCircuitStatus(mp);
  if (status === "CLOSED") return true;
  if (status === "OPEN") return false;
  const entry = circuitState[mp];
  if (entry.halfOpenInFlight) return false;
  entry.halfOpenInFlight = true;
  return true;
}

function recordCircuitSuccess(mp) {
  const entry = circuitState[mp];
  if (!entry) return;
  entry.failures = 0;
  entry.openedAt = 0;
  entry.halfOpenInFlight = false;
}

function recordCircuitFailure(mp) {
  const entry = circuitState[mp];
  if (!entry) return;
  const status = getCircuitStatus(mp);
  entry.halfOpenInFlight = false;
  if (status === "HALF_OPEN") {
    entry.failures = CIRCUIT_FAILURE_THRESHOLD;
    entry.openedAt = Date.now();
    return;
  }
  entry.failures += 1;
  if (entry.failures >= CIRCUIT_FAILURE_THRESHOLD) {
    entry.openedAt = Date.now();
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function compareSemver(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function normalizeProductUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  } catch {
    return String(rawUrl || "").split("?")[0];
  }
}

async function getSettings() {
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return {
    userLocation: (stored.userLocation || "").trim(),
    githubRepo: (stored.githubRepo || DEFAULT_SETTINGS.githubRepo).trim()
  };
}

function makeCacheKey(source, query, currentPrice) {
  const normalizedQ = String(query || "").toLowerCase().trim().replace(/\s+/g, " ");
  return `cmp:${source}:${normalizedQ}:${Number(currentPrice) || 0}`;
}

async function getSessionCache(key) {
  const result = await chrome.storage.session.get(key);
  const entry = result[key];
  if (!entry) return null;
  if (Date.now() - entry.timestamp > SESSION_CACHE_TTL_MS) {
    await chrome.storage.session.remove(key);
    return null;
  }
  return entry.data;
}

async function setSessionCache(key, data) {
  await chrome.storage.session.set({
    [key]: {
      timestamp: Date.now(),
      data
    }
  });
}

/**
 * Execute parallel marketplace fetch + Pure JS Deterministic Matcher with coalescing & circuit breaker.
 */
async function executeStandaloneCompare(query, source, currentPrice, cacheKey) {
  const started = Date.now();
  const fetchers = [
    { marketplace: "tokopedia", fn: searchTokopedia },
    { marketplace: "shopee", fn: searchShopee },
    { marketplace: "lazada", fn: searchLazada }
  ];

  const activeFetchers = [];
  const failedSources = [];

  for (const item of fetchers) {
    if (allowCircuitRequest(item.marketplace)) {
      activeFetchers.push(item);
    } else {
      failedSources.push(`${item.marketplace}:circuit_open`);
    }
  }

  const settled = await Promise.allSettled(
    activeFetchers.map((item) => item.fn(query))
  );

  const rawCandidates = [];
  settled.forEach((outcome, idx) => {
    const mp = activeFetchers[idx].marketplace;
    if (outcome.status === "fulfilled" && Array.isArray(outcome.value)) {
      recordCircuitSuccess(mp);
      rawCandidates.push(...outcome.value);
    } else {
      recordCircuitFailure(mp);
      failedSources.push(mp);
    }
  });

  const { results, anchorPrice, filter_stats } = matchProductsWithTelemetry(
    query,
    rawCandidates,
    Number(currentPrice) || 0
  );

  const data = {
    query,
    source,
    anchor_price: anchorPrice,
    cached: false,
    partial: failedSources.length > 0,
    failed_sources: failedSources,
    results,
    meta: {
      total_candidates: rawCandidates.length,
      after_anchor_filter: rawCandidates.length - filter_stats.dropped_anchor,
      after_match: results.length,
      elapsed_ms: Date.now() - started,
      filter_stats
    }
  };

  if (!data.partial && data.results.length > 0) {
    await setSessionCache(cacheKey, data);
  }

  return {
    ok: true,
    fromSessionCache: false,
    data
  };
}

async function handleComparePrices({ query, source, currentPrice }, bypassSessionCache = false) {
  const cleanQuery = String(query || "").trim();
  if (cleanQuery.length < 2) {
    return {
      ok: false,
      error: "Kata kunci produk terlalu pendek."
    };
  }

  const cacheKey = makeCacheKey(source, cleanQuery, currentPrice);
  if (!bypassSessionCache) {
    const cachedData = await getSessionCache(cacheKey);
    if (cachedData) {
      return {
        ok: true,
        fromSessionCache: true,
        data: { ...cachedData, cached: true }
      };
    }
  }

  if (inFlightRequests.has(cacheKey)) {
    return await inFlightRequests.get(cacheKey);
  }

  const promise = executeStandaloneCompare(cleanQuery, source, currentPrice, cacheKey)
    .finally(() => {
      inFlightRequests.delete(cacheKey);
    });

  inFlightRequests.set(cacheKey, promise);
  return await promise;
}

async function handleQuickCompare({ query, marketplaces }) {
  const encoded = encodeURIComponent(query);
  const urlMap = {
    tokopedia: `https://www.tokopedia.com/search?st=product&q=${encoded}&ob=3`,
    shopee: `https://shopee.co.id/search?keyword=${encoded}&order=asc&sortBy=price`,
    lazada: `https://www.lazada.co.id/catalog/?q=${encoded}&sort=priceasc`
  };

  const targets = Array.isArray(marketplaces) && marketplaces.length > 0
    ? marketplaces
    : ["tokopedia", "shopee", "lazada"];

  const opened = [];
  for (const mp of targets) {
    const targetUrl = urlMap[mp];
    if (targetUrl) {
      const tab = await chrome.tabs.create({ url: targetUrl, active: false });
      opened.push({ marketplace: mp, tabId: tab.id });
    }
  }

  return { ok: true, opened };
}

async function recordPriceSnapshot({ url, title, price, marketplace }) {
  const numericPrice = Math.round(Number(price) || 0);
  if (!url || numericPrice <= 0) {
    return { ok: false };
  }

  const normalizedUrl = normalizeProductUrl(url);
  const stored = await chrome.storage.local.get(PRICE_HISTORY_KEY);
  const history = Array.isArray(stored[PRICE_HISTORY_KEY]) ? stored[PRICE_HISTORY_KEY] : [];

  const idx = history.findIndex((entry) => entry.url === normalizedUrl);
  const now = Date.now();
  let entry;

  if (idx >= 0) {
    entry = history[idx];
    history.splice(idx, 1);
  } else {
    entry = {
      url: normalizedUrl,
      marketplace,
      title: String(title || "").slice(0, 140),
      snapshots: []
    };
  }

  const snapshots = Array.isArray(entry.snapshots) ? entry.snapshots : [];
  const lastSnap = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
  const previousPrice = lastSnap ? lastSnap.price : numericPrice;

  const shouldAppend =
    !lastSnap ||
    lastSnap.price !== numericPrice ||
    now - lastSnap.ts >= PRICE_SNAPSHOT_INTERVAL_MS;

  if (shouldAppend) {
    snapshots.push({ price: numericPrice, ts: now });
    while (snapshots.length > MAX_SNAPSHOTS_PER_PRODUCT) {
      snapshots.shift();
    }
  }

  entry.title = String(title || entry.title || "").slice(0, 140);
  entry.snapshots = snapshots;
  history.push(entry);

  while (history.length > MAX_HISTORY_PRODUCTS) {
    history.shift();
  }

  await chrome.storage.local.set({ [PRICE_HISTORY_KEY]: history });

  const allPrices = snapshots.map((s) => s.price);
  const minPrice = allPrices.length > 0 ? Math.min(...allPrices) : numericPrice;
  const diffFromLast = lastSnap ? numericPrice - previousPrice : 0;
  const isLowestRecorded = snapshots.length >= 2 && numericPrice <= minPrice;

  return {
    ok: true,
    snapshotCount: snapshots.length,
    minPrice,
    previousPrice,
    diffFromLast,
    isLowestRecorded
  };
}

async function getWatchlist() {
  const stored = await chrome.storage.local.get(WATCHLIST_KEY);
  return Array.isArray(stored[WATCHLIST_KEY]) ? stored[WATCHLIST_KEY] : [];
}

async function addWatchlistItem({ url, query, source, currentPrice, targetPrice }) {
  const normalizedUrl = normalizeProductUrl(url);
  const target = Math.max(100, Math.round(Number(targetPrice) || 0));
  const list = await getWatchlist();

  const existingIdx = list.findIndex((item) => item.id === normalizedUrl);
  const newItem = {
    id: normalizedUrl,
    url,
    query: String(query || "").trim(),
    source,
    currentPrice: Math.round(Number(currentPrice) || 0),
    targetPrice: target,
    lastNotifiedPrice: null,
    createdAt: Date.now()
  };

  if (existingIdx >= 0) {
    list[existingIdx] = newItem;
  } else {
    if (list.length >= MAX_WATCHLIST_ITEMS) {
      list.shift();
    }
    list.push(newItem);
  }

  await chrome.storage.local.set({ [WATCHLIST_KEY]: list });
  return { ok: true, items: list };
}

async function removeWatchlistItem(id) {
  const list = await getWatchlist();
  const filtered = list.filter((item) => item.id !== id);
  await chrome.storage.local.set({ [WATCHLIST_KEY]: filtered });
  return { ok: true, items: filtered };
}

async function runWatchlistCheck() {
  const list = await getWatchlist();
  if (list.length === 0) return;

  const notifUrlStore = await chrome.storage.local.get(NOTIFICATION_URLS_KEY);
  const notifUrls = notifUrlStore[NOTIFICATION_URLS_KEY] || {};
  let updated = false;

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const res = await handleComparePrices(
      {
        query: item.query,
        source: item.source,
        currentPrice: item.currentPrice
      },
      true
    );

    if (res.ok && Array.isArray(res.data?.results) && res.data.results.length > 0) {
      const cheapest = res.data.results[0];
      if (
        cheapest.price > 0 &&
        cheapest.price <= item.targetPrice &&
        item.lastNotifiedPrice !== cheapest.price
      ) {
        const notifId = `cekharga_drop_${Date.now()}_${i}`;
        notifUrls[notifId] = cheapest.url;
        item.lastNotifiedPrice = cheapest.price;
        updated = true;

        chrome.notifications.create(notifId, {
          type: "basic",
          iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          title: `Turun Harga! ${item.query.slice(0, 48)}`,
          message: `Di ${String(cheapest.marketplace).toUpperCase()}: Rp${cheapest.price.toLocaleString("id-ID")} (Target: Rp${item.targetPrice.toLocaleString("id-ID")}). Klik untuk buka!`,
          priority: 2
        });
      }
    }

    if (i < list.length - 1) {
      await sleep(2000);
    }
  }

  if (updated) {
    await chrome.storage.local.set({
      [WATCHLIST_KEY]: list,
      [NOTIFICATION_URLS_KEY]: notifUrls
    });
  }
}

async function checkForUpdates(force = false) {
  const currentVersion = chrome.runtime.getManifest().version;
  const settings = await getSettings();
  const repo = settings.githubRepo;

  if (!repo || !repo.includes("/")) {
    return {
      ok: false,
      currentVersion,
      hasUpdate: false,
      error: "Format repo GitHub harus owner/repo."
    };
  }

  const localState = await chrome.storage.local.get("githubUpdateCache");
  const cache = localState.githubUpdateCache;

  if (
    !force &&
    cache &&
    cache.repo === repo &&
    Date.now() - cache.checkedAt < UPDATE_CHECK_TTL_MS
  ) {
    await updateActionBadge(cache.hasUpdate);
    return { ok: true, ...cache, fromCache: true };
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { "Accept": "application/vnd.github+json" }
    });

    if (!res.ok) {
      return {
        ok: false,
        currentVersion,
        hasUpdate: false,
        error: `GitHub API status ${res.status}`
      };
    }

    const release = await res.json();
    const latestVersion = String(release.tag_name || "").replace(/^v/i, "");
    const hasUpdate = Boolean(latestVersion && compareSemver(latestVersion, currentVersion) > 0);
    const zipAsset = Array.isArray(release.assets)
      ? release.assets.find((a) => String(a.name || "").endsWith(".zip"))
      : null;

    const payload = {
      repo,
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      hasUpdate,
      releaseUrl: release.html_url || `https://github.com/${repo}/releases`,
      downloadUrl: zipAsset?.browser_download_url || release.html_url || "",
      checkedAt: Date.now()
    };

    await chrome.storage.local.set({ githubUpdateCache: payload });
    await updateActionBadge(hasUpdate);

    return { ok: true, ...payload, fromCache: false };
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      hasUpdate: false,
      error: err?.message || "Gagal memeriksa update GitHub"
    };
  }
}

async function updateActionBadge(hasUpdate) {
  if (hasUpdate) {
    await chrome.action.setBadgeText({ text: "NEW" });
    await chrome.action.setBadgeBackgroundColor({ color: "#ef4444" });
  } else {
    await chrome.action.setBadgeText({ text: "" });
  }
}

async function getRemoteSelectors(force = false) {
  const settings = await getSettings();
  const repo = settings.githubRepo;
  const stored = await chrome.storage.local.get("remoteSelectorsCache");
  const cache = stored.remoteSelectorsCache;

  if (
    !force &&
    cache &&
    cache.repo === repo &&
    cache.selectors &&
    Date.now() - cache.fetchedAt < SELECTORS_CACHE_TTL_MS
  ) {
    return { ok: true, selectors: cache.selectors, fromCache: true };
  }

  if (!repo || !repo.includes("/")) {
    return { ok: true, selectors: FALLBACK_SELECTORS, fromCache: false, fallback: true };
  }

  try {
    const url = `https://raw.githubusercontent.com/${repo}/main/extension/selectors.json`;
    const res = await fetch(url, { headers: { "Accept": "application/json" } });
    if (!res.ok) {
      return {
        ok: true,
        selectors: cache?.selectors || FALLBACK_SELECTORS,
        fallback: true
      };
    }
    const parsed = await res.json();
    await chrome.storage.local.set({
      remoteSelectorsCache: {
        repo,
        selectors: parsed,
        fetchedAt: Date.now()
      }
    });
    return { ok: true, selectors: parsed, fromCache: false };
  } catch {
    return {
      ok: true,
      selectors: cache?.selectors || FALLBACK_SELECTORS,
      fallback: true
    };
  }
}

chrome.notifications.onClicked.addListener(async (notificationId) => {
  const stored = await chrome.storage.local.get(NOTIFICATION_URLS_KEY);
  const map = stored[NOTIFICATION_URLS_KEY] || {};
  const targetUrl = map[notificationId];
  if (targetUrl) {
    await chrome.tabs.create({ url: targetUrl, active: true });
    delete map[notificationId];
    await chrome.storage.local.set({ [NOTIFICATION_URLS_KEY]: map });
  }
  chrome.notifications.clear(notificationId);
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(UPDATE_ALARM_NAME, { periodInMinutes: 60 * 24 });
  chrome.alarms.create(WATCHLIST_ALARM_NAME, { periodInMinutes: 360 });
  checkForUpdates(false);
  getRemoteSelectors(true);
});

chrome.runtime.onStartup.addListener(() => {
  checkForUpdates(false);
  getRemoteSelectors(false);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === UPDATE_ALARM_NAME) {
    checkForUpdates(false);
    getRemoteSelectors(true);
  } else if (alarm.name === WATCHLIST_ALARM_NAME) {
    runWatchlistCheck();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "COMPARE_PRICES") {
    handleComparePrices(message.payload || {}).then(sendResponse);
    return true;
  }

  if (message.type === "OPEN_QUICK_COMPARE") {
    handleQuickCompare(message.payload || {}).then(sendResponse);
    return true;
  }

  if (message.type === "CHECK_UPDATE") {
    checkForUpdates(Boolean(message.force)).then(sendResponse);
    return true;
  }

  if (message.type === "CLEAR_SESSION_CACHE") {
    chrome.storage.session.clear().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "GET_SELECTORS") {
    getRemoteSelectors(Boolean(message.force)).then(sendResponse);
    return true;
  }

  if (message.type === "RECORD_PRICE_SNAPSHOT") {
    recordPriceSnapshot(message.payload || {}).then(sendResponse);
    return true;
  }

  if (message.type === "ADD_WATCHLIST") {
    addWatchlistItem(message.payload || {}).then(sendResponse);
    return true;
  }

  if (message.type === "GET_WATCHLIST") {
    getWatchlist().then((items) => sendResponse({ ok: true, items }));
    return true;
  }

  if (message.type === "REMOVE_WATCHLIST") {
    removeWatchlistItem(message.id).then(sendResponse);
    return true;
  }

  return false;
});
