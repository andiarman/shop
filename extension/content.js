// CekHarga ID — Content Script (content.js)
// Remote selectors, active variant price, URL-diff observer, Shadow DOM UX polish

(() => {
  const HOST_ID = "cekharga-id-shadow-host";
  const LOADING_SLOW_THRESHOLD_MS = 4000;

  const DEFAULT_SELECTORS = {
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

  let activeSelectors = DEFAULT_SELECTORS;
  let lastProcessedUrl = "";
  let slowTimerId = null;
  let debounceTimerId = null;
  let currentSortMode = "cheapest"; // "cheapest" | "best_match"
  let lastApiResponse = null;
  let lastFromSessionCache = false;
  let currentWidgetState = {
    marketplace: null,
    cleanedTitle: "",
    currentPrice: 0
  };

  /**
   * Load remote selectors from background.js (24h cached in chrome.storage.local).
   */
  function loadRemoteSelectors() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "GET_SELECTORS", force: false }, (res) => {
          if (chrome.runtime.lastError || !res?.ok || !res.selectors) {
            resolve(DEFAULT_SELECTORS);
            return;
          }
          activeSelectors = res.selectors;
          resolve(activeSelectors);
        });
      } catch {
        resolve(DEFAULT_SELECTORS);
      }
    });
  }

  /**
   * Query the first non-empty text element from an array of CSS selectors.
   */
  function queryFirstText(selectors) {
    if (!Array.isArray(selectors)) return "";
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        const txt = el?.textContent?.trim();
        if (txt) return txt;
      } catch {
        // Ignore invalid selector from remote config
      }
    }
    return "";
  }

  /**
   * Detect current marketplace from hostname.
   */
  function detectMarketplace(hostname) {
    const host = hostname.toLowerCase();
    if (host.endsWith("tokopedia.com")) return "tokopedia";
    if (host.endsWith("shopee.co.id")) return "shopee";
    if (host.endsWith("lazada.co.id")) return "lazada";
    return null;
  }

  /**
   * Strict PDP-only URL filter so widget never appears on Home, Search, Cart, or Checkout.
   */
  function isProductDetailPage(urlString, marketplace) {
    let url;
    try {
      url = new URL(urlString);
    } catch {
      return false;
    }

    const path = url.pathname.toLowerCase();

    if (marketplace === "shopee") {
      return /-i\.\d+\.\d+/.test(path) || /^\/product\/\d+\/\d+/.test(path);
    }

    if (marketplace === "lazada") {
      return /^\/products\/.+-i\d+(-s\d+)?\.html/.test(path);
    }

    if (marketplace === "tokopedia") {
      const segments = path.split("/").filter(Boolean);
      if (segments.length < 2) return false;

      const blockedFirstSegments = new Set([
        "search", "find", "p", "cart", "checkout", "payment", "promo",
        "discovery", "user", "order-list", "wishlist", "chat", "inbox",
        "notifications", "tokopedia-care", "help", "blog", "about",
        "mitra", "pulsa", "tagihan", "flight", "hotel", "event", "official-store"
      ]);
      if (blockedFirstSegments.has(segments[0])) return false;

      const blockedSecondSegments = new Set([
        "product", "etalase", "info", "review", "note"
      ]);
      if (blockedSecondSegments.has(segments[1])) return false;

      return true;
    }

    return false;
  }

  /**
   * Clean Indonesian e-commerce spam keywords & brackets from product title.
   */
  function cleanProductTitle(rawTitle) {
    if (!rawTitle) return "";

    let cleaned = String(rawTitle)
      .replace(/\[[^\]]*\]|\([^)]*(?:promo|cod|gratis|diskon|ori|garansi|ready|termurah|flash)[^)]*\)|【[^】]*】/gi, " ")
      .replace(
        /\b(bisa cod|bayar di tempat|cod|termurah|promo|diskon|flash sale|best seller|terlaris|ready stock|siap kirim|free ongkir|gratis ongkir|original 100%|100% original|ori|garansi resmi|murah meriah|cuci gudang|special price|harga grosir)\b/gi,
        " "
      )
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}★☆✔✓✅🔥⚡💥✨🎁🛒📦]/gu, " ")
      .replace(/[|/\\~•·]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    const words = cleaned.split(" ").filter(Boolean);
    if (words.length > 12) {
      cleaned = words.slice(0, 12).join(" ");
    }
    return cleaned;
  }

  /**
   * Parse IDR price string (e.g. "Rp18.500.000") into integer.
   */
  function parseIdrPrice(text) {
    if (!text) return 0;
    const digits = String(text).replace(/[^\d]/g, "");
    const value = parseInt(digits, 10);
    return Number.isFinite(value) && value >= 100 ? value : 0;
  }

  /**
   * Extract product title & active variant price from DOM first, then JSON-LD fallback.
   */
  function extractProductInfo(marketplace) {
    const mpSelectors = activeSelectors[marketplace] || DEFAULT_SELECTORS[marketplace] || {};
    let rawTitle = queryFirstText(mpSelectors.title);
    let currentPrice = parseIdrPrice(queryFirstText(mpSelectors.active_price));

    if (!rawTitle || !currentPrice) {
      const ldScripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const script of ldScripts) {
        try {
          const parsed = JSON.parse(script.textContent || "{}");
          const items = Array.isArray(parsed) ? parsed : [parsed];
          for (const item of items) {
            if (item && item["@type"] === "Product") {
              if (!rawTitle && item.name) rawTitle = item.name;
              const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
              if (!currentPrice && offer && offer.price) {
                currentPrice = Math.round(Number(offer.price) || 0);
              }
            }
          }
        } catch {
          // Ignore malformed JSON-LD
        }
      }
    }

    if (!rawTitle) {
      rawTitle = document.title
        .replace(/\|\s*(Tokopedia|Shopee Indonesia|Lazada Indonesia).*$/i, "")
        .replace(/Jual\s+/i, "")
        .trim();
    }

    return {
      rawTitle,
      cleanedTitle: cleanProductTitle(rawTitle),
      currentPrice
    };
  }

  function formatRupiah(amount) {
    return "Rp" + (Number(amount) || 0).toLocaleString("id-ID");
  }

  function removeWidget() {
    if (slowTimerId) {
      clearTimeout(slowTimerId);
      slowTimerId = null;
    }
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();
  }

  /**
   * Create or return Shadow DOM root for isolated rendering.
   */
  function ensureShadowWidget() {
    let host = document.getElementById(HOST_ID);
    if (host && host.shadowRoot) {
      return host.shadowRoot;
    }

    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "all: initial; position: fixed; bottom: 20px; right: 20px; z-index: 2147483647;";
    document.body.appendChild(host);

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        * {
          box-sizing: border-box;
        }
        .card {
          width: 356px;
          max-height: 520px;
          background: #ffffff;
          color: #111827;
          border: 1px solid #e5e7eb;
          border-radius: 14px;
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.16);
          overflow: hidden;
          display: flex;
          flex-direction: column;
          font-size: 13px;
        }
        .card.collapsed .body {
          display: none;
        }
        .header {
          background: linear-gradient(135deg, #059669, #047857);
          color: #ffffff;
          padding: 10px 14px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          user-select: none;
        }
        .brand {
          font-weight: 700;
          font-size: 14px;
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .shortcut-hint {
          font-size: 10px;
          font-weight: 500;
          opacity: 0.8;
        }
        .header-actions {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .icon-btn {
          background: rgba(255, 255, 255, 0.18);
          border: none;
          color: #ffffff;
          border-radius: 6px;
          padding: 3px 8px;
          font-size: 11px;
          cursor: pointer;
        }
        .icon-btn:hover {
          background: rgba(255, 255, 255, 0.3);
        }
        .body {
          padding: 12px 14px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .query-box {
          background: #f9fafb;
          border: 1px solid #e5e7eb;
          border-radius: 8px;
          padding: 8px 10px;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .query-edit-row {
          display: flex;
          gap: 6px;
        }
        .query-input {
          flex: 1;
          padding: 5px 8px;
          border: 1px solid #d1d5db;
          border-radius: 6px;
          font-size: 12px;
          font-weight: 600;
          color: #111827;
          background: #ffffff;
          outline: none;
        }
        .query-input:focus {
          border-color: #059669;
        }
        .query-meta {
          color: #6b7280;
          font-size: 11px;
        }
        .quick-mode {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .section-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        .section-label {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.4px;
          color: #6b7280;
        }
        .sort-toggle {
          display: flex;
          background: #f3f4f6;
          border-radius: 6px;
          padding: 2px;
          gap: 2px;
        }
        .sort-btn {
          border: none;
          background: transparent;
          color: #6b7280;
          font-size: 10px;
          font-weight: 600;
          padding: 3px 7px;
          border-radius: 5px;
          cursor: pointer;
        }
        .sort-btn.active {
          background: #ffffff;
          color: #059669;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
        }
        .btn-row {
          display: flex;
          gap: 6px;
        }
        .btn {
          flex: 1;
          border: 1px solid #d1d5db;
          background: #ffffff;
          color: #111827;
          padding: 6px 8px;
          border-radius: 8px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          text-align: center;
          transition: background 0.15s;
        }
        .btn:hover {
          background: #f3f4f6;
        }
        .btn-primary {
          background: #059669;
          color: #ffffff;
          border-color: #059669;
        }
        .btn-primary:hover {
          background: #047857;
        }
        .btn-compact {
          flex: 0 0 auto;
          padding: 5px 10px;
        }
        .status-box {
          padding: 10px;
          border-radius: 8px;
          background: #f3f4f6;
          color: #374151;
          font-size: 12px;
          text-align: center;
        }
        .status-warn {
          background: #fef3c7;
          color: #92400e;
          border: 1px solid #fde68a;
          text-align: left;
        }
        .status-err {
          background: #fee2e2;
          color: #991b1b;
          border: 1px solid #fecaca;
          text-align: left;
        }
        .results-list {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .result-item {
          display: flex;
          flex-direction: column;
          gap: 4px;
          padding: 9px 10px;
          border: 1px solid #e5e7eb;
          border-radius: 10px;
          text-decoration: none;
          color: inherit;
          transition: border-color 0.15s, box-shadow 0.15s;
        }
        .result-item:hover {
          border-color: #059669;
          box-shadow: 0 2px 8px rgba(5, 150, 105, 0.12);
        }
        .result-top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 6px;
        }
        .mp-badge {
          font-size: 10px;
          font-weight: 700;
          padding: 2px 6px;
          border-radius: 999px;
          text-transform: uppercase;
        }
        .mp-tokopedia { background: #dcfce7; color: #166534; }
        .mp-shopee { background: #ffedd5; color: #9a3412; }
        .mp-lazada { background: #dbeafe; color: #1e40af; }
        .official-tag {
          font-size: 10px;
          color: #047857;
          font-weight: 700;
        }
        .result-title {
          font-size: 12px;
          font-weight: 500;
          color: #1f2937;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .result-mid {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 6px;
        }
        .price {
          font-size: 14px;
          font-weight: 700;
          color: #059669;
        }
        .savings-badge {
          font-size: 10px;
          font-weight: 700;
          background: #dcfce7;
          color: #15803d;
          padding: 2px 6px;
          border-radius: 6px;
        }
        .more-expensive {
          font-size: 10px;
          color: #9ca3af;
        }
        .shop-meta {
          font-size: 11px;
          color: #6b7280;
        }
      </style>
      <div class="card" id="card">
        <div class="header" id="header">
          <div class="brand">
            <span>CekHarga ID</span>
            <span class="shortcut-hint">(Alt+C)</span>
          </div>
          <div class="header-actions">
            <button class="icon-btn" id="refresh-btn" title="Muat ulang perbandingan">Refresh</button>
            <button class="icon-btn" id="toggle-btn" title="Perkecil/Perbesar (Alt+C)">_</button>
          </div>
        </div>
        <div class="body">
          <div class="query-box">
            <div class="query-edit-row">
              <input class="query-input" id="query-input" type="text" placeholder="Edit kata kunci produk..." />
              <button class="btn btn-primary btn-compact" id="research-btn">Cari</button>
            </div>
            <div class="query-meta" id="query-meta">-</div>
          </div>

          <div class="quick-mode">
            <div class="section-label">Mode Cepat (Tab Browser User)</div>
            <div class="btn-row">
              <button class="btn btn-primary" id="quick-all-btn">Buka 3 Termurah</button>
              <button class="btn" data-mp="tokopedia">Tokopedia</button>
              <button class="btn" data-mp="shopee">Shopee</button>
              <button class="btn" data-mp="lazada">Lazada</button>
            </div>
          </div>

          <div class="section-row">
            <div class="section-label">Mode Live API</div>
            <div class="sort-toggle">
              <button class="sort-btn active" id="sort-cheapest">Termurah</button>
              <button class="sort-btn" id="sort-best">Paling Cocok</button>
            </div>
          </div>
          <div id="live-container">
            <div class="status-box">Memulai...</div>
          </div>
        </div>
      </div>
    `;

    const card = shadow.getElementById("card");
    const toggleBtn = shadow.getElementById("toggle-btn");
    const refreshBtn = shadow.getElementById("refresh-btn");
    const quickAllBtn = shadow.getElementById("quick-all-btn");
    const queryInput = shadow.getElementById("query-input");
    const researchBtn = shadow.getElementById("research-btn");
    const sortCheapestBtn = shadow.getElementById("sort-cheapest");
    const sortBestBtn = shadow.getElementById("sort-best");

    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      card.classList.toggle("collapsed");
      toggleBtn.textContent = card.classList.contains("collapsed") ? "+" : "_";
    });

    const triggerManualSearch = () => {
      const edited = queryInput.value.trim();
      if (edited) {
        currentWidgetState.cleanedTitle = edited;
        runLiveCompare(shadow);
      }
    };

    researchBtn.addEventListener("click", triggerManualSearch);
    queryInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        triggerManualSearch();
      }
    });

    refreshBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      runLiveCompare(shadow);
    });

    quickAllBtn.addEventListener("click", () => {
      chrome.runtime.sendMessage({
        type: "OPEN_QUICK_COMPARE",
        payload: {
          query: currentWidgetState.cleanedTitle,
          marketplaces: ["tokopedia", "shopee", "lazada"]
        }
      });
    });

    shadow.querySelectorAll("button[data-mp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mp = btn.getAttribute("data-mp");
        chrome.runtime.sendMessage({
          type: "OPEN_QUICK_COMPARE",
          payload: {
            query: currentWidgetState.cleanedTitle,
            marketplaces: [mp]
          }
        });
      });
    });

    const setSortMode = (mode) => {
      currentSortMode = mode;
      sortCheapestBtn.classList.toggle("active", mode === "cheapest");
      sortBestBtn.classList.toggle("active", mode === "best_match");
      if (lastApiResponse) {
        renderApiResults(
          shadow.getElementById("live-container"),
          lastApiResponse,
          lastFromSessionCache
        );
      }
    };

    sortCheapestBtn.addEventListener("click", () => setSortMode("cheapest"));
    sortBestBtn.addEventListener("click", () => setSortMode("best_match"));

    return shadow;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function runLiveCompare(shadow) {
    const container = shadow.getElementById("live-container");
    if (!currentWidgetState.cleanedTitle) {
      container.innerHTML = `<div class="status-box status-err">Judul produk tidak terbaca. Ketik kata kunci manual di atas atau gunakan Mode Cepat.</div>`;
      return;
    }

    if (slowTimerId) clearTimeout(slowTimerId);

    container.innerHTML = `<div class="status-box" id="loading-msg">Mencari harga termurah...</div>`;
    slowTimerId = setTimeout(() => {
      const msgEl = shadow.getElementById("loading-msg");
      if (msgEl) {
        msgEl.textContent = "Menghubungkan server...";
      }
    }, LOADING_SLOW_THRESHOLD_MS);

    chrome.runtime.sendMessage(
      {
        type: "COMPARE_PRICES",
        payload: {
          query: currentWidgetState.cleanedTitle,
          source: currentWidgetState.marketplace,
          currentPrice: currentWidgetState.currentPrice
        }
      },
      (res) => {
        if (slowTimerId) {
          clearTimeout(slowTimerId);
          slowTimerId = null;
        }

        if (chrome.runtime.lastError || !res) {
          container.innerHTML = `<div class="status-box status-err">Ekstensi gagal menghubungi service worker. Coba muat ulang halaman.</div>`;
          return;
        }

        if (!res.ok) {
          const cssClass = res.needsConfig ? "status-warn" : "status-err";
          container.innerHTML = `<div class="status-box ${cssClass}">${escapeHtml(res.error)}</div>`;
          return;
        }

        lastApiResponse = res.data;
        lastFromSessionCache = Boolean(res.fromSessionCache);
        renderApiResults(container, res.data, lastFromSessionCache);
      }
    );
  }

  function renderPriceDiffBadge(itemPrice, anchorPrice) {
    if (!anchorPrice || anchorPrice <= 0 || !itemPrice || itemPrice <= 0) {
      return "";
    }
    const diff = itemPrice - anchorPrice;
    if (diff < 0) {
      const saved = Math.abs(diff);
      const pct = Math.round((saved / anchorPrice) * 100);
      return `<span class="savings-badge">Hemat ${formatRupiah(saved)} (-${pct}%)</span>`;
    }
    if (diff > 0) {
      return `<span class="more-expensive">+${formatRupiah(diff)}</span>`;
    }
    return `<span class="more-expensive">Harga sama</span>`;
  }

  function renderApiResults(container, data, fromSessionCache) {
    const parts = [];

    if (data.partial && Array.isArray(data.failed_sources) && data.failed_sources.length > 0) {
      parts.push(
        `<div class="status-box status-warn">Sebagian marketplace gagal/timeout (${escapeHtml(
          data.failed_sources.join(", ")
        )}). Menampilkan hasil yang tersedia.</div>`
      );
    }

    const rawResults = Array.isArray(data.results) ? [...data.results] : [];
    if (rawResults.length === 0) {
      parts.push(
        `<div class="status-box">Tidak ditemukan produk identik. Edit kata kunci di atas atau coba Mode Cepat.</div>`
      );
      container.innerHTML = parts.join("");
      return;
    }

    if (currentSortMode === "best_match") {
      rawResults.sort((a, b) => {
        const confDiff = (Number(b.match_confidence) || 0) - (Number(a.match_confidence) || 0);
        if (Math.abs(confDiff) > 0.01) return confDiff;
        if (Boolean(b.is_official) !== Boolean(a.is_official)) {
          return b.is_official ? 1 : -1;
        }
        return (Number(a.price) || 0) - (Number(b.price) || 0);
      });
    } else {
      rawResults.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
    }

    const cacheLabel = fromSessionCache || data.cached ? " • Cache" : "";
    const metaInfo = `${rawResults.length} produk cocok (${data.meta?.elapsed_ms || 0} ms${cacheLabel})`;
    parts.push(`<div class="query-meta">${escapeHtml(metaInfo)}</div>`);

    const anchorPrice = currentWidgetState.currentPrice || data.anchor_price || 0;

    const listHtml = rawResults
      .slice(0, 8)
      .map((item) => {
        const mpClass = `mp-${escapeHtml(item.marketplace)}`;
        const official = item.is_official ? `<span class="official-tag">✓ Official</span>` : "";
        const matchPct = Math.round((Number(item.match_confidence) || 0) * 100);
        const matchBadge = matchPct > 0 ? `<span class="shop-meta">Cocok ${matchPct}%</span>` : "";
        const discount = item.discount_percent > 0 ? ` (-${item.discount_percent}%)` : "";
        const diffBadge = renderPriceDiffBadge(item.price, anchorPrice);
        const shopMeta = item.shop_location
          ? `${item.shop_name} • ${item.shop_location}`
          : item.shop_name;

        return `
          <a class="result-item" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">
            <div class="result-top">
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="mp-badge ${mpClass}">${escapeHtml(item.marketplace)}</span>
                ${official}
              </div>
              ${matchBadge}
            </div>
            <div class="result-title">${escapeHtml(item.title)}</div>
            <div class="result-mid">
              <span class="price">${formatRupiah(item.price)}${escapeHtml(discount)}</span>
              ${diffBadge}
            </div>
            <div class="shop-meta">${escapeHtml(shopMeta)}</div>
          </a>
        `;
      })
      .join("");

    parts.push(`<div class="results-list">${listHtml}</div>`);
    container.innerHTML = parts.join("");
  }

  async function evaluatePage() {
    const url = window.location.href;
    const marketplace = detectMarketplace(window.location.hostname);

    if (!marketplace || !isProductDetailPage(url, marketplace)) {
      lastProcessedUrl = url;
      lastApiResponse = null;
      removeWidget();
      return;
    }

    await loadRemoteSelectors();
    const info = extractProductInfo(marketplace);
    if (!info.cleanedTitle && url === lastProcessedUrl) {
      return;
    }

    if (
      url === lastProcessedUrl &&
      document.getElementById(HOST_ID) &&
      currentWidgetState.cleanedTitle === info.cleanedTitle
    ) {
      return;
    }

    lastProcessedUrl = url;
    currentWidgetState = {
      marketplace,
      cleanedTitle: info.cleanedTitle,
      currentPrice: info.currentPrice
    };

    const shadow = ensureShadowWidget();
    shadow.getElementById("query-input").value = info.cleanedTitle || "";
    shadow.getElementById("query-meta").textContent = `Asal: ${marketplace.toUpperCase()} • Harga saat ini: ${
      info.currentPrice > 0 ? formatRupiah(info.currentPrice) : "Tidak terdeteksi"
    }`;

    runLiveCompare(shadow);
  }

  function scheduleEvaluation() {
    if (debounceTimerId) clearTimeout(debounceTimerId);
    debounceTimerId = setTimeout(evaluatePage, 600);
  }

  // Keyboard shortcut: Alt + C toggles widget collapse/expand
  window.addEventListener("keydown", (e) => {
    if (e.altKey && e.key.toLowerCase() === "c") {
      const host = document.getElementById(HOST_ID);
      if (!host || !host.shadowRoot) return;
      const card = host.shadowRoot.getElementById("card");
      const toggleBtn = host.shadowRoot.getElementById("toggle-btn");
      if (card && toggleBtn) {
        card.classList.toggle("collapsed");
        toggleBtn.textContent = card.classList.contains("collapsed") ? "+" : "_";
      }
    }
  });

  // SPA navigation hooks + lightweight URL-only MutationObserver
  const originalPushState = history.pushState;
  history.pushState = function (...args) {
    originalPushState.apply(this, args);
    scheduleEvaluation();
  };

  const originalReplaceState = history.replaceState;
  history.replaceState = function (...args) {
    originalReplaceState.apply(this, args);
    scheduleEvaluation();
  };

  window.addEventListener("popstate", scheduleEvaluation);

  const observer = new MutationObserver(() => {
    if (window.location.href !== lastProcessedUrl) {
      scheduleEvaluation();
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  scheduleEvaluation();
})();
