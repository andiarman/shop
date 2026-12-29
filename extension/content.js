// CekHarga ID — Tokopedia Deep-Comparison & Buyer Intelligence (extension/content.js)
// SearchProductV5Query + On-Demand Variants/Reviews Accordion + Multi-Chip Filters + Shadow DOM

(() => {
  const HOST_ID = "cekharga-id-shadow-host";
  const INLINE_BAR_HOST_ID = "cekharga-inline-bar-host";
  const LOADING_SLOW_THRESHOLD_MS = 4000;

  const RED_FLAG_KEYWORDS = [
    "rusak", "palsu", "kw", "beda", "salah kirim", "retur",
    "pecah", "tidak sesuai", "lama", "batal", "kosong"
  ];

  const DEFAULT_SELECTORS = {
    tokopedia: {
      title: ['[data-testid="lblPDPDetailProductName"]', "h1"],
      active_price: ['[data-testid="lblPDPDetailProductPrice"]', '[data-testid="pdpProductPrice"]'],
      variant_label: ['[data-testid="pdpVariantTitle#0"]', '[data-testid="btnVariantChipActiveSelected"]']
    }
  };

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
  let currentHistoryPoints = [];
  let currentSortMode = "cheapest"; // "cheapest" | "best_selling" | "best_match"
  const activeFilters = {
    official: false,
    pmPro: false,
    plus: false,
    freeShipping: false,
    highRating: false,
    hideKwMinus: false
  };
  let lastApiResponse = null;
  let lastFromSessionCache = false;
  let currentDisplayedResults = [];
  const loadedIntelCache = new Map();
  const intelInFlight = new Set();
  const intelFailedGuard = new Set();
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
      if (group.keywords.some((kw) => low.includes(kw))) return group.island;
    }
    return null;
  }

  function getLocationBadge(shopLocation) {
    if (!userLocation || !shopLocation) return "";
    const userTokens = userLocation.toLowerCase().split(/[,.\s]+/).filter((t) => t.length >= 3);
    const shopLow = shopLocation.toLowerCase();

    if (userTokens.some((tok) => shopLow.includes(tok))) {
      return `<span class="loc-badge loc-local">Lokal</span>`;
    }
    const userIsland = detectIsland(userLocation);
    const shopIsland = detectIsland(shopLocation);
    if (userIsland && shopIsland && userIsland === shopIsland) {
      return `<span class="loc-badge loc-island">Satu Pulau</span>`;
    }
    return `<span class="loc-badge loc-inter">Antarpulau</span>`;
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
    return hostname.toLowerCase().endsWith("tokopedia.com") ? "tokopedia" : null;
  }

  function isProductDetailPage(urlString, marketplace) {
    if (marketplace !== "tokopedia") return false;
    let url;
    try {
      url = new URL(urlString);
    } catch {
      return false;
    }

    const segments = url.pathname.toLowerCase().split("/").filter(Boolean);
    if (segments.length < 2) return false;

    const blockedFirst = new Set([
      "search", "find", "p", "cart", "checkout", "payment", "promo",
      "discovery", "user", "order-list", "wishlist", "chat", "inbox",
      "notifications", "tokopedia-care", "help", "blog", "about",
      "mitra", "pulsa", "tagihan", "flight", "hotel", "event", "official-store"
    ]);
    if (blockedFirst.has(segments[0])) return false;

    const blockedSecond = new Set(["product", "etalase", "info", "review", "note"]);
    if (blockedSecond.has(segments[1])) return false;

    return true;
  }

  function cleanProductTitle(rawTitle) {
    if (!rawTitle) return "";

    let cleaned = String(rawTitle)
      .replace(/\[[^\]]*\]|\([^)]*(?:promo|cod|gratis|diskon|ori|garansi|ready|termurah|flash)[^)]*\)|【[^】]*】/gi, " ")
      .replace(
        /\b(bisa cod|bayar di tempat|cod|termurah|promo|diskon|flash sale|best seller|terlaris|ready stock|siap kirim|free ongkir|gratis ongkir|original 100%|100% original|ori|garansi resmi|murah meriah|cuci gudang|special price|harga grosir)\b/gi,
        " "
      )
      .replace(/\b(untuk|kompatibel|compatible|cocok|buat|dengan|yang|dan|atau|all|size|ukuran|warna)\b/gi, " ")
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
    if (typeof text === "number" && Number.isFinite(text)) return Math.max(0, Math.round(text));
    if (!text) return 0;
    const digits = String(text).replace(/[^\d]/g, "");
    const value = parseInt(digits, 10);
    return Number.isFinite(value) && value >= 100 ? value : 0;
  }

  function parseSoldCount(soldText) {
    const str = String(soldText || "").toLowerCase();
    const rbMatch = str.match(/([\d.,]+)\s*rb/);
    if (rbMatch) return Math.round(parseFloat(rbMatch[1].replace(",", ".")) * 1000) || 0;
    const numMatch = str.match(/(\d+)/);
    return numMatch ? parseInt(numMatch[1], 10) : 0;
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

    let imageUrl = "";
    const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute("content");
    if (ogImg && ogImg.startsWith("http")) {
      imageUrl = ogImg;
    } else {
      const mainImg = document.querySelector('[data-testid="PDPMainImage"] img, [data-testid="imgPDPDetailProduct"] img');
      const src = mainImg?.getAttribute("src") || "";
      if (src.startsWith("http")) imageUrl = src;
    }

    if (!rawTitle) {
      rawTitle = document.title
        .replace(/\|\s*Tokopedia.*$/i, "")
        .replace(/Jual\s+/i, "")
        .trim();
    }

    let productId = "";
    const deeplinkMeta = document.querySelector(
      'meta[name="branch:deeplink:$ios_deeplink_path"], meta[name="branch:deeplink:$android_deeplink_path"]'
    )?.getAttribute("content") || "";
    const pidMatch = deeplinkMeta.match(/product\/(\d+)/i);
    if (pidMatch) productId = pidMatch[1];

    let condition = "";
    let weightGrams = 0;
    const infoItems = document.querySelectorAll('ul[data-testid="lblPDPInfoProduk"] > li');
    for (const li of infoItems) {
      const txt = String(li.textContent || "").trim();
      if (/kondisi\s*:\s*baru/i.test(txt)) condition = "1";
      else if (/kondisi\s*:\s*bekas/i.test(txt)) condition = "2";
      const weightMatch = txt.match(/berat\s*satuan\s*:\s*([\d.,]+)\s*(kg|g|gr|gram)/i);
      if (weightMatch) {
        const val = parseFloat(weightMatch[1].replace(",", ".")) || 0;
        weightGrams = /kg/i.test(weightMatch[2]) ? Math.round(val * 1000) : Math.round(val);
      }
    }

    let categoryId = "";
    try {
      for (const scriptEl of document.scripts) {
        const content = scriptEl.textContent || "";
        if (!content || content.length > 600000) continue;
        const catMatch =
          content.match(/"category"\s*:\s*\{\s*"id"\s*:\s*"?(\d+)"?/i) ||
          content.match(/"categoryID"\s*:\s*"?(\d+)"?/i);
        if (catMatch && catMatch[1]) {
          categoryId = catMatch[1];
          break;
        }
      }
    } catch {
      // Ignore script scan errors
    }

    return {
      rawTitle,
      cleanedTitle: cleanProductTitle(rawTitle),
      currentPrice,
      imageUrl,
      productId,
      categoryId,
      condition,
      weightGrams
    };
  }

  function formatRupiah(amount) {
    return "Rp" + (Number(amount) || 0).toLocaleString("id-ID");
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function wrapCanvasText(ctx, text, maxWidth, maxLines = 2) {
    const words = String(text || "").split(/\s+/).filter(Boolean);
    const lines = [];
    let current = "";
    for (const w of words) {
      const candidate = current ? `${current} ${w}` : w;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = w;
        if (lines.length >= maxLines) break;
      }
    }
    if (current && lines.length < maxLines) lines.push(current);
    if (lines.length === maxLines && words.length > 0) {
      const last = lines[maxLines - 1];
      if (ctx.measureText(last).width > maxWidth - 12) {
        lines[maxLines - 1] = last.slice(0, Math.max(0, last.length - 3)) + "...";
      }
    }
    return lines;
  }

  async function generateShareCardPngBlob({ title, currentPrice, results }) {
    const width = 720;
    const height = 420;
    const useOffscreen = typeof OffscreenCanvas !== "undefined";
    const canvas = useOffscreen
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement("canvas"), { width, height });
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);

    const grad = ctx.createLinearGradient(0, 0, width, 0);
    grad.addColorStop(0, "#047857");
    grad.addColorStop(1, "#065f46");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, 60);

    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillText("CekHarga ID", 24, 34);
    ctx.font = "12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillStyle = "#d1fae5";
    ctx.fillText("Ringkasan Pembanding Harga Tokopedia", 24, 50);

    const nowStr = new Date().toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
    ctx.textAlign = "right";
    ctx.fillStyle = "#ecfdf5";
    ctx.font = "12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillText(nowStr, width - 24, 38);
    ctx.textAlign = "left";

    ctx.fillStyle = "#111827";
    ctx.font = "bold 16px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    const titleLines = wrapCanvasText(ctx, title || "Produk Tokopedia", width - 48, 2);
    titleLines.forEach((line, idx) => {
      ctx.fillText(line, 24, 88 + idx * 21);
    });

    const priceY = 88 + titleLines.length * 21 + 6;
    ctx.fillStyle = "#047857";
    ctx.font = "600 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillText(
      `Harga halaman aktif: ${currentPrice > 0 ? formatRupiah(currentPrice) : "Tidak terdeteksi"}`,
      24,
      priceY
    );

    const listStartY = 148;
    const rowHeight = 72;
    const rowGap = 10;

    (results || []).slice(0, 3).forEach((item, idx) => {
      const y = listStartY + idx * (rowHeight + rowGap);
      drawRoundedRect(ctx, 24, y, width - 48, rowHeight, 10);
      ctx.fillStyle = idx === 0 ? "#ecfdf5" : "#f8fafc";
      ctx.fill();
      ctx.strokeStyle = idx === 0 ? "#6ee7b7" : "#e5e7eb";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = idx === 0 ? "#047857" : "#374151";
      ctx.font = "bold 14px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
      ctx.fillText(`#${idx + 1}`, 38, y + 26);

      const tier = item.shop_tier_label || "Toko";
      const shopLine = `[${tier}] ${item.shop_name || "Tokopedia"}${item.shop_location ? ` • ${item.shop_location}` : ""}`;
      ctx.fillStyle = "#111827";
      ctx.font = "600 14px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
      const maxShopText = shopLine.length > 42 ? `${shopLine.slice(0, 41)}...` : shopLine;
      ctx.fillText(maxShopText, 68, y + 26);

      const ship = item._shippingInfo || estimateShippingCost(
        item.shop_location,
        userLocation,
        item.weightGrams,
        item.is_free_shipping
      );
      ctx.fillStyle = "#4b5563";
      ctx.font = "12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
      ctx.fillText(ship.label || "", 68, y + 49);

      ctx.textAlign = "right";
      ctx.fillStyle = "#047857";
      ctx.font = "bold 18px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
      ctx.fillText(formatRupiah(item.price), width - 38, y + 28);

      if (currentPrice > 0 && item.price < currentPrice) {
        const save = currentPrice - item.price;
        const pct = Math.round((save / currentPrice) * 100);
        ctx.fillStyle = "#065f46";
        ctx.font = "bold 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
        ctx.fillText(`Hemat ${formatRupiah(save)} (-${pct}%)`, width - 38, y + 49);
      } else {
        ctx.fillStyle = "#6b7280";
        ctx.font = "12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
        ctx.fillText(item.match_reason || "Terverifikasi", width - 38, y + 49);
      }
      ctx.textAlign = "left";
    });

    ctx.fillStyle = "#6b7280";
    ctx.font = "11px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillText("CekHarga ID • 100% Lokal di Browser (Zero-AI)", 24, height - 14);

    if (useOffscreen && typeof canvas.convertToBlob === "function") {
      return await canvas.convertToBlob({ type: "image/png" });
    }
    return await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Canvas toBlob gagal"))), "image/png");
    });
  }

  async function copyOrDownloadPngBlob(blob) {
    if (navigator.clipboard && typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        return "clipboard";
      } catch {
        // Fallback to download below
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cekharga-kartu-${Date.now()}.png`;
    a.click();
    URL.revokeObjectURL(url);
    return "download";
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function highlightRedFlags(text) {
    let escaped = escapeHtml(text);
    for (const kw of RED_FLAG_KEYWORDS) {
      const regex = new RegExp(`(\\b${kw}\\b)`, "gi");
      escaped = escaped.replace(regex, `<mark class="flag-mark">$1</mark>`);
    }
    return escaped;
  }

  function removeWidget() {
    if (slowTimerId) {
      clearTimeout(slowTimerId);
      slowTimerId = null;
    }
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();
    const existingBar = document.getElementById(INLINE_BAR_HOST_ID);
    if (existingBar) existingBar.remove();
  }

  function ensureInlineNativeBar() {
    let host = document.getElementById(INLINE_BAR_HOST_ID);
    if (host && host.shadowRoot) {
      return host.shadowRoot;
    }

    const floatingActions = document.getElementById("pdpFloatingActions");
    const productContent = document.getElementById("pdp_comp-product_content");
    const anchorTarget = floatingActions || productContent;
    if (!anchorTarget || !anchorTarget.parentNode) return null;

    host = document.createElement("div");
    host.id = INLINE_BAR_HOST_ID;
    host.style.cssText = "all: initial; display: block; width: 100%; margin-bottom: 10px; container-type: inline-size;";

    if (floatingActions && floatingActions.parentNode) {
      floatingActions.parentNode.insertBefore(host, floatingActions);
    } else if (productContent && productContent.parentNode) {
      productContent.parentNode.insertBefore(host, productContent.nextSibling);
    }

    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          display: block;
          font-family: 'Open Sauce One', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          color: #1E2025;
        }
        .inline-bar {
          container-type: inline-size;
          background: #FFFFFF;
          border: 1px solid #E6E9F0;
          border-left: 4px solid #00AA5B;
          border-radius: 10px;
          padding: 10px 12px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.04);
        }
        .inline-left {
          display: flex;
          flex-direction: column;
          gap: 2px;
          min-width: 0;
          flex: 1;
        }
        .inline-status {
          font-size: 13px;
          font-weight: 700;
          color: #1E2025;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .inline-status.tone-save { color: #00AA5B; }
        .inline-status.tone-warn { color: #F94D63; }
        .inline-sub {
          font-size: 11px;
          color: #656C7B;
        }
        .inline-btn {
          background: #E5FFF3;
          color: #00AA5B;
          border: 1px solid #00AA5B;
          border-radius: 8px;
          padding: 6px 10px;
          font-size: 11px;
          font-weight: 700;
          cursor: pointer;
          white-space: nowrap;
          flex-shrink: 0;
          font-family: inherit;
        }
        .inline-btn:hover {
          background: #00AA5B;
          color: #FFFFFF;
        }
        @container (max-width: 260px) {
          .inline-bar { flex-direction: column; align-items: stretch; }
          .inline-btn { text-align: center; }
        }
      </style>
      <div class="inline-bar" id="inline-bar">
        <div class="inline-left">
          <div class="inline-status" id="inline-status">Mengecek harga pembanding...</div>
          <div class="inline-sub" id="inline-sub">CekHarga ID • Tokopedia</div>
        </div>
        <button class="inline-btn" id="inline-open-btn" type="button">Buka Detail</button>
      </div>
    `;

    shadow.getElementById("inline-open-btn").addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: "OPEN_SIDE_PANEL" }, (res) => {
        if (chrome.runtime.lastError || !res?.ok) {
          const widgetHost = document.getElementById(HOST_ID);
          const card = widgetHost?.shadowRoot?.getElementById("card");
          if (card) card.classList.remove("collapsed");
        }
      });
    });

    return shadow;
  }

  function updateInlineNativeBar(statusText, subText, tone = "neutral") {
    const barShadow = ensureInlineNativeBar();
    if (!barShadow) return;
    const statusEl = barShadow.getElementById("inline-status");
    const subEl = barShadow.getElementById("inline-sub");
    if (statusEl) {
      statusEl.textContent = statusText;
      statusEl.className = `inline-status${tone === "save" ? " tone-save" : (tone === "warn" ? " tone-warn" : "")}`;
    }
    if (subEl) {
      subEl.textContent = subText;
    }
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
        * { box-sizing: border-box; }
        .card {
          width: 392px;
          max-height: 600px;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          background: #ffffff;
          color: #111827;
          border: 1px solid #e5e7eb;
          border-radius: 14px;
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18);
          overflow: hidden;
          display: flex;
          flex-direction: column;
          font-size: 13px;
        }
        .card.collapsed .body { display: none; }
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
        .shortcut-hint { font-size: 10px; font-weight: 500; opacity: 0.85; }
        .header-actions { display: flex; align-items: center; gap: 5px; }
        .icon-btn {
          background: rgba(255, 255, 255, 0.18);
          border: none;
          color: #ffffff;
          border-radius: 6px;
          padding: 3px 7px;
          font-size: 11px;
          cursor: pointer;
        }
        .icon-btn:hover { background: rgba(255, 255, 255, 0.3); }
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
          container-type: inline-size;
        }
        @container (min-width: 480px) {
          .results-list {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
          }
        }
        .anomaly-badge {
          display: inline-block;
          font-size: 10px;
          font-weight: 700;
          padding: 2px 6px;
          border-radius: 999px;
          margin-left: 4px;
        }
        .anom-cheapest_anomaly { background: #dcfce7; color: #166534; }
        .anom-fair { background: #e0f2fe; color: #075985; }
        .anom-overpriced_anomaly { background: #fee2e2; color: #991b1b; }
        .query-box {
          background: #f9fafb;
          border: 1px solid #e5e7eb;
          border-radius: 8px;
          padding: 8px 10px;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .query-edit-row { display: flex; gap: 6px; }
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
        .query-input:focus { border-color: #059669; }
        .query-meta { color: #4b5563; font-size: 11px; }
        .watch-form {
          display: none;
          background: #f0fdf4;
          border: 1px solid #bbf7d0;
          border-radius: 8px;
          padding: 8px 10px;
          flex-direction: column;
          gap: 6px;
        }
        .watch-form.visible { display: flex; }
        .watch-label { font-size: 11px; font-weight: 600; color: #166534; }
        .watch-status { font-size: 11px; color: #047857; font-weight: 600; }
        .btn-row { display: flex; gap: 6px; }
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
        }
        .btn:hover { background: #f3f4f6; }
        .btn-primary {
          background: #047857;
          color: #ffffff;
          border-color: #047857;
        }
        .btn-primary:hover { background: #065f46; }
        .btn-compact { flex: 0 0 auto; padding: 5px 10px; }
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
          color: #4b5563;
        }
        .filter-chips {
          display: flex;
          flex-wrap: wrap;
          gap: 4px;
        }
        .chip-toggle {
          font-size: 11px;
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
          border-color: #047857;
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
          color: #4b5563;
          font-size: 11px;
          font-weight: 600;
          padding: 3px 7px;
          border-radius: 5px;
          cursor: pointer;
        }
        .sort-btn.active {
          background: #ffffff;
          color: #047857;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
        }
        .status-box {
          padding: 10px;
          border-radius: 8px;
          background: #f3f4f6;
          color: #374151;
          font-size: 12px;
          text-align: center;
        }
        .status-err {
          background: #fee2e2;
          color: #991b1b;
          border: 1px solid #fecaca;
          text-align: left;
        }
        .status-safe-mode {
          background: #f3f4f6;
          color: #374151;
          border: 1px solid #d1d5db;
          text-align: left;
        }
        .risk-chips { display: flex; flex-wrap: wrap; gap: 4px; }
        .chip-critical {
          background: #fee2e2;
          color: #991b1b;
          font-size: 10px;
          font-weight: 700;
          padding: 2px 6px;
          border-radius: 5px;
          border: 1px solid #fecaca;
        }
        .chip-warn {
          background: #ffedd5;
          color: #9a3412;
          font-size: 10px;
          font-weight: 700;
          padding: 2px 6px;
          border-radius: 5px;
        }
        .chip-perk, .chip-info {
          background: #dbeafe;
          color: #1e40af;
          font-size: 10px;
          font-weight: 700;
          padding: 2px 6px;
          border-radius: 5px;
        }
        @supports (anchor-name: --risk-anchor) {
          .risk-chips [title] {
            anchor-name: --risk-anchor;
          }
        }
        .results-list { display: flex; flex-direction: column; gap: 8px; }
        .result-card {
          position: relative;
          overflow: hidden;
          border: 1px solid #e5e7eb;
          border-radius: 10px;
          padding: 9px 10px;
          display: flex;
          flex-direction: column;
          gap: 5px;
          background: #ffffff;
        }
        .result-card:hover {
          border-color: #047857;
          box-shadow: 0 2px 8px rgba(4, 120, 87, 0.1);
        }
        .result-top {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 4px;
          flex-wrap: wrap;
        }
        .badges-left { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
        .tier-badge {
          font-size: 10px;
          font-weight: 700;
          padding: 2px 6px;
          border-radius: 999px;
        }
        .tier-official { background: #dcfce7; color: #166534; }
        .tier-pmpro { background: #ede9fe; color: #5b21b6; }
        .tier-pm { background: #e0f2fe; color: #075985; }
        .tier-reg { background: #f3f4f6; color: #4b5563; }
        .pill-plus { background: #fef3c7; color: #92400e; font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 5px; }
        .pill-bo { background: #d1fae5; color: #065f46; font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 5px; }
        .result-link {
          text-decoration: none;
          color: #1f2937;
          font-size: 12px;
          font-weight: 600;
          word-break: break-word;
          padding-right: 4px;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .result-link:hover { color: #047857; }
        .result-mid { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
        .price { font-size: 14px; font-weight: 700; color: #047857; }
        .savings-badge {
          font-size: 11px;
          font-weight: 700;
          background: #dcfce7;
          color: #15803d;
          padding: 2px 6px;
          border-radius: 6px;
        }
        .more-expensive { font-size: 11px; color: #6b7280; }
        .shop-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }
        .shop-meta { font-size: 11px; color: #4b5563; }
        .loc-badge { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 5px; }
        .loc-local { background: #dbeafe; color: #1d4ed8; }
        .loc-island { background: #e0e7ff; color: #4338ca; }
        .loc-inter { background: #fef3c7; color: #92400e; }
        .card-footer-actions {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding-top: 4px;
          border-top: 1px dashed #e5e7eb;
        }
        .intel-btn {
          background: #f3f4f6;
          border: 1px solid #d1d5db;
          color: #1f2937;
          border-radius: 6px;
          padding: 4px 8px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
        }
        .intel-btn:hover { background: #e5e7eb; }
        .intel-panel {
          display: none;
          margin-top: 6px;
          padding: 8px;
          background: #f9fafb;
          border: 1px solid #e5e7eb;
          border-radius: 8px;
          flex-direction: column;
          gap: 8px;
          font-size: 11px;
        }
        .intel-panel.open { display: flex; }
        .trust-banner {
          padding: 5px 8px;
          border-radius: 6px;
          font-weight: 700;
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        .trust-safe { background: #dcfce7; color: #166534; }
        .trust-warning { background: #fef3c7; color: #92400e; }
        .trust-high_risk { background: #fee2e2; color: #991b1b; }
        .variant-grid { display: flex; flex-wrap: wrap; gap: 4px; }
        .variant-chip {
          background: #ffffff;
          border: 1px solid #d1d5db;
          border-radius: 6px;
          padding: 3px 6px;
          font-size: 11px;
        }
        .variant-chip.oos { opacity: 0.55; text-decoration: line-through; }
        .variant-chip.bait { background: #fef2f2; border-color: #fca5a5; color: #991b1b; }
        .rev-tabs { display: flex; gap: 4px; }
        .rev-tab {
          flex: 1;
          border: 1px solid #d1d5db;
          background: #ffffff;
          border-radius: 6px;
          padding: 4px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
        }
        .rev-tab.active { background: #047857; color: #ffffff; border-color: #047857; }
        .rev-item {
          background: #ffffff;
          border: 1px solid #e5e7eb;
          border-radius: 6px;
          padding: 6px;
          line-height: 1.35;
        }
        .flag-mark { background: #fecaca; color: #991b1b; padding: 0 2px; border-radius: 3px; font-weight: 700; }
      </style>
      <div class="card" id="card">
        <div class="header" id="header">
          <div class="brand">
            <span>CekHarga ID</span>
            <span class="shortcut-hint">(Alt+C)</span>
          </div>
          <div class="header-actions">
            <button class="icon-btn" id="sidepanel-btn" title="Buka di Brave Side Panel">Side Panel</button>
            <button class="icon-btn" id="copy-btn" title="Salin ringkasan teks 3 harga termurah">Salin</button>
            <button class="icon-btn" id="copy-card-btn" title="Salin kartu gambar PNG untuk WhatsApp/Telegram">Salin Kartu</button>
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

          <div class="btn-row">
            <button class="btn btn-primary" id="quick-all-btn">Buka Pencarian Termurah Tokopedia</button>
          </div>

          <div class="filter-chips" id="filter-chips">
            <button class="chip-toggle" data-filter="official">Official</button>
            <button class="chip-toggle" data-filter="pmPro">PM Pro</button>
            <button class="chip-toggle" data-filter="plus">PLUS</button>
            <button class="chip-toggle" data-filter="freeShipping">Bebas Ongkir</button>
            <button class="chip-toggle" data-filter="highRating">Rating 4.8+</button>
            <button class="chip-toggle" data-filter="hideKwMinus">Sembunyikan KW &amp; Minus</button>
          </div>

          <div class="section-row">
            <div class="section-label">Hasil Tokopedia</div>
            <div class="sort-toggle">
              <button class="sort-btn active" data-sort="cheapest">Termurah</button>
              <button class="sort-btn" data-sort="est_total">Est. Total Termurah</button>
              <button class="sort-btn" data-sort="best_selling">Terlaris</button>
              <button class="sort-btn" data-sort="best_match">Paling Cocok</button>
            </div>
          </div>

          <div id="live-container">
            <div class="status-box">Memulai...</div>
          </div>
        </div>
      </div>
    `;

    const card = shadow.getElementById("card");
    const sidepanelBtn = shadow.getElementById("sidepanel-btn");
    const toggleBtn = shadow.getElementById("toggle-btn");
    const refreshBtn = shadow.getElementById("refresh-btn");
    const copyBtn = shadow.getElementById("copy-btn");
    const copyCardBtn = shadow.getElementById("copy-card-btn");
    const watchToggleBtn = shadow.getElementById("watch-toggle-btn");
    const watchForm = shadow.getElementById("watch-form");
    const watchTargetInput = shadow.getElementById("watch-target-input");
    const watchSaveBtn = shadow.getElementById("watch-save-btn");
    const watchStatus = shadow.getElementById("watch-status");
    const quickAllBtn = shadow.getElementById("quick-all-btn");
    const queryInput = shadow.getElementById("query-input");
    const researchBtn = shadow.getElementById("research-btn");

    sidepanelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: "OPEN_SIDE_PANEL" });
    });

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
            source: "tokopedia",
            currentPrice: currentWidgetState.currentPrice,
            targetPrice
          }
        },
        (res) => {
          watchStatus.textContent = res?.ok
            ? `Dipantau! Notifikasi aktif jika <= ${formatRupiah(targetPrice)}.`
            : "Gagal menyimpan ke daftar pantauan.";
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
        `Harga di halaman ini: ${formatRupiah(currentWidgetState.currentPrice)} (Tokopedia)`,
        ""
      ];

      top3.forEach((item, idx) => {
        const loc = item.shop_location ? ` (${item.shop_location})` : "";
        lines.push(`${idx + 1}. [${item.shop_tier_label}] ${formatRupiah(item.price)} - ${item.shop_name}${loc}`);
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

    copyCardBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!currentDisplayedResults || currentDisplayedResults.length === 0) {
        copyCardBtn.textContent = "Kosong";
        setTimeout(() => {
          copyCardBtn.textContent = "Salin Kartu";
        }, 1500);
        return;
      }

      copyCardBtn.textContent = "Membuat...";
      try {
        const blob = await generateShareCardPngBlob({
          title: currentWidgetState.cleanedTitle,
          currentPrice: currentWidgetState.currentPrice,
          results: currentDisplayedResults.slice(0, 3)
        });
        const outcome = await copyOrDownloadPngBlob(blob);
        copyCardBtn.textContent = outcome === "clipboard" ? "PNG Tersalin!" : "PNG Diunduh!";
      } catch {
        copyCardBtn.textContent = "Gagal";
      }
      setTimeout(() => {
        copyCardBtn.textContent = "Salin Kartu";
      }, 2000);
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
        payload: { query: currentWidgetState.cleanedTitle, marketplaces: ["tokopedia"] }
      });
    });

    const rerenderIfReady = () => {
      if (!lastApiResponse) return;
      const run = () => renderApiResults(shadow.getElementById("live-container"), lastApiResponse, lastFromSessionCache);
      if (typeof document.startViewTransition === "function") {
        document.startViewTransition(run);
      } else {
        run();
      }
    };

    shadow.querySelectorAll("#filter-chips button[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-filter");
        activeFilters[key] = !activeFilters[key];
        btn.classList.toggle("active", activeFilters[key]);
        rerenderIfReady();
      });
    });

    shadow.querySelectorAll("button[data-sort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentSortMode = btn.getAttribute("data-sort");
        shadow.querySelectorAll("button[data-sort]").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        rerenderIfReady();
      });
    });

    return shadow;
  }

  function renderSvgSparkline(snapshots) {
    if (!Array.isArray(snapshots) || snapshots.length < 3) return "";
    const w = 120;
    const h = 28;
    const pad = 4;
    const vals = snapshots.map((s) => Number(s.price || s));
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;

    const coords = vals.map((v, i) => {
      const x = pad + (i / (vals.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, v };
    });

    const poly = coords.map((c) => `${c.x},${c.y}`).join(" ");
    const minPt = coords.find((c) => c.v === min);
    const maxPt = coords.find((c) => c.v === max);

    return `
      <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block;flex-shrink:0;">
        <polyline fill="none" stroke="#047857" stroke-width="1.8" points="${poly}" />
        ${minPt ? `<circle cx="${minPt.x}" cy="${minPt.y}" r="2.8" fill="#16a34a" />` : ""}
        ${maxPt ? `<circle cx="${maxPt.x}" cy="${maxPt.y}" r="2.8" fill="#dc2626" />` : ""}
      </svg>
    `;
  }

  function updatePriceHistoryBadge(shadow) {
    const strip = shadow.getElementById("history-strip");
    if (!currentWidgetState.currentPrice || currentWidgetState.currentPrice <= 0) {
      currentHistoryPoints = [];
      strip.className = "history-strip";
      strip.innerHTML = "";
      return;
    }

    chrome.runtime.sendMessage(
      {
        type: "RECORD_PRICE_SNAPSHOT",
        payload: {
          url: currentWidgetState.url,
          title: currentWidgetState.cleanedTitle,
          price: currentWidgetState.currentPrice,
          marketplace: "tokopedia"
        }
      },
      (res) => {
        if (chrome.runtime.lastError || !res?.ok) return;
        const snaps = Array.isArray(res.snapshots) ? res.snapshots : [];
        currentHistoryPoints = snaps.map((s) => Number(s.price)).filter((p) => p > 0);
        const sparkSvg = renderSvgSparkline(snaps);

        let labelText = "";
        let cls = "history-strip";
        if (res.isLowestRecorded) {
          cls = "history-strip visible history-low";
          labelText = `Harga terendah tercatat (${res.snapshotCount} kunjungan)`;
        } else if (res.diffFromLast < 0) {
          cls = "history-strip visible history-down";
          labelText = `Turun ${formatRupiah(Math.abs(res.diffFromLast))} dari kunjungan terakhir`;
        } else if (res.diffFromLast > 0) {
          cls = "history-strip visible history-up";
          labelText = `Naik ${formatRupiah(res.diffFromLast)} dari kunjungan terakhir`;
        } else if (sparkSvg) {
          cls = "history-strip visible history-low";
          labelText = `Riwayat ${res.snapshotCount} kunjungan`;
        }

        strip.className = cls;
        if (labelText) {
          strip.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;"><span>${escapeHtml(labelText)}</span>${sparkSvg}</div>`;
        } else {
          strip.innerHTML = "";
        }
      }
    );
  }

  async function fetchGqlFromPage(operationName, payload) {
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`https://gql.tokopedia.com/graphql/${operationName}`, {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "x-source": "tokopedia-lite",
          "x-device": "desktop"
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      if (!res.ok) {
        return { _httpError: `HTTP ${res.status}` };
      }
      const json = await res.json();
      const root = Array.isArray(json) ? json[0] : json;
      if (Array.isArray(root?.errors) && root.errors.length > 0) {
        console.warn("[CekHarga] Raw GQL Errors:", json);
        const msg = root.errors.map((e) => e.message || JSON.stringify(e)).join("; ");
        return { _httpError: `GraphQL Error: ${msg}` };
      }
      return root;
    } catch (err) {
      if (err && err.name === "AbortError") {
        return { _httpError: "Timeout (8s)" };
      }
      return null;
    } finally {
      clearTimeout(timerId);
    }
  }

  async function fetchTokopediaSearchHtmlFallback(query) {
    const searchUrl = `https://www.tokopedia.com/search?st=product&q=${encodeURIComponent(query)}&ob=3`;
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(searchUrl, {
        method: "GET",
        credentials: "omit",
        signal: controller.signal
      });
      if (!res.ok) return null;
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, "text/html");
      const cards = doc.querySelectorAll('[data-testid="divProductWrapper"], a[data-testid="lnkProductContainer"]');
      const items = [];
      for (const card of Array.from(cards).slice(0, 15)) {
        const linkEl = card.tagName === "A" ? card : card.querySelector("a");
        const href = linkEl?.getAttribute("href") || "";
        const fullUrl = href.startsWith("http") ? href : (href.startsWith("/") ? `https://www.tokopedia.com${href}` : "");
        const title = card.querySelector('[data-testid="spnSRPProdName"]')?.textContent?.trim() || "";
        const priceText = card.querySelector('[data-testid="spnSRPProdPrice"]')?.textContent?.trim() || "";
        const shopLoc = card.querySelector('[data-testid="spnSRPProdTabShopLoc"]')?.textContent?.trim() || "";
        const price = parseIdrPrice(priceText);
        if (title && price > 0 && fullUrl) {
          items.push({
            id: `tokped_html_${items.length}_${price}`,
            product_id: "",
            marketplace: "tokopedia",
            title,
            price,
            original_price: price,
            discount_percent: 0,
            rating: 0,
            review_count: 0,
            sold_text: "",
            sold_count: 0,
            is_plus: false,
            is_free_shipping: false,
            isPreOrder: /\b(po|pre[\s-]*order)\b/i.test(title),
            preorderDuration: "",
            hasVoucher: false,
            hasWholesaleLabel: false,
            wholesale: [],
            stock: null,
            weightGrams: 0,
            shopLastOnline: "",
            shopProcessingTime: "",
            shop_name: "Tokopedia Seller",
            shop_location: shopLoc,
            shop_tier: 0,
            shop_tier_label: "Regular",
            is_official: false,
            is_pm_pro: false,
            url: fullUrl,
            image_url: ""
          });
        }
      }
      return items.length > 0 ? items : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timerId);
    }
  }

  async function fetchTokopediaFromPageContext(query, options = {}) {
    const gqlQuery = `
      query SearchProductV5Query($params: String!) {
        searchProductV5(params: $params) {
          data {
            products {
              id name url rating
              ads { id productClickURL }
              mediaURL { image }
              price { text number original discountPercentage }
              shop { name city tier }
              labelGroups { position title type }
            }
          }
        }
      }
    `;
    const runSearch = async (sc, cond) => {
      const paramObj = {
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
      };
      if (sc) paramObj.sc = String(sc);
      if (cond) paramObj.condition = String(cond);
      const params = new URLSearchParams(paramObj).toString();
      return await fetchGqlFromPage("SearchProductV5Query", [
        { operationName: "SearchProductV5Query", variables: { params }, query: gqlQuery }
      ]);
    };

    const catId = options?.categoryId ? String(options.categoryId).trim() : "";
    const cond = options?.condition ? String(options.condition).trim() : "";
    let root = await runSearch(catId, cond);
    let products = root?.data?.searchProductV5?.data?.products;

    if ((catId || cond) && (!Array.isArray(products) || products.length < 3)) {
      const fallbackRoot = await runSearch("", "");
      const fallbackProducts = fallbackRoot?.data?.searchProductV5?.data?.products;
      if (Array.isArray(fallbackProducts) && fallbackProducts.length > (products?.length || 0)) {
        root = fallbackRoot;
        products = fallbackProducts;
      }
    }
    if (!Array.isArray(products) || products.length === 0) {
      console.warn("[CekHarga] Raw GQL Response:", root);
      const htmlFallback = await fetchTokopediaSearchHtmlFallback(query);
      if (htmlFallback && htmlFallback.length > 0) {
        return { candidates: htmlFallback, error: "", adsFiltered: 0 };
      }
      return { candidates: null, error: root?._httpError || "", adsFiltered: 0 };
    }

    let adsFiltered = 0;
    const organic = products.filter((p) => {
      const isAd = Boolean(p?.ads?.id || p?.ads?.productClickURL);
      if (isAd) adsFiltered += 1;
      return !isAd;
    });

    const candidates = organic.slice(0, 15).map((p) => {
      const price = parseIdrPrice(p.price?.number ?? p.price?.text ?? p.price);
      const orig = parseIdrPrice(p.price?.original) || price;
      const tier = Number(p.shop?.tier || 0);
      const labels = Array.isArray(p.labelGroups) ? p.labelGroups : [];
      const labelTextAll = labels.map((l) => `${l.title || ""} ${l.type || ""}`).join(" ");
      const isPlus = /plus/i.test(labelTextAll);
      const isFreeShipping =
        Boolean(p.freeShipping?.isFreeShipping) ||
        /bebas\s*ongkir|free\s*shipping/i.test(labelTextAll);
      const isPreOrder = /\b(po|pre[\s-]*order)\b/i.test(labelTextAll) || /\b(po|pre[\s-]*order)\b/i.test(p.name || "");
      const hasVoucher = /\b(cashback|voucher|kupon|hemat)\b/i.test(labelTextAll);
      const hasWholesaleLabel = /\bgrosir\b/i.test(labelTextAll);
      const soldLabel = labels.find(
        (l) => l.position === "ri_product_credibility" || l.position === "integrity" || /terjual/i.test(l.title || "")
      );
      const soldText = String(soldLabel?.title || "").trim();

      let shopTierLabel = "Regular";
      if (tier >= 3) shopTierLabel = "Official";
      else if (tier === 2) shopTierLabel = "PM PRO";
      else if (tier === 1) shopTierLabel = "PM";

      return {
        id: `tokped_${p.id}`,
        product_id: String(p.id || ""),
        marketplace: "tokopedia",
        title: String(p.name || "").trim(),
        price,
        original_price: orig,
        discount_percent: Number(p.price?.discountPercentage) || 0,
        rating: parseFloat(p.rating || "0") || 0,
        review_count: 0,
        sold_text: soldText,
        sold_count: parseSoldCount(soldText),
        is_plus: isPlus,
        is_free_shipping: isFreeShipping,
        isPreOrder,
        preorderDuration: isPreOrder ? "PO" : "",
        hasVoucher,
        hasWholesaleLabel,
        wholesale: [],
        stock: null,
        weightGrams: 0,
        shopLastOnline: "",
        shopProcessingTime: "",
        shop_name: String(p.shop?.name || "Tokopedia Seller").trim(),
        shop_location: String(p.shop?.city || "").trim(),
        shop_tier: tier,
        shop_tier_label: shopTierLabel,
        is_official: tier >= 3,
        is_pm_pro: tier === 2,
        url: String(p.url || "").trim(),
        image_url: String(p.mediaURL?.image || "").trim()
      };
    }).filter((item) => item.title && item.price > 0 && item.url);

    return { candidates, error: "", adsFiltered };
  }

  function normalizeUrlPath(raw) {
    try {
      const u = new URL(raw);
      return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
    } catch {
      return String(raw || "").split("?")[0];
    }
  }

  function parsePdpHtmlCache(html) {
    const m = String(html || "").match(/window\.__cache\s*=\s*(\{.*?\});\s*(?:window\.|<\/script>)/s);
    if (!m) return null;
    let cache;
    try {
      cache = JSON.parse(m[1]);
    } catch {
      return null;
    }

    let basic = null;
    let txStats = {};
    const variants = [];
    const wholesale = [];
    let isPreOrder = false;
    let hasVoucher = false;
    let activeStock = null;

    for (const [k, v] of Object.entries(cache)) {
      if (!v || typeof v !== "object") continue;
      if (/^pdpBasicInfo\d+$/.test(k)) {
        basic = v;
        isPreOrder = Boolean(v.isPreOrder);
      } else if (k.endsWith(".txStats")) {
        txStats = v;
      } else if (Array.isArray(v.wholesale)) {
        for (const w of v.wholesale) {
          const minQty = Number(w.minQty || 0);
          const wPrice = parseIdrPrice(w.price);
          if (minQty >= 2 && wPrice > 0) wholesale.push({ minQty, price: wPrice });
        }
      } else if (v.productID && (v.price !== undefined || v.priceFmt) && v.optionName) {
        const optArr = Array.isArray(v.optionName?.json)
          ? v.optionName.json
          : (Array.isArray(v.optionName) ? v.optionName : []);
        const optLabel = optArr.length > 0 ? optArr.join(" / ") : String(v.productName || "Varian");
        const stockNum = Number(v.stock?.stock ?? v.stock ?? 1);
        if (activeStock === null && stockNum > 0) activeStock = stockNum;
        variants.push({
          name: optLabel,
          price: parseIdrPrice(v.price || v.priceFmt),
          stock: stockNum,
          isAvailable: stockNum > 0
        });
      } else if (k.toLowerCase().includes("voucher") || k.toLowerCase().includes("promo")) {
        hasVoucher = true;
      }
    }

    const rawWeight = Number(basic?.weight || 0);
    const weightUnit = String(basic?.weightUnit || "GR").toLowerCase();
    const weightGrams = (weightUnit.includes("kg") || weightUnit.includes("kilo"))
      ? Math.round(rawWeight * 1000)
      : Math.round(rawWeight);

    return {
      productId: String(basic?.productID || ""),
      weightGrams,
      isPreOrder,
      preorderDuration: isPreOrder ? "Pre-Order" : "",
      stock: activeStock,
      shopLastOnline: "Aktif",
      shopProcessingTime: "-",
      wholesale,
      hasVoucher,
      txStats: {
        countSold: Number(txStats.countSold || 0),
        itemSoldFmt: String(txStats.itemSoldFmt || ""),
        transactionSuccess: Number(txStats.transactionSuccess || 0),
        transactionReject: Number(txStats.transactionReject || 0)
      },
      variants
    };
  }

  async function fetchDetailAndReviewsFromPage(candidate) {
    let detail = null;
    let reviews = null;

    // Passive State Reading: never fetch PDP HTML for the currently open PDP URL
    const isSameOpenPage = normalizeUrlPath(candidate.url) === normalizeUrlPath(window.location.href);

    try {
      if (!isSameOpenPage && candidate.url) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const res = await fetch(candidate.url, { method: "GET", credentials: "omit", signal: controller.signal });
          if (res.ok) {
            detail = parsePdpHtmlCache(await res.text());
          }
        } finally {
          clearTimeout(timer);
        }
      } else if (isSameOpenPage) {
        detail = {
          productId: String(candidate.product_id || ""),
          weightGrams: 0,
          isPreOrder: Boolean(candidate.isPreOrder),
          preorderDuration: candidate.preorderDuration || "",
          stock: null,
          shopLastOnline: "Aktif",
          shopProcessingTime: "-",
          wholesale: [],
          hasVoucher: Boolean(candidate.hasVoucher),
          txStats: {},
          variants: []
        };
      }
    } catch {
      // Fallback safely
    }

    const pid = String(candidate.product_id || detail?.productId || candidate.id || "").replace(/^tokped_/, "");
    if (pid) {
      const ratingQ = `
        query productRatingAndTopics($productID: String!) {
          productrevGetProductRatingAndTopics(productID: $productID) {
            rating {
              ratingScore
              totalRating
              detail { rate totalReviews }
            }
          }
        }
      `;
      const revQ = `
        query productReviewList($productID: String!, $page: Int!, $limit: Int!, $sortBy: String!, $filterBy: String!) {
          productrevGetProductReviewList(productID: $productID, page: $page, limit: $limit, sortBy: $sortBy, filterBy: $filterBy) {
            list {
              feedbackID
              message
              productRating
              variantName
              user { fullName }
            }
          }
        }
      `;

      const [rRes, negRes, posRes] = await Promise.all([
        fetchGqlFromPage("productRatingAndTopics", [
          { operationName: "productRatingAndTopics", variables: { productID: pid }, query: ratingQ }
        ]),
        fetchGqlFromPage("productReviewList", [
          { operationName: "productReviewList", variables: { productID: pid, page: 1, limit: 3, sortBy: "create_time_desc", filterBy: "rating=2,1" }, query: revQ }
        ]),
        fetchGqlFromPage("productReviewList", [
          { operationName: "productReviewList", variables: { productID: pid, page: 1, limit: 2, sortBy: "create_time_desc", filterBy: "rating=5" }, query: revQ }
        ])
      ]);

      const rData = rRes?.data?.productrevGetProductRatingAndTopics?.rating;
      const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const d of rData?.detail || []) {
        const rate = Number(d.rate);
        if (rate >= 1 && rate <= 5) distribution[rate] = Number(d.totalReviews || 0);
      }
      const mapList = (root) =>
        (root?.data?.productrevGetProductReviewList?.list || []).map((r) => ({
          id: String(r.feedbackID || ""),
          rating: Number(r.productRating || 0),
          message: String(r.message || "").trim(),
          variantName: String(r.variantName || "").trim(),
          userName: String(r.user?.fullName || "Pembeli").trim()
        }));

      if (rData || negRes?.data || posRes?.data) {
        reviews = {
          ratingScore: parseFloat(rData?.ratingScore || "0") || 0,
          totalReviews: Number(rData?.totalRating || 0),
          distribution,
          negativeReviews: mapList(negRes),
          positiveReviews: mapList(posRes)
        };
      }
    }

    return { detail, reviews };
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
      if (msgEl) msgEl.textContent = "Mengambil data dari Tokopedia...";
    }, LOADING_SLOW_THRESHOLD_MS);

    updateInlineNativeBar("Mengecek harga pembanding...", "CekHarga ID • Tokopedia", "neutral");

    const { candidates: preFetchedCandidates, error: pageError, adsFiltered } =
      await fetchTokopediaFromPageContext(currentWidgetState.cleanedTitle, {
        categoryId: currentWidgetState.categoryId || "",
        condition: currentWidgetState.condition || ""
      });

    chrome.runtime.sendMessage(
      {
        type: "COMPARE_PRICES",
        payload: {
          query: currentWidgetState.cleanedTitle,
          source: "tokopedia",
          currentPrice: currentWidgetState.currentPrice,
          preFetchedCandidates,
          pageError,
          adsFiltered,
          historyPoints: currentHistoryPoints,
          sourceImageUrl: currentWidgetState.imageUrl || "",
          categoryId: currentWidgetState.categoryId || "",
          condition: currentWidgetState.condition || ""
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

        if (res.hardBackoff) {
          container.innerHTML = `<div class="status-box status-safe-mode">Mode Aman Aktif (jeda sementara untuk melindungi koneksi). Gunakan tombol Mode Cepat di atas.</div>`;
          return;
        }

        if (!res.ok) {
          container.innerHTML = `<div class="status-box status-err">${escapeHtml(res.error)}</div>`;
          updateInlineNativeBar("Pembanding tidak ditemukan", "Klik Buka Detail untuk Mode Cepat", "neutral");
          return;
        }

        const anomaly = res.data?.meta?.price_anomaly;
        const metaEl = shadow.getElementById("query-meta");
        if (metaEl && anomaly && anomaly.label) {
          const baseMeta = `Asal: TOKOPEDIA • Harga varian aktif: ${
            currentWidgetState.currentPrice > 0 ? formatRupiah(currentWidgetState.currentPrice) : "Tidak terdeteksi"
          }`;
          metaEl.innerHTML = `${escapeHtml(baseMeta)} <span class="anomaly-badge anom-${escapeHtml(anomaly.status)}">${escapeHtml(anomaly.label)}</span>`;
        }

        const resList = Array.isArray(res.data?.results) ? res.data.results : [];
        const cheapest = resList[0];
        const anchorP = currentWidgetState.currentPrice || res.data?.anchor_price || 0;
        if (cheapest && anchorP > 0 && cheapest.price < anchorP) {
          const save = anchorP - cheapest.price;
          updateInlineNativeBar(
            `Hemat ${formatRupiah(save)} di toko lain`,
            `${resList.length} pembanding ditemukan • Termurah ${formatRupiah(cheapest.price)}`,
            "save"
          );
        } else if (anomaly?.status === "high") {
          updateInlineNativeBar(
            "Promo Semu / Harga di atas pasar",
            `${resList.length} pembanding ditemukan • Cek Side Panel`,
            "warn"
          );
        } else if (cheapest) {
          updateInlineNativeBar(
            "Harga halaman ini kompetitif (Termurah)",
            `${resList.length} pembanding ditemukan • Mulai ${formatRupiah(cheapest.price)}`,
            "save"
          );
        }

        lastApiResponse = res.data;
        lastFromSessionCache = Boolean(res.fromSessionCache);
        renderApiResults(container, res.data, lastFromSessionCache);
      }
    );
  }

  function renderPriceDiffBadge(itemPrice, anchorPrice) {
    if (!anchorPrice || anchorPrice <= 0 || !itemPrice || itemPrice <= 0) return "";
    const diff = itemPrice - anchorPrice;
    if (diff < 0) {
      const saved = Math.abs(diff);
      const pct = Math.round((saved / anchorPrice) * 100);
      return `<span class="savings-badge">Hemat ${formatRupiah(saved)} (-${pct}%)</span>`;
    }
    if (diff > 0) return `<span class="more-expensive">+${formatRupiah(diff)}</span>`;
    return `<span class="more-expensive">Harga sama</span>`;
  }

  function renderRiskChipsHtml(risks) {
    const w = Array.isArray(risks?.warnings) ? risks.warnings : [];
    const p = Array.isArray(risks?.perks) ? risks.perks : [];
    if (w.length === 0 && p.length === 0) return "";
    return `<div class="risk-chips">${
      w.map((txt) => `<span class="chip-warn">${escapeHtml(txt)}</span>`).join("") +
      p.map((txt) => `<span class="chip-perk">${escapeHtml(txt)}</span>`).join("")
    }</div>`;
  }

  function renderLanguageFlagsHtml(flags) {
    if (!Array.isArray(flags) || flags.length === 0) return "";
    return `<div class="risk-chips">${flags.map((f) => {
      const cls = f.severity === "critical" ? "chip-critical" : (f.severity === "info" ? "chip-info" : "chip-warn");
      const titleAttr = f.detail ? ` title="${escapeHtml(f.detail)}"` : "";
      return `<span class="${cls}"${titleAttr}>${escapeHtml(f.label)}</span>`;
    }).join("")}</div>`;
  }

  function renderIntelligencePanel(panelEl, candidate, intel) {
    const { detail, reviews, trust, hiddenRisks, languageFlags } = intel;
    const variants = Array.isArray(detail?.variants) ? detail.variants : [];
    const tx = detail?.txStats || {};

    const baitNames = new Set(hiddenRisks?.baitVariantNames || []);
    const variantsHtml = variants.length > 0
      ? variants.slice(0, 10).map((v) => {
          const oosClass = v.isAvailable ? "" : "oos";
          const baitClass = baitNames.has(v.name) ? "bait" : "";
          const priceStr = v.price > 0 ? formatRupiah(v.price) : "-";
          return `<span class="variant-chip ${oosClass} ${baitClass}">${escapeHtml(v.name)}: <b>${priceStr}</b>${v.isAvailable ? "" : " (Habis)"}${baitClass ? " (Umpan)" : ""}</span>`;
        }).join("")
      : `<span class="shop-meta">Produk tunggal / tidak ada varian terpisah.</span>`;

    const soldFmt = tx.itemSoldFmt || (tx.countSold > 0 ? `${tx.countSold}` : candidate.sold_text || "-");
    const weightStr = detail?.weightGrams > 0 ? `${detail.weightGrams} gr` : "-";
    const procStr = detail?.shopProcessingTime || "-";
    const onlineStr = detail?.shopLastOnline || "Aktif";
    const negList = Array.isArray(reviews?.negativeReviews) ? reviews.negativeReviews : [];
    const posList = Array.isArray(reviews?.positiveReviews) ? reviews.positiveReviews : [];

    const renderReviews = (arr, isNeg) => {
      if (arr.length === 0) {
        return `<div class="rev-item">Tidak ada ulasan ${isNeg ? "negatif (1-2★)" : "positif (5★)"} tercatat.</div>`;
      }
      return arr.map((r) => `
        <div class="rev-item">
          <div><b>${"★".repeat(Math.max(1, r.rating))}</b> • ${escapeHtml(r.userName)}${r.variantName ? ` (${escapeHtml(r.variantName)})` : ""}</div>
          <div>${isNeg ? highlightRedFlags(r.message || "(Tanpa komentar)") : escapeHtml(r.message || "(Tanpa komentar)")}</div>
        </div>
      `).join("");
    };

    const recycledNote = trust.isRecycledListing
      ? `<div class="chip-warn" title="${escapeHtml(trust.recycledReason)}">${escapeHtml(trust.recycledReason || "Ulasan lama tidak cocok dengan judul produk saat ini")}</div>`
      : "";

    panelEl.innerHTML = `
      <div class="trust-banner trust-${escapeHtml(trust.status)}">
        <span>${escapeHtml(trust.label)}</span>
        <span>Risiko Negatif: ${trust.negativeRatio}%</span>
      </div>
      ${recycledNote}
      ${renderLanguageFlagsHtml(languageFlags)}
      ${renderRiskChipsHtml(hiddenRisks)}
      <div class="shop-meta">
        <b>Berat:</b> ${escapeHtml(weightStr)} • <b>Proses Pesanan:</b> ${escapeHtml(procStr)} • <b>Status Toko:</b> ${escapeHtml(onlineStr)}
      </div>
      <div>
        <div class="shop-meta"><b>Daftar Varian & Harga Asli:</b></div>
        <div class="variant-grid" style="margin-top:4px;">${variantsHtml}</div>
      </div>
      <div class="shop-meta">
        <b>Kesehatan Toko:</b> Rating ${reviews.ratingScore || candidate.rating || "-"}★ • Terjual: ${escapeHtml(soldFmt)} • Total ulasan: ${trust.totalReviews}
      </div>
      <div class="rev-tabs">
        <button class="rev-tab active" data-rev-tab="neg">Negatif 1-2★ (${negList.length})</button>
        <button class="rev-tab" data-rev-tab="pos">Positif 5★ (${posList.length})</button>
      </div>
      <div class="rev-body" data-rev-body>${renderReviews(negList, true)}</div>
    `;

    const bodyEl = panelEl.querySelector("[data-rev-body]");
    panelEl.querySelectorAll(".rev-tab").forEach((tabBtn) => {
      tabBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        panelEl.querySelectorAll(".rev-tab").forEach((b) => b.classList.remove("active"));
        tabBtn.classList.add("active");
        const mode = tabBtn.getAttribute("data-rev-tab");
        bodyEl.innerHTML = mode === "pos" ? renderReviews(posList, false) : renderReviews(negList, true);
      });
    });
  }

  function estimateShippingCost(shopLocation, targetUserLocation, weightGrams, hasBebasOngkir) {
    if (!targetUserLocation) {
      return {
        cost: 0,
        label: hasBebasOngkir ? "Bebas Ongkir (Isi kota untuk cek subsidi)" : "Isi kota di popup untuk estimasi ongkir",
        needsLocation: !hasBebasOngkir
      };
    }

    const kg = Math.max(1, Math.ceil((Number(weightGrams) || 500) / 1000));
    const userTokens = targetUserLocation.toLowerCase().split(/[,.\s]+/).filter((t) => t.length >= 3);
    const shopLow = String(shopLocation || "").toLowerCase();

    let baseCost = 32000 * kg;
    if (shopLow && userTokens.some((tok) => shopLow.includes(tok))) {
      baseCost = 9000 * kg;
    } else {
      const userIsland = detectIsland(targetUserLocation);
      const shopIsland = detectIsland(shopLocation);
      if (userIsland && shopIsland && userIsland === shopIsland) {
        baseCost = 15000 * kg;
      } else if (userIsland === "maluku_papua" || shopIsland === "maluku_papua") {
        baseCost = 55000 * kg;
      }
    }

    if (hasBebasOngkir) {
      const SUBSIDY_CAP = 20000;
      const netCost = Math.max(0, baseCost - SUBSIDY_CAP);
      const label = netCost === 0
        ? "ongkir ~Rp0 (Bebas Ongkir)"
        : `ongkir ~${formatRupiah(netCost)} (Subsidi Bebas Ongkir)`;
      return { cost: netCost, label, needsLocation: false };
    }

    return { cost: baseCost, label: `ongkir ~${formatRupiah(baseCost)}`, needsLocation: false };
  }

  function renderApiResults(container, data, fromSessionCache) {
    const parts = [];
    if (data.meta?.corrected_query) {
      parts.push(
        `<div class="query-meta" style="color:#1d4ed8;">Koreksi otomatis: <b>${escapeHtml(data.meta.corrected_query)}</b></div>`
      );
    }
    if (data.meta?.relaxed_query) {
      parts.push(
        `<div class="query-meta" style="color:#047857;">Pencarian diperluas otomatis ke: <b>${escapeHtml(data.meta.relaxed_query)}</b></div>`
      );
    }

    let results = Array.isArray(data.results) ? [...data.results] : [];

    if (activeFilters.official) results = results.filter((i) => i.is_official);
    if (activeFilters.pmPro) results = results.filter((i) => i.is_pm_pro);
    if (activeFilters.plus) results = results.filter((i) => i.is_plus);
    if (activeFilters.freeShipping) results = results.filter((i) => i.is_free_shipping);
    if (activeFilters.highRating) results = results.filter((i) => (Number(i.rating) || 0) >= 4.8);
    if (activeFilters.hideKwMinus) {
      results = results.filter((i) => !(Array.isArray(i.languageFlags) && i.languageFlags.some((f) => f.kind === "counterfeit" || f.kind === "defect")));
    }

    if (results.length === 0) {
      currentDisplayedResults = [];
      container.innerHTML = `<div class="status-box">Tidak ada produk yang cocok dengan filter aktif. Nonaktifkan sebagian filter atau edit kata kunci.</div>`;
      return;
    }

    results = results.map((item) => {
      const ship = estimateShippingCost(
        item.shop_location,
        userLocation,
        item.weightGrams,
        item.is_free_shipping
      );
      return { ...item, _shipping: ship, _estTotal: item.price + ship.cost };
    });

    if (currentSortMode === "est_total") {
      results.sort((a, b) => a._estTotal - b._estTotal || a.price - b.price);
    } else if (currentSortMode === "best_selling") {
      results.sort((a, b) => (Number(b.sold_count) || 0) - (Number(a.sold_count) || 0) || a.price - b.price);
    } else if (currentSortMode === "best_match") {
      results.sort((a, b) => {
        const confDiff = (Number(b.match_confidence) || 0) - (Number(a.match_confidence) || 0);
        if (Math.abs(confDiff) > 0.01) return confDiff;
        if (Boolean(b.is_official) !== Boolean(a.is_official)) return b.is_official ? 1 : -1;
        return a.price - b.price;
      });
    } else {
      results.sort((a, b) => a.price - b.price);
    }

    currentDisplayedResults = results;
    const cacheLabel = fromSessionCache || data.cached ? " • Cache" : "";
    const metaInfo = `${results.length} produk cocok (${data.meta?.elapsed_ms || 0} ms${cacheLabel})`;
    parts.push(`<div class="query-meta">${escapeHtml(metaInfo)}</div>`);

    const anchorPrice = currentWidgetState.currentPrice || data.anchor_price || 0;

    const cardsHtml = results.slice(0, 8).map((item, idx) => {
      let tierClass = "tier-reg";
      if (item.shop_tier >= 3) tierClass = "tier-official";
      else if (item.shop_tier === 2) tierClass = "tier-pmpro";
      else if (item.shop_tier === 1) tierClass = "tier-pm";

      const plusBadge = item.is_plus ? `<span class="pill-plus">PLUS</span>` : "";
      const boBadge = item.is_free_shipping ? `<span class="pill-bo">Bebas Ongkir</span>` : "";
      const ratingText = item.rating > 0 ? `★ ${item.rating.toFixed(1)}` : "";
      const soldText = item.sold_text || "";
      const statsRight = [ratingText, soldText].filter(Boolean).join(" • ");
      const discount = item.discount_percent > 0 ? ` (-${item.discount_percent}%)` : "";
      const diffBadge = renderPriceDiffBadge(item.price, anchorPrice);
      const riskChipsHtml = renderRiskChipsHtml(item.hiddenRisks);
      const langFlagsHtml = renderLanguageFlagsHtml(item.languageFlags);
      const locBadge = getLocationBadge(item.shop_location);
      const shopMeta = item.shop_location ? `${item.shop_name} • ${item.shop_location}` : item.shop_name;
      const shippingLine = item._shipping.needsLocation
        ? `<div class="shop-meta" style="font-style:italic;">${escapeHtml(item._shipping.label)}</div>`
        : `<div class="shop-meta">Est. total: <b>${formatRupiah(item._estTotal)}</b> (${escapeHtml(item._shipping.label)})</div>`;

      return `
        <div class="result-card" data-card-idx="${idx}">
          <div class="result-top">
            <div class="badges-left">
              <span class="tier-badge ${tierClass}">${escapeHtml(item.shop_tier_label)}</span>
              ${plusBadge}
              ${boBadge}
            </div>
            <span class="shop-meta">${escapeHtml(statsRight)}</span>
          </div>
          <a class="result-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>
          <div class="result-mid">
            <span class="price">${formatRupiah(item.price)}${escapeHtml(discount)}</span>
            ${diffBadge}
          </div>
          ${shippingLine}
          ${langFlagsHtml}
          ${riskChipsHtml}
          <div class="shop-row">
            <span class="shop-meta">${escapeHtml(shopMeta)}</span>
            ${locBadge}
          </div>
          <div class="card-footer-actions">
            <span class="shop-meta">Cocok ${Math.round((Number(item.match_confidence) || 0) * 100)}%</span>
            <button class="intel-btn" data-intel-idx="${idx}">Lihat Varian & Ulasan</button>
          </div>
          <div class="intel-panel" data-intel-panel="${idx}"></div>
        </div>
      `;
    }).join("");

    parts.push(`<div class="results-list">${cardsHtml}</div>`);
    container.innerHTML = parts.join("");

    container.querySelectorAll("button[data-intel-idx]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const idx = Number(btn.getAttribute("data-intel-idx"));
        const candidate = currentDisplayedResults[idx];
        const panel = container.querySelector(`[data-intel-panel="${idx}"]`);
        if (!candidate || !panel) return;

        if (panel.classList.contains("open")) {
          panel.classList.remove("open");
          btn.textContent = "Lihat Varian & Ulasan";
          return;
        }

        panel.classList.add("open");
        btn.textContent = "Tutup Detail";

        if (loadedIntelCache.has(candidate.id)) {
          renderIntelligencePanel(panel, candidate, loadedIntelCache.get(candidate.id));
          return;
        }

        if (intelFailedGuard.has(candidate.id)) {
          panel.innerHTML = `<div class="shop-meta" style="color:#b91c1c;">Detail gagal dimuat sebelumnya (dihentikan untuk mencegah spam request).</div>`;
          return;
        }

        if (intelInFlight.has(candidate.id)) {
          return;
        }

        intelInFlight.add(candidate.id);
        btn.disabled = true;
        panel.innerHTML = `<div class="shop-meta">Memuat varian & analisis ulasan...</div>`;

        try {
          const { detail, reviews } = await fetchDetailAndReviewsFromPage(candidate);

          chrome.runtime.sendMessage(
            {
              type: "GET_PRODUCT_INTELLIGENCE",
              payload: {
                candidate,
                preFetchedDetail: detail,
                preFetchedReviews: reviews,
                attemptedPageFetch: true
              }
            },
            (res) => {
              intelInFlight.delete(candidate.id);
              btn.disabled = false;
              if (chrome.runtime.lastError || !res?.ok) {
                intelFailedGuard.add(candidate.id);
                panel.innerHTML = `<div class="shop-meta" style="color:#b91c1c;">${escapeHtml(res?.error || "Gagal memuat detail produk.")}</div>`;
                return;
              }
              loadedIntelCache.set(candidate.id, res.data);
              renderIntelligencePanel(panel, candidate, res.data);
            }
          );
        } catch (err) {
          intelInFlight.delete(candidate.id);
          intelFailedGuard.add(candidate.id);
          btn.disabled = false;
          panel.innerHTML = `<div class="shop-meta" style="color:#b91c1c;">${escapeHtml(err?.message || "Gagal memuat detail produk.")}</div>`;
        }
      });
    });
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
    if (!info.cleanedTitle && url === lastProcessedUrl) return;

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
      imageUrl: info.imageUrl || "",
      productId: info.productId || "",
      categoryId: info.categoryId || "",
      condition: info.condition || "",
      weightGrams: info.weightGrams || 0,
      url
    };

    ensureInlineNativeBar();

    const shadow = ensureShadowWidget();
    shadow.getElementById("query-input").value = info.cleanedTitle || "";
    shadow.getElementById("query-meta").textContent = `Asal: TOKOPEDIA • Harga varian aktif: ${
      info.currentPrice > 0 ? formatRupiah(info.currentPrice) : "Tidak terdeteksi"
    }`;

    updatePriceHistoryBadge(shadow);
    runLiveCompare(shadow);
  }

  function scheduleEvaluation() {
    if (debounceTimerId) clearTimeout(debounceTimerId);
    debounceTimerId = setTimeout(evaluatePage, 600);
  }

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
        if (info.cleanedTitle) currentWidgetState.cleanedTitle = info.cleanedTitle;
        const shadow = host.shadowRoot;
        if (shadow) {
          shadow.getElementById("query-input").value = currentWidgetState.cleanedTitle;
          shadow.getElementById("query-meta").textContent = `Asal: TOKOPEDIA • Harga varian aktif: ${formatRupiah(info.currentPrice)}`;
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

  // Modern Navigation API (2026) with popstate fallback
  if ("navigation" in window && window.navigation) {
    window.navigation.addEventListener("navigatesuccess", () => {
      scheduleEvaluation();
    });
  } else {
    window.addEventListener("popstate", scheduleEvaluation);
    const fallbackObserver = new MutationObserver(() => {
      if (window.location.href !== lastProcessedUrl) {
        scheduleEvaluation();
      }
    });
    fallbackObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  // Real-time multi-tab sync when location or cache changes in popup/other tabs
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "CEKHARGA_SYNC") return;
    if (msg.event === "LOCATION_CHANGED") {
      userLocation = String(msg.payload?.userLocation || "").trim();
      const host = document.getElementById(HOST_ID);
      if (host?.shadowRoot && lastApiResponse) {
        renderApiResults(
          host.shadowRoot.getElementById("live-container"),
          lastApiResponse,
          lastFromSessionCache
        );
      }
    } else if (msg.event === "CACHE_CLEARED") {
      const host = document.getElementById(HOST_ID);
      if (host?.shadowRoot) {
        runLiveCompare(host.shadowRoot);
      }
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "sync" && changes.userLocation) {
      userLocation = String(changes.userLocation.newValue || "").trim();
      const host = document.getElementById(HOST_ID);
      if (host?.shadowRoot && lastApiResponse) {
        renderApiResults(
          host.shadowRoot.getElementById("live-container"),
          lastApiResponse,
          lastFromSessionCache
        );
      }
    }
  });

  scheduleEvaluation();
})();
