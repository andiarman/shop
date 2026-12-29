// CekHarga ID — Brave Side Panel Controller (extension/sidepanel.js)

const syncChannel = typeof BroadcastChannel !== "undefined"
  ? new BroadcastChannel("cekharga_sync_v1")
  : null;

const ISLAND_MAP = [
  { island: "jawa", keywords: ["jakarta", "bogor", "depok", "tangerang", "bekasi", "bandung", "semarang", "solo", "yogyakarta", "surabaya", "malang", "banten", "jawa"] },
  { island: "sumatra", keywords: ["medan", "aceh", "padang", "pekanbaru", "palembang", "lampung", "batam", "jambi", "riau", "sumatera"] },
  { island: "kalimantan", keywords: ["balikpapan", "samarinda", "banjarmasin", "pontianak", "palangkaraya", "kalimantan"] },
  { island: "sulawesi", keywords: ["makassar", "palu", "manado", "kendari", "gorontalo", "sulawesi", "sulteng", "sulsel", "sulut"] },
  { island: "bali_nustra", keywords: ["denpasar", "bali", "mataram", "lombok", "kupang", "ntb", "ntt"] },
  { island: "maluku_papua", keywords: ["ambon", "ternate", "jayapura", "sorong", "maluku", "papua"] }
];

let currentData = null;
let userLocation = "";
let currentSort = "cheapest";
const filters = { official: false, pmPro: false, plus: false, freeShipping: false, highRating: false };

function formatRupiah(amount) {
  return "Rp" + (Number(amount) || 0).toLocaleString("id-ID");
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function detectIsland(loc) {
  const low = String(loc || "").toLowerCase();
  for (const g of ISLAND_MAP) {
    if (g.keywords.some((kw) => low.includes(kw))) return g.island;
  }
  return null;
}

function getLocationBadge(shopLoc) {
  if (!userLocation || !shopLoc) return "";
  const tokens = userLocation.toLowerCase().split(/[,.\s]+/).filter((t) => t.length >= 3);
  const sLow = shopLoc.toLowerCase();
  if (tokens.some((t) => sLow.includes(t))) return `<span class="loc-badge loc-local">Lokal</span>`;
  const uIsl = detectIsland(userLocation);
  const sIsl = detectIsland(shopLoc);
  if (uIsl && sIsl && uIsl === sIsl) return `<span class="loc-badge loc-island">Satu Pulau</span>`;
  return `<span class="loc-badge loc-inter">Antarpulau</span>`;
}

function estimateShipping(shopLoc, weightGrams, hasBO) {
  if (!userLocation) {
    return { cost: 0, label: hasBO ? "Bebas Ongkir" : "Isi kota di popup untuk estimasi ongkir" };
  }
  const kg = Math.max(1, Math.ceil((Number(weightGrams) || 500) / 1000));
  const tokens = userLocation.toLowerCase().split(/[,.\s]+/).filter((t) => t.length >= 3);
  const sLow = String(shopLoc || "").toLowerCase();
  let base = 32000 * kg;
  if (sLow && tokens.some((t) => sLow.includes(t))) base = 9000 * kg;
  else {
    const uIsl = detectIsland(userLocation);
    const sIsl = detectIsland(shopLoc);
    if (uIsl && sIsl && uIsl === sIsl) base = 15000 * kg;
    else if (uIsl === "maluku_papua" || sIsl === "maluku_papua") base = 55000 * kg;
  }
  if (hasBO) {
    const net = Math.max(0, base - 20000);
    return { cost: net, label: net === 0 ? "ongkir ~Rp0 (Bebas Ongkir)" : `ongkir ~${formatRupiah(net)} (Subsidi)` };
  }
  return { cost: base, label: `ongkir ~${formatRupiah(base)}` };
}

function renderSvgSparkline(points) {
  if (!Array.isArray(points) || points.length < 3) return "";
  const w = 120;
  const h = 28;
  const pad = 4;
  const vals = points.map((p) => Number(p.price || p));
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
    <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block;">
      <polyline fill="none" stroke="#047857" stroke-width="1.8" points="${poly}" />
      ${minPt ? `<circle cx="${minPt.x}" cy="${minPt.y}" r="2.8" fill="#16a34a" />` : ""}
      ${maxPt ? `<circle cx="${maxPt.x}" cy="${maxPt.y}" r="2.8" fill="#dc2626" />` : ""}
    </svg>
  `;
}

function render() {
  const summaryCard = document.getElementById("summary-card");
  const resultsEl = document.getElementById("sp-results");

  if (!currentData || !Array.isArray(currentData.results)) {
    summaryCard.style.display = "none";
    resultsEl.innerHTML = `<div class="empty-state">Buka halaman produk Tokopedia untuk menampilkan perbandingan harga lengkap di Side Panel.</div>`;
    return;
  }

  summaryCard.style.display = "flex";
  document.getElementById("sp-query").textContent = currentData.query;
  document.getElementById("sp-anchor").textContent = `Anchor: ${formatRupiah(currentData.anchor_price)} (${currentData.results.length} produk)`;

  const anomaly = currentData.meta?.price_anomaly;
  const anomEl = document.getElementById("sp-anomaly");
  if (anomaly && anomaly.label) {
    anomEl.style.display = "inline-block";
    anomEl.className = `anomaly-badge anom-${anomaly.status}`;
    anomEl.textContent = anomaly.label;
  } else {
    anomEl.style.display = "none";
  }

  let list = [...currentData.results];
  if (filters.official) list = list.filter((i) => i.is_official);
  if (filters.pmPro) list = list.filter((i) => i.is_pm_pro);
  if (filters.plus) list = list.filter((i) => i.is_plus);
  if (filters.freeShipping) list = list.filter((i) => i.is_free_shipping);
  if (filters.highRating) list = list.filter((i) => (Number(i.rating) || 0) >= 4.8);

  list = list.map((item) => {
    const ship = estimateShipping(item.shop_location, item.weightGrams, item.is_free_shipping);
    return { ...item, _ship: ship, _estTotal: item.price + ship.cost };
  });

  if (currentSort === "est_total") {
    list.sort((a, b) => a._estTotal - b._estTotal || a.price - b.price);
  } else if (currentSort === "best_selling") {
    list.sort((a, b) => (Number(b.sold_count) || 0) - (Number(a.sold_count) || 0));
  } else if (currentSort === "best_match") {
    list.sort((a, b) => (Number(b.match_confidence) || 0) - (Number(a.match_confidence) || 0));
  } else {
    list.sort((a, b) => a.price - b.price);
  }

  if (list.length === 0) {
    resultsEl.innerHTML = `<div class="empty-state">Tidak ada produk yang cocok dengan filter aktif.</div>`;
    return;
  }

  const cards = list.slice(0, 12).map((item, idx) => {
    let tierClass = "tier-reg";
    if (item.shop_tier >= 3) tierClass = "tier-official";
    else if (item.shop_tier === 2) tierClass = "tier-pmpro";
    else if (item.shop_tier === 1) tierClass = "tier-pm";

    const locBadge = getLocationBadge(item.shop_location);
    const diff = currentData.anchor_price > 0 ? item.price - currentData.anchor_price : 0;
    const diffBadge = diff < 0
      ? `<span class="savings-badge">Hemat ${formatRupiah(Math.abs(diff))}</span>`
      : "";
    const warnings = (item.hiddenRisks?.warnings || []).map((w) => `<span class="chip-warn">${escapeHtml(w)}</span>`).join("");
    const perks = (item.hiddenRisks?.perks || []).map((p) => `<span class="chip-perk">${escapeHtml(p)}</span>`).join("");

    return `
      <div class="result-card">
        <div class="result-top">
          <span class="tier-badge ${tierClass}">${escapeHtml(item.shop_tier_label)}</span>
          <span class="meta-text">${item.rating > 0 ? `★ ${item.rating.toFixed(1)}` : ""} ${item.sold_text || ""}</span>
        </div>
        <a class="result-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>
        <div class="result-mid">
          <span class="price">${formatRupiah(item.price)}</span>
          ${diffBadge}
        </div>
        <div class="meta-text">Est. total: <b>${formatRupiah(item._estTotal)}</b> (${escapeHtml(item._ship.label)})</div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">${warnings}${perks}</div>
        <div class="meta-row">
          <span class="meta-text">${escapeHtml(item.shop_name)}${item.shop_location ? ` • ${escapeHtml(item.shop_location)}` : ""}</span>
          ${locBadge}
        </div>
        <button class="intel-btn" data-sp-intel="${idx}">Lihat Varian & Ulasan</button>
        <div class="intel-panel" data-sp-panel="${idx}"></div>
      </div>
    `;
  }).join("");

  resultsEl.innerHTML = `<div class="results-grid">${cards}</div>`;

  resultsEl.querySelectorAll("button[data-sp-intel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-sp-intel"));
      const candidate = list[idx];
      const panel = resultsEl.querySelector(`[data-sp-panel="${idx}"]`);
      if (!candidate || !panel) return;
      if (panel.classList.contains("open")) {
        panel.classList.remove("open");
        btn.textContent = "Lihat Varian & Ulasan";
        return;
      }
      panel.classList.add("open");
      btn.textContent = "Tutup Detail";
      panel.innerHTML = `<div class="meta-text">Memuat detail varian & ulasan...</div>`;
      chrome.runtime.sendMessage({ type: "GET_PRODUCT_INTELLIGENCE", payload: { candidate } }, (res) => {
        if (!res?.ok) {
          panel.innerHTML = `<div class="meta-text" style="color:#991b1b;">${escapeHtml(res?.error || "Gagal memuat detail.")}</div>`;
          return;
        }
        const { detail, reviews, trust } = res.data;
        const vars = (detail?.variants || []).slice(0, 8).map((v) => `${escapeHtml(v.name)}: <b>${formatRupiah(v.price)}</b>`).join(" • ");
        const neg = (reviews?.negativeReviews || []).map((r) => `<div>• ${escapeHtml(r.message)}</div>`).join("") || "Tidak ada ulasan negatif.";
        panel.innerHTML = `
          <div><b>${escapeHtml(trust.label)}</b> (Risiko Negatif: ${trust.negativeRatio}%)</div>
          <div><b>Varian:</b> ${vars || "Produk tunggal"}</div>
          <div><b>Berat:</b> ${detail?.weightGrams || "-"} gr • <b>Terjual:</b> ${escapeHtml(detail?.txStats?.itemSoldFmt || "-")}</div>
          <div><b>Ulasan 1-2★:</b> ${neg}</div>
        `;
      });
    });
  });
}

async function loadState() {
  const syncData = await chrome.storage.sync.get({ userLocation: "" });
  userLocation = String(syncData.userLocation || "").trim();
  chrome.runtime.sendMessage({ type: "GET_LAST_COMPARE" }, (res) => {
    currentData = res?.data || null;
    render();
  });
}

document.addEventListener("DOMContentLoaded", () => {
  loadState();

  document.getElementById("refresh-panel-btn").addEventListener("click", loadState);

  document.querySelectorAll("#sp-filters button[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = btn.getAttribute("data-filter");
      filters[k] = !filters[k];
      btn.classList.toggle("active", filters[k]);
      render();
    });
  });

  document.querySelectorAll("#sp-sorts button[data-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentSort = btn.getAttribute("data-sort");
      document.querySelectorAll("#sp-sorts button[data-sort]").forEach((b) => b.classList.toggle("active", b === btn));
      render();
    });
  });

  if (syncChannel) {
    syncChannel.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === "LOCATION_CHANGED") {
        userLocation = String(msg.payload?.userLocation || "").trim();
        render();
      } else if (msg.type === "COMPARE_UPDATED" || msg.type === "CACHE_CLEARED") {
        loadState();
      }
    };
  }
});
