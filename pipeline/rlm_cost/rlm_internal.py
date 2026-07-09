"""
pipeline/rlm_cost/rlm_internal.py
RLM cost estimation for INTERNAL (hidden) damaged components.

Scope is COST ONLY. Probability/likelihood that a component is actually damaged
stays 100% deterministic — the noisy-OR model in internal_damage_db.py /
orchestrator._compute_internal_damage() is already a principled calculation with no
ground-truth problem of its own, and RLM adds nothing by second-guessing it. RLM
here only reasons about repair cost GIVEN a component has already survived the
confidence threshold — exactly mirroring what rlm_full.py does for exterior parts.

Repair-vs-replace for internal components stays 100% rule-based (decide_internal() in
repair_replace.py) — there is no RLM decision-reasoning equivalent for internal parts.
"""

import logging
from typing import Optional

from pipeline.rlm_cost.rlm_engine import run_rlm_cost_loop
from pipeline.rlm_cost.constraints import check_internal_constraints

logger = logging.getLogger(__name__)


_INTERNAL_SYSTEM = """\
You are an auto mechanic/electrician estimator writing Python to compute a fair \
repair cost for ONE internal (hidden, non-visible) vehicle component believed \
damaged. You are NOT given a formula — decide the calculation yourself.

FACTS available as pre-defined variables (real data — never invent new prices):
  reference_cost_min, reference_cost_max   # INR full-repair cost range from a \
                                             # parts/labour database — a REFERENCE \
                                             # to stay broadly consistent with, not \
                                             # a value you must match exactly
  category                                  # "structural" | "core" | "bracket" | \
                                             # "trim" — how critical/complex this \
                                             # component is to access and repair
  damage_type                               # inherited damage class, e.g. "crumpled"
  severity                                  # "minor" | "moderate" | "severe" of the \
                                             # EXTERIOR damage that implicated this \
                                             # hidden component

YOUR JOB — reason first, then code:
  1. Write 2-3 lines as Python COMMENTS: what does repairing or replacing this \
     specific component actually involve, given its category and the exterior \
     severity that implicated it? Structural/core components generally require \
     more careful, longer labour (removal of surrounding parts to access them) than \
     small brackets/trim, which are quick.
  2. Write Python computing parts cost + labour cost using your own judgement, \
     anchored to reference_cost_min/max as a sanity guide.

REQUIREMENTS for your code:
  - Valid, self-contained Python only: no imports, no file/network, no while loops, \
    no function/class definitions
  - End by assigning:
      result = {"parts": <int INR>, "labour": <int INR>, "total": <int INR>, \
"labour_hours": <float>}
  - total must equal parts + labour
  - Keep the total broadly consistent with reference_cost_min/max for this category \
    (do not wildly exceed or undercut it without good reason in your comments)

Output your reasoning comments followed by your code. No markdown fences, no prose \
outside comments."""


def compute_internal_cost_rlm(
    component: str,
    category: str,
    reference_cost_min: float,
    reference_cost_max: float,
    damage_type: str,
    severity: str,
    config: dict,
) -> Optional[dict]:
    """
    Genuine RLM for ONE internal component's raw repair cost (NOT probability-
    weighted — the caller applies confidence afterwards, unchanged).

    Returns {parts, labour, total, cost_min, cost_max, labour_hours, iterations,
    reason} or None (caller falls back to repair_replace.internal_cost_breakdown).
    Never raises.
    """
    rlm_cfg = config.get("rlm", {})
    max_attempts = int(rlm_cfg.get("internal_max_attempts", rlm_cfg.get("max_attempts", 3)))

    variables = {
        "reference_cost_min": float(reference_cost_min),
        "reference_cost_max": float(reference_cost_max),
        "category":           str(category),
        "damage_type":        str(damage_type or "damage"),
        "severity":           str(severity or "moderate"),
    }
    user_context = (
        f"Hidden component scenario: component='{component}', category='{category}', "
        f"implicated by {severity} exterior damage ({damage_type}). "
        f"Reference cost range: ₹{reference_cost_min:.0f}-{reference_cost_max:.0f}. "
        "Reason about the likely repair, then write your cost code."
    )

    def _verify(result):
        return check_internal_constraints(result, category, reference_cost_min, reference_cost_max)

    r = run_rlm_cost_loop(
        system_prompt=_INTERNAL_SYSTEM, user_context=user_context, variables=variables,
        verify_fn=_verify, config=config, max_attempts=max_attempts,
        per_call_num_predict=400, log_prefix=f"RLM-INT:{component}",
    )
    if not r:
        return None

    total = int(r["total"])
    band = 0.15
    cost_min = int(round(total * (1 - band)))
    cost_max = int(round(total * (1 + band)))
    lh = round(float(r.get("labour_hours", 0.0) or 0.0), 1)
    return {
        "parts": int(r["parts"]), "labour": int(r["labour"]), "total": total,
        "cost_min": cost_min, "cost_max": cost_max, "labour_hours": lh,
        "iterations": r["_iterations"],
        "reason": f"[RLM] {component} — {lh}h labour (model-reasoned), "
                  f"verified by constraints in {r['_iterations']} iteration(s)",
    }
