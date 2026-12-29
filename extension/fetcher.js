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
  return products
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

      const soldLabel = labels.find((l) => l.position === "ri_product_credibility" || /terjual/i.test(l.title || ""));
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
        rating: parseFloat(p.ratingAverage || p.rating || "0") || 0,
        review_count: Number(p.countReview) || 0,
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
        image_url: String(p.imageUrl || "").trim()
      };
    })
    .filter((item) => item.title && item.price > 0 && item.url);
}

/**
 * Search Tokopedia via GraphQL SearchProductV5Query (top 15 products, credentials: omit).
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
            ratingAverage
            countReview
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

  const root = await fetchGql("SearchProductV5Query", [
    {
      operationName: "SearchProductV5Query",
      variables: { params },
      query: gqlQuery
    }
  ]);

  const products = root?.data?.searchProductV5?.data?.products;
  if (!Array.isArray(products)) {
    console.warn("[CekHarga] Raw GQL Response:", root);
    const keys = root ? Object.keys(root).join(",") : "null";
    throw new Error(`GQL response tidak berisi products (keys: ${keys})`);
  }
  if (products.length === 0) {
    console.warn("[CekHarga] Raw GQL Response (0 products):", root);
    throw new Error("JSON kosong (0 produk dari Tokopedia)");
  }

  return mapSearchV5Products(products);
}

/**
 * On-demand PDP Layout & Hidden Intelligence fetcher (credentials: omit).
 * Extracts variants, stock, weight, preorder, wholesale, vouchers, shopLastOnline, shopProcessingTime.
 */
export async function fetchTokopediaProductDetail(productUrl) {
  const parsed = new URL(productUrl);
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length < 2) {
    throw new Error("URL produk Tokopedia tidak valid");
  }
  const [shopDomain, productKey] = segments;

  const gqlQuery = `
    query PDPGetLayoutQuery($shopDomain: String, $productKey: String, $layoutID: String, $apiVersion: Float) {
      pdpGetLayout(shopDomain: $shopDomain, productKey: $productKey, layoutID: $layoutID, apiVersion: $apiVersion) {
        name
        basicInfo {
          id: productID
          shopID
          shopName
          weight
          weightUnit
          isPreOrder
          txStats {
            countSold
            itemSoldFmt
            transactionSuccess
            transactionReject
          }
        }
        components {
          name
          type
          data {
            ... on ProductDetail {
              content {
                title
                subtitle
              }
            }
            ... on ProductVariant {
              variants {
                name
                option {
                  name
                  productID
                  price
                  stock {
                    stock
                  }
                }
              }
              children {
                productID
                productName
                price
                stock {
                  stock
                }
                optionName
              }
            }
            ... on ProductWholesale {
              wholesale {
                minQty
                price
              }
            }
          }
        }
      }
    }
  `;

  const root = await fetchGql("PDPGetLayoutQuery", [
    {
      operationName: "PDPGetLayoutQuery",
      variables: { shopDomain, productKey, layoutID: "", apiVersion: 1 },
      query: gqlQuery
    }
  ]);

  const layout = root?.data?.pdpGetLayout;
  if (!layout) {
    return {
      productId: "",
      txStats: {},
      variants: [],
      wholesale: [],
      weightGrams: 0,
      isPreOrder: false,
      preorderDuration: "",
      stock: null,
      shopLastOnline: "",
      shopProcessingTime: "",
      hasVoucher: false
    };
  }

  const basic = layout.basicInfo || {};
  const txStats = basic.txStats || {};
  const rawWeight = Number(basic.weight || 0);
  const weightUnit = String(basic.weightUnit || "GR").toLowerCase();
  const weightGrams = weightUnit.includes("kg") ? Math.round(rawWeight * 1000) : Math.round(rawWeight);

  const variants = [];
  const wholesale = [];
  let isPreOrder = Boolean(basic.isPreOrder);
  let preorderDuration = "";
  let shopLastOnline = "";
  let shopProcessingTime = "";
  let hasVoucher = false;
  let activeStock = null;

  const components = Array.isArray(layout.components) ? layout.components : [];
  for (const comp of components) {
    const compName = String(comp.name || comp.type || "").toLowerCase();
    const dataArr = Array.isArray(comp.data) ? comp.data : [];

    if (compName.includes("voucher") || compName.includes("promo")) {
      hasVoucher = true;
    }

    for (const d of dataArr) {
      if (Array.isArray(d.wholesale)) {
        for (const w of d.wholesale) {
          const minQty = Number(w.minQty || 0);
          const price = parseIdr(w.price);
          if (minQty >= 2 && price > 0) {
            wholesale.push({ minQty, price });
          }
        }
      }

      if (Array.isArray(d.content)) {
        for (const row of d.content) {
          const t = String(row.title || "").toLowerCase();
          const sub = String(row.subtitle || "").trim();
          if (t.includes("pre-order") || t.includes("preorder")) {
            isPreOrder = true;
            preorderDuration = sub || "Pre-Order";
          } else if (t.includes("online")) {
            shopLastOnline = sub;
          } else if (t.includes("proses") || t.includes("pesanan")) {
            shopProcessingTime = sub;
          }
        }
      }

      if (Array.isArray(d.children) && d.children.length > 0) {
        for (const child of d.children) {
          const stockNum = Number(child.stock?.stock ?? 0);
          if (activeStock === null && stockNum > 0) activeStock = stockNum;
          const optLabel = Array.isArray(child.optionName)
            ? child.optionName.join(" / ")
            : String(child.productName || "Varian");
          variants.push({
            productId: String(child.productID || ""),
            name: optLabel,
            price: parseIdr(child.price),
            stock: stockNum,
            isAvailable: stockNum > 0
          });
        }
      } else if (Array.isArray(d.variants)) {
        for (const vGroup of d.variants) {
          const opts = Array.isArray(vGroup.option) ? vGroup.option : [];
          for (const opt of opts) {
            const stockNum = Number(opt.stock?.stock ?? 0);
            if (activeStock === null && stockNum > 0) activeStock = stockNum;
            variants.push({
              productId: String(opt.productID || ""),
              name: String(opt.name || vGroup.name || "Varian"),
              price: parseIdr(opt.price),
              stock: stockNum,
              isAvailable: stockNum > 0
            });
          }
        }
      }
    }
  }

  return {
    productId: String(basic.id || ""),
    shopName: String(basic.shopName || ""),
    weightGrams,
    isPreOrder,
    preorderDuration: isPreOrder ? (preorderDuration || "Pre-Order") : "",
    stock: activeStock,
    shopLastOnline: shopLastOnline || "Aktif",
    shopProcessingTime: shopProcessingTime || "-",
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
 * On-demand Product Reviews & Rating Distribution (credentials: omit).
 */
export async function fetchTokopediaReviews(productId) {
  const pid = String(productId || "").replace(/^tokped_/, "");
  if (!pid) {
    return { ratingScore: 0, totalReviews: 0, distribution: {}, negativeReviews: [], positiveReviews: [] };
  }

  const ratingQuery = `
    query ProductRevGetProductRatingAndTopics($productID: String!) {
      productrevGetProductRatingAndTopics(productID: $productID) {
        ratingScore
        totalRatingCount
        ratingDistribution {
          rate
          count
        }
      }
    }
  `;

  const reviewListQuery = `
    query ProductRevGetProductReviewList($productID: String!, $page: Int!, $limit: Int!, $sortBy: String, $filterBy: String) {
      productrevGetProductReviewList(productID: $productID, page: $page, limit: $limit, sortBy: $sortBy, filterBy: $filterBy) {
        list {
          id
          message
          rating
          creationTime
          variantName
          user {
            name
          }
        }
      }
    }
  `;

  const [ratingRes, negRes, posRes] = await Promise.allSettled([
    fetchGql("productRatingAndTopics", [
      {
        operationName: "ProductRevGetProductRatingAndTopics",
        variables: { productID: pid },
        query: ratingQuery
      }
    ]),
    fetchGql("productReviewList", [
      {
        operationName: "ProductRevGetProductReviewList",
        variables: { productID: pid, page: 1, limit: 3, sortBy: "create_time_desc", filterBy: "rating=2,1" },
        query: reviewListQuery
      }
    ]),
    fetchGql("productReviewList", [
      {
        operationName: "ProductRevGetProductReviewList",
        variables: { productID: pid, page: 1, limit: 2, sortBy: "create_time_desc", filterBy: "rating=5" },
        query: reviewListQuery
      }
    ])
  ]);

  const ratingData = ratingRes.status === "fulfilled"
    ? ratingRes.value?.data?.productrevGetProductRatingAndTopics
    : null;

  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  if (Array.isArray(ratingData?.ratingDistribution)) {
    for (const d of ratingData.ratingDistribution) {
      const rate = Number(d.rate);
      if (rate >= 1 && rate <= 5) distribution[rate] = Number(d.count || 0);
    }
  }

  const mapReviewList = (res) => {
    if (res.status !== "fulfilled") return [];
    const list = res.value?.data?.productrevGetProductReviewList?.list;
    if (!Array.isArray(list)) return [];
    return list.map((r) => ({
      id: String(r.id || ""),
      rating: Number(r.rating || 0),
      message: String(r.message || "").trim(),
      variantName: String(r.variantName || "").trim(),
      userName: String(r.user?.name || "Pembeli").trim(),
      creationTime: String(r.creationTime || "")
    }));
  };

  return {
    ratingScore: parseFloat(ratingData?.ratingScore || "0") || 0,
    totalReviews: Number(ratingData?.totalRatingCount || 0),
    distribution,
    negativeReviews: mapReviewList(negRes),
    positiveReviews: mapReviewList(posRes)
  };
}
