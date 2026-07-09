"""
pipeline/rlm_cost/constraints.py
Constraint-based verification for RLM cost output (Phase 4 — no ground truth).

The RLM's generated code must produce a breakdown {parts, labour, paint, total}.
check_constraints() returns a list of human-readable violation strings. An empty
list = the answer satisfies every rule and is accepted. Any violation is fed back
to the RLM to drive the next recursive attempt.

We verify by RULES the answer must obey — NOT by matching a pre-computed baseline.
The parts anchor (C5) cross-checks against the live-scrape/labor_db reference price,
which is the one genuinely-independent external signal.
"""

from typing import Any, Dict, List

# Tunable bounds.
_MIN_TOTAL = 500          # a single part repair below this is implausible (INR)
_MAX_TOTAL = 500000       # above this is a total-loss flag, not a part repair (INR)
_PARTS_TOL_REPLACE = 0.30  # replace: parts within ±30% of reference price
_PARTS_MAX_REPAIR = 0.40   # repair: parts ≤ 40% of reference (only a fraction is used)
_MAX_TOTAL_PARTS_RATIO = 8.0  # total must not exceed 8× the reference part price
_SUM_TOL = 1.0            # rupees: |total - (parts+labour+paint)| allowed rounding slack
_MIN_BODY_HOURS = 0.3     # a real body-repair job takes at least this long
_MAX_BODY_HOURS = 40.0    # ...and no single panel exceeds this
_MAX_REFINISH_HOURS = 20.0  # paint/refinish upper bound


def _num(x: Any):
    """Coerce to float, or None if not a real number."""
    try:
        if isinstance(x, bool):
            return None
        return float(x)
    except (TypeError, ValueError):
        return None


def check_constraints(result: Any, reference_parts_price: float, decision: str) -> List[str]:
    """
    Validate an RLM cost result against the rule set. Returns [] if all pass,
    else a list of violation messages (fed back to the RLM for the next attempt).

    result: expected dict {parts, labour, paint, total} (numbers).
    reference_parts_price: the live-scrape / labor_db anchor for this part.
    decision: "repair" | "replace" — governs the parts anchor rule.
    """
    v: List[str] = []

    # C1 — valid structured numeric output.
    if not isinstance(result, dict):
        return ["C1: result is not a dict with keys parts/labour/paint/total"]
    parts  = _num(result.get("parts"))
    labour = _num(result.get("labour"))
    paint  = _num(result.get("paint"))
    total  = _num(result.get("total"))
    if None in (parts, labour, paint, total):
        return ["C1: parts/labour/paint/total must all be numbers"]

    # C3 — positivity.
    if total <= 0:
        v.append(f"C3: total must be > 0 (got {total})")
    for name, val in (("parts", parts), ("labour", labour), ("paint", paint)):
        if val < 0:
            v.append(f"C3: {name} must be >= 0 (got {val})")

    # C2 — internal consistency: the components must sum to the total.
    if abs(total - (parts + labour + paint)) > _SUM_TOL:
        v.append(
            f"C2: parts+labour+paint ({parts+labour+paint:.0f}) must equal "
            f"total ({total:.0f}) — check you ADDED (not multiplied) the components"
        )

    # C4 — plausible band.
    if not (_MIN_TOTAL <= total <= _MAX_TOTAL):
        v.append(f"C4: total {total:.0f} must be within ₹{_MIN_TOTAL}–{_MAX_TOTAL}")

    # C5 — parts anchor against the independent reference price.
    ref = _num(reference_parts_price) or 0.0
    if ref > 0:
        if decision == "replace":
            lo, hi = ref * (1 - _PARTS_TOL_REPLACE), ref * (1 + _PARTS_TOL_REPLACE)
            if not (lo <= parts <= hi):
                v.append(
                    f"C5: on REPLACE, parts ({parts:.0f}) must be within ±30% of the "
                    f"reference part price ₹{ref:.0f} (i.e. ₹{lo:.0f}–{hi:.0f})"
                )
        else:  # repair
            if parts > ref * _PARTS_MAX_REPAIR:
                v.append(
                    f"C5: on REPAIR, parts ({parts:.0f}) must be ≤ 40% of the reference "
                    f"part price ₹{ref:.0f} (i.e. ≤ ₹{ref * _PARTS_MAX_REPAIR:.0f})"
                )

    # C6 — ratio sanity: labour can't absurdly dwarf the part.
    if ref > 0 and total > _MAX_TOTAL_PARTS_RATIO * ref:
        v.append(
            f"C6: total {total:.0f} must not exceed {_MAX_TOTAL_PARTS_RATIO:.0f}× the "
            f"reference part price ₹{ref:.0f} (i.e. ≤ ₹{_MAX_TOTAL_PARTS_RATIO * ref:.0f})"
        )

    # C7/C8 — labour-hour sanity (only when RLM reasoned the hours). A real body-shop
    # job is bounded; these catch a hallucinated 500-hour estimate.
    bh = _num(result.get("body_hours"))
    if bh is not None and not (_MIN_BODY_HOURS <= bh <= _MAX_BODY_HOURS):
        v.append(f"C7: body_hours {bh} must be within {_MIN_BODY_HOURS}–{_MAX_BODY_HOURS}")
    rh = _num(result.get("refinish_hours"))
    if rh is not None and not (0 <= rh <= _MAX_REFINISH_HOURS):
        v.append(f"C8: refinish_hours {rh} must be within 0–{_MAX_REFINISH_HOURS}")

    return v


# ── Internal (hidden) component constraints — no probability, cost only ────────
# Category-based plausibility bands (INR) derived from the actual spread of raw
# costs in INTERNAL_COMPONENT_DB: structural (frame rails, pillars) is the most
# expensive/complex tier down to trim (clips, seals) the cheapest/simplest.
_CATEGORY_BANDS = {
    "structural": (4000, 80000),
    "core":       (1500, 50000),
    "bracket":    (400,  15000),
    "trim":       (150,  5000),
}
_DEFAULT_INTERNAL_BAND = (400, 30000)
_INTERNAL_SUM_TOL = 1.0
_INTERNAL_REF_LO_MULT = 0.10   # parts cost must be >= 10% of the DB reference midpoint
_INTERNAL_REF_HI_MULT = 4.00   # ...and <= 400% of it (loose — RLM has real latitude)


def check_internal_constraints(
    result: Any, category: str, reference_cost_min: float, reference_cost_max: float,
) -> List[str]:
    """
    Validate an RLM internal-component cost result. Returns [] if all pass.
    Scope is COST ONLY — this never touches probability/confidence, which stays
    the deterministic noisy-OR model in internal_damage_db.py.

    result: expected dict {parts, labour, total, labour_hours}.
    category: "structural" | "core" | "bracket" | "trim" (drives the plausibility band).
    reference_cost_min/max: the internal_db (or live) raw-cost range — a loose
        sanity anchor, not a tight match requirement.
    """
    v: List[str] = []

    if not isinstance(result, dict):
        return ["I1: result is not a dict with keys parts/labour/total"]
    parts  = _num(result.get("parts"))
    labour = _num(result.get("labour"))
    total  = _num(result.get("total"))
    if None in (parts, labour, total):
        return ["I1: parts/labour/total must all be numbers"]

    if total <= 0:
        v.append(f"I3: total must be > 0 (got {total})")
    for name, val in (("parts", parts), ("labour", labour)):
        if val < 0:
            v.append(f"I3: {name} must be >= 0 (got {val})")

    if abs(total - (parts + labour)) > _INTERNAL_SUM_TOL:
        v.append(
            f"I2: parts+labour ({parts+labour:.0f}) must equal total ({total:.0f}) "
            "— check you ADDED (not multiplied) the components"
        )

    lo, hi = _CATEGORY_BANDS.get(category, _DEFAULT_INTERNAL_BAND)
    if not (lo <= total <= hi):
        v.append(f"I4: total {total:.0f} must be within the '{category}' band ₹{lo}–{hi}")

    ref_min = _num(reference_cost_min) or 0.0
    ref_max = _num(reference_cost_max) or 0.0
    ref_mid = (ref_min + ref_max) / 2 if (ref_min or ref_max) else 0.0
    if ref_mid > 0:
        rlo, rhi = ref_mid * _INTERNAL_REF_LO_MULT, ref_mid * _INTERNAL_REF_HI_MULT
        if not (rlo <= parts <= rhi):
            v.append(
                f"I5: parts {parts:.0f} is far outside the reference range for this "
                f"component (~₹{ref_mid:.0f}); keep it within ₹{rlo:.0f}–{rhi:.0f}"
            )

    lh = _num(result.get("labour_hours"))
    if lh is not None:
        bounds = (0.5, 20.0) if category in ("structural", "core") else (0.2, 8.0)
        if not (bounds[0] <= lh <= bounds[1]):
            v.append(
                f"I6: labour_hours {lh} must be within {bounds[0]}–{bounds[1]} "
                f"for category '{category}'"
            )

    return v
