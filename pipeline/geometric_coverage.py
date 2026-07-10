"""
pipeline/geometric_coverage.py

Geometric region priors for prominent car parts. On a known view, a part's location is a
geometric CONSTANT — a front bumper is always the lower-front of the car. The car itself
is reliably detected (`car` is a COCO class -> stock YOLO). So:

  car box (reliable)  +  per-view geometric ROI (constant)  ->  expected region for a part

Used by `pipeline.orchestrator._relocate_prominent_boxes` to sanity-check whether a VLM
box for a prominent part plausibly sits where that part should be, before accepting a
Grounding DINO relocation (`pipeline/dino_localizer.py`). No model emits the ROI; it is a
fixed table indexed by view — geometry owns WHERE the part is expected, not WHAT is wrong
with it.
"""

from __future__ import annotations

import logging
from typing import Dict, List, Optional

from PIL import Image

logger = logging.getLogger(__name__)

# Base ROI per part as (x0, y0, x1, y1) fractions of the CAR box. Generous - the crop
# only needs to CONTAIN the part for the VLM to judge it. The car's horizontal
# orientation within a corner frame is not encoded in the view label, so SIDE parts use
# a wide central band; only the vertical band is tightly part-specific. The front/rear
# END parts keep the values proven on the single-view GOAL_MET front-bumper recovery.
_BASE_ROI: Dict[str, tuple] = {
    # -- front end --
    "front_bumper":    (0.00, 0.55, 1.00, 1.00),
    "hood":            (0.08, 0.08, 1.00, 0.58),
    "grill":           (0.28, 0.35, 1.00, 0.80),
    "headlight":       (0.30, 0.28, 1.00, 0.64),
    "windshield":      (0.18, 0.00, 0.95, 0.32),
    "fog_lamp":        (0.05, 0.62, 1.00, 0.96),
    # -- rear end --
    "rear_bumper":     (0.00, 0.55, 1.00, 1.00),
    "tailgate":        (0.08, 0.12, 0.95, 0.66),
    "trunk_lid":       (0.08, 0.18, 0.95, 0.62),
    "taillight":       (0.00, 0.28, 0.70, 0.64),
    "rear_windshield": (0.18, 0.00, 0.95, 0.32),
    "quarter_panel":   (0.05, 0.38, 0.95, 0.92),
    # -- side panels (mid band, wide - horizontal orientation in-frame unknown) --
    "left_fender":     (0.00, 0.38, 0.70, 0.95),
    "right_fender":    (0.30, 0.38, 1.00, 0.95),
    "front_left_door": (0.12, 0.32, 0.88, 0.92),
    "front_right_door": (0.12, 0.32, 0.88, 0.92),
    "rear_left_door":  (0.12, 0.32, 0.92, 0.92),
    "rear_right_door": (0.08, 0.32, 0.88, 0.92),
    "side_mirror":     (0.18, 0.26, 0.85, 0.56),
    "rocker_panel":    (0.05, 0.80, 0.95, 1.00),
}

# Check order - most-missed / most-damaged / most geometrically reliable first, so a
# capped relocation budget is spent on the parts that matter (bumpers before mirrors).
_PRIORITY = [
    "front_bumper", "rear_bumper", "hood", "grill",
    "headlight", "taillight", "fog_lamp",
    "tailgate", "trunk_lid",
    "left_fender", "right_fender",
    "front_left_door", "front_right_door", "rear_left_door", "rear_right_door",
    "quarter_panel", "windshield", "rear_windshield",
    "side_mirror", "rocker_panel",
]


def _roi_for_view(view: str, allowed: Optional[set]) -> Dict[str, tuple]:
    """
    Per-view ROI table: the base ROI of every prominent part this corner view can
    physically see. `allowed` is None for an ambiguous view (no constraint - all parts).
    """
    if allowed is None:
        return dict(_BASE_ROI)
    return {p: r for p, r in _BASE_ROI.items() if p in allowed}


def _car_box(image: Image.Image) -> Optional[List[float]]:
    """Largest car/truck/bus box via stock YOLO (reliable COCO class). None if absent."""
    try:
        from ultralytics import YOLO
        m = YOLO("yolov8n.pt")
        r = m.predict(image, conf=0.25, verbose=False)[0]
        best, ba = None, 0.0
        for b in (r.boxes or []):
            if m.names[int(b.cls)] in ("car", "truck", "bus"):
                bx = [float(v) for v in b.xyxy[0].tolist()]
                a = (bx[2] - bx[0]) * (bx[3] - bx[1])
                if a > ba:
                    ba, best = a, bx
        return best
    except Exception as e:
        logger.warning(f"geometric_coverage: car detect failed ({e})")
        return None


def _roi_px(frac: tuple, car: List[float]) -> List[float]:
    cx1, cy1, cx2, cy2 = car
    cw, ch = cx2 - cx1, cy2 - cy1
    return [cx1 + frac[0] * cw, cy1 + frac[1] * ch,
            cx1 + frac[2] * cw, cy1 + frac[3] * ch]
