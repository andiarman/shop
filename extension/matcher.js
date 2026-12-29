// @ts-check
// CekHarga ID — Pure JS 4-Layer Zero-AI Deterministic Matcher (extension/matcher.js)

import {
  BRAND_TYPO_MAP,
  BUYER_REDFLAG_WORDS,
  COUNTERFEIT_REGEXES,
  DEFECT_CONDITION_REGEXES,
  LEETSPEAK_BRAND_RULES,
  SCAM_SIGNAL_REGEXES
} from "./lexicon.js";

const ANCHOR_MIN_RATIO = 0.40;
const ANCHOR_MAX_RATIO = 1.60;
const MIN_MATCH_SCORE = 0.65;

const TRAP_KEYWORDS = new Set([
  "case", "casing", "softcase", "hardcase", "silicone", "silikon",
  "tempered", "hydrogel", "anti gores", "antigores", "screen protector",
  "kabel", "cable", "charger", "adaptor", "adapter", "strap", "tali",
  "eartips", "earpad", "busa", "cover", "pouch", "tas", "dompet",
  "dus", "kotak", "box only", "kardus", "dp", "down payment", "pelunasan",
  "rusak", "kanibalan",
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
export function matchProductsWithTelemetry(sourceTitle, candidates, currentPrice = 0, adsFiltered = 0) {
  const stats = {
    raw: candidates.length,
    ads_filtered: adsFiltered,
    dropped_anchor: 0,
    dropped_trap: 0,
    dropped_spec: 0,
    dropped_bundle: 0,
    dropped_fuzzy: 0,
    visual_matched: 0,
    passed: 0
  };

  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { results: [], anchorPrice: Math.max(0, currentPrice || 0), filter_stats: stats, grayZoneCandidates: [] };
  }

  const anchorPrice = resolveAnchorPrice(candidates, currentPrice);
  let anchorFiltered = candidates;
  if (anchorPrice > 0) {
    const minP = anchorPrice * ANCHOR_MIN_RATIO;
    const maxP = anchorPrice * ANCHOR_MAX_RATIO;
    anchorFiltered = candidates.filter((c) => c.price >= minP && c.price <= maxP);
  }
  stats.dropped_anchor = candidates.length - anchorFiltered.length;

  const { corrected: normalizedSourceTitle } = correctBrandTypos(sourceTitle);
  const srcNorm = normalizeText(normalizedSourceTitle);
  const srcSpecs = extractSpecs(normalizedSourceTitle);
  const srcModels = extractModelCodes(normalizedSourceTitle);
  const srcVariants = extractVariantSuffixes(normalizedSourceTitle);

  const matched = [];
  const grayZoneCandidates = [];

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
      if (textScore >= 0.45 && textScore <= 0.64 && cand.image_url && grayZoneCandidates.length < 5) {
        grayZoneCandidates.push({
          ...cand,
          _textScore: textScore,
          _totalScore: totalScore
        });
      }
    }
  }

  matched.sort((a, b) => a.price - b.price);
  stats.passed = matched.length;
  console.log("[CekHarga ID] filter_stats:", stats, { query: sourceTitle, anchorPrice });

  return { results: matched, anchorPrice, filter_stats: stats, grayZoneCandidates };
}

/**
 * Normalize brand typo, leetspeak, and keyword cloaking before searching and matching.
 */
export function correctBrandTypos(query) {
  const original = String(query || "").trim();
  if (!original) return { corrected: "", wasCorrected: false };

  let updated = original;
  for (const rule of LEETSPEAK_BRAND_RULES) {
    updated = updated.replace(rule.pattern, rule.replacement);
  }
  updated = updated.replace(/\bip\s+(\d{1,2})\b/gi, "iphone $1");
  updated = updated
    .split(/\s+/)
    .map((token) => {
      const low = token.toLowerCase();
      return BRAND_TYPO_MAP[low] || token;
    })
    .join(" ");

  return {
    corrected: updated,
    wasCorrected: updated.toLowerCase() !== original.toLowerCase()
  };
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

export const RED_FLAG_KEYWORDS = BUYER_REDFLAG_WORDS;

const UNRELATED_CATEGORY_NOUNS = [
  "masker", "baju", "kaos", "celana", "makanan", "mainan",
  "plastik", "botol", "jilbab", "hijab", "kue", "snack"
];

const TITLE_STOPWORDS = new Set([
  "original", "ori", "resmi", "murah", "baru", "promo", "garansi",
  "diskon", "termurah", "terlaris", "untuk", "dengan", "yang", "dan"
]);

const BAIT_VARIANT_WORDS = [
  "bubble", "buble", "packing", "kardus", "dus", "box", "kabel",
  "charger", "extra", "tambahan", "garansi", "tanpa", "unit only"
];

function detectRecycledListing(title, reviews) {
  const allReviews = [
    ...(Array.isArray(reviews?.negativeReviews) ? reviews.negativeReviews : []),
    ...(Array.isArray(reviews?.positiveReviews) ? reviews.positiveReviews : [])
  ];
  if (allReviews.length === 0) return { isRecycled: false, reason: "" };

  const titleLower = String(title || "").toLowerCase();
  const coreKeywords = titleLower
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !TITLE_STOPWORDS.has(w));

  const combinedText = allReviews.map((r) => String(r.message || "").toLowerCase()).join(" ");
  for (const noun of UNRELATED_CATEGORY_NOUNS) {
    const nounRegex = new RegExp(`\\b${noun}\\b`, "i");
    if (nounRegex.test(combinedText) && !nounRegex.test(titleLower)) {
      return {
        isRecycled: true,
        reason: `Ulasan lama tidak cocok dengan judul produk saat ini (menyebut '${noun}')`
      };
    }
  }

  const longReviews = allReviews.filter((r) => String(r.message || "").trim().length > 20);
  if (longReviews.length >= 5 && coreKeywords.length > 0) {
    const anyMatch = longReviews.some((r) => {
      const msg = String(r.message || "").toLowerCase();
      return coreKeywords.some((kw) => msg.includes(kw));
    });
    if (!anyMatch) {
      return {
        isRecycled: true,
        reason: "Ulasan lama tidak cocok dengan judul produk saat ini"
      };
    }
  }

  return { isRecycled: false, reason: "" };
}

/**
 * Deterministic Buyer Trust & Risk Analyzer (Zero-AI).
 * Evaluates negative review ratio, red-flag complaints, and recycled/hijacked listings.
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
  const recycled = detectRecycledListing(candidate?.title || "", reviews);

  let status = "warning";
  let label = "Perlu Cek Ulasan";

  if (recycled.isRecycled || negativeRatio > 8 || redFlagsFound.length >= 3) {
    status = "high_risk";
    label = recycled.isRecycled ? "Indikasi Produk Daur Ulang" : "Risiko Tinggi";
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
    redFlagsFound,
    isRecycledListing: recycled.isRecycled,
    recycledReason: recycled.reason
  };
}

/**
 * Analyze listing title, shop name, variants, and reviews against Tokopedia market lexicon.
 * Returns severity-tagged flags: critical (red), warning (orange), info (blue).
 * @param {any} product
 * @param {any} [detail=null]
 * @param {any} [reviews=null]
 * @returns {Array<{ severity: "critical" | "warning" | "info", label: string, detail: string, kind: string }>}
 */
export function analyzeListingLanguage(product, detail = null, reviews = null) {
  /** @type {Array<{ severity: "critical" | "warning" | "info", label: string, detail: string, kind: string }>} */
  const flags = [];
  const seenLabels = new Set();
  const addFlag = (severity, label, detailText, kind) => {
    if (seenLabels.has(label)) return;
    seenLabels.add(label);
    flags.push({ severity, label, detail: detailText, kind });
  };

  const title = String(product?.title || product?.name || "");
  const shopName = String(product?.shop_name || "");
  const variantText = Array.isArray(detail?.variants)
    ? detail.variants.map((v) => String(v.name || "")).join(" ")
    : "";
  const combinedListingText = `${title} ${shopName} ${variantText}`.trim();

  const negReviewText = Array.isArray(reviews?.negativeReviews)
    ? reviews.negativeReviews.map((r) => String(r.message || "")).join(" ")
    : "";

  for (const rule of SCAM_SIGNAL_REGEXES) {
    if (rule.pattern.test(combinedListingText) || (rule.kind === "off_platform" && rule.pattern.test(negReviewText))) {
      if (rule.kind === "box_dp") {
        addFlag("critical", "Hanya Dus / DP", rule.label, "scam_box_dp");
      } else {
        addFlag("critical", "Indikasi Penipuan / Kontak Luar", rule.label, "scam_contact");
      }
    }
  }

  for (const rule of COUNTERFEIT_REGEXES) {
    if (rule.pattern.test(combinedListingText)) {
      addFlag("critical", "Indikasi Non-Ori / KW", rule.label, "counterfeit");
      break;
    }
  }

  if (/\b(?:kw|kawew?|palsu|nggak\s*ori|abal-abal)\b/i.test(negReviewText)) {
    addFlag("critical", "Indikasi Non-Ori / KW", "Keluhan pembeli di ulasan", "counterfeit");
  }

  for (const rule of DEFECT_CONDITION_REGEXES) {
    if (rule.pattern.test(combinedListingText)) {
      if (rule.category === "defect") {
        addFlag("warning", "Barang Bekas / Minus / Batangan", rule.label, "defect");
      } else {
        addFlag("warning", "Ex-Inter / Bypass / Refurbish", rule.label, "refurb_inter");
      }
    }
  }

  const typoCheck = correctBrandTypos(title);
  if (typoCheck.wasCorrected) {
    addFlag("info", "Koreksi Typo Merek", `Terdeteksi plesetan -> ${typoCheck.corrected}`, "brand_typo");
  }

  return flags;
}

/**
 * Deterministic Hidden Risks & Perks Evaluator (Zero-Extra-Request).
 */
export function evaluateHiddenRisks(product, detail = null) {
  const warnings = [];
  const perks = [];
  const baitVariantNames = [];

  const variants = Array.isArray(detail?.variants) ? detail.variants : [];
  const available = variants.filter((v) => v.isAvailable && v.price > 0);
  if (available.length >= 2) {
    const prices = available.map((v) => v.price);
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    const titleLower = String(product?.title || "").toLowerCase();

    let hasBait = minP > 0 && (maxP / minP > 3);
    const cheapestVar = available.find((v) => v.price === minP);
    if (cheapestVar) {
      const vLow = String(cheapestVar.name || "").toLowerCase();
      for (const bw of BAIT_VARIANT_WORDS) {
        if (vLow.includes(bw) && !titleLower.includes(bw)) {
          hasBait = true;
          baitVariantNames.push(cheapestVar.name);
          break;
        }
      }
    }
    if (hasBait) {
      for (const v of available) {
        const vLow = String(v.name || "").toLowerCase();
        if (BAIT_VARIANT_WORDS.some((bw) => vLow.includes(bw) && !titleLower.includes(bw))) {
          if (!baitVariantNames.includes(v.name)) baitVariantNames.push(v.name);
        }
      }
      warnings.push("Varian Umpan (Cek Harga Asli)");
    }
  }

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

  return { warnings, perks, baitVariantNames };
}

function quantile(sorted, q) {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

/**
 * Statistical Price Anomaly Detector (IQR & Z-Score) combining history + market candidates.
 */
export function detectPriceAnomaly(currentPrice, historyPoints = [], candidatePrices = []) {
  const numericCurrent = Number(currentPrice) || 0;
  const pool = [...historyPoints, ...candidatePrices]
    .map((p) => Number(p) || 0)
    .filter((p) => p > 0)
    .sort((a, b) => a - b);

  if (numericCurrent <= 0 || pool.length < 3) {
    return {
      status: "fair",
      label: "Data Terbatas",
      q1: numericCurrent,
      median: numericCurrent,
      q3: numericCurrent,
      iqr: 0,
      zScore: 0
    };
  }

  const q1 = quantile(pool, 0.25);
  const median = quantile(pool, 0.5);
  const q3 = quantile(pool, 0.75);
  const iqr = q3 - q1;

  const mean = pool.reduce((s, v) => s + v, 0) / pool.length;
  const variance = pool.reduce((s, v) => s + (v - mean) ** 2, 0) / pool.length;
  const stdDev = Math.sqrt(variance);
  const zScore = stdDev > 0 ? Math.round(((numericCurrent - mean) / stdDev) * 100) / 100 : 0;

  let status = "fair";
  let label = "Harga Wajar Pasar";

  if (numericCurrent < q1 - 0.5 * iqr || (iqr === 0 && numericCurrent < median * 0.9)) {
    status = "cheapest_anomaly";
    label = "Anomali Termurah";
  } else if (numericCurrent > q3 + 0.5 * iqr || (iqr === 0 && numericCurrent > median * 1.15)) {
    status = "overpriced_anomaly";
    label = "Kemahalan / Promo Semu";
  }

  return {
    status,
    label,
    q1: Math.round(q1),
    median: Math.round(median),
    q3: Math.round(q3),
    iqr: Math.round(iqr),
    zScore
  };
}
