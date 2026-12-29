"""100% Zero-AI Deterministic Product Matcher (4-Layer Hardened Pipeline)."""

import re
import statistics

from rapidfuzz import fuzz

from connectors.base import ProductCandidate

ANCHOR_MIN_RATIO = 0.40
ANCHOR_MAX_RATIO = 1.60
MIN_MATCH_SCORE = 0.65

# Trap keywords: accessories, used items, down payments, empty boxes
TRAP_KEYWORDS: set[str] = {
    "case", "casing", "softcase", "hardcase", "silicone", "silikon",
    "tempered", "hydrogel", "anti gores", "antigores", "screen protector",
    "kabel", "cable", "charger", "adaptor", "adapter", "strap", "tali",
    "eartips", "earpad", "busa", "cover", "pouch", "tas", "dompet",
    "dus", "kotak", "box only", "kardus", "dp", "down payment", "pelunasan",
    "bekas", "second", "seken", "preloved", "minus", "rusak", "kanibalan",
    "refill", "isi ulang", "sachet", "ecer", "eceran", "sample", "tester",
}

# Seller spam words stripped before fuzzy scoring
NOISE_WORDS: set[str] = {
    "promo", "flash", "sale", "termurah", "murah", "original", "ori", "resmi",
    "garansi", "cod", "bayar", "ditempat", "gratis", "ongkir", "free", "ready",
    "stock", "stok", "terlaris", "best", "seller", "diskon", "new", "terbaru",
    "jual", "bisa", "fast", "respon", "official", "store", "mall", "100",
}

# Regex for capacity/weight/quantity units (excluding multi-pack pcs handled by bundle guard)
SPEC_PATTERN = re.compile(
    r"\b(\d+(?:\.\d+)?)\s*(gb|tb|mb|ml|l|liter|g|gr|gram|kg|inch|in|cm|mm|w|watt|mah)\b",
    re.IGNORECASE,
)

# Regex for alphanumeric model codes (e.g., r50i, g304, s24, a55, xm5)
MODEL_CODE_PATTERN = re.compile(
    r"\b(?=[a-z0-9\-]*[a-z])(?=[a-z0-9\-]*\d)[a-z0-9\-]{2,15}\b",
    re.IGNORECASE,
)

# Variant suffixes that distinguish hardware tiers (e.g., R50i vs R50i NC, Pro vs Non-Pro)
VARIANT_SUFFIXES: set[str] = {
    "nc", "anc", "pro", "plus", "max", "ultra", "mini", "lite", "se", "fe", "ti", "super", "gt", "evo",
}

# Multi-pack / bundling patterns
BUNDLE_KEYWORDS_PATTERN = re.compile(
    r"\b(bundling|bundle|combo|twin\s*pack|buy\s*\d+\s*get\s*\d+|b1g1)\b",
    re.IGNORECASE,
)
BUNDLE_COUNT_PATTERNS = [
    re.compile(r"\b(\d+)\s*(?:pcs|pack|botol|kotak|box|sachet|buah)\b", re.IGNORECASE),
    re.compile(r"\b(?:isi|paket|set|pack\s*of)\s*(\d+)\b", re.IGNORECASE),
    re.compile(r"\b[x×]\s*(\d+)\b", re.IGNORECASE),
    re.compile(r"\b(\d+)\s*[x×]\b", re.IGNORECASE),
]


def _format_num(val: float) -> str:
    """Format float cleanly without trailing .0 when integer."""
    if abs(val - round(val)) < 1e-6:
        return str(int(round(val)))
    return f"{val:g}"


def normalize_text(text: str) -> str:
    """Normalize title by stripping brackets, punctuation, and seller noise words."""
    text = text.lower()
    text = re.sub(r"\[.*?\]|\(.*?\)|【.*?】", " ", text)
    text = re.sub(r"[^a-z0-9\s\.\-]", " ", text)
    tokens = [t for t in text.split() if t not in NOISE_WORDS]
    return " ".join(tokens)


def extract_specs(text: str) -> set[str]:
    """
    Extract and normalize unit specifications with equivalence conversion:
    - 1kg == 1000g
    - 1l / 1liter == 1000ml
    - 1tb == 1000gb
    """
    specs: set[str] = set()
    for raw_val, raw_unit in SPEC_PATTERN.findall(text.lower()):
        val = float(raw_val)
        unit = raw_unit.lower()

        if unit in ("gr", "gram", "g"):
            unit = "g"
        elif unit == "kg":
            val *= 1000.0
            unit = "g"
        elif unit in ("l", "liter"):
            val *= 1000.0
            unit = "ml"
        elif unit == "tb":
            val *= 1000.0
            unit = "gb"
        elif unit == "watt":
            unit = "w"
        elif unit == "in":
            unit = "inch"

        specs.add(f"{_format_num(val)}{unit}")
    return specs


def extract_model_codes(text: str) -> set[str]:
    """Extract alphanumeric model codes while excluding unit specifications and bundle tokens."""
    raw_unit_tokens = {
        f"{v.lower()}{u.lower()}" for v, u in SPEC_PATTERN.findall(text.lower())
    }
    raw_codes = {m.lower().replace("-", "") for m in MODEL_CODE_PATTERN.findall(text)}
    return {
        c for c in raw_codes
        if c not in raw_unit_tokens
        and not re.match(r"^\d+(?:pcs|pack|x)$", c)
        and not re.match(r"^x\d+$", c)
    }


def extract_variant_suffixes(text: str) -> set[str]:
    """Extract hardware variant tier suffixes (e.g., nc, pro, max, ultra, lite)."""
    tokens = set(re.findall(r"\b[a-z]+\b", text.lower()))
    return tokens.intersection(VARIANT_SUFFIXES)


def extract_bundle_info(text: str) -> tuple[bool, int]:
    """Detect whether a title represents a multi-pack or bundle and return item count."""
    has_bundle_kw = bool(BUNDLE_KEYWORDS_PATTERN.search(text))
    counts: list[int] = []
    for pattern in BUNDLE_COUNT_PATTERNS:
        for match in pattern.findall(text):
            n = int(match)
            if n >= 2:
                counts.append(n)

    if counts:
        return True, max(counts)
    if has_bundle_kw:
        return True, 2
    return False, 1


def has_bundle_mismatch(source_raw: str, candidate_raw: str) -> bool:
    """Reject if one product is single-unit and the other is a bundle/multi-pack, or counts differ."""
    src_is_bundle, src_count = extract_bundle_info(source_raw)
    cand_is_bundle, cand_count = extract_bundle_info(candidate_raw)

    if src_is_bundle != cand_is_bundle:
        return True
    if src_is_bundle and cand_is_bundle and src_count != cand_count:
        return True
    return False


def has_trap_mismatch(source_raw: str, candidate_raw: str) -> tuple[bool, str]:
    """Reject candidate if it contains trap keywords absent from the source title."""
    src_lower = source_raw.lower()
    cand_lower = candidate_raw.lower()

    for kw in TRAP_KEYWORDS:
        pattern = rf"\b{re.escape(kw)}\b"
        if re.search(pattern, cand_lower) and not re.search(pattern, src_lower):
            return True, f"Terdeteksi kata jebakan/aksesoris: '{kw}'"
    return False, ""


def resolve_anchor_price(candidates: list[ProductCandidate], current_price: int) -> int:
    """Use current_price as anchor; fallback to median candidate price when unavailable."""
    if current_price and current_price > 0:
        return current_price
    prices = [c.price for c in candidates if c.price > 0]
    if not prices:
        return 0
    return int(statistics.median(prices))


def filter_by_anchor_price(
    candidates: list[ProductCandidate],
    current_price: int,
) -> tuple[list[ProductCandidate], int]:
    """Filter out price outliers outside 40%-160% of the anchor price."""
    anchor = resolve_anchor_price(candidates, current_price)
    if anchor <= 0:
        return candidates, 0

    min_price = anchor * ANCHOR_MIN_RATIO
    max_price = anchor * ANCHOR_MAX_RATIO
    filtered = [c for c in candidates if min_price <= c.price <= max_price]
    return filtered, anchor


def match_products_with_telemetry(
    source_title: str,
    candidates: list[ProductCandidate],
    current_price: int = 0,
) -> tuple[list[ProductCandidate], int, dict[str, int]]:
    """
    Run full 4-Layer Deterministic Pipeline and return (matched, anchor_price, filter_stats).
    """
    stats: dict[str, int] = {
        "raw": len(candidates),
        "dropped_anchor": 0,
        "dropped_trap": 0,
        "dropped_spec": 0,
        "dropped_bundle": 0,
        "dropped_fuzzy": 0,
        "passed": 0,
    }

    if not candidates:
        return [], max(0, current_price), stats

    anchor_filtered, anchor_price = filter_by_anchor_price(candidates, current_price)
    stats["dropped_anchor"] = len(candidates) - len(anchor_filtered)

    src_norm = normalize_text(source_title)
    src_specs = extract_specs(source_title)
    src_models = extract_model_codes(source_title)
    src_variants = extract_variant_suffixes(source_title)

    matched: list[ProductCandidate] = []

    for cand in anchor_filtered:
        # Layer 2: Negative Keyword Gate
        is_trap, _trap_reason = has_trap_mismatch(source_title, cand.title)
        if is_trap:
            stats["dropped_trap"] += 1
            continue

        # Layer 2b: Multi-Pack / Bundle Guard
        if has_bundle_mismatch(source_title, cand.title):
            stats["dropped_bundle"] += 1
            continue

        # Layer 3a: Unit-equivalent spec conflict check
        cand_specs = extract_specs(cand.title)
        if src_specs and cand_specs and src_specs.isdisjoint(cand_specs):
            stats["dropped_spec"] += 1
            continue

        # Layer 3b: Variant tier suffix check (e.g., R50i vs R50i NC, 15 vs 15 Pro)
        cand_variants = extract_variant_suffixes(cand.title)
        if src_variants != cand_variants:
            stats["dropped_spec"] += 1
            continue

        # Layer 3c: Alphanumeric model code check (e.g., r50i vs a20i)
        cand_models = extract_model_codes(cand.title)
        model_bonus = 0.0
        if src_models:
            if src_models == cand_models:
                model_bonus = 0.25
            elif src_models.issubset(cand_models) and len(cand_models) == len(src_models):
                model_bonus = 0.25
            elif cand_models:
                stats["dropped_spec"] += 1
                continue

        # Layer 4: RapidFuzz Similarity + Price Proximity
        cand_norm = normalize_text(cand.title)
        token_set = fuzz.token_set_ratio(src_norm, cand_norm) / 100.0
        token_sort = fuzz.token_sort_ratio(src_norm, cand_norm) / 100.0
        text_score = (token_set * 0.65) + (token_sort * 0.35)

        price_bonus = 0.0
        if anchor_price > 0 and cand.price > 0:
            diff_ratio = abs(cand.price - anchor_price) / anchor_price
            price_bonus = max(0.0, 0.15 * (1.0 - diff_ratio))

        total_score = min(1.0, (text_score * 0.65) + model_bonus + price_bonus)

        if total_score >= MIN_MATCH_SCORE:
            cand.match_confidence = round(total_score, 2)
            cand.match_reason = (
                f"Skor teks {int(text_score * 100)}%"
                + (" + kode model cocok" if model_bonus > 0 else "")
            )
            matched.append(cand)
        else:
            stats["dropped_fuzzy"] += 1

    stats["passed"] = len(matched)
    return matched, anchor_price, stats


def match_products_deterministic(
    source_title: str,
    candidates: list[ProductCandidate],
    anchor_price: int = 0,
) -> list[ProductCandidate]:
    """Convenience wrapper returning only matched candidates (already anchor-filtered)."""
    matched, _anchor, _stats = match_products_with_telemetry(
        source_title=source_title,
        candidates=candidates,
        current_price=anchor_price,
    )
    return matched
