"""In-memory Circuit Breaker per marketplace connector."""

import time
from typing import Literal

CircuitState = Literal["CLOSED", "OPEN", "HALF_OPEN"]


class MarketplaceCircuitBreaker:
    """Tracks consecutive failures per marketplace and short-circuits failing connectors."""

    def __init__(self, failure_threshold: int = 3, recovery_seconds: float = 300.0) -> None:
        self.failure_threshold = failure_threshold
        self.recovery_seconds = recovery_seconds
        self._failures: dict[str, int] = {}
        self._opened_at: dict[str, float] = {}
        self._half_open_in_flight: set[str] = set()

    def get_state(self, marketplace: str) -> CircuitState:
        """Return current circuit state for a marketplace."""
        opened_at = self._opened_at.get(marketplace)
        if opened_at is None:
            return "CLOSED"
        if time.monotonic() - opened_at >= self.recovery_seconds:
            return "HALF_OPEN"
        return "OPEN"

    def allow_request(self, marketplace: str) -> bool:
        """Return True if a request is allowed to hit the marketplace connector."""
        state = self.get_state(marketplace)
        if state == "CLOSED":
            return True
        if state == "OPEN":
            return False
        # HALF_OPEN: allow a single trial request
        if marketplace in self._half_open_in_flight:
            return False
        self._half_open_in_flight.add(marketplace)
        return True

    def record_success(self, marketplace: str) -> None:
        """Reset failure count and close circuit on success."""
        self._failures[marketplace] = 0
        self._opened_at.pop(marketplace, None)
        self._half_open_in_flight.discard(marketplace)

    def record_failure(self, marketplace: str) -> None:
        """Increment failure count and open circuit when threshold is reached."""
        self._half_open_in_flight.discard(marketplace)
        state = self.get_state(marketplace)
        if state == "HALF_OPEN":
            self._opened_at[marketplace] = time.monotonic()
            self._failures[marketplace] = self.failure_threshold
            return

        count = self._failures.get(marketplace, 0) + 1
        self._failures[marketplace] = count
        if count >= self.failure_threshold:
            self._opened_at[marketplace] = time.monotonic()

    def snapshot(self) -> dict[str, dict[str, object]]:
        """Return diagnostic snapshot for /health/detailed."""
        result: dict[str, dict[str, object]] = {}
        for mp in ("tokopedia", "shopee", "lazada"):
            result[mp] = {
                "state": self.get_state(mp),
                "consecutive_failures": self._failures.get(mp, 0),
            }
        return result
