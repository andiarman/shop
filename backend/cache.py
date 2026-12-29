"""Upstash Redis async cache wrapper with 3-hour TTL and safe fallback."""

import hashlib
import json
import logging
from typing import Any, Optional
from upstash_redis.asyncio import Redis

from config import Settings

logger = logging.getLogger("cekharga.cache")


class PriceCache:
    """Async Redis cache backed by Upstash REST API."""

    def __init__(self, settings: Settings) -> None:
        self.ttl_seconds = settings.cache_ttl_seconds
        self._client: Optional[Redis] = None
        if settings.upstash_redis_rest_url and settings.upstash_redis_rest_token:
            self._client = Redis(
                url=settings.upstash_redis_rest_url,
                token=settings.upstash_redis_rest_token,
            )

    @staticmethod
    def build_key(query: str, source: str, current_price: int, mode: str) -> str:
        """Build deterministic cache key for a product comparison query."""
        normalized = " ".join(query.lower().strip().split())
        digest = hashlib.sha256(f"{mode}:{source}:{normalized}:{current_price}".encode("utf-8")).hexdigest()[:24]
        return f"cekharga:cmp:{digest}"

    async def get(self, key: str) -> Optional[dict[str, Any]]:
        """Retrieve cached comparison payload if available."""
        if not self._client:
            return None
        try:
            raw = await self._client.get(key)
            if not raw:
                return None
            if isinstance(raw, str):
                return json.loads(raw)
            if isinstance(raw, dict):
                return raw
            return None
        except Exception as exc:
            logger.warning("Upstash Redis GET failed: %s", exc)
            return None

    async def set(self, key: str, payload: dict[str, Any]) -> None:
        """Store comparison payload in Upstash Redis with 3-hour TTL."""
        if not self._client:
            return
        try:
            await self._client.setex(key, self.ttl_seconds, json.dumps(payload))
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
