"""
pipeline/vehicle_consistency.py

Upload-integrity checks for multi-view claims: catches photos that don't belong
together (different vehicles mixed into one claim, the same side uploaded twice
under different slot names, or a claim's photos not matching the color on file
for the registered vehicle).

Pure functions over already-computed per-view data (Stage 0 corner views +
detect_vehicle_identity color/body-type reads) — no VLM calls happen here, and
no DB access (registered_vehicle is passed in as a plain dict by the caller,
which is why this stays in pipeline/ and not backend/).
"""

from __future__ import annotations

from typing import Dict, List, Optional

# Warning prefixes that represent an UPLOAD-INTAKE failure — the photo itself is
# in question (wrong vehicle, not a vehicle, mismatched views), not a
# damage-assessment judgment call. The UI hard-stops on these: show only the
# reason + a re-upload prompt, never the (possibly bogus) damage analysis.
#
# NOTE: a duplicate view (same side uploaded twice under different slot names)
# is NOT a hard-stop — see dedupe_duplicate_views(). It's recoverable: drop the
# duplicate and analyze the one unique photo per side instead of rejecting the
# whole claim.
INTAKE_FAILURE_PREFIXES = (
    "NOT_A_VEHICLE:",
    "VEHICLE_MAKE_MISMATCH:",
    "VEHICLE_COLOR_MISMATCH:",
    "VEHICLE_MISMATCH_COLOR:",
)


def extract_intake_failure_reason(warnings: List[str]) -> Optional[str]:
    """
    Returns a combined, human-readable reason string if any warning represents
    an intake failure, else None. Strips the machine-prefix so the UI shows
    plain language.
    """
    hits = [w for w in warnings if w.startswith(INTAKE_FAILURE_PREFIXES)]
    if not hits:
        return None
    cleaned = [h.split(":", 1)[1].strip() if ":" in h else h for h in hits]
    return " ".join(cleaned)

# Loose color-family grouping so "grey" vs "silver" doesn't false-positive on
# every claim — MVP-level tolerance, not exhaustive.
_COLOR_FAMILY = {
    "grey": "grey", "gray": "grey", "silver": "grey",
    "white": "white", "off-white": "white", "cream": "white",
    "black": "black",
    "red": "red", "maroon": "red", "crimson": "red",
    "blue": "blue", "navy": "blue",
    "green": "green",
    "yellow": "yellow", "gold": "yellow",
    "orange": "orange",
    "brown": "brown", "beige": "brown", "tan": "brown",
}


def _normalize_color(color: str) -> str:
    c = (color or "").strip().lower()
    return _COLOR_FAMILY.get(c, c)


_SLOT_ORDER = ("front", "left", "right", "rear")


def dedupe_duplicate_views(
    view_paths: Dict[str, str],
    per_view_views: Dict[str, str],
) -> tuple[Dict[str, str], List[str]]:
    """
    Drop duplicate slots that Stage-0 classified as the SAME corner view (e.g.
    both look like front-right) — the same side or the same photo uploaded
    twice under different slot names. Keeps the FIRST slot (canonical
    front/left/right/rear order) per corner and drops the rest.

    Returns (deduped_view_paths, info_warnings) — info_warnings are NOT intake
    failures (not in INTAKE_FAILURE_PREFIXES); they're informational notes
    carried into the final report so the user knows a slot was skipped.
    """
    by_corner: Dict[str, List[str]] = {}
    for slot, corner in per_view_views.items():
        if corner and corner != "ambiguous":
            by_corner.setdefault(corner, []).append(slot)

    drop: set = set()
    info_warnings: List[str] = []
    for corner, slots in by_corner.items():
        if len(slots) <= 1:
            continue
        ordered = sorted(slots, key=lambda s: _SLOT_ORDER.index(s) if s in _SLOT_ORDER else 99)
        keep, dupes = ordered[0], ordered[1:]
        drop.update(dupes)
        pretty = corner.replace("_", "-")
        info_warnings.append(
            f"DUPLICATE_VIEW: {', '.join(repr(s) for s in dupes)} looked like the same "
            f"corner ({pretty}) as '{keep}' — only '{keep}' was analyzed."
        )

    deduped = {slot: path for slot, path in view_paths.items() if slot not in drop}
    return deduped, info_warnings


def check_cross_view_consistency(
    per_view_identities: Dict[str, dict],
) -> List[str]:
    """
    Compare the (already-deduped) uploaded slots' vehicle color against each
    other. Returns warning strings (empty list = nothing to flag):
      VEHICLE_MISMATCH_COLOR: slots disagree on the vehicle's paint color —
                            likely photos of two different vehicles in one claim.
    """
    warnings: List[str] = []

    # ── Cross-photo color mismatch ──────────────────────────────────────────
    colors_by_slot = {
        slot: _normalize_color(ident.get("color", ""))
        for slot, ident in per_view_identities.items()
        if ident.get("color")
    }
    distinct = sorted(set(colors_by_slot.values()))
    if len(distinct) > 1:
        detail = ", ".join(f"{slot}={color}" for slot, color in colors_by_slot.items())
        warnings.append(
            f"VEHICLE_MISMATCH_COLOR: uploaded photos show different vehicle colors "
            f"across views ({detail}) — these may be photos of different vehicles. "
            "Please confirm all photos are of the same vehicle."
        )

    return warnings


def check_registered_vehicle_match(
    per_view_identities: Dict[str, dict],
    registered_vehicle: Optional[dict],
) -> List[str]:
    """
    Compare the uploaded photos' detected color/make against the color/make on
    file for the registered vehicle (if one was passed in). Returns [] if no
    registered vehicle was provided, or no photo had a confident read (fail open).

    MAKE is checked first and is the stronger signal — a legible "KIA" badge on
    a vehicle registered as a "Maruti" is a near-certain wrong-vehicle upload,
    whereas color alone is a much weaker/noisier signal (repaints, lighting).
    """
    if not registered_vehicle:
        return []

    warnings: List[str] = []

    # ── Make mismatch (checked first — strongest signal) ────────────────────
    registered_make = str(registered_vehicle.get("make", "")).strip().lower()
    if registered_make:
        detected_makes = {
            ident.get("make", "").strip().lower()
            for ident in per_view_identities.values()
            if ident.get("make")
        }
        if detected_makes and registered_make not in detected_makes:
            seen = ", ".join(sorted(m.title() for m in detected_makes))
            warnings.append(
                f"VEHICLE_MAKE_MISMATCH: the registered vehicle is a "
                f"'{registered_vehicle.get('make')}', but a '{seen}' badge/logo is "
                "visible in the uploaded photo(s) — this may be the wrong vehicle."
            )

    # ── Color mismatch ───────────────────────────────────────────────────────
    registered_color = _normalize_color(str(registered_vehicle.get("color", "")))
    if registered_color:
        detected_colors = {
            _normalize_color(ident.get("color", ""))
            for ident in per_view_identities.values()
            if ident.get("color")
        }
        if detected_colors and registered_color not in detected_colors:
            seen = ", ".join(sorted(detected_colors))
            warnings.append(
                f"VEHICLE_COLOR_MISMATCH: the registered vehicle's color on file is "
                f"'{registered_vehicle.get('color')}', but the uploaded photos show "
                f"'{seen}' — please confirm these photos are of the correct vehicle."
            )

    return warnings
