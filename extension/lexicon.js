// @ts-check
// CekHarga ID — Tokopedia Marketplace Linguistics & Anti-Fraud Lexicon (extension/lexicon.js)
// 100% Zero-AI API deterministic dictionary derived from live Tokopedia field research.

/**
 * Brand typo, phonetic obfuscation, and cloaking map.
 * @type {Record<string, string>}
 */
export const BRAND_TYPO_MAP = {
  iped: "ipad",
  ipon: "iphone",
  ipong: "iphone",
  appleiphone: "apple iphone",
  aple: "apple",
  samsul: "samsung",
  samzung: "samsung",
  macbuk: "macbook",
  mekbuk: "macbook",
  mcbk: "macbook",
  siomi: "xiaomi",
  somi: "xiaomi",
  xomi: "xiaomi",
  lenopo: "lenovo",
  logitek: "logitech",
  airpod: "airpods",
  erpod: "airpods",
  compas: "compass",
  bypas: "bypass",
  permium: "premium",
  onli: "only",
  hengset: "headset",
  blurtooth: "bluetooth",
  wileress: "wireless",
  wirelles: "wireless",
  transfaran: "transparan"
};

/**
 * Leetspeak normalization rules applied in brand/quality token context.
 * @type {Array<{ pattern: RegExp, replacement: string }>}
 */
export const LEETSPEAK_BRAND_RULES = [
  { pattern: /\b0ri(ginal)?\b/gi, replacement: "ori$1" },
  { pattern: /\bor1(ginal)?\b/gi, replacement: "ori$1" },
  { pattern: /\bairp0ds?\b/gi, replacement: "airpods" },
  { pattern: /\ba1rp0ds?\b/gi, replacement: "airpods" },
  { pattern: /\biph0n[e3]\b/gi, replacement: "iphone" },
  { pattern: /\b1ph0n[e3]\b/gi, replacement: "iphone" },
  { pattern: /\bs4msung\b/gi, replacement: "samsung" },
  { pattern: /\bx1a0m1\b/gi, replacement: "xiaomi" },
  { pattern: /\bi\s+p\s+h\s+o\s+n\s+e\b/gi, replacement: "iphone" },
  { pattern: /\ba\s+i\s+r\s+p\s+o\s+d\s+s?\b/gi, replacement: "airpods" },
  { pattern: /\bs\s+a\s+m\s+s\s+u\s+n\s+g\b/gi, replacement: "samsung" },
  { pattern: /\bc\s+o\s+m\s+p\s+a\s+s\s+s\b/gi, replacement: "compass" }
];

/**
 * Euphemisms and slang for counterfeit / non-original / replica goods.
 * @type {Array<{ label: string, pattern: RegExp }>}
 */
export const COUNTERFEIT_REGEXES = [
  { label: "OEM", pattern: /\boem\b/i },
  { label: "Grade Ori", pattern: /\bgrade\s*ori\b/i },
  { label: "Mirror 1:1", pattern: /\bmirror(?:\s*1\s*:\s*1)?\b/i },
  { label: "1:1 Replica", pattern: /\b1\s*:\s*1(?:\s*(?:replica|replika|copy))?\b/i },
  { label: "Supercopy", pattern: /\bsuper\s*copy\b/i },
  { label: "Premium Quality", pattern: /\b(?:premium|import)\s*quality\b/i },
  { label: "HDC / Clone", pattern: /\b(?:hdc|clone)\b/i },
  { label: "KW / Replika", pattern: /\b(?:kw\s*super|kw\s*\d*|kawew?|replika|replica|kualitas\s*pabrik|non\s*resmi)\b/i },
  { label: "Clone TWS", pattern: /\b(?:inpods|ultrapods|pop\s*up\s*animation)\b/i }
];

/**
 * Slang for used, defective, incomplete, locked, or refurbished units.
 * @type {Array<{ label: string, pattern: RegExp, category: "defect" | "refurb_inter" }>}
 */
export const DEFECT_CONDITION_REGEXES = [
  { label: "Batangan / Unit Only", pattern: /\b(?:batangan|unit\s*only|cabutan|copotan)\b/i, category: "defect" },
  { label: "Ada Minus / Cacat", pattern: /\b(?:minus|shadow|whitespot|white\s*spot|dead\s*pixel|deadpixel|green\s*line|greenline|matot|mati\s*total|kanibalan|terkunci|simlock|notif\s*komponen|truetone\s*off|face\s*id\s*off)\b/i, category: "defect" },
  { label: "Second / Preloved", pattern: /\b(?:bekas|second|seken|2nd|scnd|preloved)\b/i, category: "defect" },
  { label: "WiFi Only / IMEI Blokir", pattern: /\b(?:wifi\s*only|wifi\s*onli|imei\s*blokir|smartfren\s*only)\b/i, category: "refurb_inter" },
  { label: "Bypass", pattern: /\b(?:bypass|bypas)\b/i, category: "refurb_inter" },
  { label: "Ex-Inter / Refurbish", pattern: /\b(?:ex\s*inter|ex\s*display|refurbish(?:ed)?|rekondisi|repack|sentinel\s*100)\b/i, category: "refurb_inter" }
];

/**
 * Scam, off-platform transaction, box-only, and extreme no-complaint signals.
 * @type {Array<{ label: string, pattern: RegExp, kind: "off_platform" | "box_dp" | "no_liability" }>}
 */
export const SCAM_SIGNAL_REGEXES = [
  { label: "Kontak WA / Luar Tokopedia", pattern: /(?:08\d{2}[\d\s.-]{6,}|wa\.me\/\d+|chat\s*wa\b|tf\s*langsung|transfer\s*langsung|harga\s*khusus\s*wa|order\s*via\s*wa|bayar\s*di\s*luar)/i, kind: "off_platform" },
  { label: "Hanya Dus / DP", pattern: /\b(?:hanya\s*dus|kotak\s*saja|box\s*only|dus\s*only|kardus\s*saja|paperbag|down\s*payment|pelunasan|link\s*khusus)\b/i, kind: "box_dp" },
  { label: "No Komplain / Random", pattern: /\b(?:no\s*komplain|no\s*retur|no\s*refund|kirim\s*random|merk\s*random|beli\s*=\s*setuju)\b/i, kind: "no_liability" }
];

/**
 * Indonesian buyer red-flag vocabulary in 1-2 star reviews.
 * @type {string[]}
 */
export const BUYER_REDFLAG_WORDS = [
  "rusak",
  "palsu",
  "kw",
  "kawe",
  "kawew",
  "beda",
  "beda jauh",
  "salah kirim",
  "retur",
  "pecah",
  "patah",
  "tidak sesuai",
  "gak sesuai",
  "nggak ori",
  "lama",
  "lama banget",
  "batal",
  "kosong",
  "zonk",
  "abal-abal",
  "tipu",
  "penipu",
  "barang bekas",
  "segel kebuka",
  "kurang",
  "mati",
  "lemot",
  "gak respon",
  "di luar"
];
