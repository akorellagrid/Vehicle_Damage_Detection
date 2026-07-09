"""
pipeline/live_pricing/
Live parts pricing package — completely isolated from the existing cost_db / repair_replace stack.

Entry point:
    from pipeline.live_pricing import get_live_price
    min_inr, max_inr = get_live_price(part="front_bumper", make="Honda", model="City", year=2022)

Fallback chain (automatic, transparent):
    SparesHub scrape → SQLite cache hit → cost_db static fallback

To revert to original pricing entirely: just stop calling get_live_price().
Nothing in this package modifies orchestrator.py, cost_db.py, or repair_replace.py.
"""

from pipeline.live_pricing.live_pricing import get_live_price, get_live_price_with_source

__all__ = ["get_live_price", "get_live_price_with_source"]
