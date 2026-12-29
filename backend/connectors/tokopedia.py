"""Tokopedia & TikTok Shop unified marketplace connector."""

import hashlib
import hmac
import time
from urllib.parse import quote_plus

import httpx

from connectors.base import BaseConnector, ProductCandidate


class TokopediaConnector(BaseConnector):
    """Connector for Tokopedia (including TikTok Shop integration)."""

    marketplace = "tokopedia"

    async def _search_mock(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        base_price = anchor_price if anchor_price > 0 else 1_500_000
        encoded_q = quote_plus(query)
        return [
            ProductCandidate(
                id="tokped_101",
                marketplace="tokopedia",
                title=f"{query} Garansi Resmi Indonesia",
                price=int(base_price * 0.96),
                original_price=int(base_price * 1.05),
                discount_percent=9,
                shop_name="Tokopedia Official Store",
                shop_location="Jakarta Selatan",
                is_official=True,
                rating=4.9,
                sold_count=840,
                url=f"https://www.tokopedia.com/search?st=product&q={encoded_q}&ob=3",
                image_url="https://images.tokopedia.net/img/cache/300/mock-official.jpg",
            ),
            ProductCandidate(
                id="tokped_102",
                marketplace="tokopedia",
                title=f"{query} Original Segel BNIB",
                price=int(base_price * 0.92),
                original_price=base_price,
                discount_percent=8,
                shop_name="Nusantara Gadget ID",
                shop_location="Bandung",
                is_official=False,
                rating=4.8,
                sold_count=310,
                url=f"https://www.tokopedia.com/search?st=product&q={encoded_q}&ob=3",
                image_url="https://images.tokopedia.net/img/cache/300/mock-seller.jpg",
            ),
            # Deliberate accessory/trap candidate to verify Anchor Filter + AI Matcher
            ProductCandidate(
                id="tokped_trap_103",
                marketplace="tokopedia",
                title=f"Softcase Anti Crack & Tempered Glass untuk {query}",
                price=max(25_000, int(base_price * 0.03)),
                original_price=max(35_000, int(base_price * 0.05)),
                discount_percent=28,
                shop_name="Aksesoris Murah Jaya",
                shop_location="Tangerang",
                is_official=False,
                rating=4.6,
                sold_count=2200,
                url=f"https://www.tokopedia.com/search?st=product&q={encoded_q}",
                image_url="https://images.tokopedia.net/img/cache/300/mock-case.jpg",
            ),
        ]

    async def _search_affiliate(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        """Query Tokopedia / TikTok Shop Partner Affiliate API."""
        app_key = self.settings.tokopedia_tiktok_app_key
        app_secret = self.settings.tokopedia_tiktok_app_secret
        if not app_key or not app_secret:
            raise RuntimeError("TOKOPEDIA_TIKTOK_APP_KEY / SECRET belum dikonfigurasi.")

        timestamp = str(int(time.time()))
        path = "/affiliate_partner/202405/products/search"
        sign_base = f"{app_secret}{path}app_key{app_key}timestamp{timestamp}{app_secret}"
        signature = hmac.new(app_secret.encode(), sign_base.encode(), hashlib.sha256).hexdigest()

        async with httpx.AsyncClient(timeout=self.settings.timeout_fast_seconds) as client:
            resp = await client.post(
                f"https://open-api.tiktokglobalshop.com{path}",
                params={"app_key": app_key, "timestamp": timestamp, "sign": signature},
                json={"keyword": query, "page_size": 10},
            )
            resp.raise_for_status()
            payload = resp.json()

        items = payload.get("data", {}).get("products", [])
        candidates: list[ProductCandidate] = []
        for item in items:
            price = int(float(item.get("price", {}).get("sale_price", 0) or 0))
            if price <= 0:
                continue
            candidates.append(
                ProductCandidate(
                    id=f"tokped_{item.get('id', '')}",
                    marketplace="tokopedia",
                    title=item.get("title", ""),
                    price=price,
                    original_price=int(float(item.get("price", {}).get("original_price", price) or price)),
                    shop_name=item.get("shop", {}).get("name", "Tokopedia Seller"),
                    is_official=bool(item.get("shop", {}).get("is_official", False)),
                    url=item.get("product_url", ""),
                    image_url=item.get("main_image_url", ""),
                )
            )
        return candidates

    async def _search_scraper(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        """Query Apify/Firecrawl scraper template for Tokopedia."""
        token = self.settings.apify_api_token
        if not token:
            raise RuntimeError("APIFY_API_TOKEN belum dikonfigurasi untuk mode scraper.")

        search_url = f"https://www.tokopedia.com/search?st=product&q={quote_plus(query)}&ob=3"
        async with httpx.AsyncClient(timeout=self.settings.timeout_scraper_seconds) as client:
            resp = await client.post(
                "https://api.apify.com/v2/acts/apify~web-scraper/run-sync-get-dataset-items",
                params={"token": token},
                json={"startUrls": [{"url": search_url}], "maxPagesPerCrawl": 1},
            )
            resp.raise_for_status()
            rows = resp.json()

        return [
            ProductCandidate(
                id=f"tokped_scr_{idx}",
                marketplace="tokopedia",
                title=row.get("title", ""),
                price=int(row.get("price", 0) or 0),
                shop_name=row.get("shopName", "Tokopedia"),
                url=row.get("url", search_url),
                image_url=row.get("imageUrl", ""),
            )
            for idx, row in enumerate(rows)
            if row.get("title") and int(row.get("price", 0) or 0) > 0
        ]
