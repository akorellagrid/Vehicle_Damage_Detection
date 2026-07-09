"""
pipeline/live_pricing/spareshub_scraper.py
SparesHub.com price scraper — low-frequency, single-request-per-claim.

Searches spareshub.com for a part matching (make, model, year) and returns
a (price_min, price_max) INR range derived from the top results.

Design principles:
- Uses requests + BeautifulSoup only (no Playwright, no headless browser)
- One search request per call — not bulk, not crawling
- Returns None on any failure so the caller falls back gracefully
- Rotates User-Agent strings to reduce bot fingerprinting
- Respects a 2s delay between calls (set by caller via time.sleep)
"""

import logging
import random
import re
import statistics
import time
from typing import List, Optional, Tuple

import requests
from bs4 import BeautifulSoup

logger = logging.getLogger(__name__)

# VLM part vocab → human-readable search terms
_PART_SEARCH_MAP = {
    "front_bumper":       "front bumper",
    "rear_bumper":        "rear bumper",
    "hood":               "bonnet hood",
    "grill":              "front grille",
    "windshield":         "windshield glass",
    "rear_windshield":    "rear windshield glass",
    "left_fender":        "left fender",
    "right_fender":       "right fender",
    "front_left_door":    "front left door",
    "front_right_door":   "front right door",
    "rear_left_door":     "rear left door",
    "rear_right_door":    "rear right door",
    "front_left_window":  "front left window glass",
    "front_right_window": "front right window glass",
    "rear_left_window":   "rear left window glass",
    "rear_right_window":  "rear right window glass",
    "roof_panel":         "roof panel",
    "trunk_lid":          "dicky boot lid",
    "tailgate":           "tailgate",
    "quarter_panel":      "quarter panel",
    "headlight":          "headlight assembly",
    "taillight":          "tail light assembly",
    "fog_lamp":           "fog lamp",
    "side_mirror":        "side mirror",
    "wheel":              "alloy wheel rim",
    "tire":               "tyre",
    "rocker_panel":       "rocker panel sill",
    "radiator_support":   "radiator support",
    "a_pillar":           "a pillar",
    "b_pillar":           "b pillar",
    "c_pillar":           "c pillar",
}

_USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0",
]

_SPARESHUB_SEARCH = "https://www.spareshub.com/search"
_TIMEOUT = 10  # seconds

# Persistent session — reuses the TCP connection + any cookies SparesHub sets,
# which makes responses more consistent than fresh connections each call.
_SESSION = requests.Session()


def _dedupe_make_model(make: str, model: str) -> Tuple[str, str]:
    """
    Vehicles are sometimes registered with the brand baked into the model
    (make='Honda', model='Honda City') → a naive query becomes 'Honda Honda City'.
    If the model already starts with the make, drop the redundant make.
    """
    mk = make.strip()
    md = model.strip()
    if mk and md.lower().startswith(mk.lower()):
        return "", md
    return mk, md


def _build_query(part: str, make: str, model: str, year: int) -> str:
    term = _PART_SEARCH_MAP.get(part.lower().strip(), part.replace("_", " "))
    mk, md = _dedupe_make_model(make, model)
    return " ".join(x for x in (mk, md, str(year), term) if x).strip()


def _query_variants(part: str, make: str, model: str, year: int) -> List[str]:
    """
    Ordered list of search queries to try, most specific → most permissive.
    SparesHub occasionally serves an empty/shell page for one query but returns
    results for a slightly simpler one, so we try a few before giving up.
    """
    term = _PART_SEARCH_MAP.get(part.lower().strip(), part.replace("_", " "))
    simple = part.replace("_", " ")
    mk, md = _dedupe_make_model(make, model)
    base = " ".join(x for x in (mk, md) if x)
    variants = [
        " ".join(x for x in (mk, md, str(year), term) if x),  # full + mapped term
        f"{base} {term}",                                       # no year, mapped term
        f"{base} {simple}",                                     # no year, raw part
    ]
    # De-dup while preserving order.
    seen, out = set(), []
    for v in variants:
        v = v.strip()
        if v and v not in seen:
            seen.add(v)
            out.append(v)
    return out


def _extract_prices_from_html(html: str) -> List[int]:
    """
    Parse SparesHub search results HTML and extract INR prices.
    Returns a list of integer INR prices found on the page.

    SparesHub is a Shopify store. Product prices are NOT rendered as visible
    "₹1,234" text in the initial HTML (that is JS-rendered) — they are embedded
    in the page as Shopify JSON money fields in PAISE, e.g. "price":1232800
    meaning ₹12,328. So the primary extractor reads those JSON fields and divides
    by 100. A secondary regex over visible ₹/Rs text is kept as a fallback in case
    the layout changes to server-rendered prices.
    """
    prices: List[int] = []

    # ── Primary: Shopify JSON price fields (in paise → ÷100 for rupees) ──────
    # Matches "price":1232800  and  "price_min":374600  etc.
    for m in re.finditer(r'"price(?:_min|_max)?"\s*:\s*([0-9]+)', html):
        try:
            paise = int(m.group(1))
            rupees = paise // 100
            # Sanity bounds: ignore < ₹500 (clips/shipping) or > ₹5L (outliers).
            if 500 <= rupees <= 500000:
                prices.append(rupees)
        except ValueError:
            continue

    if prices:
        return prices

    # ── Fallback: visible ₹ / Rs. text (if the site ever server-renders) ────
    soup = BeautifulSoup(html, "html.parser")
    text = soup.get_text(" ", strip=True)
    patterns = [
        r"₹\s*([0-9,]+)",
        r"Rs\.?\s*([0-9,]+)",
        r"INR\s*([0-9,]+)",
    ]
    for pat in patterns:
        for m in re.finditer(pat, text, re.IGNORECASE):
            raw = m.group(1).replace(",", "")
            try:
                val = int(raw)
                if 500 <= val <= 500000:
                    prices.append(val)
            except ValueError:
                continue

    return prices


def scrape_price(
    part: str,
    make: str,
    model: str,
    year: int,
) -> Optional[Tuple[int, int]]:
    """
    Search SparesHub for the given part + vehicle and return (price_min, price_max) INR.
    Returns None if the scrape fails or no usable prices are found.

    Caller is responsible for rate-limiting (e.g. time.sleep(2) between calls).
    """
    variants = _query_variants(part, make, model, year)
    logger.info(f"SparesHub scrape: variants={variants}")

    prices: List[int] = []
    # Try each query variant; for each, retry up to 3× with EXPONENTIAL BACKOFF.
    # SparesHub rate-limits bursts with HTTP 503 (Service Unavailable) and also
    # occasionally serves an empty shell page — both are transient, so backing off
    # 2s → 4s → 8s and retrying recovers the price without failing to cost_db.
    #
    # 401/402/403 are NOT transient — they mean the endpoint requires auth/payment
    # or is actively refusing this client, and retrying (let alone across every
    # query variant) cannot change that. Fail fast on the first such response
    # instead of burning ~15-20s per part on retries that can never succeed.
    _AUTH_WALL_CODES = {401, 402, 403}
    for query in variants:
        _blocked = False
        for attempt in range(3):
            headers = {
                "User-Agent": random.choice(_USER_AGENTS),
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-IN,en;q=0.9",
                "Accept-Encoding": "gzip, deflate, br",
                "Connection": "keep-alive",
                "DNT": "1",
            }
            try:
                resp = _SESSION.get(
                    _SPARESHUB_SEARCH, params={"q": query},
                    headers=headers, timeout=_TIMEOUT,
                )
                resp.raise_for_status()
                prices = _extract_prices_from_html(resp.text)
            except requests.exceptions.HTTPError as e:
                status = e.response.status_code if e.response is not None else None
                if status in _AUTH_WALL_CODES:
                    logger.warning(
                        f"SparesHub returned {status} (auth/payment wall) — treating as "
                        f"non-transient, skipping remaining retries and variants for this part."
                    )
                    _blocked = True
                    prices = []
                    break
                logger.warning(f"SparesHub request failed ({query!r}, attempt {attempt+1}): {e}")
                prices = []
            except requests.exceptions.RequestException as e:
                logger.warning(f"SparesHub request failed ({query!r}, attempt {attempt+1}): {e}")
                prices = []
            if prices:
                break
            if attempt < 2:
                time.sleep(2.0 * (2 ** attempt))   # 2s, 4s backoff (throttle recovery)
        if prices:
            logger.info(f"SparesHub: got {len(prices)} price(s) for query {query!r}")
            break
        if _blocked:
            break   # auth/payment wall — trying other query variants won't help either

    if not prices:
        logger.info(f"SparesHub: no prices found after {len(variants)} variant(s) for {make} {model} {part}")
        return None

    # Selection: a keyword search returns the actual panel PLUS lots of cheap
    # accessories (clips, brackets, trim, fog-lamp covers). Taking the cheapest
    # items would systematically return the clips, not the panel — so we take the
    # median of the FULL result set, which centres on the representative product
    # and is robust to both cheap-accessory and premium-outlier tails.
    median = int(statistics.median(prices))
    price_min = int(median * 0.85)
    price_max = int(median * 1.15)

    logger.info(
        f"SparesHub: {make} {model} {year} {part} → "
        f"prices={prices} median={median} → ₹{price_min}–{price_max}"
    )
    return price_min, price_max
