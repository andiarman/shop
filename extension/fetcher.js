// CekHarga ID — Tokopedia Safe Fetcher (extension/fetcher.js)
// Uses credentials: "omit" to isolate user login cookies + Zero-Extra-Request hidden field extraction

const FETCH_TIMEOUT_MS = 8000;

export function parseIdr(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  const digits = String(value || "").replace(/[^\d]/g, "");
  const num = parseInt(digits, 10);
  return Number.isFinite(num) ? num : 0;
}

export function parseSoldCount(soldText) {
  const str = String(soldText || "").toLowerCase();
  const rbMatch = str.match(/([\d.,]+)\s*rb/);
  if (rbMatch) {
    return Math.round(parseFloat(rbMatch[1].replace(",", ".")) * 1000) || 0;
  }
  const numMatch = str.match(/(\d+)/);
  return numMatch ? parseInt(numMatch[1], 10) : 0;
}

async function fetchGql(operationName, bodyPayload) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(`https://gql.tokopedia.com/graphql/${operationName}`, {
      method: "POST",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "x-source": "tokopedia-lite",
        "x-device": "desktop"
      },
      body: JSON.stringify(bodyPayload),
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const json = await response.json();
    const root = Array.isArray(json) ? json[0] : json;
    if (Array.isArray(root?.errors) && root.errors.length > 0) {
      console.warn("[CekHarga] Raw GQL Errors:", json);
      const errMsg = root.errors.map((e) => e.message || JSON.stringify(e)).join("; ");
      throw new Error(`GraphQL Error: ${errMsg}`);
    }
    return root;
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("Timeout (8s)");
    }
    throw err;
  } finally {
    clearTimeout(timerId);
  }
}

export function mapSearchV5Products(products) {
  let adsFiltered = 0;
  const organic = products.filter((p) => {
    const isAd = Boolean(p?.ads?.id || p?.ads?.productClickURL);
    if (isAd) adsFiltered += 1;
    return !isAd;
  });

  const items = organic
    .slice(0, 15)
    .map((p) => {
      const price = parseIdr(p.price?.number ?? p.price?.text ?? p.price);
      const originalPrice = parseIdr(p.price?.original) || price;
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
        original_price: originalPrice,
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
        image_url: String(p.mediaURL?.image || p.imageUrl || "").trim()
      };
    })
    .filter((item) => item.title && item.price > 0 && item.url);

  return { items, adsFiltered };
}

/**
 * Search Tokopedia via GraphQL SearchProductV5Query (returns { items, adsFiltered }, credentials: omit).
 * Supports optional { categoryId, condition } with automatic fallback if filtered search yields < 3 items.
 */
export async function searchTokopediaWithMeta(query, options = {}) {
  const gqlQuery = `
    query SearchProductV5Query($params: String!) {
      searchProductV5(params: $params) {
        data {
          products {
            id
            name
            url
            rating
            ads {
              id
              productClickURL
            }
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
            labelGroups {
              position
              title
              type
            }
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
    const root = await fetchGql("SearchProductV5Query", [
      {
        operationName: "SearchProductV5Query",
        variables: { params },
        query: gqlQuery
      }
    ]);
    const products = root?.data?.searchProductV5?.data?.products;
    return { root, products };
  };

  const categoryId = options?.categoryId ? String(options.categoryId).trim() : "";
  const condition = options?.condition ? String(options.condition).trim() : "";

  let { root, products } = await runSearch(categoryId, condition);
  let usedCategoryFilter = Boolean(categoryId);

  if ((categoryId || condition) && (!Array.isArray(products) || products.length < 3)) {
    const fallback = await runSearch("", "");
    if (Array.isArray(fallback.products) && fallback.products.length > (products?.length || 0)) {
      root = fallback.root;
      products = fallback.products;
      usedCategoryFilter = false;
    }
  }

  if (!Array.isArray(products)) {
    console.warn("[CekHarga] Raw GQL Response:", root);
    const keys = root ? Object.keys(root).join(",") : "null";
    throw new Error(`GQL response tidak berisi products (keys: ${keys})`);
  }
  if (products.length === 0) {
    console.warn("[CekHarga] Raw GQL Response (0 products):", root);
    throw new Error("JSON kosong (0 produk dari Tokopedia)");
  }

  const mapped = mapSearchV5Products(products);
  return { ...mapped, usedCategoryFilter };
}

/**
 * Search Tokopedia via GraphQL SearchProductV5Query (top 15 organic products, credentials: omit).
 */
export async function searchTokopedia(query) {
  const { items } = await searchTokopediaWithMeta(query);
  return items;
}

/**
 * Parse Tokopedia PDP SSR HTML window.__cache for variants, weight, preorder, and txStats.
 */
export function parsePdpHtmlCache(html) {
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
  let preorderDuration = "";
  let shopLastOnline = "Aktif";
  let shopProcessingTime = "-";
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
        const wPrice = parseIdr(w.price);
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
        productId: String(v.productID || ""),
        name: optLabel,
        price: parseIdr(v.price || v.priceFmt),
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
    shopName: String(basic?.shopName || ""),
    weightGrams,
    isPreOrder,
    preorderDuration: isPreOrder ? (preorderDuration || "Pre-Order") : "",
    stock: activeStock,
    shopLastOnline,
    shopProcessingTime,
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

/**
 * On-demand PDP Layout & Hidden Intelligence fetcher via SSR HTML __cache (credentials: omit).
 */
export async function fetchTokopediaProductDetail(productUrl) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(productUrl, {
      method: "GET",
      credentials: "omit",
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const html = await res.text();
    const parsed = parsePdpHtmlCache(html);
    if (parsed) return parsed;
  } catch (err) {
    if (err && err.name === "AbortError") throw new Error("Timeout (8s)");
  } finally {
    clearTimeout(timerId);
  }

  return {
    productId: "",
    txStats: {},
    variants: [],
    wholesale: [],
    weightGrams: 0,
    isPreOrder: false,
    preorderDuration: "",
    stock: null,
    shopLastOnline: "Aktif",
    shopProcessingTime: "-",
    hasVoucher: false
  };
}

/**
 * On-demand Product Reviews & Rating Distribution (verified 2026 schemas, credentials: omit).
 */
export async function fetchTokopediaReviews(productId) {
  const pid = String(productId || "").replace(/^tokped_/, "");
  if (!pid) {
    return { ratingScore: 0, totalReviews: 0, distribution: {}, negativeReviews: [], positiveReviews: [] };
  }

  const ratingQuery = `
    query productRatingAndTopics($productID: String!) {
      productrevGetProductRatingAndTopics(productID: $productID) {
        rating {
          ratingScore
          totalRating
          detail {
            rate
            totalReviews
          }
        }
      }
    }
  `;

  const reviewListQuery = `
    query productReviewList($productID: String!, $page: Int!, $limit: Int!, $sortBy: String!, $filterBy: String!) {
      productrevGetProductReviewList(productID: $productID, page: $page, limit: $limit, sortBy: $sortBy, filterBy: $filterBy) {
        list {
          feedbackID
          message
          productRating
          variantName
          user {
            fullName
          }
        }
      }
    }
  `;

  const [ratingRes, negRes, posRes] = await Promise.allSettled([
    fetchGql("productRatingAndTopics", [
      {
        operationName: "productRatingAndTopics",
        variables: { productID: pid },
        query: ratingQuery
      }
    ]),
    fetchGql("productReviewList", [
      {
        operationName: "productReviewList",
        variables: { productID: pid, page: 1, limit: 3, sortBy: "create_time_desc", filterBy: "rating=2,1" },
        query: reviewListQuery
      }
    ]),
    fetchGql("productReviewList", [
      {
        operationName: "productReviewList",
        variables: { productID: pid, page: 1, limit: 2, sortBy: "create_time_desc", filterBy: "rating=5" },
        query: reviewListQuery
      }
    ])
  ]);

  const ratingData = ratingRes.status === "fulfilled"
    ? ratingRes.value?.data?.productrevGetProductRatingAndTopics?.rating
    : null;

  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  if (Array.isArray(ratingData?.detail)) {
    for (const d of ratingData.detail) {
      const rate = Number(d.rate);
      if (rate >= 1 && rate <= 5) distribution[rate] = Number(d.totalReviews || 0);
    }
  }

  const mapReviewList = (res) => {
    if (res.status !== "fulfilled") return [];
    const list = res.value?.data?.productrevGetProductReviewList?.list;
    if (!Array.isArray(list)) return [];
    return list.map((r) => ({
      id: String(r.feedbackID || ""),
      rating: Number(r.productRating || 0),
      message: String(r.message || "").trim(),
      variantName: String(r.variantName || "").trim(),
      userName: String(r.user?.fullName || "Pembeli").trim()
    }));
  };

  return {
    ratingScore: parseFloat(ratingData?.ratingScore || "0") || 0,
    totalReviews: Number(ratingData?.totalRating || 0),
    distribution,
    negativeReviews: mapReviewList(negRes),
    positiveReviews: mapReviewList(posRes)
  };
}
