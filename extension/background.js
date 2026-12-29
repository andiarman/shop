// CekHarga ID — Tokopedia-Only MV3 Service Worker (extension/background.js)
// Direct Tokopedia SearchProductV5Query + Pure JS 4-Layer Matcher + Session Cache + Watchlist

import {
  fetchTokopediaProductDetail,
  fetchTokopediaReviews,
  searchTokopediaWithMeta
} from "./fetcher.js";
import {
  analyzeProductTrust,
  correctBrandTypos,
  evaluateHiddenRisks,
  matchProductsWithTelemetry,
  relaxSearchQuery
} from "./matcher.js";

const EDGE_WORKER_URL = "https://cekharga-id-edge.workers.dev";
const GITHUB_REPO = "andiarman/shop";

const SESSION_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const SELECTORS_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PRICE_SNAPSHOT_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours

const CIRCUIT_STORAGE_KEY = "circuit_breaker_v1";
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_RECOVERY_MS = 5 * 60 * 1000; // 5 minutes
const HARD_BACKOFF_MS = 45 * 60 * 1000; // 45 minutes on HTTP 403 / 429
const MAX_WATCHLIST_BATCH = 5;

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
    active_price: ['[data-testid="lblPDPDetailProductPrice"]', '[data-testid="pdpProductPrice"]'],
    variant_label: ['[data-testid="pdpVariantTitle#0"]', '[data-testid="btnVariantChipActiveSelected"]']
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

const inFlightRequests = new Map();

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

/**
 * Persistent Circuit Breaker stored in chrome.storage.session (survives SW idle).
 */
async function loadCircuitMap() {
  const stored = await chrome.storage.session.get(CIRCUIT_STORAGE_KEY);
  return stored[CIRCUIT_STORAGE_KEY] || {
    tokopedia: { failures: 0, openedAt: 0, hardBackoffUntil: 0 }
  };
}

async function saveCircuitMap(map) {
  await chrome.storage.session.set({ [CIRCUIT_STORAGE_KEY]: map });
}

async function getHardBackoffStatus(mp = "tokopedia") {
  const map = await loadCircuitMap();
  const entry = map[mp];
  if (!entry || !entry.hardBackoffUntil) return { active: false, remainingMs: 0 };
  const remaining = entry.hardBackoffUntil - Date.now();
  if (remaining <= 0) {
    entry.hardBackoffUntil = 0;
    await saveCircuitMap(map);
    return { active: false, remainingMs: 0 };
  }
  return { active: true, remainingMs: remaining };
}

function isCircuitAllowed(entry) {
  if (!entry) return true;
  if (entry.hardBackoffUntil && Date.now() < entry.hardBackoffUntil) return false;
  if (!entry.openedAt) return true;
  return Date.now() - entry.openedAt >= CIRCUIT_RECOVERY_MS;
}

async function recordCircuitOutcome(mp, success, errorMessage = "") {
  const map = await loadCircuitMap();
  const entry = map[mp] || { failures: 0, openedAt: 0, hardBackoffUntil: 0 };
  if (success) {
    map[mp] = { failures: 0, openedAt: 0, hardBackoffUntil: 0 };
  } else if (/HTTP\s*(403|429)/i.test(errorMessage)) {
    map[mp] = {
      failures: CIRCUIT_FAILURE_THRESHOLD,
      openedAt: Date.now(),
      hardBackoffUntil: Date.now() + HARD_BACKOFF_MS
    };
  } else {
    const failures = (entry.failures || 0) + 1;
    const openedAt = failures >= CIRCUIT_FAILURE_THRESHOLD ? Date.now() : 0;
    map[mp] = { failures, openedAt, hardBackoffUntil: entry.hardBackoffUntil || 0 };
  }
  await saveCircuitMap(map);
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
 * Tokopedia-Only Execution: searchTokopedia -> 4-Layer Deterministic Matcher.
 * Returns specific error reasons (HTTP 403, Timeout, JSON kosong, 0 produk lolos filter).
 */
async function executeTokopediaCompare(query, source, currentPrice, cacheKey, preFetchedCandidates = null, pageError = "", preAdsFiltered = 0) {
  const started = Date.now();
  const { corrected: effectiveQuery, wasCorrected } = correctBrandTypos(query);
  const backoff = await getHardBackoffStatus("tokopedia");
  if (backoff.active) {
    return {
      ok: false,
      hardBackoff: true,
      retryAfterMinutes: Math.ceil(backoff.remainingMs / 60000),
      error: "Mode Aman Aktif (jeda sementara untuk melindungi koneksi)."
    };
  }

  if (pageError && /HTTP\s*(403|429)/i.test(pageError)) {
    await recordCircuitOutcome("tokopedia", false, pageError);
    return {
      ok: false,
      hardBackoff: true,
      retryAfterMinutes: 45,
      error: `Mode Aman Aktif (${pageError}). Gunakan tombol Mode Cepat di atas.`
    };
  }

  const circuitMap = await loadCircuitMap();
  if (!isCircuitAllowed(circuitMap.tokopedia)) {
    return {
      ok: false,
      error: "Koneksi Tokopedia dijeda sementara (5 menit) karena error berulang. Gunakan Mode Cepat."
    };
  }

  let rawCandidates = Array.isArray(preFetchedCandidates) ? preFetchedCandidates : [];
  let adsFiltered = Number(preAdsFiltered) || 0;

  if (rawCandidates.length === 0) {
    try {
      const searchRes = await searchTokopediaWithMeta(effectiveQuery);
      rawCandidates = searchRes.items;
      adsFiltered = searchRes.adsFiltered;
      await recordCircuitOutcome("tokopedia", true);
    } catch (err) {
      const reason = err?.message || "Gagal mengambil data Tokopedia";
      await recordCircuitOutcome("tokopedia", false, reason);
      if (/HTTP\s*(403|429)/i.test(reason)) {
        return {
          ok: false,
          hardBackoff: true,
          retryAfterMinutes: 45,
          error: `Mode Aman Aktif (${reason}). Gunakan tombol Mode Cepat di atas.`
        };
      }
      return {
        ok: false,
        error: `Tokopedia gagal: ${reason}`
      };
    }
  } else {
    await recordCircuitOutcome("tokopedia", true);
  }

  if (rawCandidates.length === 0) {
    return {
      ok: false,
      error: "JSON kosong (0 produk dari Tokopedia)"
    };
  }

  let { results, anchorPrice, filter_stats } = matchProductsWithTelemetry(
    effectiveQuery,
    rawCandidates,
    Number(currentPrice) || 0,
    adsFiltered
  );

  let relaxedQuery = null;

  // Auto-Relaxation Query: max 1 retry if 0 products passed and no circuit/backoff error
  if (results.length === 0) {
    const candidateRelaxed = relaxSearchQuery(effectiveQuery);
    if (candidateRelaxed && candidateRelaxed.toLowerCase() !== effectiveQuery.toLowerCase()) {
      try {
        const relaxedSearch = await searchTokopediaWithMeta(candidateRelaxed);
        await recordCircuitOutcome("tokopedia", true);
        if (relaxedSearch.items.length > 0) {
          const relaxedMatch = matchProductsWithTelemetry(
            candidateRelaxed,
            relaxedSearch.items,
            Number(currentPrice) || 0,
            relaxedSearch.adsFiltered
          );
          if (relaxedMatch.results.length > 0) {
            results = relaxedMatch.results;
            anchorPrice = relaxedMatch.anchorPrice;
            filter_stats = relaxedMatch.filter_stats;
            rawCandidates = relaxedSearch.items;
            relaxedQuery = candidateRelaxed;
          }
        }
      } catch (err) {
        const reason = err?.message || "";
        await recordCircuitOutcome("tokopedia", false, reason);
      }
    }
  }

  if (results.length === 0) {
    return {
      ok: false,
      error: `0 produk lolos filter (dari ${rawCandidates.length} kandidat • Anchor: ${filter_stats.dropped_anchor}, Trap: ${filter_stats.dropped_trap}, Spec: ${filter_stats.dropped_spec}, Fuzzy: ${filter_stats.dropped_fuzzy})`,
      filter_stats
    };
  }

  const enrichedResults = results.map((item) => ({
    ...item,
    hiddenRisks: evaluateHiddenRisks(item)
  }));

  const data = {
    query,
    source: source || "tokopedia",
    anchor_price: anchorPrice,
    cached: false,
    partial: false,
    failed_sources: [],
    results: enrichedResults,
    meta: {
      total_candidates: rawCandidates.length,
      after_match: enrichedResults.length,
      elapsed_ms: Date.now() - started,
      corrected_query: wasCorrected ? effectiveQuery : null,
      relaxed_query: relaxedQuery,
      filter_stats
    }
  };

  await setSessionCache(cacheKey, data);

  return {
    ok: true,
    fromSessionCache: false,
    data
  };
}

async function handleComparePrices({ query, source, currentPrice, preFetchedCandidates, pageError, adsFiltered }, bypassSessionCache = false) {
  const cleanQuery = String(query || "").trim();
  if (cleanQuery.length < 2) {
    return {
      ok: false,
      error: "Kata kunci produk terlalu pendek."
    };
  }

  const cacheKey = makeCacheKey(source || "tokopedia", cleanQuery, currentPrice);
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

  const promise = executeTokopediaCompare(cleanQuery, source, currentPrice, cacheKey, preFetchedCandidates, pageError, adsFiltered)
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
  const backoff = await getHardBackoffStatus("tokopedia");
  if (backoff.active) return;

  const list = await getWatchlist();
  if (list.length === 0) return;

  // Active-Only Watchlist: rotate max 5 items per cycle ordered by oldest lastCheckedAt
  const batch = [...list]
    .sort((a, b) => (a.lastCheckedAt || 0) - (b.lastCheckedAt || 0))
    .slice(0, MAX_WATCHLIST_BATCH);

  const notifUrlStore = await chrome.storage.local.get(NOTIFICATION_URLS_KEY);
  const notifUrls = notifUrlStore[NOTIFICATION_URLS_KEY] || {};

  for (let i = 0; i < batch.length; i += 1) {
    const currentBackoff = await getHardBackoffStatus("tokopedia");
    if (currentBackoff.active) break;

    const item = batch[i];
    item.lastCheckedAt = Date.now();

    const res = await handleComparePrices(
      {
        query: item.query,
        source: item.source,
        currentPrice: item.currentPrice
      },
      true
    );

    if (res.hardBackoff) break;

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

        chrome.notifications.create(notifId, {
          type: "basic",
          iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          title: `Turun Harga! ${item.query.slice(0, 48)}`,
          message: `Di ${String(cheapest.marketplace).toUpperCase()}: Rp${cheapest.price.toLocaleString("id-ID")} (Target: Rp${item.targetPrice.toLocaleString("id-ID")}). Klik untuk buka!`,
          priority: 2
        });
      }
    }

    if (i < batch.length - 1) {
      const jitterMs = 3500 + Math.floor(Math.random() * 3501); // 3.5s - 7.0s random jitter
      await sleep(jitterMs);
    }
  }

  await chrome.storage.local.set({
    [WATCHLIST_KEY]: list,
    [NOTIFICATION_URLS_KEY]: notifUrls
  });
}

async function checkForUpdates(force = false) {
  const currentVersion = chrome.runtime.getManifest().version;
  const localState = await chrome.storage.local.get("githubUpdateCache");
  const cache = localState.githubUpdateCache;

  if (
    !force &&
    cache &&
    cache.repo === GITHUB_REPO &&
    Date.now() - cache.checkedAt < UPDATE_CHECK_TTL_MS
  ) {
    await updateActionBadge(cache.hasUpdate);
    return { ok: true, ...cache, fromCache: true };
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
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
      repo: GITHUB_REPO,
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      hasUpdate,
      releaseUrl: release.html_url || `https://github.com/${GITHUB_REPO}/releases`,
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
  const stored = await chrome.storage.local.get("remoteSelectorsCache");
  const cache = stored.remoteSelectorsCache;

  if (
    !force &&
    cache &&
    cache.selectors &&
    Date.now() - cache.fetchedAt < SELECTORS_CACHE_TTL_MS
  ) {
    return { ok: true, selectors: cache.selectors, fromCache: true };
  }

  const candidateUrls = [
    `${EDGE_WORKER_URL}/selectors`,
    `https://raw.githubusercontent.com/${GITHUB_REPO}/main/extension/selectors.json`
  ];

  for (const url of candidateUrls) {
    try {
      const res = await fetch(url, { headers: { "Accept": "application/json" } });
      if (res.ok) {
        const parsed = await res.json();
        await chrome.storage.local.set({
          remoteSelectorsCache: {
            selectors: parsed,
            fetchedAt: Date.now()
          }
        });
        return { ok: true, selectors: parsed, fromCache: false };
      }
    } catch {
      // Try next source
    }
  }

  return {
    ok: true,
    selectors: cache?.selectors || FALLBACK_SELECTORS,
    fallback: true
  };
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

async function handleGetProductIntelligence({ candidate, preFetchedDetail, preFetchedReviews, attemptedPageFetch }) {
  const backoff = await getHardBackoffStatus("tokopedia");
  if (backoff.active) {
    return {
      ok: false,
      hardBackoff: true,
      error: "Mode Aman Aktif (jeda sementara untuk melindungi koneksi)."
    };
  }

  const pid = String(candidate?.product_id || candidate?.id || "").replace(/^tokped_/, "");
  if (!pid && !candidate?.url) {
    return { ok: false, error: "ID/URL produk tidak tersedia." };
  }

  const cacheKey = `intel:${pid || normalizeProductUrl(candidate.url)}`;
  const cached = await getSessionCache(cacheKey);
  if (cached) {
    return { ok: true, fromSessionCache: true, data: cached };
  }

  try {
    let detail = preFetchedDetail;
    let reviews = preFetchedReviews;

    if (!attemptedPageFetch) {
      if (!detail && candidate?.url) {
        detail = await fetchTokopediaProductDetail(candidate.url);
      }
      const targetPid = pid || detail?.productId || "";
      if (!reviews && targetPid) {
        reviews = await fetchTokopediaReviews(targetPid);
      }
    }

    const trust = analyzeProductTrust(candidate, detail || {}, reviews || {});
    const hiddenRisks = evaluateHiddenRisks(candidate, detail || {});
    const data = {
      detail: detail || { variants: [], txStats: {} },
      reviews: reviews || { ratingScore: 0, totalReviews: 0, distribution: {}, negativeReviews: [], positiveReviews: [] },
      trust,
      hiddenRisks
    };

    await setSessionCache(cacheKey, data);
    return { ok: true, fromSessionCache: false, data };
  } catch (err) {
    const reason = err?.message || "Gagal memuat detail varian & ulasan.";
    await recordCircuitOutcome("tokopedia", false, reason);
    return { ok: false, error: reason };
  }
}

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

  if (message.type === "GET_PRODUCT_INTELLIGENCE") {
    handleGetProductIntelligence(message.payload || {}).then(sendResponse);
    return true;
  }

  return false;
});
