"""
pipeline/live_pricing/price_cache.py
SQLite-backed price cache with 7-day TTL.

Schema: one row per (part, make, model, year) combo.
Stored under data/live_pricing/price_cache.db — never in the project root.
"""

import json
import logging
import sqlite3
import time
from pathlib import Path
from typing import Optional, Tuple

logger = logging.getLogger(__name__)

_DB_PATH = Path("data/live_pricing/price_cache.db")
_TTL_SECONDS = 7 * 24 * 3600  # 7 days


def _conn() -> sqlite3.Connection:
    _DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(_DB_PATH))
    con.execute("""
        CREATE TABLE IF NOT EXISTS price_cache (
            part        TEXT NOT NULL,
            make        TEXT NOT NULL,
            model       TEXT NOT NULL,
            year        INTEGER NOT NULL,
            price_min   INTEGER NOT NULL,
            price_max   INTEGER NOT NULL,
            source      TEXT NOT NULL,
            raw_results TEXT,
            fetched_at  REAL NOT NULL,
            PRIMARY KEY (part, make, model, year)
        )
    """)
    con.commit()
    return con


def get_cached(
    part: str, make: str, model: str, year: int
) -> Optional[Tuple[int, int]]:
    """Return (min, max) INR if a fresh cache entry exists, else None."""
    try:
        with _conn() as con:
            row = con.execute(
                "SELECT price_min, price_max, fetched_at FROM price_cache "
                "WHERE part=? AND make=? AND model=? AND year=?",
                (_norm(part), _norm(make), _norm(model), int(year)),
            ).fetchone()
        if row is None:
            return None
        price_min, price_max, fetched_at = row
        if time.time() - fetched_at > _TTL_SECONDS:
            logger.debug(f"Cache expired for {make} {model} {year} {part}")
            return None
        logger.info(f"Cache hit: {make} {model} {year} {part} → ₹{price_min}–{price_max}")
        return int(price_min), int(price_max)
    except Exception as e:
        logger.warning(f"Cache read failed: {e}")
        return None


def set_cached(
    part: str,
    make: str,
    model: str,
    year: int,
    price_min: int,
    price_max: int,
    source: str,
    raw_results: Optional[list] = None,
) -> None:
    """Upsert a price entry into the cache."""
    try:
        with _conn() as con:
            con.execute(
                """
                INSERT INTO price_cache
                    (part, make, model, year, price_min, price_max, source, raw_results, fetched_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(part, make, model, year) DO UPDATE SET
                    price_min=excluded.price_min,
                    price_max=excluded.price_max,
                    source=excluded.source,
                    raw_results=excluded.raw_results,
                    fetched_at=excluded.fetched_at
                """,
                (
                    _norm(part), _norm(make), _norm(model), int(year),
                    int(price_min), int(price_max), source,
                    json.dumps(raw_results or []),
                    time.time(),
                ),
            )
        logger.info(f"Cached: {make} {model} {year} {part} → ₹{price_min}–{price_max} [{source}]")
    except Exception as e:
        logger.warning(f"Cache write failed: {e}")


def invalidate(part: str, make: str, model: str, year: int) -> None:
    """Force-expire a cache entry (useful for testing)."""
    try:
        with _conn() as con:
            con.execute(
                "DELETE FROM price_cache WHERE part=? AND make=? AND model=? AND year=?",
                (_norm(part), _norm(make), _norm(model), int(year)),
            )
    except Exception as e:
        logger.warning(f"Cache invalidate failed: {e}")


def _norm(s: str) -> str:
    return str(s).lower().strip()
