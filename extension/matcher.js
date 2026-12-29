// CekHarga ID — Pure JS 4-Layer Zero-AI Deterministic Matcher (extension/matcher.js)

const ANCHOR_MIN_RATIO = 0.40;
const ANCHOR_MAX_RATIO = 1.60;
const MIN_MATCH_SCORE = 0.65;

const TRAP_KEYWORDS = new Set([
  "case", "casing", "softcase", "hardcase", "silicone", "silikon",
  "tempered", "hydrogel", "anti gores", "antigores", "screen protector",
  "kabel", "cable", "charger", "adaptor", "adapter", "strap", "tali",
  "eartips", "earpad", "busa", "cover", "pouch", "tas", "dompet",
  "dus", "kotak", "box only", "kardus", "dp", "down payment", "pelunasan",
  "bekas", "second", "seken", "preloved", "minus", "rusak", "kanibalan",
  "refill", "isi ulang", "sachet", "ecer", "eceran", "sample", "tester"
]);

const NOISE_WORDS = new Set([
  "promo", "flash", "sale", "termurah", "murah", "original", "ori", "resmi",
  "garansi", "cod", "bayar", "ditempat", "gratis", "ongkir", "free", "ready",
  "stock", "stok", "terlaris", "best", "seller", "diskon", "new", "terbaru",
  "jual", "bisa", "fast", "respon", "official", "store", "mall", "100"
]);

const VARIANT_SUFFIXES = new Set([
  "nc", "anc", "pro", "plus", "max", "ultra", "mini", "lite", "se", "fe", "ti", "super", "gt", "evo"
]);

const SPEC_REGEX = /\b(\d+(?:\.\d+)?)\s*(gb|tb|mb|ml|l|liter|g|gr|gram|kg|inch|in|cm|mm|w|watt|mah)\b/gi;
const MODEL_CODE_REGEX = /\b(?=[a-z0-9\-]*[a-z])(?=[a-z0-9\-]*\d)[a-z0-9\-]{2,15}\b/gi;
const BUNDLE_KW_REGEX = /\b(bundling|bundle|combo|twin\s*pack|buy\s*\d+\s*get\s*\d+|b1g1)\b/i;
const BUNDLE_COUNT_REGEXES = [
  /\b(\d+)\s*(?:pcs|pack|botol|kotak|box|sachet|buah)\b/gi,
  /\b(?:isi|paket|set|pack\s*of)\s*(\d+)\b/gi,
  /\b[x×]\s*(\d+)\b/gi,
  /\b(\d+)\s*[x×]\b/gi
];

function formatNum(val) {
  if (Math.abs(val - Math.round(val)) < 1e-6) {
    return String(Math.round(val));
  }
  return String(Number(val.toPrecision(6)));
}

export function normalizeText(text) {
  const cleaned = String(text || "")
    .toLowerCase()
    .replace(/\[.*?\]|\(.*?\)|【.*?】/g, " ")
    .replace(/[^a-z0-9\s.-]/g, " ");
  return cleaned
    .split(/\s+/)
    .filter((t) => t && !NOISE_WORDS.has(t))
    .join(" ");
}

export function extractSpecs(text) {
  const specs = new Set();
  const str = String(text || "").toLowerCase();
  SPEC_REGEX.lastIndex = 0;
  let match;
  while ((match = SPEC_REGEX.exec(str)) !== null) {
    let val = parseFloat(match[1]);
    let unit = match[2].toLowerCase();
    if (unit === "gr" || unit === "gram") {
      unit = "g";
    } else if (unit === "kg") {
      val *= 1000;
      unit = "g";
    } else if (unit === "l" || unit === "liter") {
      val *= 1000;
      unit = "ml";
    } else if (unit === "tb") {
      val *= 1000;
      unit = "gb";
    } else if (unit === "watt") {
      unit = "w";
    } else if (unit === "in") {
      unit = "inch";
    }
    specs.add(`${formatNum(val)}${unit}`);
  }
  return specs;
}

export function extractModelCodes(text) {
  const str = String(text || "").toLowerCase();
  const rawUnits = new Set();
  SPEC_REGEX.lastIndex = 0;
  let m;
  while ((m = SPEC_REGEX.exec(str)) !== null) {
    rawUnits.add(`${m[1].toLowerCase()}${m[2].toLowerCase()}`);
  }

  const codes = new Set();
  MODEL_CODE_REGEX.lastIndex = 0;
  while ((m = MODEL_CODE_REGEX.exec(str)) !== null) {
    const code = m[0].toLowerCase().replace(/-/g, "");
    if (!rawUnits.has(code) && !/^\d+(?:pcs|pack|x)$/.test(code) && !/^x\d+$/.test(code)) {
      codes.add(code);
    }
  }
  return codes;
}

export function extractVariantSuffixes(text) {
  const tokens = String(text || "").toLowerCase().match(/\b[a-z]+\b/g) || [];
  const result = new Set();
  for (const t of tokens) {
    if (VARIANT_SUFFIXES.has(t)) result.add(t);
  }
  return result;
}

function extractBundleInfo(text) {
  const str = String(text || "");
  const hasKw = BUNDLE_KW_REGEX.test(str);
  const counts = [];
  for (const regex of BUNDLE_COUNT_REGEXES) {
    regex.lastIndex = 0;
    let m;
    while ((m = regex.exec(str)) !== null) {
      const n = parseInt(m[1], 10);
      if (n >= 2) counts.push(n);
    }
  }
  if (counts.length > 0) return { isBundle: true, count: Math.max(...counts) };
  if (hasKw) return { isBundle: true, count: 2 };
  return { isBundle: false, count: 1 };
}

function hasBundleMismatch(sourceRaw, candidateRaw) {
  const src = extractBundleInfo(sourceRaw);
  const cand = extractBundleInfo(candidateRaw);
  if (src.isBundle !== cand.isBundle) return true;
  if (src.isBundle && cand.isBundle && src.count !== cand.count) return true;
  return false;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasTrapMismatch(sourceRaw, candidateRaw) {
  const srcLower = String(sourceRaw || "").toLowerCase();
  const candLower = String(candidateRaw || "").toLowerCase();
  for (const kw of TRAP_KEYWORDS) {
    const regex = new RegExp(`\\b${escapeRegex(kw)}\\b`, "i");
    if (regex.test(candLower) && !regex.test(srcLower)) {
      return true;
    }
  }
  return false;
}

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function setsDisjoint(a, b) {
  for (const item of a) {
    if (b.has(item)) return false;
  }
  return true;
}

/**
 * Pure JS Levenshtein similarity ratio [0..100].
 */
function levenshteinRatio(a, b) {
  if (a === b) return 100;
  const lenA = a.length;
  const lenB = b.length;
  if (lenA === 0 || lenB === 0) return 0;

  let prev = new Array(lenB + 1);
  let curr = new Array(lenB + 1);
  for (let j = 0; j <= lenB; j += 1) prev[j] = j;

  for (let i = 1; i <= lenA; i += 1) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j += 1) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  const dist = prev[lenB];
  return ((lenA + lenB - dist) / (lenA + lenB)) * 100;
}

export function tokenSortRatio(a, b) {
  const sortedA = String(a || "").split(/\s+/).filter(Boolean).sort().join(" ");
  const sortedB = String(b || "").split(/\s+/).filter(Boolean).sort().join(" ");
  return levenshteinRatio(sortedA, sortedB);
}

export function tokenSetRatio(a, b) {
  const setA = new Set(String(a || "").split(/\s+/).filter(Boolean));
  const setB = new Set(String(b || "").split(/\s+/).filter(Boolean));
  const intersection = [];
  const diffA = [];
  const diffB = [];

  for (const t of setA) {
    if (setB.has(t)) intersection.push(t);
    else diffA.push(t);
  }
  for (const t of setB) {
    if (!setA.has(t)) diffB.push(t);
  }

  intersection.sort();
  diffA.sort();
  diffB.sort();

  const sect = intersection.join(" ");
  const combA = [sect, ...diffA].filter(Boolean).join(" ");
  const combB = [sect, ...diffB].filter(Boolean).join(" ");

  return Math.max(
    levenshteinRatio(sect, combA),
    levenshteinRatio(sect, combB),
    levenshteinRatio(combA, combB)
  );
}

function resolveAnchorPrice(candidates, currentPrice) {
  if (currentPrice && currentPrice > 0) return currentPrice;
  const prices = candidates.map((c) => c.price).filter((p) => p > 0).sort((a, b) => a - b);
  if (prices.length === 0) return 0;
  const mid = Math.floor(prices.length / 2);
  return prices.length % 2 === 0
    ? Math.round((prices[mid - 1] + prices[mid]) / 2)
    : prices[mid];
}

/**
 * Run 4-Layer Zero-AI Deterministic Matcher and return { results, anchorPrice, filter_stats }.
 */
export function matchProductsWithTelemetry(sourceTitle, candidates, currentPrice = 0) {
  const stats = {
    raw: candidates.length,
    dropped_anchor: 0,
    dropped_trap: 0,
    dropped_spec: 0,
    dropped_bundle: 0,
    dropped_fuzzy: 0,
    passed: 0
  };

  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { results: [], anchorPrice: Math.max(0, currentPrice || 0), filter_stats: stats };
  }

  const anchorPrice = resolveAnchorPrice(candidates, currentPrice);
  let anchorFiltered = candidates;
  if (anchorPrice > 0) {
    const minP = anchorPrice * ANCHOR_MIN_RATIO;
    const maxP = anchorPrice * ANCHOR_MAX_RATIO;
    anchorFiltered = candidates.filter((c) => c.price >= minP && c.price <= maxP);
  }
  stats.dropped_anchor = candidates.length - anchorFiltered.length;

  const srcNorm = normalizeText(sourceTitle);
  const srcSpecs = extractSpecs(sourceTitle);
  const srcModels = extractModelCodes(sourceTitle);
  const srcVariants = extractVariantSuffixes(sourceTitle);

  const matched = [];

  for (const cand of anchorFiltered) {
    if (hasTrapMismatch(sourceTitle, cand.title)) {
      stats.dropped_trap += 1;
      continue;
    }

    if (hasBundleMismatch(sourceTitle, cand.title)) {
      stats.dropped_bundle += 1;
      continue;
    }

    const candSpecs = extractSpecs(cand.title);
    if (srcSpecs.size > 0 && candSpecs.size > 0 && setsDisjoint(srcSpecs, candSpecs)) {
      stats.dropped_spec += 1;
      continue;
    }

    const candVariants = extractVariantSuffixes(cand.title);
    if (!setsEqual(srcVariants, candVariants)) {
      stats.dropped_spec += 1;
      continue;
    }

    const candModels = extractModelCodes(cand.title);
    let modelBonus = 0;
    if (srcModels.size > 0) {
      if (setsEqual(srcModels, candModels)) {
        modelBonus = 0.25;
      } else if (candModels.size > 0) {
        stats.dropped_spec += 1;
        continue;
      }
    }

    const candNorm = normalizeText(cand.title);
    const tSet = tokenSetRatio(srcNorm, candNorm) / 100;
    const tSort = tokenSortRatio(srcNorm, candNorm) / 100;
    const textScore = (tSet * 0.65) + (tSort * 0.35);

    let priceBonus = 0;
    if (anchorPrice > 0 && cand.price > 0) {
      const diffRatio = Math.abs(cand.price - anchorPrice) / anchorPrice;
      priceBonus = Math.max(0, 0.15 * (1 - diffRatio));
    }

    const totalScore = Math.min(1, (textScore * 0.65) + modelBonus + priceBonus);
    if (totalScore >= MIN_MATCH_SCORE) {
      matched.push({
        ...cand,
        match_confidence: Math.round(totalScore * 100) / 100,
        match_reason: `Skor teks ${Math.round(textScore * 100)}%${modelBonus > 0 ? " + kode model cocok" : ""}`
      });
    } else {
      stats.dropped_fuzzy += 1;
    }
  }

  matched.sort((a, b) => a.price - b.price);
  stats.passed = matched.length;
  console.log("[CekHarga ID] filter_stats:", stats, { query: sourceTitle, anchorPrice });

  return { results: matched, anchorPrice, filter_stats: stats };
}

const COLOR_VARIANT_WORDS = new Set([
  "hitam", "putih", "biru", "merah", "hijau", "kuning", "abu", "silver", "gold",
  "pink", "ungu", "bening", "transparan", "black", "white", "blue", "red",
  "grey", "gray", "green", "matte", "glossy"
]);

/**
 * Relax overly specific query when initial search returns 0 matches:
 * 1) Strip color/finish words
 * 2) Trim 1-2 trailing non-spec/non-model words while keeping >= 2 core words
 */
export function relaxSearchQuery(cleanedQuery) {
  const words = String(cleanedQuery || "").trim().split(/\s+/).filter(Boolean);
  if (words.length <= 2) return words.join(" ");

  const withoutColors = words.filter((w) => !COLOR_VARIANT_WORDS.has(w.toLowerCase()));
  let relaxed = withoutColors.length >= 2 ? withoutColors : [...words];

  let trimmedCount = 0;
  while (relaxed.length > 3 && trimmedCount < 2) {
    const last = relaxed[relaxed.length - 1];
    const isModel = extractModelCodes(last).size > 0;
    const isSpec = extractSpecs(last).size > 0;
    if (isModel || isSpec) break;
    relaxed.pop();
    trimmedCount += 1;
  }

  return relaxed.join(" ");
}

export const RED_FLAG_KEYWORDS = [
  "rusak", "palsu", "kw", "beda", "salah kirim", "retur",
  "pecah", "tidak sesuai", "lama", "batal", "kosong"
];

/**
 * Deterministic Buyer Trust & Risk Analyzer (Zero-AI).
 * Evaluates negative review ratio (stars 1-2) and red-flag complaints.
 */
export function analyzeProductTrust(candidate, _detail, reviews) {
  const dist = reviews?.distribution || {};
  const star1 = Number(dist[1] || 0);
  const star2 = Number(dist[2] || 0);
  const totalFromDist = Object.values(dist).reduce((sum, n) => sum + Number(n || 0), 0);
  const totalReviews = Number(reviews?.totalReviews || totalFromDist || candidate?.review_count || 0);

  const negativeRatio = totalReviews > 0
    ? Math.round(((star1 + star2) / totalReviews) * 1000) / 10
    : 0;

  const negMessages = Array.isArray(reviews?.negativeReviews)
    ? reviews.negativeReviews.map((r) => String(r.message || "").toLowerCase()).join(" ")
    : "";

  const redFlagsFound = RED_FLAG_KEYWORDS.filter((kw) => negMessages.includes(kw));
  const rating = Number(reviews?.ratingScore || candidate?.rating || 0);
  const isTrustedTier = Boolean(candidate?.is_official || candidate?.is_pm_pro);

  let status = "warning";
  let label = "Perlu Cek Ulasan";

  if (negativeRatio > 8 || redFlagsFound.length >= 3) {
    status = "high_risk";
    label = "Risiko Tinggi";
  } else if (isTrustedTier && rating >= 4.7 && negativeRatio < 3 && redFlagsFound.length === 0) {
    status = "safe";
    label = "Aman / Terpercaya";
  } else if (negativeRatio < 3 && rating >= 4.7 && redFlagsFound.length <= 1) {
    status = "safe";
    label = "Aman / Terpercaya";
  }

  return {
    status,
    label,
    negativeRatio,
    totalReviews,
    redFlagsFound
  };
}

/**
 * Deterministic Hidden Risks & Perks Evaluator (Zero-Extra-Request).
 */
export function evaluateHiddenRisks(product, detail = null) {
  const warnings = [];
  const perks = [];

  const isPreOrder = Boolean(detail?.isPreOrder ?? product?.isPreOrder);
  const preorderDuration = String(detail?.preorderDuration || product?.preorderDuration || "").trim();
  if (isPreOrder) {
    warnings.push(preorderDuration && preorderDuration !== "PO" ? `PO ${preorderDuration}` : "Pre-Order");
  }

  const lastOnline = String(detail?.shopLastOnline || product?.shopLastOnline || "").toLowerCase();
  const daysMatch = lastOnline.match(/(\d+)\s*hari/);
  if (
    (daysMatch && parseInt(daysMatch[1], 10) > 7) ||
    lastOnline.includes("bulan") ||
    lastOnline.includes("tahun")
  ) {
    warnings.push("Toko Jarang Aktif");
  }

  const stock = detail?.stock ?? product?.stock;
  if (typeof stock === "number" && stock > 0 && stock <= 3) {
    warnings.push(`Stok Kritis (${stock})`);
  }

  const weightGrams = Number(detail?.weightGrams ?? product?.weightGrams ?? 0);
  if (weightGrams >= 2000) {
    const kg = (weightGrams / 1000).toFixed(1).replace(/\.0$/, "");
    warnings.push(`Berat ${kg} kg (Cek Ongkir)`);
  }

  const wholesale = Array.isArray(detail?.wholesale) && detail.wholesale.length > 0
    ? detail.wholesale
    : (Array.isArray(product?.wholesale) ? product.wholesale : []);

  if (wholesale.length > 0) {
    const best = wholesale[0];
    perks.push(`Grosir: Rp${Number(best.price).toLocaleString("id-ID")} (≥${best.minQty})`);
  } else if (product?.hasWholesaleLabel) {
    perks.push("Ada Harga Grosir");
  }

  if (detail?.hasVoucher || product?.hasVoucher) {
    perks.push("Ada Voucher Toko");
  }

  return { warnings, perks };
}
