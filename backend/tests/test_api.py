"""FastAPI endpoint tests: auth, CORS regex, partial results, coalescing, health."""

import asyncio
import sys
from pathlib import Path
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main  # noqa: E402
from config import get_settings  # noqa: E402

client = TestClient(main.app)
VALID_API_KEY = get_settings().api_key


def test_missing_api_key_returns_401():
    resp = client.get("/api/compare?q=Logitech+G304&source=tokopedia&current_price=450000")
    assert resp.status_code == 401


def test_invalid_api_key_returns_403():
    resp = client.get(
        "/api/compare?q=Logitech+G304&source=tokopedia&current_price=450000",
        headers={"X-API-Key": "wrong-key"},
    )
    assert resp.status_code == 403


def test_cors_allows_chrome_extension_and_blocks_random_origin():
    ok_resp = client.options(
        "/api/compare",
        headers={
            "Origin": "chrome-extension://abcdefghijklmnop",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert ok_resp.headers.get("access-control-allow-origin") == "chrome-extension://abcdefghijklmnop"

    bad_resp = client.options(
        "/api/compare",
        headers={
            "Origin": "https://evil.example.com",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert "access-control-allow-origin" not in bad_resp.headers


def test_compare_mock_returns_filter_stats():
    resp = client.get(
        "/api/compare?q=iPhone+15+256GB&source=tokopedia&current_price=14000000",
        headers={"X-API-Key": VALID_API_KEY},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["partial"] is False
    assert body["meta"]["filter_stats"]["raw"] >= 6
    assert body["meta"]["filter_stats"]["passed"] == len(body["results"])


def test_partial_results_when_one_connector_times_out(monkeypatch):
    async def failing_shopee(self, query: str, anchor_price: int = 0):
        raise asyncio.TimeoutError("Shopee timed out")

    monkeypatch.setattr(main.ShopeeConnector, "search", failing_shopee)

    resp = client.get(
        "/api/compare?q=Sony+WH-1000XM5&source=lazada&current_price=4500000",
        headers={"X-API-Key": VALID_API_KEY},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["partial"] is True
    assert "shopee" in body["failed_sources"]
    assert len(body["results"]) > 0


def test_health_detailed_requires_api_key():
    unauth = client.get("/health/detailed")
    assert unauth.status_code == 401

    auth = client.get("/health/detailed", headers={"X-API-Key": VALID_API_KEY})
    assert auth.status_code == 200
    data = auth.json()
    assert data["status"] == "ok"
    assert data["redis"] in ("connected", "disabled", "error")
    assert "uptime_seconds" in data
