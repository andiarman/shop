"""FastAPI Price Aggregator for CekHarga ID."""

import asyncio
import hmac
import json
import logging
import time
import uuid
from collections import defaultdict, deque

from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from cache import PriceCache
from circuit_breaker import MarketplaceCircuitBreaker
from config import Settings, get_settings
from connectors import (
    LazadaConnector,
    ProductCandidate,
    ShopeeConnector,
    TokopediaConnector,
)
from connectors.base import MarketplaceName
from matcher import match_products_with_telemetry

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("cekharga.api")

app = FastAPI(
    title="CekHarga ID Backend API",
    version="1.0.0",
    description="Async price aggregator & Zero-AI deterministic matcher for Indonesian e-commerce.",
)

SERVER_START_TIME = time.monotonic()

# In-memory sliding window rate limiter, in-flight coalescing & circuit breaker
_rate_buckets: dict[str, deque[float]] = defaultdict(deque)
_in_flight_requests: dict[str, asyncio.Task] = {}
circuit_breaker = MarketplaceCircuitBreaker(failure_threshold=3, recovery_seconds=300.0)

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
    stale: bool = False
    filter_stats: dict[str, int] = Field(default_factory=dict)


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
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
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


@app.get("/health/detailed")
async def detailed_health_check(
    _api_key: str = Depends(verify_api_key),
    settings: Settings = Depends(get_settings),
) -> dict[str, object]:
    """Protected health endpoint exposing Redis status, connector mode, and uptime."""
    cache = PriceCache(settings)
    redis_status = await cache.ping()
    return {
        "status": "ok",
        "redis": redis_status,
        "connector_mode": settings.connector_mode,
        "uptime_seconds": round(time.monotonic() - SERVER_START_TIME, 2),
        "circuit_breakers": circuit_breaker.snapshot(),
    }


async def _execute_compare_pipeline(
    q: str,
    source: MarketplaceName,
    current_price: int,
    cache: PriceCache,
    cache_key: str,
    settings: Settings,
) -> CompareResponse:
    """Run parallel marketplace fetch with circuit breaker, deterministic matcher, and cache write."""
    started = time.perf_counter()
    all_connectors = [
        TokopediaConnector(settings),
        ShopeeConnector(settings),
        LazadaConnector(settings),
    ]
    timeout_sec = settings.active_connector_timeout

    active_connectors = []
    failed_sources: list[str] = []

    for conn in all_connectors:
        if circuit_breaker.allow_request(conn.marketplace):
            active_connectors.append(conn)
        else:
            logger.warning("Connector %s skipped (circuit_open)", conn.marketplace)
            failed_sources.append(f"{conn.marketplace}:circuit_open")

    tasks = [
        _run_connector_with_timeout(conn, q, current_price, timeout_sec)
        for conn in active_connectors
    ]
    raw_outcomes = await asyncio.gather(*tasks, return_exceptions=True) if tasks else []

    candidates: list[ProductCandidate] = []
    for conn, outcome in zip(active_connectors, raw_outcomes):
        if isinstance(outcome, Exception):
            logger.warning("Connector %s failed/timed out: %s", conn.marketplace, outcome)
            circuit_breaker.record_failure(conn.marketplace)
            failed_sources.append(conn.marketplace)
        else:
            circuit_breaker.record_success(conn.marketplace)
            candidates.extend(outcome)

    total_candidates = len(candidates)
    matched_results, resolved_anchor_price, filter_stats = match_products_with_telemetry(
        source_title=q,
        candidates=candidates,
        current_price=current_price,
    )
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
            after_anchor_filter=total_candidates - filter_stats["dropped_anchor"],
            after_ai_match=len(sorted_results),
            elapsed_ms=elapsed_ms,
            stale=False,
            filter_stats=filter_stats,
        ),
    )

    if not response.partial and response.results:
        await cache.set(cache_key, response.model_dump())

    return response


async def _run_coalesced_pipeline(
    q: str,
    source: MarketplaceName,
    current_price: int,
    cache: PriceCache,
    cache_key: str,
    settings: Settings,
) -> CompareResponse:
    """Execute or join an existing in-flight comparison task for cache_key."""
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


def _log_compare_event(
    request_id: str,
    query: str,
    source: str,
    cache_hit: bool,
    duration_ms: int,
    failed_sources: list[str],
    filter_stats: dict[str, int],
) -> None:
    """Emit structured JSON log for every /api/compare request."""
    logger.info(
        json.dumps(
            {
                "event": "api_compare",
                "request_id": request_id,
                "query": query,
                "source": source,
                "cache_hit": cache_hit,
                "duration_ms": duration_ms,
                "failed_sources": failed_sources,
                "filter_stats": filter_stats,
            }
        )
    )


@app.get("/api/compare", response_model=CompareResponse)
async def compare_prices(
    background_tasks: BackgroundTasks,
    q: str = Query(..., min_length=2, max_length=200, description="Cleaned product title"),
    source: MarketplaceName = Query(..., description="Origin marketplace"),
    current_price: int = Query(default=0, ge=0, description="Anchor price in IDR"),
    _api_key: str = Depends(verify_api_key),
    settings: Settings = Depends(get_settings),
) -> CompareResponse:
    """Aggregate prices with SWR caching, circuit breaker, and request coalescing."""
    req_started = time.perf_counter()
    request_id = uuid.uuid4().hex[:12]
    cache = PriceCache(settings)
    cache_key = cache.build_key(q, source, current_price, settings.connector_mode)

    cached_payload, is_stale = await cache.get(cache_key)
    if cached_payload:
        cached_payload["cached"] = True
        resp = CompareResponse(**cached_payload)
        resp.meta.stale = is_stale
        if is_stale:
            background_tasks.add_task(
                _run_coalesced_pipeline, q, source, current_price, cache, cache_key, settings
            )
        _log_compare_event(
            request_id=request_id,
            query=q,
            source=source,
            cache_hit=True,
            duration_ms=int((time.perf_counter() - req_started) * 1000),
            failed_sources=resp.failed_sources,
            filter_stats=resp.meta.filter_stats,
        )
        return resp

    resp = await _run_coalesced_pipeline(q, source, current_price, cache, cache_key, settings)
    _log_compare_event(
        request_id=request_id,
        query=q,
        source=source,
        cache_hit=False,
        duration_ms=int((time.perf_counter() - req_started) * 1000),
        failed_sources=resp.failed_sources,
        filter_stats=resp.meta.filter_stats,
    )
    return resp
