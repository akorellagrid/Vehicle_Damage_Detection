"""
pipeline/live_pricing/live_pricing.py
Main entry point for live parts pricing.

Fallback chain (fully transparent to caller):
    1. SQLite cache (7-day TTL)           → fast, no network
    2. SparesHub scrape                   → live INR price
    3. cost_db.py static fallback         → original behaviour

Usage:
    from pipeline.live_pricing import get_live_price
    price_min, price_max = get_live_price(
        part="front_bumper", make="Honda", model="City", year=2022
    )

If make/model/year are unknown, pass empty strings — falls straight to cost_db.
Nothing in this file modifies orchestrator.py, cost_db.py, or repair_replace.py.
"""

import logging
import time
from typing import Optional, Tuple

from pipeline.live_pricing.price_cache import get_cached, set_cached
from pipeline.live_pricing.spareshub_scraper import scrape_price

logger = logging.getLogger(__name__)

# Minimum delay between consecutive live scrape calls (seconds).
# Keeps request rate low so we don't get blocked.
_SCRAPE_DELAY_S = 2.0

# Whether live scraping is enabled globally. Set to False to run cost_db-only.
_LIVE_ENABLED = True


def get_live_price(
    part: str,
    make: str = "",
    model: str = "",
    year: int = 0,
    damage: str = "",
    enabled: Optional[bool] = None,
) -> Tuple[int, int]:
    """
    Return (price_min, price_max) INR for the given part + vehicle.

    Args:
        part:    VLM part name e.g. "front_bumper"
        make:    Vehicle make e.g. "Honda"
        model:   Vehicle model e.g. "City"
        year:    Model year e.g. 2022
        damage:  Damage class e.g. "dent" — used only for cost_db fallback key
        enabled: Override the global _LIVE_ENABLED flag (for testing)

    Returns:
        (price_min, price_max) — always returns a value, never raises.
    """
    price_min, price_max, _src = get_live_price_with_source(
        part, make, model, year, damage, enabled
    )
    return price_min, price_max


def get_live_price_with_source(
    part: str,
    make: str = "",
    model: str = "",
    year: int = 0,
    damage: str = "",
    enabled: Optional[bool] = None,
):
    """
    Same as get_live_price but also returns which source produced the price.

    Returns:
        (price_min, price_max, source) where source is one of:
          "cache"    — served from the SQLite cache (a prior live scrape)
          "spareshub"— freshly scraped from SparesHub
          "cost_db"  — static fallback (no vehicle, scrape failed, or disabled)
    """
    use_live = _LIVE_ENABLED if enabled is None else enabled
    has_vehicle = bool(make and model and year)

    # ── Step 1: cache lookup ────────────────────────────────────────────────
    if use_live and has_vehicle:
        cached = get_cached(part, make, model, year)
        if cached is not None:
            return cached[0], cached[1], "cache"

    # ── Step 2: live scrape ────────────────────────────────────────────────
    if use_live and has_vehicle:
        try:
            time.sleep(_SCRAPE_DELAY_S)
            result = scrape_price(part, make, model, year)
            if result is not None:
                price_min, price_max = result
                set_cached(
                    part, make, model, year,
                    price_min, price_max,
                    source="spareshub",
                )
                return price_min, price_max, "spareshub"
        except Exception as e:
            logger.warning(f"Live scrape error ({part}, {make} {model} {year}): {e}")

    # ── Step 3: cost_db static fallback ───────────────────────────────────
    fb_min, fb_max = _cost_db_fallback(part, damage)
    return fb_min, fb_max, "cost_db"


def _cost_db_fallback(part: str, damage: str) -> Tuple[int, int]:
    """Look up the existing static COST_DB. Returns (3000, 8000) if not found."""
    try:
        from models.vlm_reasoning.cost_db import lookup_cost
        result = lookup_cost(damage or "dent", part)
        if result and len(result) == 2:
            logger.debug(f"cost_db fallback: {damage}/{part} → ₹{result[0]}–{result[1]}")
            return int(result[0]), int(result[1])
    except Exception as e:
        logger.warning(f"cost_db fallback failed: {e}")
    return 3000, 8000


def price_all_parts(
    damage_items: list,
    make: str = "",
    model: str = "",
    year: int = 0,
) -> dict:
    """
    Convenience: price a list of VLM damage_items in one call.

    Args:
        damage_items: list of dicts with keys: part, damage_type, severity
        make, model, year: vehicle identity (optional)

    Returns:
        dict keyed by part → {"price_min": int, "price_max": int, "source": str}
    """
    results = {}
    seen_parts = set()

    for item in damage_items:
        part = str(item.get("part", "")).strip()
        damage = str(item.get("damage_type", "")).strip()
        if not part or part in seen_parts:
            continue
        seen_parts.add(part)

        has_vehicle = bool(make and model and year)
        if has_vehicle:
            cached = get_cached(part, make, model, year)
            if cached:
                results[part] = {"price_min": cached[0], "price_max": cached[1], "source": "cache"}
                continue

        price_min, price_max = get_live_price(part, make, model, year, damage)
        source = "spareshub" if (has_vehicle and price_min != _cost_db_fallback(part, damage)[0]) else "cost_db"
        results[part] = {"price_min": price_min, "price_max": price_max, "source": source}

    return results
