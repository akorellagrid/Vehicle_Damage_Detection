"""
pipeline/repair_replace.py — repair-vs-replace decision + hours-forward cost rollup.

Deterministic, backend-only (no LLM). Cost is computed FORWARD from native labour hours:

    labour_cost = body_hours × rate[labour_type] × difficulty
    paint_cost  = refinish_hours × (paint_rate + material_rate)
    parts_price = full part price on REPLACE; a small fraction on REPAIR
    total       = parts_price + labour_cost + paint_cost
    cost_min/max = total ∓ estimate_band

Static hours + parts_price come from models/vlm_reasoning/labor_db.py (seeded offline by
scripts/seed_labor.py). Rates, rule sets and factors come from configs/cost.yaml.
"""

from functools import lru_cache
from pathlib import Path

import yaml

from models.vlm_reasoning.labor_db import lookup_part_labor, lookup_internal_labor

_CFG_PATH = Path(__file__).resolve().parents[1] / "configs" / "cost.yaml"


@lru_cache(maxsize=1)
def _cfg() -> dict:
    return yaml.safe_load(_CFG_PATH.read_text())


def _norm(s: str) -> str:
    return str(s).lower().strip()


# ── decisions ──────────────────────────────────────────────────────────────────

def decide(part: str, damage: str, severity: str) -> tuple[str, str]:
    """External (part, damage, severity) → ('repair'|'replace', reason)."""
    rr = _cfg()["repair_replace"]
    p, d, s = _norm(part), _norm(damage), _norm(severity)
    if p in {_norm(x) for x in rr["replace_only_parts"]}:
        return "replace", "replace-only part (glass/lamp)"
    if p in {_norm(x) for x in rr["safety_structural_parts"]}:
        return "replace", "safety / structural part"
    if d in {_norm(x) for x in rr["replace_damages"]}:
        return "replace", f"{damage} not economically repairable"
    if s in {_norm(x) for x in rr.get("replace_severities", [])}:
        return "replace", "severe damage"
    return "repair", "repairable"


def decide_internal(category: str, severity: str) -> tuple[str, str]:
    """Internal component → decision. Structural internals are pulled/sectioned (repair)
    unless the exterior was severe; everything else is replaced."""
    rr = _cfg()["repair_replace"]
    if category in rr["internal_repairable_categories"] and _norm(severity) != "severe":
        return "repair", "structural internal — pull/section (exterior not severe)"
    return "replace", "component replaced"


# ── forward rollup ───────────────────────────────────────────────────────────

def _rollup(static: dict, decision: str) -> tuple[dict, int, int]:
    cfg   = _cfg()
    rates = cfg["rates"]
    band  = float(cfg.get("estimate_band", 0.15))
    rpf   = float(cfg.get("repair_parts_factor", 0.10))

    op       = static[decision]                      # {body, refinish}
    rate     = rates.get(static["labor_type"], rates["body"])
    body_h   = float(op.get("body", 0.0))
    refin_h  = float(op.get("refinish", 0.0))
    diff     = float(static.get("difficulty_mult", 1.0))

    body_cost   = int(round(body_h * rate * diff))
    paint_labor = int(round(refin_h * rates["paint"]))
    paint_mat   = int(round(refin_h * rates["material"]))
    parts = int(static["parts_price"]) if decision == "replace" \
        else int(round(static["parts_price"] * rpf))

    total = parts + body_cost + paint_labor + paint_mat
    cmin  = int(round(total * (1 - band)))
    cmax  = int(round(total * (1 + band)))

    breakdown = {
        "parts_price":      parts,
        "body_labor_hours": round(body_h, 1),
        "body_labor_cost":  body_cost,
        "refinish_hours":   round(refin_h, 1),
        "paint_labor_cost": paint_labor,
        "paint_material":   paint_mat,
        "labor_type":       static["labor_type"],
        "difficulty_mult":  round(diff, 2),
    }
    return breakdown, cmin, cmax


def cost_breakdown(part: str, damage: str, severity: str) -> dict:
    """Full external result: decision + reason + breakdown + cost range."""
    decision, reason = decide(part, damage, severity)
    static = lookup_part_labor(part)
    breakdown, cmin, cmax = _rollup(static, decision)
    return {"decision": decision, "reason": reason, "breakdown": breakdown,
            "cost_min": cmin, "cost_max": cmax}


def internal_cost_breakdown(component: str, severity: str) -> dict:
    """Full internal result: decision + reason + breakdown + cost range (refinish=0)."""
    static = lookup_internal_labor(component)
    decision, reason = decide_internal(static["category"], severity)
    breakdown, cmin, cmax = _rollup(static, decision)
    return {"decision": decision, "reason": reason, "breakdown": breakdown,
            "cost_min": cmin, "cost_max": cmax}
