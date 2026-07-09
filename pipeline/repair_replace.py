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

_SEV_RANK = {"minor": 0, "moderate": 1, "severe": 2}


def _decide_part(part: str, damages: list[dict]) -> tuple[str, str]:
    """
    Scored PART-LEVEL repair/replace over all damages on the part.
      1. Hard replace: replace-only part (glass/lamp), or any 'missing_part' (gone).
      2. Else sum each damage's replace-score (class × severity) over the part
         (+ safety bonus); replace iff the total ≥ replace_threshold, else repair.
    """
    rr = _cfg()["repair_replace"]
    p = _norm(part)

    if p in {_norm(x) for x in rr["replace_only_parts"]}:
        return "replace", "replace-only part (glass/lamp)"
    always = {_norm(x) for x in rr.get("always_replace_damages", [])}
    for d in damages:
        if _norm(d.get("damage_type", "")) in always:
            return "replace", f"{d.get('damage_type')} — part missing"

    score_tbl = rr.get("replace_score", {})
    default_s = float(rr.get("default_score", 0.2))
    score, worst = 0.0, None
    for d in damages:
        dt, sv = _norm(d.get("damage_type", "")), _norm(d.get("severity", "minor"))
        by_sev = score_tbl.get(dt)
        pts = float(by_sev.get(sv, default_s)) if isinstance(by_sev, dict) else default_s
        score += pts
        if worst is None or pts > worst[0]:
            worst = (pts, d.get("damage_type", ""), d.get("severity", ""))
    if p in {_norm(x) for x in rr.get("safety_structural_parts", [])}:
        score += float(rr.get("safety_structural_bonus", 0.0))

    threshold = float(rr.get("replace_threshold", 0.8))
    if score >= threshold:
        lead = f"{worst[2]} {worst[1]}".strip() if worst else "accumulated damage"
        return "replace", f"replace (score {round(score, 2)} ≥ {threshold}; driven by {lead})"
    return "repair", f"repairable (score {round(score, 2)} < {threshold})"


def decide(part: str, damage: str, severity: str) -> tuple[str, str]:
    """Single-damage convenience wrapper over the part-level scorer."""
    return _decide_part(part, [{"damage_type": damage, "severity": severity}])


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


def assess_part(part: str, damages: list[dict], decision_override: tuple | None = None) -> dict:
    """
    Part-level repair/replace + cost over ALL damages on the part (one physical unit).
    Cost is the part's SINGLE R&R/refinish — never summed per damage (that double-counted
    labour). `damages` = [{damage_type, severity}, ...]. Returns decision + reason +
    breakdown + cost range + aggregates (damage_types, max severity) for the grouped row.

    decision_override: optional (decision, reason) tuple supplied by an external
    decision-maker (e.g. RLM). When given, it REPLACES the deterministic replace_score
    scorer — but the cost arithmetic (_rollup) is unchanged. `decision` must be
    "repair" or "replace"; an invalid value is ignored and the rule table is used.
    """
    if decision_override and str(decision_override[0]).lower() in ("repair", "replace"):
        decision = str(decision_override[0]).lower()
        reason = str(decision_override[1]) if len(decision_override) > 1 else decision
    else:
        decision, reason = _decide_part(part, damages)
    static = lookup_part_labor(part)
    breakdown, cmin, cmax = _rollup(static, decision)
    damage_types = list(dict.fromkeys(d.get("damage_type", "") for d in damages if d.get("damage_type")))
    max_sev = max((d.get("severity", "minor") for d in damages),
                  key=lambda s: _SEV_RANK.get(_norm(s), 0), default="minor")
    return {"decision": decision, "reason": reason, "breakdown": breakdown,
            "cost_min": cmin, "cost_max": cmax,
            "damage_types": damage_types, "severity": max_sev}


def internal_cost_breakdown(component: str, severity: str) -> dict:
    """Full internal result: decision + reason + breakdown + cost range (refinish=0)."""
    static = lookup_internal_labor(component)
    decision, reason = decide_internal(static["category"], severity)
    breakdown, cmin, cmax = _rollup(static, decision)
    return {"decision": decision, "reason": reason, "breakdown": breakdown,
            "cost_min": cmin, "cost_max": cmax}
