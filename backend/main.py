"""FastAPI Price Aggregator for CekHarga ID."""

import asyncio
from collections import defaultdict, deque
import hmac
import logging
import time
from typing import Optional
from fastapi import Depends, FastAPI, Header, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from cache import PriceCache
from config import Settings, get_settings
from connectors import (
    LazadaConnector,
    ProductCandidate,
    ShopeeConnector,
    TokopediaConnector,
)
from connectors.base import MarketplaceName
from matcher import filter_by_anchor_price, match_products_deterministic

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("cekharga.api")

app = FastAPI(
    title="CekHarga ID Backend API",
    version="1.0.0",
    description="Async price aggregator & Zero-AI deterministic matcher for Indonesian e-commerce.",
)

# In-memory sliding window rate limiter & in-flight request coalescing
_rate_buckets: dict[str, deque[float]] = defaultdict(deque)
_in_flight_requests: dict[str, asyncio.Task] = {}

# Strict CORS regex for Chrome/Brave extensions and localhost
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^(chrome-extension://.*|http://localhost:\d+)$",
    allow_credentials=True,
    allow_methods=["GET", "OPTIONS"],
    allow_headers=["X-API-Key", "Content-Type", "Accept"],
)


class CompareMeta(BaseModel):
    """Pipeline statistics returned in /api/compare."""

    total_candidates: int
    after_anchor_filter: int
    after_ai_match: int
    elapsed_ms: int


class CompareResponse(BaseModel):
    """Locked response contract matching docs/API_CONTRACT.md."""

    query: str
    source: MarketplaceName
    anchor_price: int
    cached: bool
    partial: bool
    failed_sources: list[str]
    connector_mode: str
    results: list[ProductCandidate]
    meta: CompareMeta


def verify_api_key(
    x_api_key: Optional[str] = Header(default=None, alias="X-API-Key"),
    settings: Settings = Depends(get_settings),
) -> str:
    """Validate X-API-Key header with constant-time comparison and sliding-window rate limit."""
    if not x_api_key:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing X-API-Key header",
        )
    if not hmac.compare_digest(x_api_key, settings.api_key):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid API Key",
        )

    now = time.monotonic()
    bucket = _rate_buckets[x_api_key]
    while bucket and now - bucket[0] > 60.0:
        bucket.popleft()
    if len(bucket) >= settings.rate_limit_per_minute:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Rate limit exceeded. Coba lagi dalam beberapa detik.",
        )
    bucket.append(now)
    return x_api_key


async def _run_connector_with_timeout(
    connector,
    query: str,
    anchor_price: int,
    timeout_seconds: float,
) -> list[ProductCandidate]:
    """Execute a single marketplace connector within its adaptive timeout."""
    return await asyncio.wait_for(
        connector.search(query=query, anchor_price=anchor_price),
        timeout=timeout_seconds,
    )


@app.get("/health")
async def health_check(settings: Settings = Depends(get_settings)) -> dict[str, str]:
    """Health check endpoint for Fly.io / Railway / Koyeb."""
    return {
        "status": "ok",
        "connector_mode": settings.connector_mode,
    }


async def _execute_compare_pipeline(
    q: str,
    source: MarketplaceName,
    current_price: int,
    cache: PriceCache,
    cache_key: str,
    settings: Settings,
) -> CompareResponse:
    """Run parallel marketplace fetch, anchor filter, deterministic matcher, and cache write."""
    started = time.perf_counter()
    connectors = [
        TokopediaConnector(settings),
        ShopeeConnector(settings),
        LazadaConnector(settings),
    ]
    timeout_sec = settings.active_connector_timeout

    tasks = [
        _run_connector_with_timeout(conn, q, current_price, timeout_sec)
        for conn in connectors
    ]
    raw_outcomes = await asyncio.gather(*tasks, return_exceptions=True)

    candidates: list[ProductCandidate] = []
    failed_sources: list[str] = []

    for conn, outcome in zip(connectors, raw_outcomes):
        if isinstance(outcome, Exception):
            logger.warning("Connector %s failed/timed out: %s", conn.marketplace, outcome)
            failed_sources.append(conn.marketplace)
        else:
            candidates.extend(outcome)

    total_candidates = len(candidates)
    anchor_filtered, resolved_anchor_price = filter_by_anchor_price(candidates, current_price)
    matched_results = match_products_deterministic(q, anchor_filtered, resolved_anchor_price)
    sorted_results = sorted(matched_results, key=lambda item: item.price)
    elapsed_ms = int((time.perf_counter() - started) * 1000)

    response = CompareResponse(
        query=q,
        source=source,
        anchor_price=resolved_anchor_price,
        cached=False,
        partial=len(failed_sources) > 0,
        failed_sources=failed_sources,
        connector_mode=settings.connector_mode,
        results=sorted_results,
        meta=CompareMeta(
            total_candidates=total_candidates,
            after_anchor_filter=len(anchor_filtered),
            after_ai_match=len(sorted_results),
            elapsed_ms=elapsed_ms,
        ),
    )

    if not response.partial and response.results:
        await cache.set(cache_key, response.model_dump())

    return response


@app.get("/api/compare", response_model=CompareResponse)
async def compare_prices(
    q: str = Query(..., min_length=2, max_length=200, description="Cleaned product title"),
    source: MarketplaceName = Query(..., description="Origin marketplace"),
    current_price: int = Query(default=0, ge=0, description="Anchor price in IDR"),
    _api_key: str = Depends(verify_api_key),
    settings: Settings = Depends(get_settings),
) -> CompareResponse:
    """Aggregate prices from Tokopedia, Shopee, and Lazada with cache & request coalescing."""
    cache = PriceCache(settings)
    cache_key = cache.build_key(q, source, current_price, settings.connector_mode)

    cached_payload = await cache.get(cache_key)
    if cached_payload:
        cached_payload["cached"] = True
        return CompareResponse(**cached_payload)

    # In-flight request coalescing: deduplicate concurrent identical queries
    existing_task = _in_flight_requests.get(cache_key)
    if existing_task and not existing_task.done():
        return await asyncio.shield(existing_task)

    task = asyncio.create_task(
        _execute_compare_pipeline(q, source, current_price, cache, cache_key, settings)
    )
    _in_flight_requests[cache_key] = task
    try:
        return await asyncio.shield(task)
    finally:
        if _in_flight_requests.get(cache_key) is task and task.done():
            _in_flight_requests.pop(cache_key, None)
