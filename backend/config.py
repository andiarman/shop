"""Application configuration using Pydantic Settings."""

from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Environment-backed settings for CekHarga ID backend."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "CekHarga ID API"
    api_key: str = "cekharga-dev-secret-key"
    connector_mode: Literal["mock", "affiliate", "scraper"] = "mock"

    # Upstash Redis SWR: Soft TTL = 3h (10800s), Hard TTL = 24h (86400s)
    upstash_redis_rest_url: str = ""
    upstash_redis_rest_token: str = ""
    cache_ttl_seconds: int = 10800
    cache_hard_ttl_seconds: int = 86400

    # Adaptive connector timeouts (seconds)
    timeout_fast_seconds: float = 6.0
    timeout_scraper_seconds: float = 18.0

    # Rate limiting (requests per minute per API key)
    rate_limit_per_minute: int = 20

    # Affiliate credentials
    shopee_affiliate_app_id: str = ""
    shopee_affiliate_secret: str = ""
    tokopedia_tiktok_app_key: str = ""
    tokopedia_tiktok_app_secret: str = ""
    lazada_app_key: str = ""
    lazada_app_secret: str = ""

    # Scraper credentials
    firecrawl_api_key: str = ""
    apify_api_token: str = ""

    @property
    def active_connector_timeout(self) -> float:
        """Return adaptive timeout based on active connector mode."""
        if self.connector_mode == "scraper":
            return self.timeout_scraper_seconds
        return self.timeout_fast_seconds


@lru_cache
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()
