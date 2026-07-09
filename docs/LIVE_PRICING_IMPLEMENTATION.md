# Live Parts Pricing — Implementation Guide

> Audience: an engineer replicating this on a different checkout / machine.
> Covers exterior AND internal (hidden) parts, the fallback chain, the
> scraper mechanics, caching, and the on/off toggles.

---

## 1. What This Is

Real-time INR parts pricing scraped from **SparesHub.com** (an Indian
aftermarket auto-parts retailer), replacing the static `COST_DB` lookup table
as the *primary* price source, with a strict fallback chain so the system
never breaks if the network/site is unavailable:

```
SQLite cache (7-day TTL)  →  SparesHub live scrape  →  cost_db.py static fallback
```

Fully isolated package — `pipeline/live_pricing/` never imports from or
modifies `orchestrator.py`, `cost_db.py`, or `repair_replace.py`. Those files
stay exactly as they were; live pricing is an optional override layer called
by the wiring code (§6-7), not a rewrite of the pricing stack.

---

## 2. File Map

```
pipeline/live_pricing/
├── __init__.py            exports get_live_price, get_live_price_with_source
├── price_cache.py         SQLite cache, 7-day TTL, keyed on (part, make, model, year)
├── spareshub_scraper.py   requests-based scraper + Shopify JSON price extraction
└── live_pricing.py        orchestrates the 3-step fallback chain
```

Data file created at runtime: `data/live_pricing/price_cache.db` (SQLite,
gitignored — do not commit).

Wired in from:
- `backend/app/temporal/activities/vlm_loop.py::finalize_report_activity` —
  exterior parts, single-image live path.
- `pipeline/orchestrator.py::_compute_internal_damage` — internal/hidden
  components, shared by both single-image and multi-view paths.
- `pipeline/orchestrator.py` (separate, older call site) — the standalone
  `pipeline/orchestrator.py::run()` entry point for the non-Temporal path.

---

## 3. Why SparesHub + This Scraping Method

- No paid API, no cloud service — matches the project's zero-budget
  constraint (see root `CLAUDE.md`).
- SparesHub is a **Shopify storefront**. Product prices are **not** rendered
  as visible `₹1,234` text in the initial HTML — Shopify embeds them as JSON
  money fields in the page payload, in **paise**, e.g. `"price":1232800`
  meaning ₹12,328. This was discovered by inspecting the raw HTML response
  (not by assumption) — visible-text scraping (BeautifulSoup DOM text search)
  alone returns nothing useful on this site.
- Because of that, the **primary** extractor is a regex over the raw HTML for
  `"price(?:_min|_max)?":NNN` and divides by 100. A secondary
  BeautifulSoup-based visible-text (`₹`/`Rs.`/`INR`) regex pass is kept only
  as a fallback in case the site ever switches to server-rendered prices.
- One search request per part per claim — not bulk, not crawling, not
  scraping the whole catalog. Rate-limited with a mandatory delay between
  calls (`_SCRAPE_DELAY_S = 2.0`) and capped retry/backoff (see §5) rather
  than hammering on failure. This is targeted, low-frequency lookup, not mass
  harvesting — the ethical/ToS-risk profile of a single price check per part
  is materially different from crawling the site.

---

## 4. Fallback Chain (`live_pricing.py::get_live_price_with_source`)

```python
def get_live_price_with_source(part, make="", model="", year=0, damage="", enabled=None):
    use_live = _LIVE_ENABLED if enabled is None else enabled
    has_vehicle = bool(make and model and year)

    # Step 1: cache
    if use_live and has_vehicle:
        cached = get_cached(part, make, model, year)
        if cached is not None:
            return cached[0], cached[1], "cache"

    # Step 2: live scrape
    if use_live and has_vehicle:
        time.sleep(_SCRAPE_DELAY_S)
        result = scrape_price(part, make, model, year)
        if result is not None:
            price_min, price_max = result
            set_cached(part, make, model, year, price_min, price_max, source="spareshub")
            return price_min, price_max, "spareshub"

    # Step 3: static fallback
    fb_min, fb_max = _cost_db_fallback(part, damage)   # models/vlm_reasoning/cost_db.py::lookup_cost
    return fb_min, fb_max, "cost_db"
```

Returned `source` ∈ `{"cache", "spareshub", "cost_db"}` — this exact string
flows all the way to `DamagePartEntry.pricing_source` /
`InternalComponentEntry.pricing_source` in `pipeline/schema.py`, and from
there to the frontend badge (green "LIVE" for cache/spareshub, purple "RLM"
if RLM later overrides it, grey "DB" for cost_db).

**No vehicle identity (make/model/year) → skips straight to cost_db.** This is
intentional: SparesHub search quality without a specific vehicle is too noisy
to be worth a network call.

---

## 5. Scraper Mechanics (`spareshub_scraper.py`)

### Query construction

`_PART_SEARCH_MAP` translates the VLM's underscore part vocabulary
(`front_bumper`, `rear_windshield`, ...) into human search terms SparesHub
actually indexes (`"front bumper"`, `"rear windshield glass"`, ...). Falls
back to `part.replace("_", " ")` for anything not in the map.

`_dedupe_make_model(make, model)` fixes a real bug found in testing: some
vehicle records store the model with the brand baked in (`make="Honda",
model="Honda City"`), which naively becomes the query `"Honda Honda City"` —
degrades match quality. If `model` already starts with `make`, the redundant
`make` is dropped.

`_query_variants(part, make, model, year)` returns **3 fallback query
strings**, most specific → most permissive:
```
"{make} {model} {year} {mapped_term}"   # e.g. "Honda City 2022 front bumper"
"{make} {model} {mapped_term}"          # no year
"{make} {model} {raw_part_underscored}" # no year, unmapped term
```
This exists because SparesHub occasionally serves an empty/shell page for one
query phrasing but returns real results for a slightly simpler one — trying
progressively looser queries recovers a price that a single fixed query would
miss.

### Request + retry

```python
_SPARESHUB_SEARCH = "https://www.spareshub.com/search"
_TIMEOUT = 10
_SESSION = requests.Session()   # persistent — reuses TCP connection + cookies
```
For each query variant, up to 3 attempts with **exponential backoff (2s, 4s)**
on failure or empty result — SparesHub rate-limits bursts with HTTP 503 and
this recovers from that transient state instead of giving up to cost_db
immediately. User-Agent is randomized per request from a small pool of real
browser UA strings to reduce trivial bot-fingerprinting; this is not evasion
of access controls, just avoiding an obviously non-browser default UA.

### Price extraction (`_extract_prices_from_html`)

```python
for m in re.finditer(r'"price(?:_min|_max)?"\s*:\s*([0-9]+)', html):
    paise = int(m.group(1))
    rupees = paise // 100
    if 500 <= rupees <= 500000:      # sanity bounds — reject shipping/clip noise and outliers
        prices.append(rupees)
```
If that yields nothing, falls back to a BeautifulSoup visible-text regex pass
(`₹`, `Rs.`, `INR` patterns) — kept only for resilience if the page ever
becomes server-rendered.

### Price selection — median, not cheapest

> **Real bug found in testing:** a keyword search returns the actual panel
> *plus* a long tail of cheap accessories (clips, brackets, trim, fog-lamp
> covers). Taking the cheapest N results systematically returned clips, not
> the panel.

Fixed by taking the **median of the full result set**, which centers on the
representative product and is robust to both the cheap-accessory tail and
premium outliers:
```python
median = int(statistics.median(prices))
price_min = int(median * 0.85)
price_max = int(median * 1.15)
```

---

## 6. Caching (`price_cache.py`)

SQLite, one row per `(part, make, model, year)`, TTL 7 days.

```sql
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
```
`get_cached()` returns `None` if the row is missing or `fetched_at` is older
than 7 days (re-triggers a live scrape). `set_cached()` is an upsert
(`ON CONFLICT ... DO UPDATE`). All keys are lower-cased/stripped via `_norm()`
before lookup so casing differences in vehicle records don't cause cache
misses. Cache reads/writes never raise — any SQLite error is logged and
degrades gracefully (cache miss → falls through to scrape; write failure just
means no caching benefit next time, not a broken request).

Why cache at all given scraping is already cheap per-claim: repeated claims
on the *same* vehicle+part combination (common in a real workload — same
make/model years cluster) skip the network entirely after the first hit,
which is both faster and further reduces load on SparesHub.

---

## 7. Wiring — Exterior (`vlm_loop.py::finalize_report_activity`)

```python
_live_enabled = bool(cfg.get("live_pricing", {}).get("enabled", True))
_v_make = _v_model = ""
_v_year = 0
if _live_enabled and vehicle_id:
    # resolve vehicle_id → Vehicle ORM row → make/model/year
    _veh = db.query(Vehicle).filter(Vehicle.client_id == vehicle_id).first()
    _v_make, _v_model, _v_year = _veh.data.get("make"), _veh.data.get("model"), _veh.data.get("year")
_has_vehicle = _live_enabled and bool(_v_make and _v_model and _v_year)

for part, items in by_part.items():
    pa = assess_part(part, dmgs, decision_override=...)   # deterministic baseline cost, unchanged
    pa["pricing_source"] = "cost_db"
    if _has_vehicle:
        _lmin, _lmax, _src = get_live_price_with_source(
            part=part, make=_v_make, model=_v_model, year=_v_year, damage=dmgs[0]["damage_type"])
        pa["pricing_source"] = _src
        if _src in ("spareshub", "cache"):
            pa["cost_min"], pa["cost_max"] = _lmin, _lmax
    # ... RLM full-mode (if enabled) then runs on TOP of this, using pa's
    # cost as the reference anchor — see RLM_IMPLEMENTATION.md §6
```

**Critical dependency for replication:** `vehicle_id` must actually flow from
the API request through to this activity. In this codebase that required
tracing: router → `assessment.py` service → Temporal `shared.py` input →
`finalize_report_activity` args. It was initially wired into
`orchestrator.py` / `multi_view_loop.py` with zero effect because those are
**not** the code path that actually executes for single-image claims — only
`vlm_loop.py::finalize_report_activity` is. Verify your actual active path
via logs before assuming a wiring edit takes effect.

## 8. Wiring — Internal (`orchestrator.py::_compute_internal_damage`)

```python
_lp_cfg = config.get("live_pricing", {})
_live_internal_enabled = bool(_lp_cfg.get("enabled", False)) and bool(_lp_cfg.get("apply_to_internal", False))
_int_budget_s = float(_lp_cfg.get("internal_time_budget_s", 20.0))
_int_t_start = time.monotonic()

# inside the per-component loop:
_budget_left = _int_budget_s - (time.monotonic() - _int_t_start)
if _live_internal_enabled and _budget_left > 0 and make and model and year:
    _lmin, _lmax, _src = get_live_price_with_source(part=comp, make=make, model=model, year=year, damage=...)
    if _src in ("spareshub", "cache"):
        _raw_min, _raw_max = _lmin, _lmax
        _price_src = _src
elif _budget_left <= 0:
    logger.info(f"[LIVEPRICE-INTERNAL] time budget exhausted — {comp} using internal_db cost")
```

**`apply_to_internal` defaults to `false`.** This is deliberate, not an
oversight — two real problems found in testing:
1. Internal components (radiator, wiring_harness, frame_rail, ...) are mostly
   mechanical/electrical parts SparesHub does not stock — scraping them is a
   near-guaranteed miss, wasted network round-trips for no benefit.
2. A single exterior finding can trigger **10-12 internal candidates** for
   probability inference. Without a hard cap, internal scraping alone blew
   the `finalize_report_activity` **120s** timeout in testing (confirmed via
   a real crash log: activity timeout after cascading internal scrape calls).

Fixed by (a) making `apply_to_internal` strictly opt-in, and (b) adding
`internal_time_budget_s` (default 20s) as a **hard wall-clock cap on total
internal-component scraping per report** — once exceeded, all remaining
components skip straight to `internal_db` cost with zero further network
calls, regardless of how many are left. This makes the activity timeout safe
even with `apply_to_internal: true`.

---

## 9. Config — `configs/global_config.yaml`

```yaml
live_pricing:
  enabled: false                  # master switch. false → cost_db/repair_replace only, no network.
  apply_to_internal: false        # opt-in — see §8 for why this defaults off
  internal_time_budget_s: 20      # hard cap (seconds) on total internal scraping per report
```

Reverting fully: set `live_pricing.enabled: false`. Every call site checks
this before touching the network and falls straight back to the pre-existing
`cost_db` / `repair_replace` static pricing — no other code changes needed.
This flag was toggled on/off multiple times during development specifically
to verify this fallback is real and instant, not just documented.

---

## 10. Errors Found & Fixed (keep these if replicating)

| Bug | Symptom | Fix |
|---|---|---|
| Shopify prices invisible to naive scraping | Zero prices extracted from valid pages | Regex on embedded `"price":NNN` JSON (paise), not DOM text search |
| "Honda Honda City" query | Poor/zero SparesHub matches for vehicles with brand-in-model records | `_dedupe_make_model()` strips redundant make prefix |
| Cheapest-5 selection returned clips/accessories | Priced parts absurdly low (fog-lamp clip price for a bumper) | Switched to median of full result set |
| SparesHub 503s on burst queries | Scrape silently failed to cost_db even when the part existed | 3-query-variant fallback + exponential backoff (2s, 4s) retry |
| `vehicle_id` not reaching the pricing call | Live pricing always fell to cost_db in production despite `enabled: true` | Traced router → service → Temporal `shared.py` → confirmed `vlm_loop.py::finalize_report_activity` is the real active path (not `orchestrator.py`/`multi_view_loop.py`); wired vehicle resolution directly there |
| Internal live pricing blew the activity timeout | `finalize_report_activity` timed out at 120s on claims with many internal candidates | `apply_to_internal` opt-in default-off + `internal_time_budget_s` hard cap |

---

## 11. Replicating on a Fresh System — Checklist

1. Copy `pipeline/live_pricing/` wholesale (4 files).
2. `pip install requests beautifulsoup4` if not already present (bs4 is only
   used as the fallback text-extraction path, but the import is unconditional
   at module load).
3. Ensure `data/live_pricing/` is writable (SQLite cache auto-creates the
   directory and DB file on first write) and gitignored.
4. Add the `live_pricing:` block to `configs/global_config.yaml` (§9).
5. Confirm your vehicle record actually exposes `make`/`model`/`year` in a
   queryable form — this implementation reads them from a `Vehicle.data`
   JSONB column via `vehicle_id`; adapt the resolution block in §7 to your
   own schema.
6. Wire `get_live_price_with_source()` into your cost-finalization step for
   exterior parts (§7) and, only if you have a parts source that actually
   stocks the mechanical/electrical internals you care about, into your
   internal-damage step (§8) — leave `apply_to_internal: false` otherwise.
7. Test the fallback chain manually first: call
   `get_live_price_with_source(part, make, model, year)` with `enabled=False`
   → confirm it returns `("cost_db", ...)` immediately with no network call,
   before wiring the live path.
8. If SparesHub's HTML structure has changed since this was built, re-verify
   the `"price(?:_min|_max)?":NNN` regex still matches — inspect a raw
   response with `curl` before assuming the extractor still works.
