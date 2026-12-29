"""Lazada Indonesia connector (LazOP Affiliate / Scraper / Mock)."""

import hashlib
import hmac
import time
from urllib.parse import quote_plus

import httpx

from connectors.base import BaseConnector, ProductCandidate


class LazadaConnector(BaseConnector):
    """Connector for Lazada Indonesia."""

    marketplace = "lazada"

    async def _search_mock(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        base_price = anchor_price if anchor_price > 0 else 1_500_000
        encoded_q = quote_plus(query)
        return [
            ProductCandidate(
                id="lazada_301",
                marketplace="lazada",
                title=f"{query} LazMall Official Warranty",
                price=int(base_price * 0.95),
                original_price=int(base_price * 1.06),
                discount_percent=10,
                shop_name="LazMall Flagship Store",
                shop_location="Jakarta Barat",
                is_official=True,
                rating=4.9,
                sold_count=620,
                url=f"https://www.lazada.co.id/catalog/?q={encoded_q}&sort=priceasc",
                image_url="https://lzd-img-global.slatic.net/g/p/mock-lazmall.jpg",
            ),
            ProductCandidate(
                id="lazada_302",
                marketplace="lazada",
                title=f"{query} Ready Stock Jakarta",
                price=int(base_price * 0.99),
                original_price=base_price,
                discount_percent=1,
                shop_name="Mega Elektronik ID",
                shop_location="Jakarta Utara",
                is_official=False,
                rating=4.7,
                sold_count=185,
                url=f"https://www.lazada.co.id/catalog/?q={encoded_q}&sort=priceasc",
                image_url="https://lzd-img-global.slatic.net/g/p/mock-seller.jpg",
            ),
            # Deliberate capacity mismatch trap to test Hard-Spec Extractor
            ProductCandidate(
                id="lazada_trap_303",
                marketplace="lazada",
                title=f"{query} 64GB 500ml Varian Hemat",
                price=int(base_price * 0.85),
                original_price=base_price,
                discount_percent=15,
                shop_name="Gudang Varian ID",
                shop_location="Surabaya",
                is_official=False,
                rating=4.5,
                sold_count=90,
                url=f"https://www.lazada.co.id/catalog/?q={encoded_q}",
                image_url="https://lzd-img-global.slatic.net/g/p/mock-trap.jpg",
            ),
        ]

    async def _search_affiliate(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        """Query Lazada Open Platform (LazOP) Affiliate Product Feed API."""
        app_key = self.settings.lazada_app_key
        app_secret = self.settings.lazada_app_secret
        if not app_key or not app_secret:
            raise RuntimeError("LAZADA_APP_KEY / SECRET belum dikonfigurasi.")

        api_path = "/marketing/product/feed"
        params = {
            "app_key": app_key,
            "keyword": query,
            "sign_method": "sha256",
            "timestamp": str(int(time.time() * 1000)),
        }
        sorted_params = "".join(f"{k}{params[k]}" for k in sorted(params))
        sign_str = f"{api_path}{sorted_params}"
        params["sign"] = hmac.new(
            app_secret.encode("utf-8"),
            sign_str.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest().upper()

        async with httpx.AsyncClient(timeout=self.settings.timeout_fast_seconds) as client:
            resp = await client.get(f"https://api.lazada.co.id/rest{api_path}", params=params)
            resp.raise_for_status()
            payload = resp.json()

        items = payload.get("result", {}).get("data", [])
        candidates: list[ProductCandidate] = []
        for item in items:
            price = int(float(item.get("discountPrice") or item.get("price") or 0))
            if price <= 0:
                continue
            candidates.append(
                ProductCandidate(
                    id=f"lazada_{item.get('productId', '')}",
                    marketplace="lazada",
                    title=item.get("productName", ""),
                    price=price,
                    original_price=int(float(item.get("price") or price)),
                    shop_name=item.get("sellerName", "Lazada Seller"),
                    url=item.get("promotionLink") or item.get("productUrl") or "",
                    image_url=item.get("pictureUrl", ""),
                )
            )
        return candidates

    async def _search_scraper(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        """Firecrawl scraper template for Lazada Indonesia."""
        api_key = self.settings.firecrawl_api_key
        if not api_key:
            raise RuntimeError("FIRECRAWL_API_KEY belum dikonfigurasi untuk mode scraper Lazada.")

        target_url = f"https://www.lazada.co.id/catalog/?q={quote_plus(query)}&sort=priceasc"
        async with httpx.AsyncClient(timeout=self.settings.timeout_scraper_seconds) as client:
            resp = await client.post(
                "https://api.firecrawl.dev/v1/scrape",
                headers={"Authorization": f"Bearer {api_key}"},
                json={"url": target_url, "formats": ["extract"]},
            )
            resp.raise_for_status()
            data = resp.json().get("data", {}).get("extract", {})

        rows = data.get("products", [])
        return [
            ProductCandidate(
                id=f"lazada_scr_{idx}",
                marketplace="lazada",
                title=row.get("title", ""),
                price=int(row.get("price", 0) or 0),
                shop_name=row.get("shop_name", "Lazada"),
                url=row.get("url", target_url),
                image_url=row.get("image_url", ""),
            )
            for idx, row in enumerate(rows)
            if row.get("title") and int(row.get("price", 0) or 0) > 0
        ]
