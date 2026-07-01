"""
pipeline/view_parts.py

Corner-view part-visibility map for the Stage-0 view-detection prior.

A corner view = one END (front|back) × one SIDE (left|right) → the set of parts
that can physically appear in that frame. Used to:
  - reconcile_part : mirror side-mislabeled parts, flag impossible (far-end) parts.
  - _can_see       : weight cross-view corroboration (only views that can SEE a
                     part get to corroborate/contradict it).

Part tokens match the VLM vocabulary in models/vlm_reasoning/pi_agent.VALID_PARTS
(underscore form, `grill` not `grille`). Keep them in sync.

Note on naming: the corner view name uses "back" (back_left/back_right) while the
classifier reports end="back". Both refer to the rear of the car.
"""

from __future__ import annotations

from typing import Optional, Set, Tuple

VIEWS = ("front_left", "front_right", "back_left", "back_right")

# Parts grouped by the END/SIDE axis they belong to.
_FRONT_PARTS: Set[str] = {
    "front_bumper", "hood", "grill", "windshield",
    "headlight", "fog_lamp", "radiator_support",
}
_REAR_PARTS: Set[str] = {
    "rear_bumper", "rear_windshield", "trunk_lid", "tailgate",
    "taillight", "quarter_panel",
}
_LEFT_PARTS: Set[str] = {
    "left_fender", "front_left_door", "rear_left_door",
    "front_left_window", "rear_left_window",
}
_RIGHT_PARTS: Set[str] = {
    "right_fender", "front_right_door", "rear_right_door",
    "front_right_window", "rear_right_window",
}
# Visible from any corner.
_SHARED_PARTS: Set[str] = {
    "roof_panel", "side_mirror", "wheel", "tire", "rocker_panel",
}

_END_PARTS = {"front": _FRONT_PARTS, "back": _REAR_PARTS}
_SIDE_PARTS = {"left": _LEFT_PARTS, "right": _RIGHT_PARTS}


def _split_view(view: str) -> Tuple[str, str]:
    """('front_left') → ('front', 'left'). Returns ('', '') if not a valid corner."""
    if view not in VIEWS:
        return "", ""
    end, side = view.split("_", 1)
    return end, side


def allowed_parts(view: str) -> Optional[Set[str]]:
    """
    Set of parts that can appear in this corner view, or None for 'ambiguous'
    (no constraint — every part allowed, fail-open).
    """
    end, side = _split_view(view)
    if not end or not side:
        return None
    return _END_PARTS[end] | _SIDE_PARTS[side] | _SHARED_PARTS


def _mirror(part: str) -> str:
    """Swap the side token of a part name (left_fender ↔ right_fender)."""
    if "left" in part:
        return part.replace("left", "right")
    if "right" in part:
        return part.replace("right", "left")
    return part


def reconcile_part(part: str, view: str) -> Tuple[str, bool]:
    """
    Repair a detected part against the known corner view.

    Returns (part, needs_review):
      - ambiguous view           → (part, False)           # no constraint
      - part already plausible   → (part, False)
      - only its MIRROR plausible→ (mirrored_part, False)  # SIDE corrected
      - neither plausible        → (part, True)            # END mismatch → keep + FLAG

    A part that can't appear in the view at all (e.g. a front part seen in a back
    view) is kept but flagged needs_review — a corner shot can legitimately catch a
    sliver of the far end, so it is not dropped.
    """
    allowed = allowed_parts(view)
    if allowed is None:
        return part, False
    if part in allowed:
        return part, False
    mirrored = _mirror(part)
    if mirrored != part and mirrored in allowed:
        return mirrored, False
    return part, True


def _can_see(part: str, view: str) -> bool:
    """
    True if a view can physically see the part (or the view is ambiguous → no
    constraint). Drives visibility-weighted corroboration in multi-view merging.
    """
    allowed = allowed_parts(view)
    return allowed is None or part in allowed
