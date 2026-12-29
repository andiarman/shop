"""Base connector contract and normalized product schema."""

from abc import ABC, abstractmethod
from typing import Literal

from pydantic import BaseModel, Field

from config import Settings

MarketplaceName = Literal["tokopedia", "shopee", "lazada"]


class ProductCandidate(BaseModel):
    """Normalized product candidate matching docs/API_CONTRACT.md."""

    id: str
    marketplace: MarketplaceName
    title: str
    price: int = Field(ge=0)
    original_price: int = Field(default=0, ge=0)
    discount_percent: int = Field(default=0, ge=0, le=100)
    shop_name: str = ""
    shop_location: str = ""
    is_official: bool = False
    rating: float = Field(default=0.0, ge=0.0, le=5.0)
    sold_count: int = Field(default=0, ge=0)
    url: str
    image_url: str = ""
    match_confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    match_reason: str = ""


class BaseConnector(ABC):
    """Abstract base class for marketplace price connectors."""

    marketplace: MarketplaceName

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    async def search(self, query: str, anchor_price: int = 0) -> list[ProductCandidate]:
        """Dispatch search based on configured connector_mode."""
        mode = self.settings.connector_mode
        if mode == "mock":
            return await self._search_mock(query, anchor_price)
        if mode == "affiliate":
            return await self._search_affiliate(query, anchor_price)
        if mode == "scraper":
            return await self._search_scraper(query, anchor_price)
        raise ValueError(f"Unsupported connector mode: {mode}")

    @abstractmethod
    async def _search_mock(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        """Return realistic mock candidates for local testing."""

    @abstractmethod
    async def _search_affiliate(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        """Query official affiliate API."""

    @abstractmethod
    async def _search_scraper(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        """Query external scraper actor/service (Firecrawl/Apify)."""
