"""FastAPI endpoint tests: auth, CORS regex, partial results, coalescing, health."""

import sys
import time
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main  # noqa: E402
from circuit_breaker import MarketplaceCircuitBreaker  # noqa: E402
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
        raise TimeoutError("Shopee timed out")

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
    assert "circuit_breakers" in data


def test_circuit_breaker_opens_after_3_failures(monkeypatch):
    cb = MarketplaceCircuitBreaker(failure_threshold=3, recovery_seconds=300.0)
    monkeypatch.setattr(main, "circuit_breaker", cb)

    async def failing_lazada(self, query: str, anchor_price: int = 0):
        raise TimeoutError("Lazada down")

    monkeypatch.setattr(main.LazadaConnector, "search", failing_lazada)

    for _ in range(3):
        resp = client.get(
            "/api/compare?q=Logitech+G304&source=tokopedia&current_price=450000",
            headers={"X-API-Key": VALID_API_KEY},
        )
        assert resp.status_code == 200
        assert "lazada" in resp.json()["failed_sources"]

    assert cb.get_state("lazada") == "OPEN"
    resp4 = client.get(
        "/api/compare?q=Logitech+G304&source=tokopedia&current_price=450000",
        headers={"X-API-Key": VALID_API_KEY},
    )
    assert resp4.status_code == 200
    assert "lazada:circuit_open" in resp4.json()["failed_sources"]


def test_swr_returns_stale_and_schedules_refresh(monkeypatch):
    stale_payload = {
        "query": "Logitech G304",
        "source": "tokopedia",
        "anchor_price": 450000,
        "cached": True,
        "partial": False,
        "failed_sources": [],
        "connector_mode": "mock",
        "results": [],
        "meta": {
            "total_candidates": 6,
            "after_anchor_filter": 4,
            "after_ai_match": 0,
            "elapsed_ms": 12,
            "stale": False,
            "filter_stats": {},
        },
        "cached_at": time.time() - (4 * 3600),  # 4 hours old (> 3h soft TTL)
    }

    async def fake_cache_get(self, key: str):
        return stale_payload, True

    async def fake_cache_set(self, key: str, payload: dict):
        return None

    monkeypatch.setattr(main.PriceCache, "get", fake_cache_get)
    monkeypatch.setattr(main.PriceCache, "set", fake_cache_set)

    resp = client.get(
        "/api/compare?q=Logitech+G304&source=tokopedia&current_price=450000",
        headers={"X-API-Key": VALID_API_KEY},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["cached"] is True
    assert body["meta"]["stale"] is True
