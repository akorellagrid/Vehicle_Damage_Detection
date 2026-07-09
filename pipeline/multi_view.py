"""
pipeline/multi_view.py

Semantic multi-view aggregation for vehicle damage assessment.

Instead of pixel stitching (which breaks on 3D curved surfaces), this module
treats the car as a part-adjacency graph and aggregates 4 independent per-view
FinalDamageReport outputs into a single MultiViewDamageReport.

Entry point: build_multi_view_report(per_view_reports, ...)
"""

from __future__ import annotations

import logging
from collections import defaultdict
from typing import Dict, List, Optional

from pipeline.schema import (
    Contradiction,
    DamagePartEntry,
    ImpactZone,
    IncidentAssessment,
    MultiViewDamageReport,
    ViewObservation,
)

logger = logging.getLogger(__name__)

VALID_VIEWS = frozenset({"front", "left", "right", "rear"})

_SEVERITY_RANK: Dict[str, int] = {"minor": 1, "moderate": 2, "severe": 3}
_RANK_SEVERITY: Dict[int, str] = {1: "minor", 2: "moderate", 3: "severe"}

# ── Visibility weighting (dual face-slot + corner-view) ───────────────────────
# Upload slots stay face-based (front/left/right/rear); each per-view report ALSO
# carries its Stage-0 classified CORNER view (front_left/...). We weight every
# observation by whether that corner view can physically SEE the part: a view that
# can't is down-weighted (never out-votes / corroborates a view that can), but is
# NOT deleted — so a part survives when no seeing view exists.
_VISIBLE_WEIGHT = 1.0   # the corner view can physically SEE the part
_BLIND_WEIGHT   = 0.3   # it can't — down-weighted
_SEEING_FLOOR   = 0.5   # weight ≥ this counts as a "seeing" observation

from pipeline.view_parts import _can_see

# ── Part-to-face mapping ──────────────────────────────────────────────────────
# Which of the 4 ground-level views each part is visible from.
PART_TO_FACE: Dict[str, List[str]] = {
    "front_bumper":     ["front"],
    "rear_bumper":      ["rear"],
    "hood":             ["front"],
    "grille":           ["front"],
    "windshield":       ["front"],
    "rear_windshield":  ["rear"],
    "left_fender":      ["front", "left"],
    "right_fender":     ["front", "right"],
    "front_left_door":  ["left"],
    "front_right_door": ["right"],
    "rear_left_door":   ["left"],
    "rear_right_door":  ["right"],
    "roof_panel":       [],  # not visible from ground-level side views
    "trunk_lid":        ["rear"],
    "tailgate":         ["rear"],
    "quarter_panel":    ["left", "right", "rear"],
    "headlight":        ["front"],
    "taillight":        ["rear"],
    "fog_lamp":         ["front", "rear"],
    "side_mirror":      ["left", "right"],
    "wheel":            ["front", "left", "right", "rear"],
    "tire":             ["front", "left", "right", "rear"],
    "a_pillar":         ["front", "left", "right"],
    "b_pillar":         ["left", "right"],
    "c_pillar":         ["left", "right", "rear"],
    "rocker_panel":     ["left", "right"],
    "radiator_support": ["front"],
}

# ── Part-adjacency graph ──────────────────────────────────────────────────────
# Two parts are adjacent if they share a physical boundary on the car body.
# Edges are bidirectional (A→B implies B→A). Used to find impact clusters.
PART_ADJACENCY: Dict[str, List[str]] = {
    "front_bumper":     ["left_fender", "right_fender", "hood", "headlight",
                         "fog_lamp", "grille", "radiator_support"],
    "rear_bumper":      ["trunk_lid", "tailgate", "taillight", "quarter_panel",
                         "rear_left_door", "rear_right_door"],
    "hood":             ["front_bumper", "left_fender", "right_fender", "windshield",
                         "headlight", "grille", "radiator_support"],
    "grille":           ["front_bumper", "hood", "headlight", "radiator_support"],
    "windshield":       ["hood", "roof_panel", "a_pillar", "left_fender", "right_fender"],
    "rear_windshield":  ["trunk_lid", "tailgate", "roof_panel", "c_pillar"],
    "left_fender":      ["front_bumper", "hood", "front_left_door", "headlight",
                         "a_pillar", "windshield"],
    "right_fender":     ["front_bumper", "hood", "front_right_door", "headlight",
                         "a_pillar", "windshield"],
    "front_left_door":  ["left_fender", "rear_left_door", "roof_panel", "a_pillar",
                         "b_pillar", "rocker_panel", "side_mirror"],
    "front_right_door": ["right_fender", "rear_right_door", "roof_panel", "a_pillar",
                         "b_pillar", "rocker_panel", "side_mirror"],
    "rear_left_door":   ["front_left_door", "rear_bumper", "trunk_lid", "quarter_panel",
                         "b_pillar", "c_pillar", "rocker_panel"],
    "rear_right_door":  ["front_right_door", "rear_bumper", "trunk_lid", "quarter_panel",
                         "b_pillar", "c_pillar", "rocker_panel"],
    "roof_panel":       ["windshield", "rear_windshield", "front_left_door",
                         "front_right_door", "rear_left_door", "rear_right_door",
                         "a_pillar", "b_pillar", "c_pillar"],
    "trunk_lid":        ["rear_bumper", "rear_left_door", "rear_right_door",
                         "rear_windshield", "quarter_panel", "tailgate", "taillight"],
    "tailgate":         ["rear_bumper", "trunk_lid", "taillight", "rear_windshield"],
    "quarter_panel":    ["rear_left_door", "rear_right_door", "rear_bumper",
                         "trunk_lid", "c_pillar", "taillight"],
    "headlight":        ["front_bumper", "hood", "left_fender", "right_fender", "grille"],
    "taillight":        ["rear_bumper", "trunk_lid", "tailgate", "quarter_panel"],
    "fog_lamp":         ["front_bumper"],
    "side_mirror":      ["front_left_door", "front_right_door"],
    "wheel":            ["tire", "rocker_panel"],
    "tire":             ["wheel"],
    "a_pillar":         ["windshield", "left_fender", "right_fender",
                         "front_left_door", "front_right_door", "roof_panel"],
    "b_pillar":         ["front_left_door", "front_right_door", "rear_left_door",
                         "rear_right_door", "roof_panel", "rocker_panel"],
    "c_pillar":         ["rear_windshield", "rear_left_door", "rear_right_door",
                         "roof_panel", "trunk_lid", "quarter_panel"],
    "rocker_panel":     ["front_left_door", "front_right_door", "rear_left_door",
                         "rear_right_door", "wheel", "b_pillar"],
    "radiator_support": ["front_bumper", "hood", "grille"],
}


# ── Step 1: Merge views → part_observations ───────────────────────────────────

def _merge_views(
    per_view_reports: Dict[str, dict],
    per_view_views: Optional[Dict[str, str]] = None,
) -> Dict[str, List[ViewObservation]]:
    """
    Collect observations from every view's damage_part_map into a dict keyed
    by (part, damage_type). Returns part → list of ViewObservations.

    Each observation's `confidence` carries the VISIBILITY WEIGHT (1.0 if the slot's
    corner view can see the part, else 0.3) so downstream corroboration/contradiction
    only let seeing views vote.
    """
    per_view_views = per_view_views or {}
    # Key: (part, damage_type) to avoid merging unrelated damage on the same part.
    grouped: Dict[tuple, List[ViewObservation]] = defaultdict(list)

    for view_name, report in per_view_reports.items():
        corner_view = per_view_views.get(view_name, "ambiguous")
        for entry in report.get("damage_part_map", []):
            part        = entry.get("part", "")
            damage_type = entry.get("damage", "")
            severity    = entry.get("severity", "minor")
            if not part or not damage_type:
                continue
            weight = _VISIBLE_WEIGHT if _can_see(part, corner_view) else _BLIND_WEIGHT
            obs = ViewObservation(
                view=view_name,
                damage_type=damage_type,
                severity=severity,
                confidence=weight,
            )
            grouped[(part, damage_type)].append(obs)

    # Expose as part → list (includes damage_type in each obs so callers can filter)
    part_obs: Dict[str, List[ViewObservation]] = defaultdict(list)
    for (part, _damage_type), obs_list in grouped.items():
        part_obs[part].extend(obs_list)

    return dict(part_obs)


# ── Step 2: Corroboration scores ──────────────────────────────────────────────

def _build_corroboration_map(
    part_observations: Dict[str, List[ViewObservation]],
) -> Dict[str, float]:
    """
    Score 0.0–1.0 for each damaged part. Only views that can physically SEE the part
    (weight ≥ _SEEING_FLOOR) count toward corroboration — a blind view reporting a
    part it can't see does not inflate the score. A part seen in 2 seeing views = 0.5,
    in all 4 = 1.0. Single seeing view = 0.25.
    """
    result = {}
    for part, obs_list in part_observations.items():
        seeing_views = {o.view for o in obs_list if o.confidence >= _SEEING_FLOOR}
        result[part] = min(1.0, len(seeing_views) / 4.0)
    return result


# ── Step 3: Impact zones ──────────────────────────────────────────────────────

def _find_impact_zones(
    part_observations: Dict[str, List[ViewObservation]],
) -> List[ImpactZone]:
    """
    Walk the PART_ADJACENCY graph. For each damaged part, find how many adjacent
    parts are also damaged. Zones with ≥3 connected damaged neighbours are
    "structural" (likely a collision, not surface wear).
    """
    damaged = set(part_observations.keys())
    zones: List[ImpactZone] = []
    seen: set = set()

    for part in damaged:
        if part in seen:
            continue
        damaged_neighbors = [n for n in PART_ADJACENCY.get(part, []) if n in damaged]
        if not damaged_neighbors:
            continue
        zone_sev = "structural" if len(damaged_neighbors) >= 2 else "localized"
        zones.append(ImpactZone(
            epicenter=part,
            connected_damage=damaged_neighbors,
            zone_severity=zone_sev,
        ))
        seen.add(part)
        seen.update(damaged_neighbors)

    return zones


# ── Step 4: Contradiction detection ──────────────────────────────────────────

def _find_contradictions(
    part_observations: Dict[str, List[ViewObservation]],
) -> List[Contradiction]:
    """
    Flag any part where the same damage_type is reported with a severity
    difference of ≥2 ranks across views (e.g., minor vs severe).
    """
    contradictions: List[Contradiction] = []

    for part, obs_list in part_observations.items():
        # Only views that can SEE the part get to debate its severity — a blind view's
        # severity guess shouldn't trigger a (false) contradiction escalation.
        seeing = [o for o in obs_list if o.confidence >= _SEEING_FLOOR]
        # Group by damage_type to compare apples-to-apples.
        by_damage: Dict[str, List[ViewObservation]] = defaultdict(list)
        for o in seeing:
            by_damage[o.damage_type].append(o)

        for damage_type, obs in by_damage.items():
            if len(obs) < 2:
                continue
            ranks = [_SEVERITY_RANK.get(o.severity, 2) for o in obs]
            if max(ranks) - min(ranks) >= 2:
                contradictions.append(Contradiction(
                    part=part,
                    observations=obs,
                    reason=(
                        f"{damage_type} on {part}: severity ranges from "
                        f"{_RANK_SEVERITY[min(ranks)]} to {_RANK_SEVERITY[max(ranks)]} "
                        f"across {len(obs)} views"
                    ),
                ))

    return contradictions


# ── Step 5: Unified damage map (deduplicated, priced once) ────────────────────

def _build_unified_damage_map(
    per_view_reports: Dict[str, dict],
    per_view_views: Optional[Dict[str, str]] = None,
) -> List[DamagePartEntry]:
    """
    Group damage across all views by PART (one physical unit → one row, one
    repair/replace decision, one cost) — matching the single-view orchestrator.
    Distinct damage CLASSES on the same part are collected into that part's
    `damages` list (de-duplicated across views), then costed ONCE via assess_part
    (hours-forward parts/labour/paint breakdown) — never per-damage and never
    summed per view (that double-counted labour).

    Visibility filtering (dual corner-view): if ANY view that can physically SEE the
    part reported it, blind-view-only damage classes are DROPPED (a cross-view
    hallucination can't inflate cost). If NO view could see the part, everything is
    kept (never silently lose a damaged part). Ambiguous views count as seeing.

    Adjacent-part merging is intentionally NOT done — a dent on left_fender and a
    dent on front_left_door are two real parts. The PART_ADJACENCY graph is used
    for impact-zone detection (see _find_impact_zones), not for grouping.
    """
    per_view_views = per_view_views or {}
    from collections import OrderedDict
    from pipeline.repair_replace import assess_part
    from pipeline.schema import CostBreakdown

    # part -> {"classes": OrderedDict(dmg -> {sev, seen_by_seeing}), "any_seeing", "conf"}
    by_part: "OrderedDict[str, dict]" = OrderedDict()

    for slot_name, report in per_view_reports.items():
        corner_view = per_view_views.get(slot_name, "ambiguous")
        # Max detection confidence per part across all views (UI confidence column).
        det_conf: Dict[str, float] = {}
        for d in report.get("detections_with_bbox", []):
            p = d.get("part", "")
            if p:
                det_conf[p] = max(det_conf.get(p, 0.0), float(d.get("confidence", 0.0) or 0.0))

        for entry in report.get("damage_part_map", []):
            part   = entry.get("part", "")
            damage = entry.get("damage", "")
            sev    = entry.get("severity", "minor")
            if not part or not damage:
                continue
            seeing = _can_see(part, corner_view)
            slot = by_part.setdefault(
                part, {"classes": OrderedDict(), "any_seeing": False, "conf": 0.0})
            if seeing:
                slot["any_seeing"] = True
            # Each report row may bundle multiple classes ("crumpled + dent"); split them.
            for dmg in (d.strip() for d in damage.split("+")):
                if not dmg:
                    continue
                rec = slot["classes"].get(dmg)
                if rec is None:
                    slot["classes"][dmg] = {"sev": sev, "seen_by_seeing": seeing}
                else:
                    rec["seen_by_seeing"] = rec["seen_by_seeing"] or seeing
            slot["conf"] = max(slot["conf"], det_conf.get(part, 0.0))

    unified: List[DamagePartEntry] = []
    for part, slot in by_part.items():
        classes = slot["classes"]
        if slot["any_seeing"]:
            kept = [(dmg, c["sev"]) for dmg, c in classes.items() if c["seen_by_seeing"]]
        else:
            kept = [(dmg, c["sev"]) for dmg, c in classes.items()]
        if not kept:
            continue
        damages = [{"damage_type": dmg, "severity": sev} for dmg, sev in kept]
        pa = assess_part(part, damages)
        unified.append(DamagePartEntry(
            damage          = " + ".join(pa["damage_types"]) or "damage",
            part            = part,
            severity        = pa["severity"],
            damages         = pa["damage_types"],
            cost_min        = pa["cost_min"],
            cost_max        = pa["cost_max"],
            decision        = pa["decision"],
            decision_reason = pa["reason"],
            breakdown       = CostBreakdown(**pa["breakdown"]),
            confidence      = round(slot["conf"], 4),
        ))
    return unified


# ── Step 6: Approval decision ─────────────────────────────────────────────────

def _decide_approval(
    per_view_reports: Dict[str, dict],
    impact_zones: List[ImpactZone],
    contradictions: List[Contradiction],
    total_max: int,
    config: dict,
) -> tuple[str, List[str]]:
    """Return (approval_decision, extra_warnings)."""
    warnings: List[str] = []

    # Any individual view was escalated → escalate the whole claim.
    for view, report in per_view_reports.items():
        if report.get("approval_decision") == "ESCALATE_TO_HUMAN":
            warnings.append(
                f"ESCALATED: view '{view}' was individually escalated "
                f"(approval_decision=ESCALATE_TO_HUMAN)."
            )
            return "ESCALATE_TO_HUMAN", warnings

    # Structural impact zone → escalate.
    structural = [z for z in impact_zones if z.zone_severity == "structural"]
    if structural:
        parts = "; ".join(
            f"{z.epicenter}+{','.join(z.connected_damage)}" for z in structural
        )
        warnings.append(
            f"ESCALATED: structural impact zone(s) detected: {parts}. "
            "3+ adjacent panels damaged — likely collision damage."
        )
        return "ESCALATE_TO_HUMAN", warnings

    # Contradictory severity across views → escalate.
    if contradictions:
        parts = ", ".join(c.part for c in contradictions)
        warnings.append(
            f"ESCALATED: severity contradiction across views on: {parts}. "
            "Human review required to confirm the correct severity."
        )
        return "ESCALATE_TO_HUMAN", warnings

    # Cost ceiling from config (same threshold as single-view).
    threshold = config.get("approval", {}).get("auto_approve_threshold_inr", 50000)
    if total_max > threshold:
        warnings.append(
            f"ESCALATED: total_max ₹{total_max:,} exceeds threshold ₹{threshold:,}."
        )
        return "ESCALATE_TO_HUMAN", warnings

    return "AUTO_APPROVED", warnings


# ── Public entry point ────────────────────────────────────────────────────────

def build_multi_view_report(
    per_view_reports: Dict[str, dict],
    total_inference_s: float,
    config: dict,
    claim_id: Optional[str] = None,
    incident_description: Optional[str] = None,
    extra_warnings: Optional[List[str]] = None,
) -> MultiViewDamageReport:
    """
    Merge per-view FinalDamageReport dicts into a MultiViewDamageReport.

    per_view_reports: {"front": report_dict, "left": ..., ...}
                      (only provided views are required — min 2 recommended)
    incident_description: claimant free text — the story-verification check runs
                      ONCE here over the unified damage map (not per view).
    extra_warnings: non-fatal notes computed upstream (e.g. a duplicate view was
                      dropped by check_multi_view_intake_activity) — carried
                      forward into the final report as-is.
    """
    views_processed = sorted(per_view_reports.keys())
    warnings: List[str] = list(extra_warnings or [])

    # Carry forward warnings from individual view runs.
    for view, report in per_view_reports.items():
        for w in report.get("warnings", []):
            warnings.append(f"[{view}] {w}")

    # Each per-view report carries its Stage-0 classified CORNER view (front_left/…).
    # Map slot → corner view for visibility weighting and the UI grid label.
    per_view_views = {
        slot: report.get("view", "ambiguous")
        for slot, report in per_view_reports.items()
    }

    # NOTE: upload-integrity checks (not-a-vehicle, wrong-vehicle, duplicate
    # views) now run upfront in check_multi_view_intake_activity — BEFORE any
    # per-view orchestrator pass starts — so by the time this function runs,
    # intake has already passed. No need to repeat those (VLM-call) checks here.

    # Core pipeline (visibility-weighted by the corner view each slot was classified as)
    part_observations    = _merge_views(per_view_reports, per_view_views)
    corroboration_map    = _build_corroboration_map(part_observations)
    impact_zones         = _find_impact_zones(part_observations)
    contradictions       = _find_contradictions(part_observations)
    unified_damage_map   = _build_unified_damage_map(per_view_reports, per_view_views)

    total_min = sum(e.cost_min for e in unified_damage_map)
    total_max = sum(e.cost_max for e in unified_damage_map)

    approval, extra_warnings = _decide_approval(
        per_view_reports, impact_zones, contradictions, total_max, config
    )
    warnings.extend(extra_warnings)

    # Incident corroboration — ONCE over the UNIFIED (whole-vehicle) damage map, not
    # per view (a rear-end shows nothing in the front view; per-view checks false-flag).
    from pipeline.incident_match import evaluate_incident
    incident_assessment = evaluate_incident(
        incident_description,
        [{"damage": e.damage, "part": e.part, "severity": e.severity} for e in unified_damage_map],
        config,
    )
    if incident_assessment:
        _score = incident_assessment["match_score"]
        if incident_assessment["verdict"] == "fail":
            approval = "ESCALATE_TO_HUMAN"
            _disc = "; ".join(incident_assessment["discrepancies"][:3])
            warnings.append(
                f"INCIDENT_MISMATCH: description does not match the detected damage "
                f"(match {_score}/100) — escalated. {_disc}".strip()
            )
        elif incident_assessment["verdict"] == "minor_mismatch":
            warnings.append(
                f"INCIDENT_PARTIAL: description partially matches the damage "
                f"(match {_score}/100) — flagged for the claimant."
            )

    if not unified_damage_map:
        warnings.append("No damage found across all provided views.")

    logger.info(
        f"Multi-view merge: {len(views_processed)} view(s), "
        f"{len(unified_damage_map)} unique damage item(s), "
        f"{len(impact_zones)} impact zone(s), "
        f"{len(contradictions)} contradiction(s), "
        f"approval={approval}"
    )

    # Aggregate internal damage inferences from all views.
    # Dedup by exterior_part: if the same part appears in multiple views, keep the
    # entry with the most costed_components (most thorough inference).
    from pipeline.schema import InternalDamageInference, InternalComponentEntry
    _best_internal: Dict[str, dict] = {}
    for report in per_view_reports.values():
        for inf in report.get("internal_damage_inferences", []):
            part = inf.get("exterior_part", "")
            if not part:
                continue
            existing = _best_internal.get(part)
            n_components = len(inf.get("costed_components", []))
            if existing is None or n_components > len(existing.get("costed_components", [])):
                _best_internal[part] = inf

    internal_damage_inferences: List[InternalDamageInference] = []
    for inf in _best_internal.values():
        costed = [
            InternalComponentEntry(**c) if not isinstance(c, InternalComponentEntry) else c
            for c in inf.get("costed_components", [])
        ]
        internal_damage_inferences.append(InternalDamageInference(
            exterior_part     = inf.get("exterior_part", ""),
            exterior_severity = inf.get("exterior_severity", "moderate"),
            impact_score      = inf.get("impact_score", 0.0),
            likely_internal   = inf.get("likely_internal", []),
            costed_components = costed,
            subtotal_min      = inf.get("subtotal_min", 0),
            subtotal_max      = inf.get("subtotal_max", 0),
            expected_min      = inf.get("expected_min", 0),
            expected_max      = inf.get("expected_max", 0),
        ))

    # Carry forward each view's detections_with_bbox so the UI can render
    # annotated images per view.
    per_view_detections = {
        view: report.get("detections_with_bbox", [])
        for view, report in per_view_reports.items()
    }

    from pipeline.vehicle_consistency import extract_intake_failure_reason
    _intake_reason = extract_intake_failure_reason(warnings)

    return MultiViewDamageReport(
        claim_id=claim_id,
        views_processed=views_processed,
        part_observations={
            part: [o.model_dump() for o in obs_list]
            for part, obs_list in part_observations.items()
        },
        impact_zones=impact_zones,
        contradictions=contradictions,
        corroboration_map=corroboration_map,
        unified_damage_map=unified_damage_map,
        internal_damage_inferences=internal_damage_inferences,
        per_view_detections=per_view_detections,
        per_view_views=per_view_views,
        total_min=total_min,
        total_max=total_max,
        currency="INR",
        approval_decision=approval,
        total_inference_s=total_inference_s,
        warnings=list(dict.fromkeys(warnings)),
        incident_assessment=(
            IncidentAssessment(**incident_assessment) if incident_assessment else None
        ),
        intake_failed=bool(_intake_reason),
        intake_failure_reason=_intake_reason,
    )
