"""Anchor-Price Outlier Filter (40%-160%) and Single-Shot Batch AI Product Matcher."""

import logging
import statistics
from google import genai
from google.genai import types
from pydantic import BaseModel, Field

from config import Settings
from connectors.base import ProductCandidate

logger = logging.getLogger("cekharga.ai_matcher")

MAX_BATCH_CANDIDATES = 15
ANCHOR_MIN_RATIO = 0.40
ANCHOR_MAX_RATIO = 1.60


class CandidateMatchDecision(BaseModel):
    """Structured decision for a single candidate product."""

    id: str = Field(description="Exact candidate ID from input list.")
    is_identical: bool = Field(
        description="True only if the candidate is the exact same main product, not an accessory, case, tempered glass, empty box/dus, or DP/preorder."
    )
    confidence: float = Field(ge=0.0, le=1.0, description="Confidence score between 0.0 and 1.0.")
    reason: str = Field(description="Short explanation in Indonesian.")


class BatchMatchOutput(BaseModel):
    """Structured JSON output for single-shot batch product matching."""

    decisions: list[CandidateMatchDecision] = Field(
        description="Match evaluation for every candidate ID provided."
    )


def resolve_anchor_price(candidates: list[ProductCandidate], current_price: int) -> int:
    """Use current_price as primary anchor; fallback to median candidate price if unavailable."""
    if current_price > 0:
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
    anchor_price = resolve_anchor_price(candidates, current_price)
    if anchor_price <= 0 or not candidates:
        return candidates, anchor_price

    min_price = int(anchor_price * ANCHOR_MIN_RATIO)
    max_price = int(anchor_price * ANCHOR_MAX_RATIO)

    filtered = [
        item for item in candidates
        if min_price <= item.price <= max_price
    ]
    return filtered, anchor_price


async def match_products_batch(
    source_title: str,
    candidates: list[ProductCandidate],
    settings: Settings,
) -> list[ProductCandidate]:
    """Evaluate up to 15 candidates in a single-shot LLM call with Structured JSON Output."""
    if not candidates:
        return []

    batch = sorted(candidates, key=lambda item: item.price)[:MAX_BATCH_CANDIDATES]

    if not settings.gemini_api_key:
        logger.info("GEMINI_API_KEY not set; returning anchor-filtered candidates without LLM call.")
        for item in batch:
            item.match_confidence = 0.85
            item.match_reason = "Lolos Anchor-Price Filter (40%-160%)"
        return batch

    candidate_lines = [
        f"- id: {item.id} | marketplace: {item.marketplace} | price: Rp{item.price:,} | title: {item.title}"
        for item in batch
    ]
    prompt = (
        "Kamu adalah sistem pencocokan produk e-commerce Indonesia yang sangat ketat.\n"
        f"Produk referensi (source_title): \"{source_title}\"\n\n"
        "Evaluasi daftar kandidat berikut dalam satu kali analisis:\n"
        + "\n".join(candidate_lines)
        + "\n\nAturan:\n"
        "1. Set is_identical=true HANYA jika kandidat adalah produk utama yang sama (model/varian utama cocok).\n"
        "2. Set is_identical=false jika kandidat adalah aksesoris (casing, tempered glass, kabel, strap), "
        "dus/kotak kosong, jasa, atau DP/uang muka.\n"
        "3. Kembalikan keputusan untuk setiap ID kandidat."
    )

    try:
        client = genai.Client(api_key=settings.gemini_api_key)
        response = await client.aio.models.generate_content(
            model=settings.gemini_model,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=BatchMatchOutput,
                temperature=0.1,
            ),
        )

        parsed: BatchMatchOutput | None = response.parsed
        if not parsed or not parsed.decisions:
            logger.warning("Gemini returned empty structured output; falling back to anchor-filtered list.")
            return batch

        decision_map = {d.id: d for d in parsed.decisions}
        matched: list[ProductCandidate] = []
        for item in batch:
            decision = decision_map.get(item.id)
            if decision and decision.is_identical:
                item.match_confidence = round(decision.confidence, 2)
                item.match_reason = decision.reason
                matched.append(item)

        return matched

    except Exception as exc:
        logger.warning("Single-shot AI matching failed (%s); falling back to anchor-filtered list.", exc)
        return batch
