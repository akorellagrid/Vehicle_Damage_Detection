"""
pipeline/rlm_cost/rlm_full.py
RLM cost estimation for EXTERIOR damaged parts.

REBUILT — the first version handed the model a formula with two number blanks to
fill; that was not genuine RLM (it never reasoned about or wrote the calculation
itself). This version gives the model only FACTS (part price, rates, damage
description) and a required OUTPUT SHAPE — the model reasons about what the repair
actually needs and writes its own Python to compute the cost. See rlm_engine.py for
the shared reasoning->codegen->execute->verify->retry loop and its honesty notes.
"""

import logging
from typing import Optional

from pipeline.rlm_cost.rlm_engine import run_rlm_cost_loop
from pipeline.rlm_cost.constraints import check_constraints

logger = logging.getLogger(__name__)


_EXTERIOR_SYSTEM = """\
You are an expert auto body-shop estimator writing Python to compute a fair repair \
cost for ONE damaged exterior vehicle part. You are NOT given a formula — you decide \
the calculation yourself, based on the facts and your own judgement.

FACTS available as pre-defined variables (real data — use them, never invent new \
prices or rates):
  parts_price             # INR, full price of a new part (fact)
  body_rate                # INR per body-labour hour (fact)
  paint_rate                # INR per paint-labour hour (fact)
  material_rate              # INR per paint-material hour (fact)
  repair_parts_factor        # fraction of parts_price used on REPAIR, e.g. 0.1 (fact)
  difficulty                  # a difficulty multiplier already set for this part (fact)
  decision                   # "repair" or "replace" — already decided, do not change
  damage_type                 # e.g. "crumpled", "scratch", "missing_part"
  severity                    # "minor" | "moderate" | "severe"
  typical_body_hours          # a DB reference body-labour-hours figure — a STARTING \
                               # POINT for a typical job on this part, not a rule
  typical_refinish_hours      # a DB reference paint-hours figure — a starting point

YOUR JOB — reason first, then code:
  1. Write 2-4 lines as Python COMMENTS explaining what this specific repair actually \
     involves: is the damage confined, or does it need extra care (structural \
     alignment, multi-step panel work, hidden fastener replacement)? Should your \
     hours differ from the typical reference, and why?
  2. Then write Python that computes the cost using YOUR OWN calculation. Real \
     body-shop costing is always parts-cost plus labour-cost-from-hours plus \
     paint-cost-from-hours — but YOU decide the exact hours (grounded in the typical \
     reference, adjusted for this damage) and whether any other adjustment applies.

REQUIREMENTS for your code:
  - Valid, self-contained Python only: no imports, no file/network access, no while \
    loops, no function/class definitions (straight-line code, if/else and for-loops \
    over small fixed ranges are fine)
  - End by assigning:
      result = {"parts": <int INR>, "labour": <int INR>, "paint": <int INR>, \
"total": <int INR>, "body_hours": <float>, "refinish_hours": <float>}
  - total must equal parts + labour + paint
  - Keep body_hours in [0.3, 40] and refinish_hours in [0, 20] — realistic body-shop \
    bounds
  - Keep the total proportionate to parts_price — a repair job costing many times \
    the part's own value is not realistic

Output your reasoning comments followed by your code. No markdown fences, no prose \
outside comments."""


def compute_cost_rlm(
    part: str,
    decision: str,
    part_static: dict,
    rates: dict,
    reference_parts_price: float,
    repair_parts_factor: float,
    estimate_band: float,
    config: dict,
    damage_type: str = "damage",
    severity: str = "moderate",
) -> Optional[dict]:
    """
    Genuine RLM: the model reasons about the repair and WRITES its own cost code —
    no formula is given to it. Verified by constraints (no baseline); a violation is
    fed back so the model can reconsider its approach on the next attempt.

    Returns {parts, labour, paint, total, cost_min, cost_max, body_hours,
    refinish_hours, iterations, reason} or None (caller falls back to the
    deterministic repair_replace._rollup). Never raises.
    """
    rlm_cfg = config.get("rlm", {})
    max_attempts = int(rlm_cfg.get("max_attempts", 3))

    op = part_static.get(decision, part_static.get("replace", {}))
    variables = {
        "parts_price":            float(reference_parts_price),
        "body_rate":               float(rates.get(part_static.get("labor_type", "body"), rates.get("body", 325))),
        "paint_rate":              float(rates.get("paint", 375)),
        "material_rate":           float(rates.get("material", 225)),
        "repair_parts_factor":     float(repair_parts_factor),
        "difficulty":              float(part_static.get("difficulty_mult", 1.0)),
        "decision":                str(decision),
        "damage_type":             str(damage_type or "damage"),
        "severity":                str(severity or "moderate"),
        "typical_body_hours":      float(op.get("body", 2.0)),
        "typical_refinish_hours":  float(op.get("refinish", 1.0)),
    }
    user_context = (
        f"Repair scenario: part='{part}', decision='{decision}', "
        f"damage='{severity} {damage_type}'. "
        f"parts_price=₹{variables['parts_price']:.0f}, "
        f"typical_body_hours={variables['typical_body_hours']}, "
        f"typical_refinish_hours={variables['typical_refinish_hours']}. "
        "Reason about this specific repair, then write your cost code."
    )

    def _verify(result):
        return check_constraints(result, reference_parts_price, decision)

    r = run_rlm_cost_loop(
        system_prompt=_EXTERIOR_SYSTEM, user_context=user_context, variables=variables,
        verify_fn=_verify, config=config, max_attempts=max_attempts,
        per_call_num_predict=500, log_prefix=f"RLM-EXT:{part}",
    )
    if not r:
        return None

    total = int(r["total"])
    cost_min = int(round(total * (1 - estimate_band)))
    cost_max = int(round(total * (1 + estimate_band)))
    bh = round(float(r.get("body_hours", 0.0) or 0.0), 1)
    rh = round(float(r.get("refinish_hours", 0.0) or 0.0), 1)
    return {
        "parts": int(r["parts"]), "labour": int(r["labour"]), "paint": int(r["paint"]),
        "total": total, "body_hours": bh, "refinish_hours": rh,
        "cost_min": cost_min, "cost_max": cost_max, "iterations": r["_iterations"],
        "reason": f"[RLM] {decision} — {bh}h body + {rh}h paint (model-reasoned), "
                  f"verified by constraints in {r['_iterations']} iteration(s)",
    }
