// CekHarga ID — MV3 Service Worker (background.js)
// Uses chrome.storage.session for ephemeral cache (never in-memory Map)

const DEFAULT_SETTINGS = {
  backendUrl: "http://localhost:8000",
  apiKey: "",
  githubRepo: "andiarman/shop"
};

const SESSION_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const SELECTORS_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const UPDATE_ALARM_NAME = "cekharga_daily_update_check";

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

/**
 * Compare two SemVer strings (e.g., "1.2.0" vs "1.1.9").
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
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

/**
 * Load user settings from chrome.storage.sync.
 */
async function getSettings() {
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return {
    backendUrl: (stored.backendUrl || DEFAULT_SETTINGS.backendUrl).replace(/\/+$/, ""),
    apiKey: (stored.apiKey || "").trim(),
    githubRepo: (stored.githubRepo || DEFAULT_SETTINGS.githubRepo).trim()
  };
}

/**
 * Build deterministic session cache key.
 */
function makeCacheKey(source, query, currentPrice) {
  const normalizedQ = String(query || "").toLowerCase().trim().replace(/\s+/g, " ");
  return `cmp:${source}:${normalizedQ}:${Number(currentPrice) || 0}`;
}

/**
 * Read cached comparison result from chrome.storage.session.
 */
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

/**
 * Save comparison result to chrome.storage.session.
 */
async function setSessionCache(key, data) {
  await chrome.storage.session.set({
    [key]: {
      timestamp: Date.now(),
      data
    }
  });
}

/**
 * Fetch price comparison from FastAPI backend with X-API-Key header.
 */
async function handleComparePrices({ query, source, currentPrice }) {
  const settings = await getSettings();

  if (!settings.backendUrl || !settings.apiKey) {
    return {
      ok: false,
      needsConfig: true,
      error: "Backend URL atau X-API-Key belum diisi di pengaturan ekstensi."
    };
  }

  const cacheKey = makeCacheKey(source, query, currentPrice);
  const cachedData = await getSessionCache(cacheKey);
  if (cachedData) {
    return {
      ok: true,
      fromSessionCache: true,
      data: { ...cachedData, cached: true }
    };
  }

  const params = new URLSearchParams({
    q: query,
    source,
    current_price: String(Math.max(0, Math.round(Number(currentPrice) || 0)))
  });

  const endpoint = `${settings.backendUrl}/api/compare?${params.toString()}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 25000);

  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        "Accept": "application/json",
        "X-API-Key": settings.apiKey
      },
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        authError: true,
        error: "X-API-Key tidak valid atau ditolak oleh server."
      };
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return {
        ok: false,
        error: `Server mengembalikan status ${response.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`
      };
    }

    const data = await response.json();
    await setSessionCache(cacheKey, data);

    return {
      ok: true,
      fromSessionCache: false,
      data
    };
  } catch (err) {
    clearTimeout(timeoutId);
    const isTimeout = err && err.name === "AbortError";
    return {
      ok: false,
      error: isTimeout
        ? "Koneksi ke server melebihi batas waktu (timeout)."
        : `Gagal terhubung ke backend: ${err?.message || "Network error"}`
    };
  }
}

/**
 * Open cheapest-sorted search tabs in the user's browser (Mode Cepat).
 * Uses user's existing browser session (bypasses Shopee login-wall for backend).
 */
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

/**
 * Check GitHub Releases API for newer extension version (cached 24h in chrome.storage.local).
 */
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

/**
 * Fetch remote selectors.json from GitHub raw URL (cached 24h in chrome.storage.local).
 */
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

// Lifecycle & Alarm listeners
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(UPDATE_ALARM_NAME, { periodInMinutes: 60 * 24 });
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
  }
});

// Message Router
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

  return false;
});
