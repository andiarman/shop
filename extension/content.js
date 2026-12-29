// CekHarga ID — Content Script (content.js)
// Fase 6: Price history badge, watchlist inline form, SWR indicator, location/official filters, 1-click copy

(() => {
  const HOST_ID = "cekharga-id-shadow-host";
  const LOADING_SLOW_THRESHOLD_MS = 4000;

  const DEFAULT_SELECTORS = {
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

  // Indonesian city/province -> island mapping for client-side shipping proximity badge
  const REGION_ISLAND_MAP = [
    {
      island: "jawa",
      keywords: [
        "jakarta", "jabodetabek", "bogor", "depok", "tangerang", "bekasi",
        "bandung", "cimahi", "cirebon", "tasikmalaya", "garut", "sukabumi",
        "semarang", "solo", "surakarta", "yogyakarta", "jogja", "magelang",
        "surabaya", "sidoarjo", "malang", "kediri", "gresik", "banten", "serang",
        "jawa barat", "jawa tengah", "jawa timur"
      ]
    },
    {
      island: "sumatra",
      keywords: [
        "medan", "aceh", "padang", "pekanbaru", "palembang", "lampung",
        "batam", "jambi", "bengkulu", "pangkal pinang", "riau", "sumatera"
      ]
    },
    {
      island: "kalimantan",
      keywords: [
        "balikpapan", "samarinda", "banjarmasin", "pontianak", "palangkaraya",
        "tarakan", "kalimantan"
      ]
    },
    {
      island: "sulawesi",
      keywords: [
        "makassar", "palu", "manado", "kendari", "gorontalo", "mamuju",
        "sulawesi", "sulteng", "sulsel", "sulut"
      ]
    },
    {
      island: "bali_nustra",
      keywords: ["denpasar", "bali", "mataram", "lombok", "kupang", "ntb", "ntt"]
    },
    {
      island: "maluku_papua",
      keywords: ["ambon", "ternate", "jayapura", "sorong", "manokwari", "maluku", "papua"]
    }
  ];

  let activeSelectors = DEFAULT_SELECTORS;
  let userLocation = "";
  let lastProcessedUrl = "";
  let slowTimerId = null;
  let debounceTimerId = null;
  let variantClickTimerId = null;
  let currentSortMode = "cheapest"; // "cheapest" | "best_match"
  let officialOnly = false;
  let lastApiResponse = null;
  let lastFromSessionCache = false;
  let currentDisplayedResults = [];
  let currentWidgetState = {
    marketplace: null,
    cleanedTitle: "",
    currentPrice: 0,
    url: ""
  };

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

  async function loadUserLocation() {
    try {
      const stored = await chrome.storage.sync.get({ userLocation: "" });
      userLocation = String(stored.userLocation || "").trim();
    } catch {
      userLocation = "";
    }
  }

  function detectIsland(locationStr) {
    const low = String(locationStr || "").toLowerCase();
    if (!low) return null;
    for (const group of REGION_ISLAND_MAP) {
      if (group.keywords.some((kw) => low.includes(kw))) {
        return group.island;
      }
    }
    return null;
  }

  function getLocationBadge(shopLocation) {
    if (!userLocation || !shopLocation) return "";
    const userTokens = userLocation
      .toLowerCase()
      .split(/[,.\s]+/)
      .filter((t) => t.length >= 3);
    const shopLow = shopLocation.toLowerCase();

    if (userTokens.some((tok) => shopLow.includes(tok))) {
      return `<span class="loc-badge loc-local">Lokal</span>`;
    }

    const userIsland = detectIsland(userLocation);
    const shopIsland = detectIsland(shopLocation);
    if (userIsland && shopIsland && userIsland === shopIsland) {
      return `<span class="loc-badge loc-island">Satu Pulau</span>`;
    }
    return "";
  }

  function queryFirstText(selectors) {
    if (!Array.isArray(selectors)) return "";
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        const txt = el?.textContent?.trim();
        if (txt) return txt;
      } catch {
        // Ignore invalid selector
      }
    }
    return "";
  }

  function detectMarketplace(hostname) {
    const host = hostname.toLowerCase();
    if (host.endsWith("tokopedia.com")) return "tokopedia";
    if (host.endsWith("shopee.co.id")) return "shopee";
    if (host.endsWith("lazada.co.id")) return "lazada";
    return null;
  }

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

  function cleanProductTitle(rawTitle) {
    if (!rawTitle) return "";

    let cleaned = String(rawTitle)
      .replace(/\[[^\]]*\]|\([^)]*(?:promo|cod|gratis|diskon|ori|garansi|ready|termurah|flash)[^)]*\)|【[^】]*】/gi, " ")
      .replace(
        /\b(bisa cod|bayar di tempat|cod|termurah|promo|diskon|flash sale|best seller|terlaris|ready stock|siap kirim|free ongkir|gratis ongkir|original 100%|100% original|ori|garansi resmi|murah meriah|cuci gudang|special price|harga grosir)\b/gi,
        " "
      )
      .replace(
        /\b(untuk|kompatibel|compatible|cocok|buat|dengan|yang|dan|atau|all|size|ukuran|warna)\b/gi,
        " "
      )
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}★☆✔✓✅🔥⚡💥✨🎁🛒📦]/gu, " ")
      .replace(/[|/\\~•·,]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    const words = cleaned.split(" ").filter(Boolean);
    if (words.length > 6) {
      cleaned = words.slice(0, 6).join(" ");
    }
    return cleaned;
  }

  function parseIdrPrice(text) {
    if (!text) return 0;
    const digits = String(text).replace(/[^\d]/g, "");
    const value = parseInt(digits, 10);
    return Number.isFinite(value) && value >= 100 ? value : 0;
  }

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
          width: 368px;
          max-height: 560px;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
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
          gap: 5px;
        }
        .icon-btn {
          background: rgba(255, 255, 255, 0.18);
          border: none;
          color: #ffffff;
          border-radius: 6px;
          padding: 3px 7px;
          font-size: 11px;
          cursor: pointer;
        }
        .icon-btn:hover {
          background: rgba(255, 255, 255, 0.3);
        }
        .history-strip {
          display: none;
          padding: 5px 14px;
          font-size: 11px;
          font-weight: 600;
          border-bottom: 1px solid #e5e7eb;
        }
        .history-strip.visible { display: block; }
        .history-low { background: #ecfdf5; color: #047857; }
        .history-down { background: #dcfce7; color: #166534; }
        .history-up { background: #fef2f2; color: #b91c1c; }
        .body {
          padding: 12px 14px;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 9px;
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
        .watch-form {
          display: none;
          background: #f0fdf4;
          border: 1px solid #bbf7d0;
          border-radius: 8px;
          padding: 8px 10px;
          flex-direction: column;
          gap: 6px;
        }
        .watch-form.visible {
          display: flex;
        }
        .watch-label {
          font-size: 11px;
          font-weight: 600;
          color: #166534;
        }
        .watch-status {
          font-size: 11px;
          color: #047857;
          font-weight: 600;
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
          gap: 6px;
          flex-wrap: wrap;
        }
        .section-label {
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.4px;
          color: #6b7280;
        }
        .controls-right {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .chip-toggle {
          font-size: 10px;
          font-weight: 600;
          padding: 3px 7px;
          border-radius: 6px;
          border: 1px solid #d1d5db;
          background: #ffffff;
          color: #374151;
          cursor: pointer;
        }
        .chip-toggle.active {
          background: #ecfdf5;
          border-color: #059669;
          color: #047857;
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
        .stale-note {
          font-size: 10px;
          color: #b45309;
          background: #fffbeb;
          border: 1px solid #fde68a;
          border-radius: 6px;
          padding: 4px 8px;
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
        .shop-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 6px;
        }
        .shop-meta {
          font-size: 11px;
          color: #6b7280;
        }
        .loc-badge {
          font-size: 10px;
          font-weight: 700;
          padding: 1px 6px;
          border-radius: 5px;
        }
        .loc-local { background: #dbeafe; color: #1d4ed8; }
        .loc-island { background: #e0e7ff; color: #4338ca; }
      </style>
      <div class="card" id="card">
        <div class="header" id="header">
          <div class="brand">
            <span>CekHarga ID</span>
            <span class="shortcut-hint">(Alt+C)</span>
          </div>
          <div class="header-actions">
            <button class="icon-btn" id="copy-btn" title="Salin ringkasan 3 harga termurah">Salin</button>
            <button class="icon-btn" id="watch-toggle-btn" title="Pantau turun harga">Pantau</button>
            <button class="icon-btn" id="refresh-btn" title="Muat ulang perbandingan">Refresh</button>
            <button class="icon-btn" id="toggle-btn" title="Perkecil/Perbesar (Alt+C)">_</button>
          </div>
        </div>
        <div class="history-strip" id="history-strip"></div>
        <div class="body">
          <div class="watch-form" id="watch-form">
            <div class="watch-label">Pantau Turun Harga (Cek tiap 6 jam)</div>
            <div class="query-edit-row">
              <input class="query-input" id="watch-target-input" type="number" min="100" step="1000" placeholder="Target harga (Rp)" />
              <button class="btn btn-primary btn-compact" id="watch-save-btn">Simpan</button>
            </div>
            <div class="watch-status" id="watch-status"></div>
          </div>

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
              <button class="btn btn-primary" id="quick-all-btn">Buka Pencarian Termurah Tokopedia</button>
            </div>
          </div>

          <div class="section-row">
            <div class="section-label">Hasil Otomatis</div>
            <div class="controls-right">
              <button class="chip-toggle" id="official-filter-btn">Official / Mall Saja</button>
              <div class="sort-toggle">
                <button class="sort-btn active" id="sort-cheapest">Termurah</button>
                <button class="sort-btn" id="sort-best">Paling Cocok</button>
              </div>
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
    const copyBtn = shadow.getElementById("copy-btn");
    const watchToggleBtn = shadow.getElementById("watch-toggle-btn");
    const watchForm = shadow.getElementById("watch-form");
    const watchTargetInput = shadow.getElementById("watch-target-input");
    const watchSaveBtn = shadow.getElementById("watch-save-btn");
    const watchStatus = shadow.getElementById("watch-status");
    const quickAllBtn = shadow.getElementById("quick-all-btn");
    const queryInput = shadow.getElementById("query-input");
    const researchBtn = shadow.getElementById("research-btn");
    const sortCheapestBtn = shadow.getElementById("sort-cheapest");
    const sortBestBtn = shadow.getElementById("sort-best");
    const officialFilterBtn = shadow.getElementById("official-filter-btn");

    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      card.classList.toggle("collapsed");
      toggleBtn.textContent = card.classList.contains("collapsed") ? "+" : "_";
    });

    watchToggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      watchForm.classList.toggle("visible");
      if (watchForm.classList.contains("visible") && currentWidgetState.currentPrice > 0) {
        watchTargetInput.value = String(Math.round(currentWidgetState.currentPrice * 0.9));
      }
      watchStatus.textContent = "";
    });

    watchSaveBtn.addEventListener("click", () => {
      const targetPrice = parseInt(watchTargetInput.value, 10) || 0;
      if (targetPrice < 100) {
        watchStatus.textContent = "Masukkan target harga valid.";
        return;
      }
      chrome.runtime.sendMessage(
        {
          type: "ADD_WATCHLIST",
          payload: {
            url: currentWidgetState.url,
            query: currentWidgetState.cleanedTitle,
            source: currentWidgetState.marketplace,
            currentPrice: currentWidgetState.currentPrice,
            targetPrice
          }
        },
        (res) => {
          if (res?.ok) {
            watchStatus.textContent = `Dipantau! Notifikasi aktif jika <= ${formatRupiah(targetPrice)}.`;
          } else {
            watchStatus.textContent = "Gagal menyimpan ke daftar pantauan.";
          }
        }
      );
    });

    copyBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!currentDisplayedResults || currentDisplayedResults.length === 0) {
        copyBtn.textContent = "Kosong";
        setTimeout(() => {
          copyBtn.textContent = "Salin";
        }, 1500);
        return;
      }

      const top3 = currentDisplayedResults.slice(0, 3);
      const lines = [
        `Perbandingan Harga: ${currentWidgetState.cleanedTitle}`,
        `Harga di halaman ini: ${formatRupiah(currentWidgetState.currentPrice)} (${currentWidgetState.marketplace})`,
        ""
      ];

      top3.forEach((item, idx) => {
        const loc = item.shop_location ? ` (${item.shop_location})` : "";
        lines.push(`${idx + 1}. [${String(item.marketplace).toUpperCase()}] ${formatRupiah(item.price)} - ${item.shop_name}${loc}`);
        lines.push(`   ${item.url}`);
      });

      try {
        await navigator.clipboard.writeText(lines.join("\n"));
        copyBtn.textContent = "Tersalin!";
      } catch {
        copyBtn.textContent = "Gagal";
      }
      setTimeout(() => {
        copyBtn.textContent = "Salin";
      }, 1800);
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
          marketplaces: ["tokopedia"]
        }
      });
    });

    const rerenderIfReady = () => {
      if (lastApiResponse) {
        renderApiResults(
          shadow.getElementById("live-container"),
          lastApiResponse,
          lastFromSessionCache
        );
      }
    };

    officialFilterBtn.addEventListener("click", () => {
      officialOnly = !officialOnly;
      officialFilterBtn.classList.toggle("active", officialOnly);
      rerenderIfReady();
    });

    const setSortMode = (mode) => {
      currentSortMode = mode;
      sortCheapestBtn.classList.toggle("active", mode === "cheapest");
      sortBestBtn.classList.toggle("active", mode === "best_match");
      rerenderIfReady();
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

  function updatePriceHistoryBadge(shadow) {
    const strip = shadow.getElementById("history-strip");
    if (!currentWidgetState.currentPrice || currentWidgetState.currentPrice <= 0) {
      strip.className = "history-strip";
      strip.textContent = "";
      return;
    }

    chrome.runtime.sendMessage(
      {
        type: "RECORD_PRICE_SNAPSHOT",
        payload: {
          url: currentWidgetState.url,
          title: currentWidgetState.cleanedTitle,
          price: currentWidgetState.currentPrice,
          marketplace: currentWidgetState.marketplace
        }
      },
      (res) => {
        if (chrome.runtime.lastError || !res?.ok) return;

        if (res.isLowestRecorded) {
          strip.className = "history-strip visible history-low";
          strip.textContent = `Harga terendah tercatat (${res.snapshotCount} kunjungan)`;
        } else if (res.diffFromLast < 0) {
          strip.className = "history-strip visible history-down";
          strip.textContent = `Turun ${formatRupiah(Math.abs(res.diffFromLast))} dari kunjungan terakhir`;
        } else if (res.diffFromLast > 0) {
          strip.className = "history-strip visible history-up";
          strip.textContent = `Naik ${formatRupiah(res.diffFromLast)} dari kunjungan terakhir (waspada diskon palsu)`;
        } else {
          strip.className = "history-strip";
          strip.textContent = "";
        }
      }
    );
  }

  async function fetchTokopediaFromPageContext(query) {
    if (currentWidgetState.marketplace !== "tokopedia") return null;

    const gqlQuery = `
      query SearchProductV5Query($params: String!) {
        searchProductV5(params: $params) {
          data {
            products {
              id
              name
              url
              imageUrl
              price {
                text
                number
                original
                discountPercentage
              }
              shop {
                name
                city
                tier
              }
            }
          }
        }
      }
    `;

    const params = new URLSearchParams({
      device: "desktop",
      l_name: "sre",
      ob: "3",
      page: "1",
      q: query,
      rows: "15",
      safe_search: "false",
      source: "search",
      st: "product",
      start: "0"
    }).toString();

    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch("https://gql.tokopedia.com/graphql/SearchProductV5Query", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "x-source": "tokopedia-lite"
        },
        body: JSON.stringify([{
          operationName: "SearchProductV5Query",
          variables: { params },
          query: gqlQuery
        }]),
        signal: controller.signal
      });
      if (!res.ok) return null;
      const payload = await res.json();
      const root = Array.isArray(payload) ? payload[0] : payload;
      const products = root?.data?.searchProductV5?.data?.products;
      if (!Array.isArray(products) || products.length === 0) return null;

      return products.slice(0, 15).map((p) => {
        const price = parseIdrPrice(p.price?.number ?? p.price?.text ?? p.price);
        const orig = parseIdrPrice(p.price?.original) || price;
        const tier = Number(p.shop?.tier || 0);
        return {
          id: `tokped_${p.id}`,
          marketplace: "tokopedia",
          title: String(p.name || "").trim(),
          price,
          original_price: orig,
          discount_percent: Number(p.price?.discountPercentage) || 0,
          shop_name: String(p.shop?.name || "Tokopedia Seller").trim(),
          shop_location: String(p.shop?.city || "").trim(),
          is_official: tier >= 3,
          url: String(p.url || "").trim(),
          image_url: String(p.imageUrl || "").trim()
        };
      }).filter((item) => item.title && item.price > 0 && item.url);
    } catch {
      return null;
    } finally {
      clearTimeout(timerId);
    }
  }

  async function runLiveCompare(shadow) {
    const container = shadow.getElementById("live-container");
    if (!currentWidgetState.cleanedTitle) {
      container.innerHTML = `<div class="status-box status-err">Judul produk tidak terbaca. Ketik kata kunci manual di atas atau gunakan Mode Cepat.</div>`;
      return;
    }

    if (slowTimerId) clearTimeout(slowTimerId);

    container.innerHTML = `<div class="status-box" id="loading-msg">Mencari harga termurah Tokopedia...</div>`;
    slowTimerId = setTimeout(() => {
      const msgEl = shadow.getElementById("loading-msg");
      if (msgEl) {
        msgEl.textContent = "Mengambil data dari Tokopedia...";
      }
    }, LOADING_SLOW_THRESHOLD_MS);

    const preFetchedCandidates = await fetchTokopediaFromPageContext(currentWidgetState.cleanedTitle);

    chrome.runtime.sendMessage(
      {
        type: "COMPARE_PRICES",
        payload: {
          query: currentWidgetState.cleanedTitle,
          source: currentWidgetState.marketplace,
          currentPrice: currentWidgetState.currentPrice,
          preFetchedCandidates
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
          container.innerHTML = `<div class="status-box status-err">${escapeHtml(res.error)}</div>`;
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

    if (data.meta?.stale) {
      parts.push(`<div class="stale-note">Data beberapa jam lalu • Memperbarui di latar belakang...</div>`);
    }

    if (data.partial && Array.isArray(data.failed_sources) && data.failed_sources.length > 0) {
      parts.push(
        `<div class="status-box status-warn">Sebagian marketplace gagal/timeout (${escapeHtml(
          data.failed_sources.join(", ")
        )}). Menampilkan hasil yang tersedia.</div>`
      );
    }

    let results = Array.isArray(data.results) ? [...data.results] : [];
    if (officialOnly) {
      results = results.filter((item) => Boolean(item.is_official));
    }

    if (results.length === 0) {
      currentDisplayedResults = [];
      parts.push(
        `<div class="status-box">${
          officialOnly
            ? "Tidak ada toko Official/Mall yang cocok. Nonaktifkan filter Official atau edit kata kunci."
            : "Tidak ditemukan produk identik. Edit kata kunci di atas atau coba Mode Cepat."
        }</div>`
      );
      container.innerHTML = parts.join("");
      return;
    }

    if (currentSortMode === "best_match") {
      results.sort((a, b) => {
        const confDiff = (Number(b.match_confidence) || 0) - (Number(a.match_confidence) || 0);
        if (Math.abs(confDiff) > 0.01) return confDiff;
        if (Boolean(b.is_official) !== Boolean(a.is_official)) {
          return b.is_official ? 1 : -1;
        }
        return (Number(a.price) || 0) - (Number(b.price) || 0);
      });
    } else {
      results.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
    }

    currentDisplayedResults = results;

    const cacheLabel = fromSessionCache || data.cached ? " • Cache" : "";
    const metaInfo = `${results.length} produk cocok (${data.meta?.elapsed_ms || 0} ms${cacheLabel})`;
    parts.push(`<div class="query-meta">${escapeHtml(metaInfo)}</div>`);

    const anchorPrice = currentWidgetState.currentPrice || data.anchor_price || 0;

    const listHtml = results
      .slice(0, 8)
      .map((item) => {
        const mpClass = `mp-${escapeHtml(item.marketplace)}`;
        const official = item.is_official ? `<span class="official-tag">✓ Official</span>` : "";
        const matchPct = Math.round((Number(item.match_confidence) || 0) * 100);
        const matchBadge = matchPct > 0 ? `<span class="shop-meta">Cocok ${matchPct}%</span>` : "";
        const discount = item.discount_percent > 0 ? ` (-${item.discount_percent}%)` : "";
        const diffBadge = renderPriceDiffBadge(item.price, anchorPrice);
        const locBadge = getLocationBadge(item.shop_location);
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
            <div class="shop-row">
              <span class="shop-meta">${escapeHtml(shopMeta)}</span>
              ${locBadge}
            </div>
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
      currentDisplayedResults = [];
      removeWidget();
      return;
    }

    await Promise.all([loadRemoteSelectors(), loadUserLocation()]);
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
      currentPrice: info.currentPrice,
      url
    };

    const shadow = ensureShadowWidget();
    shadow.getElementById("query-input").value = info.cleanedTitle || "";
    shadow.getElementById("query-meta").textContent = `Asal: ${marketplace.toUpperCase()} • Harga saat ini: ${
      info.currentPrice > 0 ? formatRupiah(info.currentPrice) : "Tidak terdeteksi"
    }`;

    updatePriceHistoryBadge(shadow);
    runLiveCompare(shadow);
  }

  function scheduleEvaluation() {
    if (debounceTimerId) clearTimeout(debounceTimerId);
    debounceTimerId = setTimeout(evaluatePage, 600);
  }

  // Detect variant clicks on PDP without URL change (500ms debounce)
  document.addEventListener("click", (e) => {
    const host = document.getElementById(HOST_ID);
    if (!host || host.contains(e.target)) return;
    if (!currentWidgetState.marketplace || !isProductDetailPage(window.location.href, currentWidgetState.marketplace)) {
      return;
    }

    if (variantClickTimerId) clearTimeout(variantClickTimerId);
    variantClickTimerId = setTimeout(() => {
      const info = extractProductInfo(currentWidgetState.marketplace);
      if (info.currentPrice > 0 && info.currentPrice !== currentWidgetState.currentPrice) {
        currentWidgetState.currentPrice = info.currentPrice;
        if (info.cleanedTitle) {
          currentWidgetState.cleanedTitle = info.cleanedTitle;
        }
        const shadow = host.shadowRoot;
        if (shadow) {
          shadow.getElementById("query-input").value = currentWidgetState.cleanedTitle;
          shadow.getElementById("query-meta").textContent = `Asal: ${currentWidgetState.marketplace.toUpperCase()} • Harga varian aktif: ${formatRupiah(info.currentPrice)}`;
          updatePriceHistoryBadge(shadow);
          runLiveCompare(shadow);
        }
      }
    }, 500);
  });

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
