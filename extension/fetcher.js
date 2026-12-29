// CekHarga ID — Direct Marketplace Fetcher (extension/fetcher.js)
// Runs directly inside MV3 Service Worker using host_permissions & browser session credentials

const FETCH_TIMEOUT_MS = 8000;

function parseIdr(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  const digits = String(value || "").replace(/[^\d]/g, "");
  const num = parseInt(digits, 10);
  return Number.isFinite(num) ? num : 0;
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...options,
      credentials: "include",
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("Timeout (8s)");
    }
    throw err;
  } finally {
    clearTimeout(timerId);
  }
}

/**
 * Search Tokopedia via GraphQL SearchProductV5Query (top 15 products).
 */
export async function searchTokopedia(query) {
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

  const payload = await fetchWithTimeout("https://gql.tokopedia.com/graphql/SearchProductV5Query", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "x-source": "tokopedia-lite"
    },
    body: JSON.stringify([
      {
        operationName: "SearchProductV5Query",
        variables: { params },
        query: gqlQuery
      }
    ])
  });

  const root = Array.isArray(payload) ? payload[0] : payload;
  const products = root?.data?.searchProductV5?.data?.products;
  if (!Array.isArray(products)) {
    throw new Error("JSON kosong (struktur searchProductV5 tidak ditemukan)");
  }
  if (products.length === 0) {
    throw new Error("JSON kosong (0 produk dari Tokopedia)");
  }

  return products
    .slice(0, 15)
    .map((p) => {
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
        image_url: String(p.imageUrl || "").trim()
      };
    })
    .filter((item) => item.title && item.price > 0 && item.url);
}

/**
 * Search Lazada Indonesia via ajax=true catalog endpoint (top 15 products).
 */
export async function searchLazada(query) {
  const url = `https://www.lazada.co.id/catalog/?ajax=true&q=${encodeURIComponent(query)}&sort=priceasc`;
  const payload = await fetchWithTimeout(url, {
    method: "GET",
    headers: { "Accept": "application/json" }
  });

  const items = payload?.mods?.listItems;
  if (!Array.isArray(items)) {
    throw new Error("Lazada response missing mods.listItems");
  }

  return items
    .slice(0, 15)
    .map((item) => {
      const price = parseIdr(item.price);
      const originalPrice = parseIdr(item.originalPrice) || price;
      const discount = originalPrice > price && originalPrice > 0
        ? Math.round(((originalPrice - price) / originalPrice) * 100)
        : 0;
      const rawUrl = String(item.itemUrl || item.productUrl || "").trim();
      const normalizedUrl = rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl;
      const sellerName = String(item.sellerName || "Lazada Seller").trim();
      const isOfficial = Boolean(
        item.isLazMall ||
        /lazmall/i.test(String(item.icons?.map((i) => i.text).join(" ") || ""))
      );

      return {
        id: `lazada_${item.itemId || item.nid || Math.random().toString(36).slice(2, 9)}`,
        marketplace: "lazada",
        title: String(item.name || "").trim(),
        price,
        original_price: originalPrice,
        discount_percent: discount,
        shop_name: sellerName,
        shop_location: String(item.location || "").trim(),
        is_official: isOfficial,
        url: normalizedUrl,
        image_url: String(item.image || "").trim()
      };
    })
    .filter((item) => item.title && item.price > 0 && item.url);
}

/**
 * Search Shopee Indonesia via v4 search API using user's browser session cookies.
 */
export async function searchShopee(query) {
  const url =
    `https://shopee.co.id/api/v4/search/search_items?by=price` +
    `&keyword=${encodeURIComponent(query)}` +
    `&limit=15&newest=0&order=asc&page_type=search&scenario=PAGE_GLOBAL_SEARCH&version=2`;

  const payload = await fetchWithTimeout(url, {
    method: "GET",
    headers: {
      "Accept": "application/json",
      "X-Requested-With": "XMLHttpRequest"
    }
  });

  if (payload?.error || !Array.isArray(payload?.items)) {
    throw new Error(`Shopee blocked or login required (error=${payload?.error ?? "unknown"})`);
  }

  return payload.items
    .slice(0, 15)
    .map((entry) => {
      const basic = entry?.item_basic || entry;
      const rawPrice = Number(basic?.price || 0);
      const rawOriginal = Number(basic?.price_before_discount || 0);
      // Shopee v4 API stores prices multiplied by 100000
      const price = rawPrice > 1000000 ? Math.round(rawPrice / 100000) : Math.round(rawPrice);
      const originalPrice = rawOriginal > 1000000
        ? Math.round(rawOriginal / 100000)
        : Math.round(rawOriginal) || price;
      const discount = Number(basic?.raw_discount) || (
        originalPrice > price && originalPrice > 0
          ? Math.round(((originalPrice - price) / originalPrice) * 100)
          : 0
      );
      const itemId = basic?.itemid || entry?.itemid;
      const shopId = basic?.shopid || entry?.shopid;
      const slug = encodeURIComponent(String(basic?.name || "produk").replace(/\s+/g, "-"));
      const productUrl = itemId && shopId
        ? `https://shopee.co.id/${slug}-i.${shopId}.${itemId}`
        : "";
      const imageHash = String(basic?.image || "").trim();

      return {
        id: `shopee_${itemId || Math.random().toString(36).slice(2, 9)}`,
        marketplace: "shopee",
        title: String(basic?.name || "").trim(),
        price,
        original_price: originalPrice,
        discount_percent: discount,
        shop_name: String(basic?.shop_name || "Shopee Seller").trim(),
        shop_location: String(basic?.shop_location || "").trim(),
        is_official: Boolean(basic?.is_official_shop || basic?.shopee_verified),
        url: productUrl,
        image_url: imageHash ? `https://down-id.img.susercontent.com/file/${imageHash}` : ""
      };
    })
    .filter((item) => item.title && item.price > 0 && item.url);
}
