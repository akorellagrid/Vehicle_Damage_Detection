"""
pipeline/orchestrator.py

Central entry point for the Vehicle Damage Assessment pipeline.

Architecture (Qwen brain + backend post-processing, Ollama backend):
  - PiAgent drives a free-form loop using Qwen via Ollama. The VLM is the SOLE
    brain — it classifies damage itself and picks its own optional vision tools.
  - The BACKEND (this module) does the deterministic work after the VLM returns:
        • cost = lookup_cost() over COST_DB (plain Python — NOT the LLM)
        • SAM2 (ultralytics) region boxes → merged union with the VLM damage boxes
          (UI-only: masks + source-tagged merged bboxes). No YOLO, no DINOv2.
        • annotated image, image-based approval, iteration log.
  - No trained-model fallback; if the VLM reports nothing usable, escalate.

This module owns:
  - Ollama health-check gate (_load_models)
  - Delegating Stage 1 to PiAgent (models/vlm_reasoning/pi_agent.py)
  - Backend cost + merged union + annotated/merged images + iteration log
  - Approval gate + FinalDamageReport construction + trajectory saving
"""

import json
import logging
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional

from PIL import Image

from pipeline.schema import (
    FinalDamageReport,
    DamagePartEntry,
    ToolCallRecord,
    DetectionWithBBox,
    IncidentAssessment,
)

logger = logging.getLogger(__name__)


VALID_DAMAGE_CLASSES = {
    "grille",
    "front_left_quarter_panel",
    "front_right_quarter_panel",
    "side_mirror",
    "radiator_support",
    "a_pillar",
    "b_pillar",
    "c_pillar",
    "rocker_panel",
    "quarter_panel",
    "tailgate",
    "license_plate",
    "fog_lamp",
    "wheel",
}

VALID_PARTS = {
    "front_bumper",
    "rear_bumper",
    "hood",
    "grille",
    "windshield",
    "rear_windshield",

    "left_fender",
    "right_fender",

    "front_left_door",
    "front_right_door",
    "rear_left_door",
    "rear_right_door",

    "roof_panel",
    "trunk_lid",
    "tailgate",

    "quarter_panel",

    "headlight",
    "taillight",
    "fog_lamp",

    "side_mirror",

    "wheel",
    "tire",

    "a_pillar",
    "b_pillar",
    "c_pillar",

    "rocker_panel",

    "radiator_support",
}
VALID_SEVERITY = {"minor", "moderate", "severe"}


# ── System prompt ────────────────────────────────────────────────────────────
# scripts/sft_train.py imports CODEACT_SYSTEM_PROMPT from this module. Re-export the
# single source of truth (the live brain prompt) so it can never drift.

from models.vlm_reasoning.pi_agent import CODEACT_SYSTEM_PROMPT  # noqa: E402,F401


# ── Ollama health gate ───────────────────────────────────────────────────────

def _load_models(config: dict) -> None:
    """
    Ollama health check. The VLM is served by the Ollama process (localhost:11434)
    and is NOT loaded in-process. Name kept for backward compatibility with
    backend/app.py startup, which calls _load_models(config) on /health warm-up.

    Raises RuntimeError if Ollama is unreachable or the configured model is absent.
    """
    from models.vlm_reasoning.ollama_client import check_health

    vlm_cfg  = config.get("vlm", {})
    base_url = vlm_cfg.get("ollama_base_url", "http://localhost:11434")
    model    = vlm_cfg.get("model_id", "qwen3.5:9b")

    logger.info(f"Checking Ollama: model='{model}' at {base_url}")
    if not check_health(base_url, model):
        raise RuntimeError(
            f"Ollama is not running or model '{model}' is not available at {base_url}. "
            f"Start Ollama with: ollama serve | Then pull model with: ollama pull {model}"
        )
    logger.info(f"Ollama ready: {model} @ {base_url}")


# ── Image preprocessing ────────────────────────────────────────────────────────

def _preprocess_image(image_path: str) -> str:
    """
    Validate and normalise image before sending to the VLM. Converts grayscale and
    RGBA to RGB. Returns the (possibly converted) image path.

    Raises ValueError if the image cannot be opened or is too small.
    """
    path = Path(image_path)
    if not path.exists():
        raise ValueError(f"Image file not found: {image_path}")

    try:
        img = Image.open(path)
    except Exception as e:
        raise ValueError(f"Cannot open image at {image_path}: {e}") from e

    w, h = img.size
    if w < 100 or h < 100:
        raise ValueError(
            f"Image too small: {w}x{h}px. Minimum 100x100px required."
        )

    if img.mode in ("L", "RGBA", "P", "LA"):
        logger.info(f"Converting image from mode '{img.mode}' to RGB")
        converted = img.convert("RGB")
        out_path = path.parent / f"_rgb_{path.name}"
        converted.save(out_path)
        return str(out_path)

    return image_path


# ── Trajectory persistence ──────────────────────────────────────────────────────

def _save_trajectory(
    image_path: str,
    img_w: int,
    img_h: int,
    steps: list,
    costed: list,
    total_min: int,
    total_max: int,
    elapsed: float,
    model_id: str,
    raw_dir: str = "data/trajectories/collected",
) -> None:
    """Save raw trajectory to the configured collection folder (trajectory_filter promotes it)."""
    from pipeline.schema import Trajectory

    traj = Trajectory(
        trajectory_id=uuid.uuid4().hex,
        image_path=image_path,
        image_width=img_w,
        image_height=img_h,
        created_at=datetime.now(timezone.utc).isoformat(),
        model_id=model_id,
        steps=steps,
        final_damage_map=costed,
        total_min=total_min,
        total_max=total_max,
        total_elapsed_s=elapsed,
        filter_status="unfiltered",
    )

    raw_dir = Path(raw_dir)
    raw_dir.mkdir(parents=True, exist_ok=True)
    out = raw_dir / f"{traj.trajectory_id}.json"
    out.write_text(traj.model_dump_json(indent=2))
    logger.info(f"Trajectory saved: {out}")


def _save_reasoning_log(
    image_path: str,
    steps: list,
    final_damage_map: list,
    internal_inference_objs: list,
    approval: str,
    warnings: list,
    elapsed: float,
    log_dir: str = "data/reasoning_logs",
) -> None:
    """
    Save a human-readable reasoning log showing the full VLM thought process:
    each iteration's thought, tool called, why, and what it returned.
    Saved to data/reasoning_logs/<timestamp>_<image_stem>.json
    """
    out_dir = Path(log_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    stem  = Path(image_path).stem[:20]
    out   = out_dir / f"{stamp}_{stem}.json"

    log = {
        "image_path": image_path,
        "timestamp":  datetime.now(timezone.utc).isoformat(),
        "total_elapsed_s": elapsed,
        "approval_decision": approval,
        "reasoning_steps": [
            {
                "step":       s.turn_index,
                "thought":    s.thought or "",
                "tool":       s.action.name,
                "tool_args":  s.action.arguments,
                "result":     s.observation_summary,
                "result_ok":  s.observation_type != "error",
                "elapsed_s":  s.elapsed_s,
            }
            for s in steps
        ],
        "final_damage_map": [
            {
                "damage":    e.damage,
                "part":      e.part,
                "severity":  e.severity,
                "cost_min":  e.cost_min,
                "cost_max":  e.cost_max,
            }
            for e in final_damage_map
        ],
        "internal_inferences": [
            {
                "exterior_part":     obj.exterior_part,
                "exterior_severity": obj.exterior_severity,
                "impact_score":      obj.impact_score,
                "subtotal_min":      obj.subtotal_min,
                "subtotal_max":      obj.subtotal_max,
                "expected_min":      obj.expected_min,
                "expected_max":      obj.expected_max,
                "components": [
                    {
                        "component":         c.component,
                        "damage_type":       c.damage_type,
                        "severity":          c.severity,
                        "confidence":        c.confidence,
                        "cost_min":          c.cost_min,
                        "cost_max":          c.cost_max,
                        "expected_cost_min": c.expected_cost_min,
                        "expected_cost_max": c.expected_cost_max,
                    }
                    for c in obj.costed_components
                ],
            }
            for obj in internal_inference_objs
        ],
        "warnings": warnings,
    }

    out.write_text(json.dumps(log, indent=2))
    logger.info(f"Reasoning log saved: {out}")


def _compute_internal_damage(internal_inferences, costed, corroborated_parts, config,
                              make: str = "", model: str = "", year: int = 0):
    """
    Two-phase, deterministic internal (hidden) damage estimation — no LLM by default.

    Internal damage is a 3D force-propagation problem unrecoverable from one 2D photo,
    so it is modelled probabilistically and NEVER folded into the firm total.

    Phase A (gather): for each VLM internal inference (exterior_part, severity,
      {component: base_likelihood}), compute a per-panel confidence
      = base × severity_weight × corroboration_factor.
    Phase B (reduce): group by component, noisy-OR combine cross-panel confidences
      (co-damaged panels = intrusion-depth proxy), drop components already confirmed on
      the exterior (dedup), threshold-filter, cost once, expected = confidence × cost.
      Each surviving component is attributed to its top-confidence contributing panel.

    Cost per component optionally goes through live pricing then RLM (both opt-in via
    config, OFF by default) — see live_pricing.apply_to_internal / rlm.apply_to_internal.
    PROBABILITY (confidence, above) is never touched by either — only the raw cost.

    Returns (inference_objs, expected_min, expected_max, teardown_required, warnings).
    """
    from pipeline.schema import InternalDamageInference, InternalComponentEntry, CostBreakdown
    from models.vlm_reasoning.internal_damage_db import (
        compute_confidence, combine_noisy_or, base_likelihood, lookup_internal_cost,
        component_category,
    )
    from pipeline.repair_replace import internal_cost_breakdown
    cfg          = config.get("internal_damage", {})
    corr_w       = cfg.get("corroboration_factor", {"corroborated": 1.0, "vlm_only": 0.5})
    threshold    = float(cfg.get("confidence_threshold", 0.5))
    teardown_set = {c.lower() for c in cfg.get("teardown_components", [])}
    teardown_conf = float(cfg.get("teardown_confidence", 0.6))

    exterior_parts = {e.part.lower().strip() for e in costed}

    # ── Live pricing (internal) — OFF by default (live_pricing.apply_to_internal). ──
    # Internal components are mostly mechanical/electrical parts SparesHub rarely
    # stocks, and a single exterior finding can trigger 10-12 internal candidates —
    # without a hard time budget this can blow the finalize_report activity timeout.
    _lp_cfg = config.get("live_pricing", {})
    _live_internal_enabled = bool(_lp_cfg.get("enabled", False)) and bool(_lp_cfg.get("apply_to_internal", False))
    _lp_budget_s = float(_lp_cfg.get("internal_time_budget_s", 20.0))
    _lp_t_start = time.monotonic()
    _live_price_fn = None
    if _live_internal_enabled:
        try:
            from pipeline.live_pricing import get_live_price_with_source as _live_price_fn
        except Exception as _lpe:
            logger.warning(f"[LIVEPRICE-INTERNAL] could not import: {_lpe}")

    # ── RLM (internal) — OFF by default (rlm.apply_to_internal). Cost-only scope; ──
    # never touches confidence/probability above.
    _rlm_cfg = config.get("rlm", {})
    _rlm_internal_enabled = bool(_rlm_cfg.get("enabled", False)) and bool(_rlm_cfg.get("apply_to_internal", False))
    _rlm_int_budget_s = float(_rlm_cfg.get("internal_time_budget_s", 60.0))
    _rlm_int_t_start = time.monotonic()
    _compute_internal_rlm = None
    if _rlm_internal_enabled:
        try:
            from pipeline.rlm_cost import compute_internal_cost_rlm as _compute_internal_rlm
        except Exception as _rie:
            logger.warning(f"[RLM-INTERNAL] could not import: {_rie}")

    # Phase A — gather per-component confidence contributions across panels.
    # Each inference carries an 'impact' (0–1) bundling severity × damage-energy ×
    # detection-confidence; it both gated the inference upstream and weights confidence.
    contributions: dict = {}   # component -> list[(confidence, exterior_part, severity, impact)]
    for inf in internal_inferences:
        part        = str(inf.get("exterior_part", "")).lower().strip()
        severity    = str(inf.get("exterior_severity", "moderate")).lower().strip()
        impact      = float(inf.get("impact", 1.0))
        likelihoods = inf.get("likely_internal", {}) or {}
        if isinstance(likelihoods, list):   # tolerate the old flat-list shape
            likelihoods = {c: base_likelihood(c) for c in likelihoods}
        cf = corr_w["corroborated"] if part in corroborated_parts else corr_w["vlm_only"]
        for comp, base in likelihoods.items():
            comp = str(comp).lower().strip()
            if comp in exterior_parts:
                continue   # dedup: already a confirmed exterior finding
            conf = compute_confidence(float(base), impact, cf)
            contributions.setdefault(comp, []).append((conf, part, severity, impact))

    # Phase B — reduce per component, then re-group by owning panel for the report.
    teardown_required = False
    grouped: dict        = {}   # exterior_part -> list[InternalComponentEntry]
    group_severity: dict = {}
    group_impact: dict   = {}
    for comp, contribs in contributions.items():
        confidence = combine_noisy_or([c[0] for c in contribs])
        if confidence < threshold:
            continue
        owner_conf, owner_part, owner_sev, owner_impact = max(contribs, key=lambda t: t[0])
        rr = internal_cost_breakdown(comp, owner_sev)
        _raw_min, _raw_max = rr["cost_min"], rr["cost_max"]
        _price_src = "internal_db"

        # ── Live pricing override (opt-in, hard time budget) ───────────────────
        _lp_budget_left = _lp_budget_s - (time.monotonic() - _lp_t_start)
        if _live_price_fn is not None and _lp_budget_left > 0 and make and model and year:
            try:
                _lmin, _lmax, _src = _live_price_fn(
                    part=comp, make=make, model=model, year=year,
                    damage=lookup_internal_cost(comp)["damage_type"])
                if _src in ("spareshub", "cache"):
                    _raw_min, _raw_max = _lmin, _lmax
                    _price_src = _src
            except Exception as _lpe2:
                logger.warning(f"[LIVEPRICE-INTERNAL] {comp} failed: {_lpe2} — using internal_db cost")
        elif _live_price_fn is not None and _lp_budget_left <= 0:
            logger.info(f"[LIVEPRICE-INTERNAL] time budget exhausted — {comp} using internal_db cost")

        # ── RLM cost override (opt-in, hard time budget, cost-only scope) ──────
        _rlm_int_budget_left = _rlm_int_budget_s - (time.monotonic() - _rlm_int_t_start)
        if _compute_internal_rlm is not None and _rlm_int_budget_left > 0:
            try:
                _cat = component_category(comp)
                _rc = _compute_internal_rlm(
                    component=comp, category=_cat,
                    reference_cost_min=_raw_min, reference_cost_max=_raw_max,
                    damage_type=lookup_internal_cost(comp)["damage_type"],
                    severity=owner_sev, config=config)
                if _rc:
                    _raw_min, _raw_max = _rc["cost_min"], _rc["cost_max"]
                    _price_src = "rlm"
                    rr = dict(rr)
                    rr["reason"] = _rc["reason"]
            except Exception as _rce:
                logger.warning(f"[RLM-INTERNAL] {comp} failed: {_rce} — using {_price_src} cost")
        elif _compute_internal_rlm is not None and _rlm_int_budget_left <= 0:
            logger.info(f"[RLM-INTERNAL] time budget exhausted — {comp} using {_price_src} cost")

        entry = InternalComponentEntry(
            component         = comp,
            damage_type       = lookup_internal_cost(comp)["damage_type"],
            severity          = owner_sev,
            confidence        = confidence,
            cost_min          = _raw_min,
            cost_max          = _raw_max,
            expected_cost_min = int(confidence * _raw_min),
            expected_cost_max = int(confidence * _raw_max),
            decision          = rr["decision"],
            decision_reason   = rr["reason"],
            breakdown         = CostBreakdown(**rr["breakdown"]),
            pricing_source    = _price_src,
        )
        grouped.setdefault(owner_part, []).append(entry)
        group_severity[owner_part] = owner_sev
        group_impact[owner_part] = max(group_impact.get(owner_part, 0.0), owner_impact)
        if comp in teardown_set and confidence >= teardown_conf:
            teardown_required = True

    inference_objs = []
    exp_min = exp_max = 0
    for part, entries in grouped.items():
        e_min = sum(e.expected_cost_min for e in entries)
        e_max = sum(e.expected_cost_max for e in entries)
        inference_objs.append(InternalDamageInference(
            exterior_part     = part,
            exterior_severity = group_severity.get(part, "moderate"),
            impact_score      = round(group_impact.get(part, 0.0), 4),
            likely_internal   = [e.component for e in entries],
            costed_components = entries,
            subtotal_min      = sum(e.cost_min for e in entries),
            subtotal_max      = sum(e.cost_max for e in entries),
            expected_min      = e_min,
            expected_max      = e_max,
        ))
        exp_min += e_min
        exp_max += e_max

    warnings: list = []
    if teardown_required:
        warnings.append(
            "TEARDOWN_REQUIRED: a high-confidence structural internal component was "
            "inferred — physical teardown needed to confirm hidden 3D damage."
        )
    return inference_objs, exp_min, exp_max, teardown_required, warnings


# ── Backend post-processing helpers (deterministic — no LLM) ────────────────────

# Source → BGR colour for the merged (VLM ∪ SAM2) bbox view.
_SOURCE_COLORS_BGR = {
    "vlm":  (60, 180, 75),    # green  — VLM damage finding
    "sam2": (200, 130, 0),    # blue   — SAM2 region only
    "both": (0, 165, 255),    # orange — VLM finding confirmed by a SAM2 region
}
_CLASS_COLORS_BGR = {
    "dent": (221, 138, 55), "scratch": (117, 158, 29), "crack": (23, 117, 186),
    "glass_shatter": (126, 83, 212), "lamp_broken": (48, 90, 216),
    "tire_flat": (128, 135, 136),
}


def _iou(a: list, b: list) -> float:
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    if ix2 <= ix1 or iy2 <= iy1:
        return 0.0
    inter = (ix2 - ix1) * (iy2 - iy1)
    union = (ax2 - ax1) * (ay2 - ay1) + (bx2 - bx1) * (by2 - by1) - inter
    return inter / union if union > 0 else 0.0


def resolve_detection_confidence(item: dict, vlm_detections: list) -> float:
    """
    Return the confidence to show for a final damage_item.

    The VLM's Terminate items frequently carry a flat/parroted confidence, while the
    independent run_damage_detection pass produced a genuine per-box confidence. Match
    the item to its best detection box (same part, highest bbox overlap) and prefer that
    pass's confidence — this surfaces the ALREADY-COMPUTED varied score instead of the
    uniform Terminate value. Falls back to the item's own confidence when no box matches.
    """
    item_part = str(item.get("part", "")).lower().strip()
    item_box  = item.get("bbox_pct", [5, 5, 95, 95])
    own_conf  = float(item.get("confidence", 0.0) or 0.0)

    best_iou, best_conf = 0.15, None    # require a minimal overlap to trust the match
    same_part_conf = None
    for d in vlm_detections or []:
        d_conf = float(d.get("confidence", 0.0) or 0.0)
        if d_conf <= 0.0:
            continue
        if str(d.get("part", "")).lower().strip() != item_part:
            continue
        # First same-part detection is a weak fallback if no box overlaps.
        if same_part_conf is None:
            same_part_conf = d_conf
        try:
            o = _iou(item_box, d.get("bbox_pct", []))
        except Exception:
            o = 0.0
        if o >= best_iou:
            best_iou = o
            best_conf = d_conf

    if best_conf is not None:
        return best_conf
    if same_part_conf is not None:
        return same_part_conf
    return own_conf


def _pct_to_px(bbox_pct: list, w: int, h: int) -> list:
    """
    Convert a VLM bbox_pct (0–100) to pixel coords, hardened against the VLM's
    unreliable geometry: clamp to range, fix corner ordering, enforce a minimum box
    size so a degenerate/flat box never renders as a line, and clamp extreme aspect
    ratios so a junk coordinate never renders as a full-width "ground strip".
    """
    try:
        p = [max(0.0, min(100.0, float(v))) for v in bbox_pct[:4]]
        if len(p) != 4:
            raise ValueError
    except Exception:
        p = [5, 5, 95, 95]
    x1, x2 = sorted((p[0] / 100 * w, p[2] / 100 * w))
    y1, y2 = sorted((p[1] / 100 * h, p[3] / 100 * h))
    min_w, min_h = 0.06 * w, 0.06 * h          # ≥6% of the frame each side
    if x2 - x1 < min_w:
        cx = (x1 + x2) / 2; x1, x2 = cx - min_w / 2, cx + min_w / 2
    if y2 - y1 < min_h:
        cy = (y1 + y2) / 2; y1, y2 = cy - min_h / 2, cy + min_h / 2

    # Aspect-ratio sanity clamp. A box >MAX_AR× wider-than-tall (or taller-than-wide)
    # is almost always a bad VLM coordinate (the full-width flat strip pinned to the
    # ground, or a sliver). Shrink the long side toward the box centre so it renders
    # as a sane box — the finding and its cost are untouched, only the geometry is fixed.
    MAX_AR = 3.5
    bw, bh = x2 - x1, y2 - y1
    if bh > 0 and bw / bh > MAX_AR:
        new_bw = MAX_AR * bh
        cx = (x1 + x2) / 2; x1, x2 = cx - new_bw / 2, cx + new_bw / 2
    elif bw > 0 and bh / bw > MAX_AR:
        new_bh = MAX_AR * bw
        cy = (y1 + y2) / 2; y1, y2 = cy - new_bh / 2, cy + new_bh / 2

    x1, y1 = max(0.0, x1), max(0.0, y1)
    x2, y2 = min(float(w), x2), min(float(h), y2)
    return [int(x1), int(y1), int(x2), int(y2)]


def _sam2_damage(image_path: str, detections: list, config: dict):
    """
    ONE SAM2 pass PROMPTED BY THE VLM DAMAGE BOXES (not auto "segment-everything",
    which boxes the whole scene and looks hallucinated). Each VLM damage box → one
    tight SAM2 mask on that exact damage. Returns:
      (tight_boxes, masked_overlay_path)
    The overlay is drawn here so the UI can show SAM2 masks immediately (no button,
    no second SAM2 run). Best-effort: returns ([], None) on failure.
    """
    boxes_in, det_for_box = [], []
    for d in detections:
        bb = [int(v) for v in (d.bbox if hasattr(d, "bbox") else d["bbox"])]
        if all(v == 0 for v in bb):
            continue
        boxes_in.append(bb)
        det_for_box.append(d)
    if not boxes_in:
        return [], None

    sam_cfg = config.get("part_segmentation", {}).get("sam2", {})
    weights = sam_cfg.get("weights_path", "models/damage_detection/models/sam2.1_b.pt")
    try:
        import cv2
        import numpy as np
        from shared.sam_mask import (
            _load_sam, _sam_masks_for_boxes, DAMAGE_MASK_COLORS, DEFAULT_MASK_COLOR,
        )

        if not _load_sam(weights):
            return [], None
        img = cv2.imread(image_path)
        if img is None:
            return [], None
        h, w = img.shape[:2]

        # First pass: bbox-prompted SAM2.
        masks = _sam_masks_for_boxes(image_path, boxes_in, h, w)

        # Point-prompt fallback: for detections that got no mask (VLM bbox was
        # degenerate or pointed to the wrong area), retry with just the center
        # point of the VLM bbox. A rough center is almost always in the right
        # neighborhood even when the bbox size/position is wrong.
        from shared.sam_mask import _sam_masks_for_points
        missed_idx = [i for i in range(len(det_for_box)) if i not in masks]
        if missed_idx:
            points = [
                [(boxes_in[i][0] + boxes_in[i][2]) // 2,
                 (boxes_in[i][1] + boxes_in[i][3]) // 2]
                for i in missed_idx
            ]
            point_masks = _sam_masks_for_points(image_path, points, h, w)
            for slot, orig_i in enumerate(missed_idx):
                if slot in point_masks:
                    masks[orig_i] = point_masks[slot]
            if point_masks:
                logger.info(
                    f"SAM2 point-prompt recovered {len(point_masks)} mask(s) "
                    f"for detections with bad VLM bboxes"
                )

        overlay = img.copy().astype(np.float32)
        tight = []
        drew = False
        for i, d in enumerate(det_for_box):
            m = masks.get(i)
            if m is None:
                continue
            ys, xs = np.where(m)
            if len(xs) == 0:
                continue
            tight.append([float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())])
            rgb = DAMAGE_MASK_COLORS.get(d.damage, DEFAULT_MASK_COLOR)
            bgr = np.array([rgb[2], rgb[1], rgb[0]], dtype=np.float32)
            overlay[m] = overlay[m] * 0.5 + bgr * 0.5
            cont, _ = cv2.findContours(m.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            cv2.drawContours(overlay, cont, -1, tuple(int(c) for c in bgr), 2)
            drew = True

        masked_path = None
        if drew:
            out_dir = Path("data/uploads/masked")
            out_dir.mkdir(parents=True, exist_ok=True)
            masked_path = str(out_dir / f"{Path(image_path).stem}_masked_{uuid.uuid4().hex[:6]}.jpg")
            cv2.imwrite(masked_path, overlay.astype(np.uint8))
        logger.info(f"SAM2 refined {len(tight)} damage mask(s) (prompted by VLM boxes/points)")
        return tight, masked_path
    except Exception as e:
        logger.warning(f"SAM2 damage masks failed: {e} — merged union will be VLM-only")
        return [], None


def _sam2_masked_overlay(image_path: str, merged: list, config: dict):
    """
    Draw the SAM2 mask overlay PROMPTED BY THE MERGED (VLM ∪ SAM2) boxes, so the
    masks line up with the boxes shown in the "Merged" view. The merged set holds
    both each VLM box and its derived SAM2 tight box, so we dedupe by IoU —
    preferring the tighter SAM2 box — to avoid double-blending the same region.
    Returns the overlay path, or None on failure (caller falls back).
    """
    # Dedupe: SAM2 (tight) boxes first, then any VLM box SAM2 did not confirm.
    ordered = [m for m in merged if m.get("source") == "sam2"] + \
              [m for m in merged if m.get("source") != "sam2"]
    chosen = []
    for m in ordered:
        bb = [int(v) for v in m["bbox"]]
        if all(v == 0 for v in bb):
            continue
        if any(_iou([float(v) for v in bb], [float(v) for v in c["bbox"]]) >= 0.5 for c in chosen):
            continue
        chosen.append({"bbox": bb, "damage": m.get("damage", "")})
    if not chosen:
        return None

    sam_cfg = config.get("part_segmentation", {}).get("sam2", {})
    weights = sam_cfg.get("weights_path", "models/damage_detection/models/sam2.1_b.pt")
    try:
        import cv2
        import numpy as np
        from shared.sam_mask import (
            _load_sam, _sam_masks_for_boxes, DAMAGE_MASK_COLORS, DEFAULT_MASK_COLOR,
        )

        if not _load_sam(weights):
            return None
        img = cv2.imread(image_path)
        if img is None:
            return None
        h, w = img.shape[:2]
        masks = _sam_masks_for_boxes(image_path, [c["bbox"] for c in chosen], h, w)

        overlay = img.copy().astype(np.float32)
        drew = False
        for i, c in enumerate(chosen):
            m = masks.get(i)
            if m is None:
                continue
            ys, xs = np.where(m)
            if len(xs) == 0:
                continue
            rgb = DAMAGE_MASK_COLORS.get(c["damage"], DEFAULT_MASK_COLOR)
            bgr = np.array([rgb[2], rgb[1], rgb[0]], dtype=np.float32)
            overlay[m] = overlay[m] * 0.5 + bgr * 0.5
            cont, _ = cv2.findContours(m.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            cv2.drawContours(overlay, cont, -1, tuple(int(c2) for c2 in bgr), 2)
            drew = True

        if not drew:
            return None
        out_dir = Path("data/uploads/masked")
        out_dir.mkdir(parents=True, exist_ok=True)
        out = str(out_dir / f"{Path(image_path).stem}_masked_merged_{uuid.uuid4().hex[:6]}.jpg")
        cv2.imwrite(out, overlay.astype(np.uint8))
        logger.info(f"SAM2 mask overlay drawn from {len(chosen)} merged (VLM∪SAM2) box(es)")
        return out
    except Exception as e:
        logger.warning(f"SAM2 merged-box overlay failed: {e} — keeping VLM-prompted overlay")
        return None


def _merge_union(detections_with_bbox: list, sam2_boxes: list) -> list:
    """
    Merge the VLM damage boxes with the SAM2 tight mask boxes (which were derived
    FROM those damage boxes — so every SAM2 box lands on real damage, never the
    background). Source tags:
      • VLM box confirmed by an overlapping SAM2 mask → "both"
      • VLM box SAM2 did not segment                  → "vlm"
      • SAM2 tight mask box (precise damage outline)  → "sam2"
    Returns list of dicts: {index, bbox, damage, part, severity, confidence, source}.
    """
    merged = []
    idx = 1
    for d in detections_with_bbox:
        dbox = [float(v) for v in d.bbox]
        src = "both" if any(_iou(dbox, sb) >= 0.3 for sb in sam2_boxes) else "vlm"
        merged.append({"index": idx, "bbox": dbox, "damage": d.damage, "part": d.part,
                       "severity": d.severity, "confidence": d.confidence, "source": src})
        idx += 1
    # SAM2's tight boxes — labelled with the VLM class of the damage they refine.
    for sb in sam2_boxes:
        best, best_iou = None, 0.0
        for d in detections_with_bbox:
            o = _iou([float(v) for v in d.bbox], sb)
            if o > best_iou:
                best, best_iou = d, o
        label = best.damage if best is not None else "region"
        merged.append({"index": idx, "bbox": sb, "damage": label, "part": "unknown",
                       "severity": "minor", "confidence": 0.0, "source": "sam2"})
        idx += 1
    return merged


def _label_collides(rect: tuple, placed: list) -> bool:
    """True if label rect (x1,y1,x2,y2) overlaps any already-placed label rect."""
    ax1, ay1, ax2, ay2 = rect
    for bx1, by1, bx2, by2 in placed:
        if ax1 < bx2 and bx1 < ax2 and ay1 < by2 and by1 < ay2:
            return True
    return False


def _draw_boxes(image_path: str, dets: list, out_subdir: str, color_by: str = "class") -> str:
    """Draw numbered boxes (dicts with bbox/damage/index/source) → saved JPEG path."""
    import cv2
    img = cv2.imread(image_path)
    if img is None:
        return image_path
    h, w = img.shape[:2]
    placed_labels: list = []   # collision-avoidance for label backgrounds
    for d in dets:
        bbox = d["bbox"] if isinstance(d, dict) else d.bbox
        if not bbox or all(float(v) == 0.0 for v in bbox):
            continue
        x1, y1, x2, y2 = [int(v) for v in bbox]
        x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
        dmg = d.get("damage", "dent") if isinstance(d, dict) else d.damage
        src = d.get("source", "vlm") if isinstance(d, dict) else getattr(d, "source", "vlm")
        idx = d.get("index", 0) if isinstance(d, dict) else d.index
        color = (_SOURCE_COLORS_BGR.get(src, (128, 128, 128)) if color_by == "source"
                 else _CLASS_COLORS_BGR.get(dmg, (128, 128, 128)))
        cv2.rectangle(img, (x1, y1), (x2, y2), color, 2)
        label = f"{idx}.{dmg}"
        (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.45, 1)
        lw, lh = tw + 4, th + 4

        # Candidate label positions, in order of preference: above the box, then inside
        # the top, then below the box. Pick the first that doesn't collide with an
        # already-drawn label and stays on-canvas — fixes the overlapping-label garble.
        candidates = [
            (x1, max(y1 - lh, 0)),                       # above
            (x1, min(y1 + 1, h - lh)),                   # inside top
            (x1, min(y2 + 1, h - lh)),                   # below
        ]
        lx, ly = candidates[0]
        for cx, cy in candidates:
            cx = min(cx, w - lw)
            rect = (cx, cy, cx + lw, cy + lh)
            if not _label_collides(rect, placed_labels):
                lx, ly = cx, cy
                break
        else:
            # All collide — nudge down in steps until clear or we run out of canvas.
            cx = min(x1, w - lw)
            cy = max(y1 - lh, 0)
            while _label_collides((cx, cy, cx + lw, cy + lh), placed_labels) and cy < h - lh:
                cy += lh
            lx, ly = cx, cy

        placed_labels.append((lx, ly, lx + lw, ly + lh))
        cv2.rectangle(img, (lx, ly), (lx + lw, ly + lh), color, -1)
        cv2.putText(img, label, (lx + 2, ly + th + 1),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1, cv2.LINE_AA)
    out_dir = Path(out_subdir)
    out_dir.mkdir(parents=True, exist_ok=True)
    out = str(out_dir / f"{Path(image_path).stem}_{uuid.uuid4().hex[:6]}.jpg")
    cv2.imwrite(out, img)
    return out


def _build_iterations(trajectory_steps: list) -> list:
    """Compact, UI-friendly iteration log: one entry per tool call + its 'why'."""
    iters = []
    for s in trajectory_steps:
        args = s.action.arguments or {}
        reason = args.get("reason") or args.get("part_query") or ""

        # Compact output snapshot: for Terminate include damage count + types;
        # for tool calls include the observation summary.
        if s.action.name == "Terminate":
            items = (s.observation_data or {}).get("damage_items", [])
            output = f"{len(items)} damage item(s): " + ", ".join(
                f"{i.get('damage_type', i.get('damage','?'))}@{i.get('part','?')}"
                for i in items[:5]
            )
        else:
            output = s.observation_summary or ""

        iters.append({
            "turn":         s.turn_index,
            "tool":         s.action.name,
            "thought":      s.thought,
            "uncertainty":  s.uncertainty,
            "reason":       reason,
            "output":       output,
            "ok":           s.observation_type != "error",
            "tool_elapsed_s": s.elapsed_s,
            "vlm_elapsed_s":  s.vlm_elapsed_s,
            "total_elapsed_s": round(s.elapsed_s + s.vlm_elapsed_s, 3),
        })
    return iters


def _box_centroid_in_roi(box_px: list, roi_px: list, slack: float = 0.25) -> bool:
    """True if the box centre falls inside the part's geometric ROI (expanded by slack)."""
    if not box_px or not roi_px:
        return True
    cx = (box_px[0] + box_px[2]) / 2.0
    cy = (box_px[1] + box_px[3]) / 2.0
    rx1, ry1, rx2, ry2 = roi_px
    pw, ph = (rx2 - rx1) * slack, (ry2 - ry1) * slack
    return (rx1 - pw) <= cx <= (rx2 + pw) and (ry1 - ph) <= cy <= (ry2 + ph)


def _relocate_prominent_boxes(image_path, damage_items, view_label, config,
                              img_w, img_h, warnings_list):
    """
    For PROMINENT parts whose VLM box is geometrically implausible (whole-image,
    degenerate, or centroid OUTSIDE the part's expected ROI — e.g. a front_bumper box
    pulled up onto the hood/grill crumple cluster), re-localize with a single-phrase
    Grounding DINO query and rewrite the box. Fail-open: any miss keeps the original
    box. Bounded + opt-in (config: perception.dino_localize).
    """
    try:
        from pipeline.dino_localizer import localize_part
        from pipeline.geometric_coverage import (
            _PRIORITY as PROMINENT, _car_box, _roi_for_view, _roi_px)
        from pipeline.view_parts import allowed_parts
    except Exception as e:
        warnings_list.append(f"DINO_RELOCATE_UNAVAILABLE: {e}")
        return

    prominent = set(PROMINENT)
    targets = [it for it in damage_items if str(it.get("part", "")) in prominent]
    if not targets:
        return
    try:
        img = Image.open(image_path).convert("RGB")
        W, H = img.size
    except Exception:
        return
    car = _car_box(img) or [0.03 * W, 0.03 * H, 0.97 * W, 0.97 * H]
    roi_table = _roi_for_view(view_label, allowed_parts(view_label))
    pcfg = config.get("perception", {})
    cap = int(pcfg.get("dino_relocate_max", 4))
    shrink_area = float(pcfg.get("dino_shrink_area", 0.15))   # box this big spans neighbours

    def _area(b):
        return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1]) / max(1.0, W * H)

    done = 0
    for it in targets:
        if done >= cap:
            break
        part = str(it["part"])
        frac = roi_table.get(part)
        if not frac:
            continue
        roi = _roi_px(frac, car)
        box_px = _pct_to_px(it.get("bbox_pct", [5, 5, 95, 95]), img_w, img_h)
        # scale the current box (in img_w/img_h space) to the DINO image space (W/H)
        cur = [box_px[0] / img_w * W, box_px[1] / img_h * H,
               box_px[2] / img_w * W, box_px[3] / img_h * H]
        area = _area(cur)
        misplaced  = (area > 0.70 or area < 0.005 or not _box_centroid_in_roi(cur, roi))
        oversized  = area > shrink_area          # spans into neighbouring parts - swallows them
        if not (misplaced or oversized):
            continue
        dino = localize_part(img, part, config)
        # Trust DINO only if its box lands where the part geometrically should be.
        if not dino or not _box_centroid_in_roi(dino, roi):
            continue
        # A misplaced box -> always take DINO (relocation). A merely-oversized box -> take
        # DINO ONLY if it is genuinely TIGHTER (never replace a box with a bigger one).
        if not misplaced and _area(dino) >= area:
            continue
        it["bbox_pct"] = [dino[0] / W * 100, dino[1] / H * 100,
                          dino[2] / W * 100, dino[3] / H * 100]
        it["_dino_relocated"] = True
        done += 1
        why = "was implausible (wrong place)" if misplaced else "was oversized (spanned neighbours)"
        warnings_list.append(
            f"DINO_RELOCATE: '{part}' box {why} -> re-localized tighter via Grounding DINO "
            f"(single-phrase '{part.replace('_', ' ')}')."
        )
    if done:
        warnings_list.append(f"DINO_RELOCATE: relocated/tightened {done} prominent part box(es).")


# ── Main entry point ──────────────────────────────────────────────────────────

def run(
    image_path: str,
    config: dict,
    claim_metadata: Optional[dict] = None,
    progress_callback=None,
    incident_description: Optional[str] = None,
    skip_view_reconcile: bool = False,
    log_cb=None,
) -> dict:
    """
    Main pipeline entry point. Called by the FastAPI backend.

    Stage 1: VLM brain loop (PiAgent). Qwen is the sole brain — free-form tools,
             returns its final damage_items (each with a bbox_pct).
    Stage 2: Build detections_with_bbox from damage_items (bbox_pct → pixels).
    Stage 3: BACKEND cost — price each item via COST_DB in plain Python (no LLM).
    Stage 4: SAM2 (backend) → region boxes; merged union (VLM ∪ SAM2) for the UI.
    Stage 5: Annotated image (boxes) + image-based approval + iteration log.

    Returns:
        FinalDamageReport as dict (via .model_dump())
    """
    t_start = time.time()
    warnings_list: List[str] = []
    trajectory_steps: list = []

    image_path = _preprocess_image(image_path)

    def _log(msg: str) -> None:
        if log_cb:
            try:
                log_cb(msg)
            except Exception:
                pass

    # ── Background removal (rembg, opt-in, fail-open) ───────────────────────────
    # Off by default (config: perception.remove_background). Strips the background
    # BEFORE the VLM ever sees the image — see pipeline/bg_removal.py for why this is
    # not "denoising" and why it defaults off (loses environmental context).
    from pipeline.bg_removal import remove_background
    image_path = remove_background(image_path, config, warnings_list)
    if "_nobg_" in Path(image_path).name:
        _log("✂️ Background removed (rembg) — VLM will see the cutout")

    try:
        with Image.open(image_path) as img:
            img_w, img_h = img.size
        _log(f"📐 Image loaded: {img_w}×{img_h}px")
    except Exception:
        img_w, img_h = 1920, 1080
        warnings_list.append("Could not read image dimensions — using fallback 1920x1080")

    # ── Stage 1: VLM brain loop (Qwen, free-form tools) ────────────────────────
    _load_models(config)   # Ollama health check (raises if not reachable)

    # ── Stage -1: vehicle-presence gate ─────────────────────────────────────────
    # Cheap, deterministic check: is there even a vehicle in this photo? Catches
    # people, pets, documents, random objects uploaded by mistake. Fails open on
    # any uncertainty — never blocks a legitimate car photo.
    vehicle_present = True
    vehicle_check_reason = ""
    if not skip_view_reconcile:
        _log("🚗 Checking for a vehicle in the photo…")
        from models.vlm_reasoning.pi_agent import detect_vehicle_presence
        vehicle_info = detect_vehicle_presence(image_path, config)
        vehicle_present = vehicle_info.get("is_vehicle", True)
        vehicle_check_reason = vehicle_info.get("reason", "")
        if not vehicle_present:
            logger.warning(
                f"Stage -1: NOT_A_VEHICLE (confidence={vehicle_info.get('confidence')}, "
                f"reason='{vehicle_check_reason}')"
            )
            _log("🚫 No vehicle detected in this photo")
            warnings_list.append(
                "NOT_A_VEHICLE: this photo does not appear to show a vehicle"
                + (f" ({vehicle_check_reason})." if vehicle_check_reason else ".")
                + " Escalating for human review."
            )

    # ── Stage -0.5: registered-vehicle identity check ───────────────────────────
    # If the caller resolved a registered vehicle's color/make (claim_metadata
    # ["registered_vehicle"] — a plain dict, no DB access happens in this module),
    # compare it against what's actually in THIS photo. Catches the "uploaded
    # photos are of a different vehicle than the one on file" case — e.g. a KIA
    # badge visible in the photo but the claim is registered against a Maruti.
    identity_warnings: List[str] = []
    registered_vehicle = (claim_metadata or {}).get("registered_vehicle")
    if vehicle_present and registered_vehicle and not skip_view_reconcile:
        _log("🔎 Checking vehicle identity against registration…")
        from models.vlm_reasoning.pi_agent import detect_vehicle_identity
        from pipeline.vehicle_consistency import check_registered_vehicle_match
        identity_info = detect_vehicle_identity(image_path, config)
        identity_warnings = check_registered_vehicle_match(
            {"main": identity_info}, registered_vehicle
        )
        if identity_warnings:
            logger.warning(f"Stage -0.5: registered-vehicle mismatch — {identity_warnings}")
            _log("⚠️ Uploaded photo may not match the registered vehicle")
            warnings_list.extend(identity_warnings)

    # ── Hard stop: upload-integrity failure ─────────────────────────────────────
    # Skip the entire damage-reasoning loop, cost calc, and SAM2/merge — none of
    # it will ever be shown to the user, and it's wasted VLM/GPU time on a photo
    # that may not even be the vehicle the claim is for.
    if identity_warnings:
        from pipeline.vehicle_consistency import extract_intake_failure_reason
        elapsed = round(time.time() - t_start, 2)
        _log("🚫 Upload rejected — vehicle identity mismatch")
        return FinalDamageReport(
            image_path=image_path,
            damage_part_map=[],
            detections_with_bbox=[],
            merged_detections=[],
            total_min=0,
            total_max=0,
            currency="INR",
            approval_decision="ESCALATE_TO_HUMAN",
            tool_call_log=[],
            iterations=[],
            total_inference_s=elapsed,
            warnings=list(dict.fromkeys(warnings_list)),
            raw_vlm_response=None,
            annotated_image_path=image_path,
            merged_image_path=None,
            masked_image_path=None,
            view="ambiguous",
            view_confidence=0.0,
            intake_failed=True,
            intake_failure_reason=extract_intake_failure_reason(warnings_list),
        ).model_dump()

    # ── Stage 0: corner-view classification (perception prior) ─────────────────
    # A stateless, deterministic VLM call fixes which parts can physically appear in
    # the frame. Used in Stage 1b to mirror side-mislabeled parts and flag impossible
    # ones. Skipped for the grid inner pass (skip_view_reconcile) → view = ambiguous.
    # Also skipped when Stage -1 found no vehicle at all — nothing to classify.
    view_label   = "ambiguous"
    view_conf    = 0.0
    if not skip_view_reconcile and vehicle_present:
        _log("🧭 Classifying vehicle angle…")
        from models.vlm_reasoning.pi_agent import classify_view
        view_info  = classify_view(image_path, config)
        view_label = view_info.get("view", "ambiguous")
        view_conf  = round(min(
            float(view_info.get("end_confidence", 0.0) or 0.0),
            float(view_info.get("side_confidence", 0.0) or 0.0),
        ), 4)
        logger.info(
            f"Stage 0: view={view_label} (end_conf={view_info.get('end_confidence')}, "
            f"side_conf={view_info.get('side_confidence')}, landmarks={view_info.get('landmarks')})"
        )
        if view_label != "ambiguous":
            _log(f"📸 View detected: {view_label.replace('_', ' ')}")

    if vehicle_present:
        logger.info("Stage 1: PiAgent brain loop (Qwen via Ollama, free-form tools)")
        _log("🤖 Starting AI damage assessment…")
        from models.vlm_reasoning.pi_agent import PiAgent
        from pipeline.feedback_reader import get_few_shot_examples
        few_shot = get_few_shot_examples(
            corrections_log_path=config.get("feedback", {}).get(
                "corrections_log", "data/feedback/corrections_log.jsonl"
            ),
            n=5,
        )
        if few_shot:
            logger.info("Temporal prompt: injecting few-shot corrections into system prompt")
        agent    = PiAgent(config, progress_callback=progress_callback, few_shot_examples=few_shot,
                           log_cb=log_cb)
        loop_out = agent.run(image_path=image_path, trajectory_steps=trajectory_steps)
    else:
        # No vehicle in frame — skip the damage-reasoning loop entirely (saves
        # 8-35s of VLM calls and avoids Qwen inventing "damage" on a non-car image).
        logger.info("Stage 1: skipped — Stage -1 found no vehicle in the photo")
        loop_out = {
            "damage_items": [], "vlm_detections": [], "internal_inferences": [],
            "annotated_image_path": image_path, "tool_calls": [], "warnings": [],
            "raw_vlm_response": None,
        }
    warnings_list.extend(loop_out["warnings"])

    vlm_damage_items    = loop_out.get("damage_items", [])
    vlm_detections      = loop_out.get("vlm_detections", [])
    # NOTE: internal (hidden) damage is BACKEND-DERIVED in Stage 3b below from
    # vlm_damage_items via the likelihood model (lookup_internal_likelihoods), so the
    # VLM's own infer_internal_damage output is not consumed here — Stage 3b supersedes
    # it and runs for every gated finding regardless of whether the VLM called the tool.

    # If the VLM ran run_damage_detection (found damage) but then Terminated with an
    # empty/sparse map, don't throw those findings away — salvage them so the report
    # reflects ALL detected damage instead of returning ₹0. The detection items carry
    # the same fields (class→damage_type, part, severity, bbox_pct).
    if not vlm_damage_items and vlm_detections:
        vlm_damage_items = [
            {
                "damage_type": d.get("class", ""),
                "part":        d.get("part", ""),
                "severity":    d.get("severity", "minor"),
                "confidence":  float(d.get("confidence", 0.0)),
                "bbox_pct":    d.get("bbox_pct", [5, 5, 95, 95]),
            }
            for d in vlm_detections
        ]
        warnings_list.append(
            f"SALVAGED_DETECTIONS: Terminate was empty but run_damage_detection found "
            f"{len(vlm_detections)} damage region(s) — using those for the report."
        )

    # Dedup near-duplicate Terminate items: the VLM routinely emits multiple
    # entries for the SAME physical damage (same part, heavily overlapping
    # box, sometimes even a different damage_type label each time) — left
    # unmerged this inflates cost and produces duplicate-looking crop tiles.
    if vlm_damage_items:
        from pipeline.dedup_detections import dedupe_damage_items
        vlm_damage_items, dedup_warnings = dedupe_damage_items(vlm_damage_items)
        warnings_list.extend(dedup_warnings)

    # ── Part verification: does each detection's OWN crop actually show the
    # part it's labeled with? Catches the loop's bbox drifting onto a
    # different part than the one it named (e.g. a wheel closeup labeled
    # "front_bumper"). One extra VLM call per detection — deliberate
    # accuracy/latency tradeoff (confirmed). Auto-corrects on a confident
    # disagreement; leaves the label alone on any failure/low confidence.
    if vlm_damage_items:
        from models.vlm_reasoning.pi_agent import verify_detection_part
        for item in vlm_damage_items:
            labeled_part = str(item.get("part", ""))
            bbox_pct = item.get("bbox_pct")
            if not labeled_part or not bbox_pct:
                continue
            result = verify_detection_part(image_path, bbox_pct, config)
            seen_part = result.get("part", "")
            if seen_part and seen_part != labeled_part:
                item["part"] = seen_part
                item["_needs_review"] = True
                warnings_list.append(
                    f"PART_MISMATCH: labeled '{labeled_part}' but the crop actually "
                    f"shows '{seen_part}' ({round(result['confidence'] * 100)}% confidence) "
                    "— corrected, flagged for review."
                )

    vlm_produced     = bool(vlm_damage_items)

    # ── Stage 1b: view reconciliation (mirror side mislabels, flag impossibles) ─
    # The known corner view (Stage 0) constrains which parts can appear in the frame.
    # The VLM frequently nails the part but flips its side — reconcile_part corrects
    # that deterministically. A part that can't appear at all is KEPT but flagged
    # needs_review (a corner shot can catch a sliver of the far end). Ambiguous view →
    # no constraint (no-op).
    if view_label != "ambiguous" and vlm_damage_items:
        from pipeline.view_parts import reconcile_part
        for item in vlm_damage_items:
            orig_part = str(item.get("part", ""))
            if not orig_part:
                continue
            fixed, needs_review = reconcile_part(orig_part, view_label)
            if fixed != orig_part:
                item["part"] = fixed
                warnings_list.append(
                    f"VIEW_PART_FIX: '{orig_part}' mirrored to '{fixed}' for view "
                    f"'{view_label}'."
                )
            if needs_review:
                item["_needs_review"] = True
                warnings_list.append(
                    f"VIEW_PART_MISMATCH: '{item['part']}' cannot normally appear in "
                    f"view '{view_label}' — kept but flagged for review."
                )

    # ── Stage 1f: Grounding DINO relocation fallback for prominent parts ───────
    # A prominent part (bumper, hood, headlight, ...) can be correctly IDENTIFIED but
    # wrongly BOXED — the VLM box drifts, or a multi-part crumple's box lands on the
    # whole connected cluster. Single-phrase Grounding DINO re-localizes JUST that part
    # and the box is accepted only if it lands inside the part's expected geometric
    # region (pipeline/geometric_coverage.py). Opt-in, fail-open, bounded.
    if config.get("perception", {}).get("dino_localize", False) and vlm_damage_items:
        _relocate_prominent_boxes(image_path, vlm_damage_items, view_label, config,
                                   img_w, img_h, warnings_list)

    # ── Grounding DINO: real geometric box per PART (opt-in) ───────────────────
    # The VLM already decided WHICH part is damaged; ground THAT part's actual
    # location in the photo instead of trusting its own (often loose/mislabeled)
    # damage bbox for crop-tile display. One DINO call per UNIQUE part (not per
    # item) — items sharing a part share its ROI. No-op when
    # grounding_dino.enabled is false — existing bbox flow is unaffected.
    if vlm_damage_items:
        from pipeline.grounding_dino import ground_and_refine_part
        part_roi_cache: dict = {}
        for item in vlm_damage_items:
            part = str(item.get("part", ""))
            if not part:
                continue
            if part not in part_roi_cache:
                part_roi_cache[part] = ground_and_refine_part(image_path, part, config)
            roi = part_roi_cache[part]
            if roi:
                item["_part_roi_px"] = roi

    # ── Stage 2-3: BACKEND cost — hours-forward, PART-LEVEL (repair/replace) ─────
    # Damages are grouped by part: a part is one physical unit, so it gets ONE
    # repair/replace decision (scored over all its damages) and ONE cost — never summed
    # per damage. Cost is forward from native labour hours + parts price
    # (pipeline/repair_replace.py); COST_DB only seeds the part price.
    from collections import OrderedDict
    from pipeline.repair_replace import assess_part
    from pipeline.schema import CostBreakdown

    by_part: "OrderedDict[str, list]" = OrderedDict()
    for item in vlm_damage_items:
        by_part.setdefault(str(item.get("part", "")), []).append(item)

    part_assess: dict = {}
    for part, items in by_part.items():
        dmgs = [{"damage_type": i.get("damage_type", ""), "severity": i.get("severity", "minor")} for i in items]
        part_assess[part] = assess_part(part, dmgs)

    # detections_with_bbox stay per-detection (one box each); cost shown is the part's.
    detections_with_bbox: List[DetectionWithBBox] = []
    for i, item in enumerate(vlm_damage_items):
        bbox_px = _pct_to_px(item.get("bbox_pct", [5, 5, 95, 95]), img_w, img_h)
        pa = part_assess.get(str(item.get("part", "")), {})
        detections_with_bbox.append(DetectionWithBBox(
            index      = i + 1,
            bbox       = [float(v) for v in bbox_px],
            damage     = item.get("damage_type", "unknown"),
            part       = item.get("part", "unknown"),
            severity   = item.get("severity", "minor"),
            confidence = resolve_detection_confidence(item, vlm_detections),
            source     = "vlm",
            cost_min   = pa.get("cost_min", 0),
            cost_max   = pa.get("cost_max", 0),
            needs_review = bool(item.get("_needs_review", False)),
            part_roi   = item.get("_part_roi_px"),
        ))

    # costed: ONE entry per part (grouped).
    costed: List[DamagePartEntry] = []
    for part, pa in part_assess.items():
        costed.append(DamagePartEntry(
            damage          = " + ".join(pa["damage_types"]) or "damage",
            part            = part,
            severity        = pa["severity"],
            damages         = pa["damage_types"],
            cost_min        = pa["cost_min"],
            cost_max        = pa["cost_max"],
            decision        = pa["decision"],
            decision_reason = pa["reason"],
            breakdown       = CostBreakdown(**pa["breakdown"]),
        ))
    total_min = sum(e.cost_min for e in costed)
    total_max = sum(e.cost_max for e in costed)
    if not costed:
        warnings_list.append(
            "EMPTY_DAMAGE_MAP: the VLM reported no visible damage. Escalating."
        )

    # ── Stage 3b: internal (hidden) damage — probabilistic, NOT in firm total ──
    # Internal inference is BACKEND-DERIVED from the final damage_items (the VLM routinely
    # skips infer_internal_damage / burns iterations on zoom). It is GATED by an
    # impact_score — severity ALONE does not trigger it: a finding must also carry enough
    # damage-class energy and detection confidence.
    #   impact_score = severity_weight × damage_energy(class) × max(floor, detection_conf)
    # A severe scratch (low energy) scores below trigger_threshold → no internal cascade.
    from models.vlm_reasoning.internal_damage_db import (
        lookup_internal_likelihoods, damage_energy, impact_score,
    )
    _icfg     = config.get("internal_damage", {})
    _sev_w    = _icfg.get("severity_weight", {"minor": 0.3, "moderate": 0.6, "severe": 1.0})
    _trigger  = float(_icfg.get("trigger_threshold", 0.35))
    _conf_flr = float(_icfg.get("detection_confidence_floor", 0.5))

    # Per part, keep the single highest-impact exterior finding (drives the inference).
    _best: dict = {}   # part -> (impact, severity)
    for item in vlm_damage_items:
        p = str(item.get("part", "")).lower().strip()
        if not p:
            continue
        sev    = str(item.get("severity", "minor")).lower().strip()
        det_c  = max(_conf_flr, float(item.get("confidence", 0.0) or 0.0))
        impact = impact_score(_sev_w.get(sev, 0.6), damage_energy(item.get("damage_type", "")), det_c)
        if impact > _best.get(p, (0.0, "minor"))[0]:
            _best[p] = (impact, sev)
    derived_inferences = [
        {
            "exterior_part":     p,
            "exterior_severity": sev,
            "impact":            impact,
            "likely_internal":   lookup_internal_likelihoods(p),
        }
        for p, (impact, sev) in _best.items()
        if impact >= _trigger
    ]
    corroborated_parts = {
        str(d.get("part", "")).lower().strip() for d in vlm_detections
    }
    (internal_inference_objs, internal_expected_min, internal_expected_max,
     teardown_required, internal_warnings) = _compute_internal_damage(
        derived_inferences, costed, corroborated_parts, config)
    warnings_list.extend(internal_warnings)

    # ── Stage 4: SAM2 (backend, prompted by VLM boxes) + merged union ──────────
    # SAM2 is prompted by the VLM damage boxes, so it segments ONLY real damage
    # regions — never the background (no "segment-everything" hallucination).
    _log(f"🎭 SAM2 refining {len(detections_with_bbox)} damage mask(s)…")
    sam2_boxes, vlm_masked_path = _sam2_damage(image_path, detections_with_bbox, config)
    merged = _merge_union(detections_with_bbox, sam2_boxes)
    # SAM2 mask overlay is prompted by the MERGED (VLM ∪ SAM2) boxes so the masks
    # match the merged view; fall back to the VLM-prompted overlay if that fails.
    masked_image_path = _sam2_masked_overlay(image_path, merged, config) or vlm_masked_path
    n_both = sum(1 for m in merged if m["source"] == "both")
    logger.info(
        f"Merged union: {len(detections_with_bbox)} VLM box(es) + "
        f"{len(sam2_boxes)} SAM2 tight box(es) → {len(merged)} item(s) "
        f"({n_both} VLM confirmed by SAM2)"
    )

    # ── Incident corroboration (text-only, post-detection) ─────────────────────
    # Score how well the claimant's incident description matches the detected damage.
    # Opt-in (None when no description) and fail-open (None on any error). The model
    # only scores; the verdict tier below decides the action.
    from pipeline.incident_match import evaluate_incident
    incident_assessment = evaluate_incident(
        incident_description,
        [{"damage": e.damage, "part": e.part, "severity": e.severity} for e in costed],
        config,
    )

    # ── Stage 5: annotated image, approval, iteration log ──────────────────────
    # Always (re)draw the damage boxes so the UI's "Detected Damage" shows them.
    if detections_with_bbox:
        annotated_path = _draw_boxes(
            image_path, detections_with_bbox, "data/uploads/annotated", color_by="class")
    else:
        annotated_path = loop_out.get("annotated_image_path") or image_path
    merged_image_path = (_draw_boxes(image_path, merged, "data/uploads/merged",
                                     color_by="source") if merged else annotated_path)

    # Approval: escalate only when NO damage was found at all (VLM produced nothing),
    # when cost exceeds the threshold, or when structural teardown is required.
    # Class-level corroboration between the two VLM passes is advisory only — a 9B
    # model cannot reliably produce the same class token in both calls, so requiring
    # exact class-match caused near-universal false escalation. Instead: if VLM
    # produced damage_items, trust them and auto-approve (subject to cost threshold).
    det_classes = {str(d.get("class", "")).lower() for d in vlm_detections}
    uncorroborated = [
        it.get("damage_type") for it in vlm_damage_items
        if str(it.get("damage_type", "")).lower() not in det_classes
    ] if det_classes else []

    if not vlm_produced:
        approval = "ESCALATE_TO_HUMAN"
        warnings_list.append(
            "ESCALATED: VLM found no damage in either pass — no items to approve."
        )
    else:
        # VLM produced damage items → auto-approve. Log advisory corroboration misses
        # but do not escalate on them (class-name variance between passes is too high
        # on qwen3.5:9b to use as a hard gate).
        approval = "AUTO_APPROVED"
        if uncorroborated:
            warnings_list.append(
                f"ADVISORY: claim(s) {uncorroborated} were not corroborated by "
                "run_damage_detection — may be VLM class-name variance."
            )

    # Registered-vehicle mismatch overrides everything below it — a wrong-vehicle
    # upload isn't a cost/severity judgment call, it needs a human to check the
    # actual photo against the claim, regardless of what else was found.
    if identity_warnings and approval != "ESCALATE_TO_HUMAN":
        approval = "ESCALATE_TO_HUMAN"

    # Cost threshold gate: large repairs need human sign-off regardless.
    threshold = config.get("approval", {}).get("auto_approve_threshold_inr", 50000)
    if approval == "AUTO_APPROVED" and total_max > threshold:
        approval = "ESCALATE_TO_HUMAN"
        warnings_list.append(
            f"ESCALATED: total_max ₹{total_max:,} exceeds threshold ₹{threshold:,}."
        )

    # High-confidence structural internal damage can't be confirmed from the photo
    # (3D problem) — force escalation for physical teardown regardless of exterior.
    if teardown_required and approval != "ESCALATE_TO_HUMAN":
        approval = "ESCALATE_TO_HUMAN"
        warnings_list.append(
            "ESCALATED: high-confidence structural internal damage was inferred — a "
            "physical teardown is required to confirm hidden 3D damage that a photo cannot show."
        )

    # Incident-mismatch gate: the story↔damage audit. fail → hard override to
    # ESCALATE_TO_HUMAN (joins the other escalation triggers — cost never gates
    # approval). minor_mismatch → soft flag warning only, no approval change.
    if incident_assessment:
        _score = incident_assessment["match_score"]
        if incident_assessment["verdict"] == "fail":
            approval = "ESCALATE_TO_HUMAN"
            _disc = "; ".join(incident_assessment["discrepancies"][:3])
            warnings_list.append(
                f"INCIDENT_MISMATCH: description does not match the detected damage "
                f"(match {_score}/100) — escalated. {_disc}".strip()
            )
        elif incident_assessment["verdict"] == "minor_mismatch":
            warnings_list.append(
                f"INCIDENT_PARTIAL: description partially matches the damage "
                f"(match {_score}/100) — flagged for the claimant."
            )

    # TEMP: while collecting ground-truth corrections for GEPA, force EVERY report
    # through human review — compulsory, irrespective of confidence/corroboration or
    # whether any damage was found (config: approval.force_human_review).
    if config.get("approval", {}).get("force_human_review", False):
        if approval != "ESCALATE_TO_HUMAN":
            warnings_list.append(
                "FORCED_HUMAN_REVIEW: auto-approve disabled while collecting "
                "ground-truth corrections (approval.force_human_review=true)."
            )
        approval = "ESCALATE_TO_HUMAN"

    iterations = _build_iterations(trajectory_steps)
    tool_log = [
        ToolCallRecord(
            tool         = step.action.name,
            args_summary = str(step.action.arguments)[:80],
            elapsed_s    = step.elapsed_s,
            result_keys  = list(step.observation_data.keys()) if step.observation_data else [],
            success      = step.observation_type != "error",
        )
        for step in trajectory_steps
    ]

    elapsed = round(time.time() - t_start, 2)

    _save_trajectory(
        image_path = image_path,
        img_w      = img_w,
        img_h      = img_h,
        steps      = trajectory_steps,
        costed     = costed,
        total_min  = total_min,
        total_max  = total_max,
        elapsed    = elapsed,
        model_id   = config["vlm"]["model_id"],
        raw_dir    = config.get("trajectory", {}).get("raw_dir", "data/trajectories/collected"),
    )

    # Internal (hidden) damage was computed deterministically in Stage 3b. It is
    # probability-weighted and intentionally NOT folded into total_min/total_max —
    # the firm total stays exterior-only; internal is a separate risk-adjusted figure.

    _save_reasoning_log(
        image_path              = image_path,
        steps                   = trajectory_steps,
        final_damage_map        = costed,
        internal_inference_objs = internal_inference_objs,
        approval                = approval,
        warnings                = list(dict.fromkeys(warnings_list)),
        elapsed                 = elapsed,
        log_dir                 = config.get("trajectory", {}).get("reasoning_log_dir", "data/reasoning_logs"),
    )

    _verdict = "✅ AUTO_APPROVED" if approval == "AUTO_APPROVED" else "⚠️  ESCALATE TO HUMAN"
    _inr = f"₹{total_min:,} – ₹{total_max:,}" if total_min or total_max else "₹0"
    _log(f"{_verdict} — {_inr} | {len(costed)} part(s) assessed")

    from pipeline.vehicle_consistency import extract_intake_failure_reason
    _intake_reason = extract_intake_failure_reason(warnings_list)

    return FinalDamageReport(
        image_path                  = image_path,
        damage_part_map             = costed,
        detections_with_bbox        = detections_with_bbox,
        merged_detections           = merged,
        internal_damage_inferences  = internal_inference_objs,
        internal_expected_min       = internal_expected_min,
        internal_expected_max       = internal_expected_max,
        physical_teardown_required  = teardown_required,
        total_min                   = total_min,
        total_max                   = total_max,
        currency                    = "INR",
        approval_decision           = approval,
        tool_call_log               = tool_log,
        iterations                  = iterations,
        total_inference_s           = elapsed,
        warnings                    = list(dict.fromkeys(warnings_list)),
        raw_vlm_response            = loop_out.get("raw_vlm_response"),
        annotated_image_path        = annotated_path,
        merged_image_path           = merged_image_path,
        masked_image_path           = masked_image_path,
        view                        = view_label,
        view_confidence             = view_conf,
        incident_assessment         = (
            IncidentAssessment(**incident_assessment) if incident_assessment else None
        ),
        intake_failed               = bool(_intake_reason),
        intake_failure_reason       = _intake_reason,
    ).model_dump()
