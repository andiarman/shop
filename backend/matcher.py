"""100% Zero-AI Deterministic Product Matcher (4-Layer Pipeline)."""

import re
import statistics
from typing import List, Set, Tuple
from rapidfuzz import fuzz

from connectors.base import ProductCandidate

ANCHOR_MIN_RATIO = 0.40
ANCHOR_MAX_RATIO = 1.60
MIN_MATCH_SCORE = 0.65

# Trap keywords: accessories, used items, down payments, empty boxes
TRAP_KEYWORDS: Set[str] = {
    "case", "casing", "softcase", "hardcase", "silicone", "silikon",
    "tempered", "hydrogel", "anti gores", "antigores", "screen protector",
    "kabel", "cable", "charger", "adaptor", "adapter", "strap", "tali",
    "eartips", "earpad", "busa", "cover", "pouch", "tas", "dompet",
    "dus", "kotak", "box only", "kardus", "dp", "down payment", "pelunasan",
    "bekas", "second", "seken", "preloved", "minus", "rusak", "kanibalan",
    "refill", "isi ulang", "sachet", "ecer", "eceran", "sample", "tester",
}

# Seller spam words stripped before fuzzy scoring
NOISE_WORDS: Set[str] = {
    "promo", "flash", "sale", "termurah", "murah", "original", "ori", "resmi",
    "garansi", "cod", "bayar", "ditempat", "gratis", "ongkir", "free", "ready",
    "stock", "stok", "terlaris", "best", "seller", "diskon", "new", "terbaru",
    "jual", "bisa", "fast", "respon", "official", "store", "mall", "100",
}

# Regex for capacity/weight/quantity units (e.g., 128gb, 500ml, 250g, 2pcs, 1kg)
SPEC_PATTERN = re.compile(
    r"\b(\d+(?:\.\d+)?)\s*(gb|tb|mb|ml|l|liter|g|gr|gram|kg|pcs|pack|dus|box|inch|in|cm|mm|w|watt|mah)\b",
    re.IGNORECASE,
)

# Regex for alphanumeric model codes (e.g., r50i, g304, s24, a55, xm5)
MODEL_CODE_PATTERN = re.compile(
    r"\b(?=[a-z0-9\-]*[a-z])(?=[a-z0-9\-]*\d)[a-z0-9\-]{2,15}\b",
    re.IGNORECASE,
)


def normalize_text(text: str) -> str:
    """Normalize title by stripping brackets, punctuation, and seller noise words."""
    text = text.lower()
    text = re.sub(r"\[.*?\]|\(.*?\)|【.*?】", " ", text)
    text = re.sub(r"[^a-z0-9\s\.\-]", " ", text)
    tokens = [t for t in text.split() if t not in NOISE_WORDS]
    return " ".join(tokens)


def extract_specs(text: str) -> Set[str]:
    """Extract normalized unit specifications (e.g., '250gr' -> '250g')."""
    specs: Set[str] = set()
    for val, unit in SPEC_PATTERN.findall(text.lower()):
        unit = unit.lower()
        if unit in ("gr", "gram"):
            unit = "g"
        elif unit == "liter":
            unit = "l"
        elif unit == "watt":
            unit = "w"
        elif unit == "in":
            unit = "inch"
        specs.add(f"{val}{unit}")
    return specs


def extract_model_codes(text: str) -> Set[str]:
    """Extract alphanumeric model codes while excluding unit specifications."""
    specs = extract_specs(text)
    raw_codes = {m.lower().replace("-", "") for m in MODEL_CODE_PATTERN.findall(text)}
    return {c for c in raw_codes if c not in specs}


def has_trap_mismatch(source_raw: str, candidate_raw: str) -> Tuple[bool, str]:
    """Reject candidate if it contains trap keywords absent from the source title."""
    src_lower = source_raw.lower()
    cand_lower = candidate_raw.lower()

    for kw in TRAP_KEYWORDS:
        pattern = rf"\b{re.escape(kw)}\b"
        if re.search(pattern, cand_lower) and not re.search(pattern, src_lower):
            return True, f"Terdeteksi kata jebakan/aksesoris: '{kw}'"
    return False, ""


def resolve_anchor_price(candidates: List[ProductCandidate], current_price: int) -> int:
    """Use current_price as anchor; fallback to median candidate price when unavailable."""
    if current_price and current_price > 0:
        return current_price
    prices = [c.price for c in candidates if c.price > 0]
    if not prices:
        return 0
    return int(statistics.median(prices))


def filter_by_anchor_price(
    candidates: List[ProductCandidate],
    current_price: int,
) -> Tuple[List[ProductCandidate], int]:
    """Filter out price outliers outside 40%-160% of the anchor price."""
    anchor = resolve_anchor_price(candidates, current_price)
    if anchor <= 0:
        return candidates, 0

    min_price = anchor * ANCHOR_MIN_RATIO
    max_price = anchor * ANCHOR_MAX_RATIO
    filtered = [c for c in candidates if min_price <= c.price <= max_price]
    return filtered, anchor


def match_products_deterministic(
    source_title: str,
    candidates: List[ProductCandidate],
    anchor_price: int = 0,
) -> List[ProductCandidate]:
    """
    Match products 100% deterministically without AI APIs:
    1. Negative Keyword Gate (anti-accessory/used/DP)
    2. Spec & Model Code Conflict Check
    3. RapidFuzz Token Set/Sort + Price Proximity Scoring
    """
    if not candidates:
        return []

    src_norm = normalize_text(source_title)
    src_specs = extract_specs(source_title)
    src_models = extract_model_codes(source_title)

    matched: List[ProductCandidate] = []

    for cand in candidates:
        # Layer 1: Anti-accessory / trap gate
        is_trap, _trap_reason = has_trap_mismatch(source_title, cand.title)
        if is_trap:
            continue

        # Layer 2a: Spec conflict check (e.g., 128gb vs 256gb, 100ml vs 500ml)
        cand_specs = extract_specs(cand.title)
        if src_specs and cand_specs and src_specs.isdisjoint(cand_specs):
            continue

        # Layer 2b: Alphanumeric model code match (e.g., r50i, g304, s24)
        cand_models = extract_model_codes(cand.title)
        model_bonus = 0.0
        if src_models:
            if src_models.intersection(cand_models):
                model_bonus = 0.25
            elif cand_models:
                continue

        # Layer 3: RapidFuzz Similarity (0.0 - 1.0)
        cand_norm = normalize_text(cand.title)
        token_set = fuzz.token_set_ratio(src_norm, cand_norm) / 100.0
        token_sort = fuzz.token_sort_ratio(src_norm, cand_norm) / 100.0
        text_score = (token_set * 0.65) + (token_sort * 0.35)

        # Price proximity bonus (0.0 - 0.15)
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

    return matched
