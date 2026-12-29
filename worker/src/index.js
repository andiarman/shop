// CekHarga ID — Invisible Edge Engine (Cloudflare Worker + KV)
// Plugin-Only Access Guard + KV Cache (3h) + KV Circuit Breaker + Pre-scraped Data Support

import { matchProductsWithTelemetry } from "./matcher.js";

const CACHE_TTL_SECONDS = 10800; // 3 hours
const RATE_LIMIT_PER_MIN = 60;
const CB_FAILURE_THRESHOLD = 3;
const CB_RECOVERY_MS = 300_000; // 5 minutes
const EDGE_FETCH_TIMEOUT_MS = 7000;

function isAllowedExtensionOrigin(origin, env) {
  if (!origin) return false;
  const pinnedId = String(env.ALLOWED_EXTENSION_ID || "").trim();
  if (pinnedId) {
    return origin === `chrome-extension://${pinnedId}`;
  }
  return /^chrome-extension:\/\/[a-z]{32}$/.test(origin);
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    "Vary": "Origin"
  };
}

function jsonResponse(data, origin, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(origin),
      ...extraHeaders
    }
  });
}

function parseIdr(value) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  const digits = String(value || "").replace(/[^\d]/g, "");
  const num = parseInt(digits, 10);
  return Number.isFinite(num) ? num : 0;
}

async function fetchJsonWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EDGE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function checkEdgeRateLimit(kv, ip) {
  if (!kv) return true;
  const minuteBucket = Math.floor(Date.now() / 60000);
  const key = `rate:${ip}:${minuteBucket}`;
  const current = parseInt((await kv.get(key)) || "0", 10);
  if (current >= RATE_LIMIT_PER_MIN) return false;
  await kv.put(key, String(current + 1), { expirationTtl: 120 });
  return true;
}

async function allowCircuit(kv, mp) {
  if (!kv) return true;
  const raw = await kv.get(`cb:${mp}`, { type: "json" });
  if (!raw || !raw.openedAt) return true;
  return Date.now() - raw.openedAt >= CB_RECOVERY_MS;
}

async function recordCircuit(kv, mp, success) {
  if (!kv) return;
  const key = `cb:${mp}`;
  if (success) {
    await kv.delete(key);
    return;
  }
  const raw = (await kv.get(key, { type: "json" })) || { failures: 0, openedAt: 0 };
  const failures = (raw.failures || 0) + 1;
  const openedAt = failures >= CB_FAILURE_THRESHOLD ? Date.now() : 0;
  await kv.put(key, JSON.stringify({ failures, openedAt }), { expirationTtl: 600 });
}

async function edgeFetchTokopedia(query) {
  const gqlQuery = `
    query SearchProductV5Query($params: String!) {
      searchProductV5(params: $params) {
        data {
          products {
            id
            name
            url
            rating
            mediaURL {
              image
            }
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

  const payload = await fetchJsonWithTimeout("https://gql.tokopedia.com/graphql/SearchProductV5Query", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Origin": "https://www.tokopedia.com",
      "Referer": "https://www.tokopedia.com/",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
    },
    body: JSON.stringify([{ operationName: "SearchProductV5Query", variables: { params }, query: gqlQuery }])
  });

  const root = Array.isArray(payload) ? payload[0] : payload;
  const products = root?.data?.searchProductV5?.data?.products;
  if (!Array.isArray(products)) throw new Error("Tokopedia V5 edge missing products");

  return products.slice(0, 15).map((p) => {
    const price = parseIdr(p.price?.number ?? p.price?.text ?? p.price);
    const originalPrice = parseIdr(p.price?.original) || price;
    const tier = Number(p.shop?.tier || 0);
    return {
      id: `tokped_${p.id}`,
      marketplace: "tokopedia",
      title: String(p.name || "").trim(),
      price,
      original_price: originalPrice,
      discount_percent: Number(p.price?.discountPercentage) || 0,
      shop_name: String(p.shop?.name || "Tokopedia Seller").trim(),
      shop_location: String(p.shop?.city || "").trim(),
      is_official: tier >= 3,
      url: String(p.url || "").trim(),
      image_url: String(p.mediaURL?.image || "").trim()
    };
  }).filter((i) => i.title && i.price > 0 && i.url);
}

async function edgeFetchLazada(query) {
  const url = `https://www.lazada.co.id/catalog/?ajax=true&q=${encodeURIComponent(query)}&sort=priceasc`;
  const payload = await fetchJsonWithTimeout(url, {
    headers: {
      "Accept": "application/json",
      "Referer": "https://www.lazada.co.id/",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
    }
  });

  const items = payload?.mods?.listItems;
  if (!Array.isArray(items)) throw new Error("Lazada edge missing listItems");

  return items.slice(0, 15).map((item) => {
    const price = parseIdr(item.price);
    const originalPrice = parseIdr(item.originalPrice) || price;
    const rawUrl = String(item.itemUrl || item.productUrl || "").trim();
    return {
      id: `lazada_${item.itemId || item.nid || Math.random().toString(36).slice(2, 9)}`,
      marketplace: "lazada",
      title: String(item.name || "").trim(),
      price,
      original_price: originalPrice,
      discount_percent: originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0,
      shop_name: String(item.sellerName || "Lazada Seller").trim(),
      shop_location: String(item.location || "").trim(),
      is_official: Boolean(item.isLazMall),
      url: rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl,
      image_url: String(item.image || "").trim()
    };
  }).filter((i) => i.title && i.price > 0 && i.url);
}

async function edgeFetchShopee(query) {
  const url =
    `https://shopee.co.id/api/v4/search/search_items?by=price` +
    `&keyword=${encodeURIComponent(query)}&limit=15&newest=0&order=asc&page_type=search&scenario=PAGE_GLOBAL_SEARCH&version=2`;
  const payload = await fetchJsonWithTimeout(url, {
    headers: {
      "Accept": "application/json",
      "Referer": "https://shopee.co.id/",
      "X-Requested-With": "XMLHttpRequest",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
    }
  });
  if (payload?.error || !Array.isArray(payload?.items)) {
    throw new Error("Shopee edge blocked");
  }
  return payload.items.slice(0, 15).map((entry) => {
    const b = entry?.item_basic || entry;
    const rawPrice = Number(b?.price || 0);
    const price = rawPrice > 1000000 ? Math.round(rawPrice / 100000) : Math.round(rawPrice);
    const itemId = b?.itemid || entry?.itemid;
    const shopId = b?.shopid || entry?.shopid;
    const slug = encodeURIComponent(String(b?.name || "produk").replace(/\s+/g, "-"));
    return {
      id: `shopee_${itemId}`,
      marketplace: "shopee",
      title: String(b?.name || "").trim(),
      price,
      original_price: price,
      discount_percent: Number(b?.raw_discount) || 0,
      shop_name: String(b?.shop_name || "Shopee Seller").trim(),
      shop_location: String(b?.shop_location || "").trim(),
      is_official: Boolean(b?.is_official_shop || b?.shopee_verified),
      url: itemId && shopId ? `https://shopee.co.id/${slug}-i.${shopId}.${itemId}` : "",
      image_url: b?.image ? `https://down-id.img.susercontent.com/file/${b.image}` : ""
    };
  }).filter((i) => i.title && i.price > 0 && i.url);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (!isAllowedExtensionOrigin(origin, env)) {
      return new Response(null, { status: 403 });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method !== "GET") {
      return new Response(null, { status: 405, headers: corsHeaders(origin) });
    }

    const kv = env.CEKHARGA_KV;
    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    const allowedRate = await checkEdgeRateLimit(kv, clientIp);
    if (!allowedRate) {
      return jsonResponse({ error: "Rate limit exceeded" }, origin, 429);
    }

    const url = new URL(request.url);

    if (url.pathname === "/selectors") {
      const selectors = kv ? await kv.get("selectors_config", { type: "json" }) : null;
      if (!selectors) {
        return jsonResponse({ error: "Selectors not found in KV" }, origin, 404);
      }
      return jsonResponse(selectors, origin, 200, { "Cache-Control": "public, max-age=300" });
    }

    if (url.pathname === "/compare") {
      const started = Date.now();
      const q = (url.searchParams.get("q") || "").trim();
      const source = (url.searchParams.get("source") || "tokopedia").trim();
      const currentPrice = parseInt(url.searchParams.get("current_price") || "0", 10) || 0;
      const requestedMps = (url.searchParams.get("marketplaces") || "tokopedia,shopee,lazada")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      if (q.length < 2) {
        return jsonResponse({ error: "Query too short" }, origin, 400);
      }

      const normQ = q.toLowerCase().replace(/\s+/g, " ");
      const cacheKey = `cmp:${normQ}:${currentPrice}:${requestedMps.join("-")}`;

      if (kv) {
        const cached = await kv.get(cacheKey, { type: "json" });
        if (cached) {
          console.log(JSON.stringify({ event: "edge_compare", q, cache_hit: true, ms: Date.now() - started }));
          return jsonResponse({ ...cached, cached: true }, origin, 200);
        }
      }

      // Check pre-scraped KV items from GitHub Actions stealth-scraper
      const prescraped = kv ? await kv.get(`prescrape:${normQ}`, { type: "json" }) : null;
      const candidates = Array.isArray(prescraped) ? [...prescraped] : [];
      const prescrapedMps = new Set(candidates.map((c) => c.marketplace));

      const mpFetchMap = {
        tokopedia: edgeFetchTokopedia,
        shopee: edgeFetchShopee,
        lazada: edgeFetchLazada
      };

      const activeTargets = [];
      const failedSources = [];

      for (const mp of requestedMps) {
        if (prescrapedMps.has(mp) || !mpFetchMap[mp]) continue;
        if (await allowCircuit(kv, mp)) {
          activeTargets.push(mp);
        } else {
          failedSources.push(`${mp}:circuit_open`);
        }
      }

      const settled = await Promise.allSettled(
        activeTargets.map((mp) => mpFetchMap[mp](q))
      );

      for (let i = 0; i < activeTargets.length; i += 1) {
        const mp = activeTargets[i];
        const outcome = settled[i];
        if (outcome.status === "fulfilled" && Array.isArray(outcome.value)) {
          await recordCircuit(kv, mp, true);
          candidates.push(...outcome.value);
        } else {
          await recordCircuit(kv, mp, false);
          failedSources.push(mp);
        }
      }

      const { results, anchorPrice, filter_stats } = matchProductsWithTelemetry(q, candidates, currentPrice);
      const responsePayload = {
        query: q,
        source,
        anchor_price: anchorPrice,
        cached: false,
        partial: failedSources.length > 0,
        failed_sources: failedSources,
        results,
        meta: {
          total_candidates: candidates.length,
          after_match: results.length,
          elapsed_ms: Date.now() - started,
          filter_stats
        }
      };

      if (kv && !responsePayload.partial && responsePayload.results.length > 0) {
        await kv.put(cacheKey, JSON.stringify(responsePayload), { expirationTtl: CACHE_TTL_SECONDS });
      }

      console.log(JSON.stringify({
        event: "edge_compare",
        q,
        cache_hit: false,
        failed_sources: failedSources,
        passed: results.length,
        ms: Date.now() - started
      }));

      return jsonResponse(responsePayload, origin, 200);
    }

    return new Response(null, { status: 404, headers: corsHeaders(origin) });
  }
};
