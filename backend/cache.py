"""Upstash Redis async cache wrapper with Stale-While-Revalidate (Soft 3h / Hard 24h)."""

import hashlib
import json
import logging
import time
from typing import Any

from upstash_redis.asyncio import Redis

from config import Settings

logger = logging.getLogger("cekharga.cache")


class PriceCache:
    """Async Redis cache backed by Upstash REST API with SWR support."""

    def __init__(self, settings: Settings) -> None:
        self.soft_ttl_seconds = settings.cache_ttl_seconds
        self.hard_ttl_seconds = settings.cache_hard_ttl_seconds
        self._client: Redis | None = None
        if settings.upstash_redis_rest_url and settings.upstash_redis_rest_token:
            self._client = Redis(
                url=settings.upstash_redis_rest_url,
                token=settings.upstash_redis_rest_token,
            )

    @staticmethod
    def build_key(query: str, source: str, current_price: int, mode: str) -> str:
        """Build deterministic cache key for a product comparison query."""
        normalized = " ".join(query.lower().strip().split())
        digest = hashlib.sha256(f"{mode}:{source}:{normalized}:{current_price}".encode()).hexdigest()[:24]
        return f"cekharga:cmp:{digest}"

    async def get(self, key: str) -> tuple[dict[str, Any] | None, bool]:
        """
        Retrieve cached comparison payload and staleness flag: (payload, is_stale).
        - Age <= soft_ttl (3h): (payload, False)
        - soft_ttl < Age <= hard_ttl (24h): (payload, True)
        - Missing / expired: (None, False)
        """
        if not self._client:
            return None, False
        try:
            raw = await self._client.get(key)
            if not raw:
                return None, False
            data = json.loads(raw) if isinstance(raw, str) else raw
            if not isinstance(data, dict):
                return None, False

            cached_at = float(data.get("cached_at", 0) or 0)
            if cached_at <= 0:
                return data, False

            age = time.time() - cached_at
            if age > self.hard_ttl_seconds:
                return None, False
            is_stale = age > self.soft_ttl_seconds
            return data, is_stale
        except Exception as exc:
            logger.warning("Upstash Redis GET failed: %s", exc)
            return None, False

    async def set(self, key: str, payload: dict[str, Any]) -> None:
        """Store comparison payload in Upstash Redis with 24h Hard TTL and cached_at epoch."""
        if not self._client:
            return
        try:
            enriched = {**payload, "cached_at": time.time()}
            await self._client.setex(key, self.hard_ttl_seconds, json.dumps(enriched))
        except Exception as exc:
            logger.warning("Upstash Redis SETEX failed: %s", exc)

    async def ping(self) -> str:
        """Check Upstash Redis connectivity status."""
        if not self._client:
            return "disabled"
        try:
            await self._client.ping()
            return "connected"
        except Exception as exc:
            logger.warning("Upstash Redis PING failed: %s", exc)
            return "error"
