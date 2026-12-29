"""Shopee Indonesia connector (prioritizes Affiliate GraphQL productOfferV2)."""

import hashlib
import json
import time
from urllib.parse import quote_plus

import httpx

from connectors.base import BaseConnector, ProductCandidate


class ShopeeConnector(BaseConnector):
    """Connector for Shopee Indonesia."""

    marketplace = "shopee"

    async def _search_mock(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        base_price = anchor_price if anchor_price > 0 else 1_500_000
        encoded_q = quote_plus(query)
        return [
            ProductCandidate(
                id="shopee_201",
                marketplace="shopee",
                title=f"{query} Official Mall Garansi 1 Tahun",
                price=int(base_price * 0.94),
                original_price=int(base_price * 1.04),
                discount_percent=10,
                shop_name="Shopee Mall Official",
                shop_location="Jakarta Pusat",
                is_official=True,
                rating=4.9,
                sold_count=1520,
                url=f"https://shopee.co.id/search?keyword={encoded_q}&order=asc&sortBy=price",
                image_url="https://down-id.img.susercontent.com/file/mock-mall.jpg",
            ),
            ProductCandidate(
                id="shopee_202",
                marketplace="shopee",
                title=f"{query} Promo Star+ Seller",
                price=int(base_price * 0.97),
                original_price=base_price,
                discount_percent=3,
                shop_name="IndoTech Store",
                shop_location="Surabaya",
                is_official=False,
                rating=4.8,
                sold_count=412,
                url=f"https://shopee.co.id/search?keyword={encoded_q}&order=asc&sortBy=price",
                image_url="https://down-id.img.susercontent.com/file/mock-star.jpg",
            ),
            # Deliberate DP / Dus trap candidate
            ProductCandidate(
                id="shopee_trap_203",
                marketplace="shopee",
                title=f"Dus Box Kosong / DP Preorder {query}",
                price=max(50_000, int(base_price * 0.08)),
                original_price=max(50_000, int(base_price * 0.08)),
                discount_percent=0,
                shop_name="Lapak Dus Bekas",
                shop_location="Bekasi",
                is_official=False,
                rating=4.2,
                sold_count=19,
                url=f"https://shopee.co.id/search?keyword={encoded_q}",
                image_url="https://down-id.img.susercontent.com/file/mock-box.jpg",
            ),
        ]

    async def _search_affiliate(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        """Query Shopee Affiliate GraphQL productOfferV2 (bypasses web search login-wall)."""
        app_id = self.settings.shopee_affiliate_app_id
        secret = self.settings.shopee_affiliate_secret
        if not app_id or not secret:
            raise RuntimeError("SHOPEE_AFFILIATE_APP_ID / SECRET belum dikonfigurasi.")

        graphql_query = """
        query ProductOfferSearch($keyword: String!, $limit: Int!) {
          productOfferV2(keyword: $keyword, sortType: 2, limit: $limit) {
            nodes {
              itemId
              shopId
              productName
              priceMin
              priceMax
              priceDiscountRate
              ratingStar
              sales
              shopName
              imageUrl
              offerLink
              productLink
            }
          }
        }
        """
        body_str = json.dumps(
            {"query": graphql_query, "variables": {"keyword": query, "limit": 10}},
            separators=(",", ":"),
        )
        timestamp = str(int(time.time()))
        factor = f"{app_id}{timestamp}{body_str}{secret}"
        signature = hashlib.sha256(factor.encode("utf-8")).hexdigest()

        headers = {
            "Content-Type": "application/json",
            "Authorization": f"SHA256 Credential={app_id}, Timestamp={timestamp}, Signature={signature}",
        }

        async with httpx.AsyncClient(timeout=self.settings.timeout_fast_seconds) as client:
            resp = await client.post(
                "https://open-api.affiliate.shopee.co.id/graphql",
                content=body_str,
                headers=headers,
            )
            resp.raise_for_status()
            payload = resp.json()

        nodes = payload.get("data", {}).get("productOfferV2", {}).get("nodes", [])
        candidates: list[ProductCandidate] = []
        for node in nodes:
            price = int(float(node.get("priceMin") or 0))
            if price <= 0:
                continue
            candidates.append(
                ProductCandidate(
                    id=f"shopee_{node.get('itemId', '')}",
                    marketplace="shopee",
                    title=node.get("productName", ""),
                    price=price,
                    original_price=int(float(node.get("priceMax") or price)),
                    discount_percent=int(node.get("priceDiscountRate") or 0),
                    shop_name=node.get("shopName", "Shopee Seller"),
                    rating=float(node.get("ratingStar") or 0.0),
                    sold_count=int(node.get("sales") or 0),
                    url=node.get("offerLink") or node.get("productLink") or "",
                    image_url=node.get("imageUrl", ""),
                )
            )
        return candidates

    async def _search_scraper(self, query: str, anchor_price: int) -> list[ProductCandidate]:
        """Firecrawl/Apify fallback template for Shopee."""
        token = self.settings.apify_api_token
        if not token:
            raise RuntimeError("APIFY_API_TOKEN belum dikonfigurasi untuk mode scraper Shopee.")

        async with httpx.AsyncClient(timeout=self.settings.timeout_scraper_seconds) as client:
            resp = await client.post(
                "https://api.apify.com/v2/acts/apify~web-scraper/run-sync-get-dataset-items",
                params={"token": token},
                json={"keyword": query, "country": "ID", "limit": 10},
            )
            resp.raise_for_status()
            rows = resp.json()

        return [
            ProductCandidate(
                id=f"shopee_scr_{idx}",
                marketplace="shopee",
                title=row.get("title", ""),
                price=int(row.get("price", 0) or 0),
                shop_name=row.get("shopName", "Shopee"),
                url=row.get("url", ""),
                image_url=row.get("imageUrl", ""),
            )
            for idx, row in enumerate(rows)
            if row.get("title") and int(row.get("price", 0) or 0) > 0
        ]
