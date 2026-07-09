"""
models/vlm_reasoning/internal_damage_db.py

Lookup table: exterior car part + severity → likely internal components damaged.

Used by the `infer_internal_damage` tool in pi_agent.py. The VLM calls this
tool during its reasoning loop when it detects moderate/severe exterior damage.
The tool returns a list of internal components that are likely affected — the
VLM then incorporates this into its final Terminate output.

Rules:
  - severe   → structural / mechanical components at risk (high repair cost)
  - moderate → adjacent brackets, seals, actuators (medium repair cost)
  - minor    → cosmetic internals only (clips, trims, seals)
"""

from typing import List

INTERNAL_DAMAGE_MAP: dict = {
    "hood": {
        "severe":   ["radiator", "engine_mounts", "battery", "coolant_lines", "air_intake", "intercooler"],
        "moderate": ["hood_latch", "hood_hinges", "radiator_support", "wiring_harness"],
        "minor":    ["hood_liner", "hood_latch"],
    },
    "front_bumper": {
        "severe":   ["bumper_beam", "frame_rails", "cooling_system", "headlight_brackets", "crash_absorber", "steering_rack"],
        "moderate": ["bumper_absorber", "parking_sensors", "bumper_brackets", "fog_lamp_housing"],
        "minor":    ["bumper_clips", "grille_clips"],
    },
    "rear_bumper": {
        "severe":   ["rear_frame_rails", "trunk_floor", "exhaust_tips", "tow_hook_mount", "fuel_tank_proximity"],
        "moderate": ["bumper_absorber", "parking_sensors", "rear_trim_brackets"],
        "minor":    ["bumper_clips", "reflector_mount"],
    },
    "windshield": {
        "severe":   ["a_pillar", "roof_rail", "airbag_sensors", "rearview_mirror_mount"],
        "moderate": ["windshield_seal", "wiper_linkage", "defrost_elements"],
        "minor":    ["windshield_seal", "rubber_trim"],
    },
    "rear_windshield": {
        "severe":   ["rear_window_frame", "heating_elements", "antenna", "roof_rail"],
        "moderate": ["rear_window_seal", "heating_elements", "wiper_motor"],
        "minor":    ["rear_window_seal", "rubber_trim"],
    },
    "front_left_door": {
        "severe":   ["door_frame", "window_regulator", "door_latch", "wiring_harness", "side_airbag"],
        "moderate": ["door_hinge", "window_regulator", "door_seal", "door_handle_mechanism"],
        "minor":    ["door_seal", "door_trim", "window_rubber"],
    },
    "front_right_door": {
        "severe":   ["door_frame", "window_regulator", "door_latch", "wiring_harness", "side_airbag"],
        "moderate": ["door_hinge", "window_regulator", "door_seal", "door_handle_mechanism"],
        "minor":    ["door_seal", "door_trim", "window_rubber"],
    },
    "rear_left_door": {
        "severe":   ["door_frame", "window_regulator", "door_latch", "wiring_harness", "side_airbag"],
        "moderate": ["door_hinge", "window_regulator", "door_seal"],
        "minor":    ["door_seal", "door_trim"],
    },
    "rear_right_door": {
        "severe":   ["door_frame", "window_regulator", "door_latch", "wiring_harness", "side_airbag"],
        "moderate": ["door_hinge", "window_regulator", "door_seal"],
        "minor":    ["door_seal", "door_trim"],
    },
    "left_fender": {
        "severe":   ["fender_liner", "headlight_bracket", "frame_rail", "wiring_harness"],
        "moderate": ["fender_liner", "fender_bolts", "headlight_bracket"],
        "minor":    ["fender_liner", "fender_clips"],
    },
    "right_fender": {
        "severe":   ["fender_liner", "headlight_bracket", "frame_rail", "wiring_harness"],
        "moderate": ["fender_liner", "fender_bolts", "headlight_bracket"],
        "minor":    ["fender_liner", "fender_clips"],
    },
    "trunk_lid": {
        "severe":   ["trunk_latch", "trunk_hinges", "rear_window_heating_element", "wiring"],
        "moderate": ["trunk_latch", "trunk_seal", "trunk_hinges"],
        "minor":    ["trunk_seal", "trunk_clips"],
    },
    "tailgate": {
        "severe":   ["tailgate_latch", "tailgate_hinges", "wiring_harness", "rear_camera"],
        "moderate": ["tailgate_latch", "tailgate_seal", "tailgate_struts"],
        "minor":    ["tailgate_seal", "tailgate_clips"],
    },
    "roof_panel": {
        "severe":   ["roof_rails", "sunroof_mechanism", "headliner", "a_pillar", "b_pillar"],
        "moderate": ["roof_seal", "drip_rail", "sunroof_seal"],
        "minor":    ["roof_seal", "antenna_mount"],
    },
    "grill": {
        "severe":   ["radiator", "cooling_fan", "front_frame", "ac_condenser"],
        "moderate": ["radiator_support", "grille_brackets", "cooling_fan_shroud"],
        "minor":    ["grille_clips", "emblem_mount"],
    },
    "headlight": {
        "severe":   ["headlight_bracket", "wiring_harness", "turn_signal", "drl_module"],
        "moderate": ["headlight_bracket", "wiring_connector", "headlight_adjuster"],
        "minor":    ["headlight_seal", "mounting_clips"],
    },
    "taillight": {
        "severe":   ["taillight_bracket", "wiring_harness", "reverse_light", "brake_light_module"],
        "moderate": ["taillight_bracket", "wiring_connector"],
        "minor":    ["taillight_seal", "mounting_clips"],
    },
    "fog_lamp": {
        "severe":   ["fog_lamp_bracket", "wiring_harness", "bumper_mount"],
        "moderate": ["fog_lamp_bracket", "wiring_connector"],
        "minor":    ["fog_lamp_seal", "mounting_clips"],
    },
    "side_mirror": {
        "severe":   ["mirror_motor", "heating_element", "wiring", "turn_signal_module", "mirror_housing"],
        "moderate": ["mirror_motor", "mirror_glass", "wiring_connector"],
        "minor":    ["mirror_glass", "mirror_clips"],
    },
    "wheel": {
        "severe":   ["wheel_bearing", "brake_caliper", "brake_rotor", "suspension_arm", "axle_shaft"],
        "moderate": ["wheel_bearing", "brake_caliper", "tire_pressure_sensor"],
        "minor":    ["wheel_weights", "tire_pressure_sensor"],
    },
    "tire": {
        "severe":   ["wheel_rim", "brake_system", "suspension_components"],
        "moderate": ["wheel_rim", "tire_pressure_sensor"],
        "minor":    ["tire_pressure_sensor"],
    },
    "rocker_panel": {
        "severe":   ["floor_pan", "sill_plate", "door_threshold", "structural_rail"],
        "moderate": ["sill_plate", "door_seal", "drainage_channel"],
        "minor":    ["sill_clips", "door_seal"],
    },
    "quarter_panel": {
        "severe":   ["rear_frame_rail", "wheel_arch", "fuel_tank_proximity", "trunk_floor"],
        "moderate": ["wheel_arch_liner", "quarter_panel_brace", "rear_door_seal"],
        "minor":    ["quarter_panel_clips", "wheel_arch_seal"],
    },
    "radiator_support": {
        "severe":   ["radiator", "ac_condenser", "cooling_fan", "front_frame_rails"],
        "moderate": ["radiator_brackets", "cooling_fan_shroud", "hood_latch_support"],
        "minor":    ["radiator_clips", "support_bolts"],
    },
    "front_left_window": {
        "severe":   ["window_regulator", "door_frame", "wiring_harness"],
        "moderate": ["window_regulator", "window_seal", "door_seal"],
        "minor":    ["window_seal", "rubber_trim"],
    },
    "front_right_window": {
        "severe":   ["window_regulator", "door_frame", "wiring_harness"],
        "moderate": ["window_regulator", "window_seal", "door_seal"],
        "minor":    ["window_seal", "rubber_trim"],
    },
    "rear_left_window": {
        "severe":   ["window_regulator", "door_frame", "wiring_harness"],
        "moderate": ["window_regulator", "window_seal"],
        "minor":    ["window_seal", "rubber_trim"],
    },
    "rear_right_window": {
        "severe":   ["window_regulator", "door_frame", "wiring_harness"],
        "moderate": ["window_regulator", "window_seal"],
        "minor":    ["window_seal", "rubber_trim"],
    },
}


# ── base_likelihood model ─────────────────────────────────────────────────────
# Internal damage is a 3D force-propagation problem (impact vector × intrusion depth ×
# component geometry) that CANNOT be recovered from a single 2D photo. So we model
# base_likelihood as a marginalised prior: P(component damaged | this panel took a
# qualifying impact), averaged over typical impact geometries. The exterior SEVERITY
# (whether the impact was big enough) is applied separately as severity_weight, and
# whether the panel claim was corroborated is applied as corroboration_factor — see
# compute_confidence(). This keeps severity on ONE axis (likelihood), never on cost.
#
# The part→component adjacency below is real domain knowledge (which internals sit
# behind which panel); it is derived from INTERNAL_DAMAGE_MAP (union over all tiers).
# The base prior is category-driven and TUNABLE — calibrate with domain input before
# relying on the rupee figures. Until then it drives the (conservative) triage signal.

# Category → base prior. Order matters: first matching set wins.
_STRUCTURAL = frozenset({
    "frame_rails", "frame_rail", "rear_frame_rails", "rear_frame_rail", "front_frame",
    "structural_rail", "floor_pan", "trunk_floor", "a_pillar", "b_pillar", "roof_rails",
    "roof_rail", "radiator_support", "wheel_arch", "door_frame", "sill_plate",
    "door_threshold", "rear_window_frame", "tow_hook_mount", "fuel_tank_proximity",
    "quarter_panel_brace",
})
_CORE_MECH_ELEC = frozenset({
    "radiator", "cooling_system", "ac_condenser", "intercooler", "steering_rack",
    "suspension_arm", "suspension_components", "axle_shaft", "brake_caliper", "brake_rotor",
    "brake_system", "wheel_bearing", "engine_mounts", "battery", "wiring_harness",
    "window_regulator", "sunroof_mechanism", "side_airbag", "airbag_sensors",
})
_BRACKET_MOUNT = frozenset({
    "bumper_beam", "bumper_absorber", "crash_absorber", "bumper_brackets", "bumper_mount",
    "headlight_bracket", "fog_lamp_bracket", "taillight_bracket", "fog_lamp_housing",
    "hood_latch", "hood_hinges", "hood_latch_support", "trunk_latch", "trunk_hinges",
    "tailgate_latch", "tailgate_hinges", "door_hinge", "door_latch", "radiator_brackets",
    "cooling_fan", "cooling_fan_shroud", "wiper_linkage", "wiper_motor", "mirror_motor",
    "mirror_housing", "wheel_rim", "exhaust_tips", "heating_elements", "heating_element",
    "defrost_elements", "rear_window_heating_element", "headliner", "rear_trim_brackets",
    "drip_rail", "drainage_channel", "fender_liner", "wheel_arch_liner", "hood_liner",
    "door_handle_mechanism", "tailgate_struts", "coolant_lines", "air_intake", "exhaust",
})

_CATEGORY_BASE = {  # base_likelihood per category
    "structural": 0.75,   # when the panel is genuinely hit, structure very likely involved
    "core":       0.70,   # core mechanical/electrical adjacent to the panel
    "bracket":    0.55,   # brackets / mounts / hinges / liners
    "trim":       0.30,   # clips / seals / trim / small sensors — usually threshold-filtered
}
_DEFAULT_BASE = 0.40


def component_category(component: str) -> str:
    """
    Classify an internal component into "structural" | "core" | "bracket" | "trim" |
    "unknown". Extracted out of base_likelihood() so the same category classification
    can drive both the probability prior (here, unchanged) AND the RLM internal-cost
    plausibility band (pipeline/rlm_cost/constraints.py) — RLM never re-derives this
    itself, it's handed the category as a fact.
    """
    component = component.lower().strip()
    if component in _STRUCTURAL:
        return "structural"
    if component in _CORE_MECH_ELEC:
        return "core"
    if component in _BRACKET_MOUNT:
        return "bracket"
    if component in INTERNAL_COMPONENT_DB:
        return "trim"
    return "unknown"


def base_likelihood(component: str) -> float:
    """Category-driven marginal prior P(component | qualifying impact). TUNABLE."""
    cat = component_category(component)
    if cat == "unknown":
        return _DEFAULT_BASE
    return _CATEGORY_BASE[cat]


# part → set of adjacent internal components (union over all severity tiers of the
# adjacency map — severity no longer selects membership; it scales likelihood instead).
_PART_INTERNAL_COMPONENTS: dict = {
    part: sorted({c for tier in tiers.values() for c in tier})
    for part, tiers in INTERNAL_DAMAGE_MAP.items()
}


def lookup_internal_likelihoods(part: str) -> dict:
    """
    Returns {component: base_likelihood} for every internal component adjacent to
    `part`. Severity/corroboration are applied later by compute_confidence().
    Falls back to empty dict if part not in map (never raises).
    """
    part = part.lower().strip()
    return {c: base_likelihood(c) for c in _PART_INTERNAL_COMPONENTS.get(part, [])}


# ── damage-type energy ────────────────────────────────────────────────────────
# How much force / penetration a damage CLASS implies — the screen that severity
# alone misses. A *severe scratch* is cosmetic (low energy → no internal cascade); a
# *moderate crumple* transfers real force (high energy → internal likely). This is the
# "screen from somewhere other than severity" axis.
_DAMAGE_ENERGY = {
    "structural_damage": 1.0,
    "crumpled":          0.9,
    "missing_part":      0.9,
    "detached_part":     0.8,
    "bent":              0.8,
    "wheel_damage":      0.7,
    "glass_shatter":     0.5,
    "crack":             0.5,
    "dent":              0.5,
    "lamp_broken":       0.4,
    "mirror_broken":     0.3,
    "tire_flat":         0.3,
    "paint_damage":      0.1,
    "scratch":           0.1,
    "scuff":             0.1,
}
_DEFAULT_ENERGY = 0.5


def damage_energy(damage_type: str) -> float:
    """Force/penetration implied by a damage class ∈ [0,1]. Cosmetic classes ≈ 0.1."""
    return _DAMAGE_ENERGY.get(str(damage_type).lower().strip(), _DEFAULT_ENERGY)


def impact_score(severity_weight: float, energy: float, detection_confidence: float) -> float:
    """
    Combined exterior-damage impact ∈ [0,1]: how strongly this finding should drive
    hidden-damage inference. Bundles severity, damage-class energy, and how confident
    the detector was. Used both to GATE (trigger_threshold) and to WEIGHT internal
    confidence — so internal inference no longer hangs on severity alone.
    """
    return round(min(1.0, max(0.0, severity_weight * energy * detection_confidence)), 4)


def compute_confidence(base: float, impact: float, corroboration_factor: float) -> float:
    """confidence = base_likelihood × impact_score × corroboration_factor, clamped [0,1]."""
    return round(min(1.0, max(0.0, base * impact * corroboration_factor)), 4)


def combine_noisy_or(probs: List[float]) -> float:
    """
    Combine independent per-panel confidences for the SAME component via noisy-OR:
        P = 1 − Π(1 − pᵢ)
    Naturally bounded in [0,1). Models multiple damaged panels as independent evidence
    that a shared internal (e.g. radiator behind both bumper and grill) was hit — a
    proxy for impact intrusion depth, which we cannot measure directly from one photo.
    """
    prod = 1.0
    for p in probs:
        prod *= (1.0 - min(1.0, max(0.0, p)))
    return round(1.0 - prod, 4)


# ── Internal component cost + damage type DB ──────────────────────────────────
# Each entry: component → {damage_type, cost_min_inr, cost_max_inr}
# Costs are RAW (full repair cost if the component is in fact damaged). Severity does
# NOT scale cost — it scales LIKELIHOOD (see base_likelihood / compute_confidence).
# The probability-weighted figure is expected_cost = confidence × raw cost, applied
# by the orchestrator. damage_type = most likely damage class given an impact.

INTERNAL_COMPONENT_DB: dict = {
    # Engine bay
    "radiator":            {"damage_type": "crumpled",          "cost_min": 15000, "cost_max": 35000},
    "engine_mounts":       {"damage_type": "structural_damage",  "cost_min": 8000,  "cost_max": 20000},
    "battery":             {"damage_type": "structural_damage",  "cost_min": 8000,  "cost_max": 18000},
    "coolant_lines":       {"damage_type": "crack",              "cost_min": 3000,  "cost_max": 8000},
    "air_intake":          {"damage_type": "crumpled",           "cost_min": 5000,  "cost_max": 12000},
    "intercooler":         {"damage_type": "crumpled",           "cost_min": 15000, "cost_max": 40000},
    "cooling_system":      {"damage_type": "structural_damage",  "cost_min": 10000, "cost_max": 30000},
    "cooling_fan":         {"damage_type": "bent",               "cost_min": 5000,  "cost_max": 15000},
    "cooling_fan_shroud":  {"damage_type": "crumpled",           "cost_min": 3000,  "cost_max": 8000},
    "ac_condenser":        {"damage_type": "crumpled",           "cost_min": 10000, "cost_max": 25000},

    # Frame / structural
    "frame_rails":         {"damage_type": "structural_damage",  "cost_min": 20000, "cost_max": 60000},
    "frame_rail":          {"damage_type": "structural_damage",  "cost_min": 20000, "cost_max": 60000},
    "rear_frame_rails":    {"damage_type": "structural_damage",  "cost_min": 20000, "cost_max": 60000},
    "rear_frame_rail":     {"damage_type": "structural_damage",  "cost_min": 20000, "cost_max": 60000},
    "front_frame":         {"damage_type": "structural_damage",  "cost_min": 20000, "cost_max": 60000},
    "structural_rail":     {"damage_type": "structural_damage",  "cost_min": 20000, "cost_max": 60000},
    "floor_pan":           {"damage_type": "structural_damage",  "cost_min": 15000, "cost_max": 40000},
    "trunk_floor":         {"damage_type": "structural_damage",  "cost_min": 10000, "cost_max": 30000},
    "a_pillar":            {"damage_type": "structural_damage",  "cost_min": 15000, "cost_max": 40000},
    "b_pillar":            {"damage_type": "structural_damage",  "cost_min": 15000, "cost_max": 40000},
    "roof_rails":          {"damage_type": "structural_damage",  "cost_min": 10000, "cost_max": 30000},
    "roof_rail":           {"damage_type": "structural_damage",  "cost_min": 10000, "cost_max": 30000},
    "radiator_support":    {"damage_type": "structural_damage",  "cost_min": 10000, "cost_max": 25000},
    "wheel_arch":          {"damage_type": "structural_damage",  "cost_min": 8000,  "cost_max": 20000},
    "quarter_panel_brace": {"damage_type": "structural_damage",  "cost_min": 5000,  "cost_max": 15000},
    "sill_plate":          {"damage_type": "structural_damage",  "cost_min": 5000,  "cost_max": 15000},
    "door_threshold":      {"damage_type": "structural_damage",  "cost_min": 5000,  "cost_max": 15000},
    "door_frame":          {"damage_type": "structural_damage",  "cost_min": 10000, "cost_max": 30000},

    # Bumper internals
    "bumper_beam":         {"damage_type": "crumpled",           "cost_min": 5000,  "cost_max": 15000},
    "bumper_absorber":     {"damage_type": "crumpled",           "cost_min": 2000,  "cost_max": 6000},
    "crash_absorber":      {"damage_type": "crumpled",           "cost_min": 3000,  "cost_max": 8000},
    "bumper_brackets":     {"damage_type": "bent",               "cost_min": 2000,  "cost_max": 5000},
    "bumper_mount":        {"damage_type": "bent",               "cost_min": 2000,  "cost_max": 5000},

    # Steering / suspension / brakes
    "steering_rack":       {"damage_type": "structural_damage",  "cost_min": 15000, "cost_max": 40000},
    "suspension_arm":      {"damage_type": "bent",               "cost_min": 8000,  "cost_max": 25000},
    "suspension_components":{"damage_type": "structural_damage", "cost_min": 10000, "cost_max": 35000},
    "axle_shaft":          {"damage_type": "structural_damage",  "cost_min": 10000, "cost_max": 30000},
    "wheel_bearing":       {"damage_type": "structural_damage",  "cost_min": 5000,  "cost_max": 15000},
    "brake_caliper":       {"damage_type": "structural_damage",  "cost_min": 8000,  "cost_max": 20000},
    "brake_rotor":         {"damage_type": "structural_damage",  "cost_min": 5000,  "cost_max": 15000},
    "brake_system":        {"damage_type": "structural_damage",  "cost_min": 10000, "cost_max": 30000},
    "wheel_rim":           {"damage_type": "bent",               "cost_min": 8000,  "cost_max": 25000},

    # Electrical / sensors
    "wiring_harness":      {"damage_type": "detached_part",      "cost_min": 8000,  "cost_max": 25000},
    "wiring":              {"damage_type": "detached_part",       "cost_min": 3000,  "cost_max": 10000},
    "airbag_sensors":      {"damage_type": "missing_part",        "cost_min": 5000,  "cost_max": 15000},
    "side_airbag":         {"damage_type": "missing_part",        "cost_min": 15000, "cost_max": 40000},
    "parking_sensors":     {"damage_type": "missing_part",        "cost_min": 3000,  "cost_max": 10000},
    "tire_pressure_sensor":{"damage_type": "missing_part",        "cost_min": 1000,  "cost_max": 4000},
    "turn_signal":         {"damage_type": "lamp_broken",         "cost_min": 2000,  "cost_max": 6000},
    "turn_signal_module":  {"damage_type": "lamp_broken",         "cost_min": 3000,  "cost_max": 8000},
    "drl_module":          {"damage_type": "lamp_broken",         "cost_min": 5000,  "cost_max": 15000},
    "reverse_light":       {"damage_type": "lamp_broken",         "cost_min": 2000,  "cost_max": 6000},
    "brake_light_module":  {"damage_type": "lamp_broken",         "cost_min": 3000,  "cost_max": 8000},
    "rear_camera":         {"damage_type": "missing_part",        "cost_min": 5000,  "cost_max": 15000},
    "heating_elements":    {"damage_type": "structural_damage",   "cost_min": 5000,  "cost_max": 15000},
    "heating_element":     {"damage_type": "structural_damage",   "cost_min": 3000,  "cost_max": 8000},
    "defrost_elements":    {"damage_type": "crack",               "cost_min": 5000,  "cost_max": 15000},
    "mirror_motor":        {"damage_type": "missing_part",        "cost_min": 4000,  "cost_max": 12000},
    "mirror_housing":      {"damage_type": "crumpled",            "cost_min": 5000,  "cost_max": 15000},
    "mirror_glass":        {"damage_type": "glass_shatter",       "cost_min": 2000,  "cost_max": 6000},
    "sunroof_mechanism":   {"damage_type": "structural_damage",   "cost_min": 15000, "cost_max": 50000},
    "wiper_linkage":       {"damage_type": "bent",                "cost_min": 3000,  "cost_max": 8000},
    "wiper_motor":         {"damage_type": "structural_damage",   "cost_min": 4000,  "cost_max": 10000},
    "rearview_mirror_mount":{"damage_type": "detached_part",      "cost_min": 2000,  "cost_max": 5000},
    "antenna":             {"damage_type": "detached_part",       "cost_min": 1000,  "cost_max": 3000},

    # Door / window internals
    "window_regulator":    {"damage_type": "structural_damage",   "cost_min": 4000,  "cost_max": 12000},
    "door_latch":          {"damage_type": "structural_damage",   "cost_min": 3000,  "cost_max": 8000},
    "door_hinge":          {"damage_type": "bent",                "cost_min": 3000,  "cost_max": 8000},
    "door_handle_mechanism":{"damage_type": "detached_part",      "cost_min": 2000,  "cost_max": 6000},
    "wiring_connector":    {"damage_type": "detached_part",       "cost_min": 1000,  "cost_max": 4000},
    "headlight_bracket":   {"damage_type": "bent",                "cost_min": 3000,  "cost_max": 8000},
    "headlight_adjuster":  {"damage_type": "missing_part",        "cost_min": 1000,  "cost_max": 3000},
    "fog_lamp_housing":    {"damage_type": "crumpled",            "cost_min": 2000,  "cost_max": 6000},
    "fog_lamp_bracket":    {"damage_type": "bent",                "cost_min": 2000,  "cost_max": 5000},
    "taillight_bracket":   {"damage_type": "bent",                "cost_min": 2000,  "cost_max": 6000},
    "hood_latch":          {"damage_type": "structural_damage",   "cost_min": 2000,  "cost_max": 5000},
    "hood_hinges":         {"damage_type": "bent",                "cost_min": 3000,  "cost_max": 8000},
    "hood_latch_support":  {"damage_type": "structural_damage",   "cost_min": 2000,  "cost_max": 5000},
    "trunk_latch":         {"damage_type": "structural_damage",   "cost_min": 2000,  "cost_max": 6000},
    "trunk_hinges":        {"damage_type": "bent",                "cost_min": 3000,  "cost_max": 8000},
    "tailgate_latch":      {"damage_type": "structural_damage",   "cost_min": 2000,  "cost_max": 6000},
    "tailgate_hinges":     {"damage_type": "bent",                "cost_min": 3000,  "cost_max": 8000},
    "tailgate_struts":     {"damage_type": "detached_part",       "cost_min": 2000,  "cost_max": 6000},

    # Liners / seals / clips (minor cost)
    "fender_liner":        {"damage_type": "crumpled",            "cost_min": 2000,  "cost_max": 6000},
    "wheel_arch_liner":    {"damage_type": "crumpled",            "cost_min": 2000,  "cost_max": 6000},
    "hood_liner":          {"damage_type": "detached_part",       "cost_min": 2000,  "cost_max": 5000},
    "headliner":           {"damage_type": "structural_damage",   "cost_min": 5000,  "cost_max": 15000},
    "windshield_seal":     {"damage_type": "crack",               "cost_min": 2000,  "cost_max": 6000},
    "rear_window_seal":    {"damage_type": "crack",               "cost_min": 2000,  "cost_max": 6000},
    "door_seal":           {"damage_type": "detached_part",       "cost_min": 1000,  "cost_max": 3000},
    "rear_door_seal":      {"damage_type": "detached_part",       "cost_min": 1000,  "cost_max": 3000},
    "window_seal":         {"damage_type": "detached_part",       "cost_min": 1000,  "cost_max": 3000},
    "trunk_seal":          {"damage_type": "detached_part",       "cost_min": 1000,  "cost_max": 3000},
    "tailgate_seal":       {"damage_type": "detached_part",       "cost_min": 1000,  "cost_max": 3000},
    "roof_seal":           {"damage_type": "crack",               "cost_min": 1000,  "cost_max": 3000},
    "sunroof_seal":        {"damage_type": "crack",               "cost_min": 2000,  "cost_max": 6000},
    "rubber_trim":         {"damage_type": "detached_part",       "cost_min": 500,   "cost_max": 2000},
    "door_trim":           {"damage_type": "detached_part",       "cost_min": 2000,  "cost_max": 6000},
    "window_rubber":       {"damage_type": "detached_part",       "cost_min": 500,   "cost_max": 2000},
    "drip_rail":           {"damage_type": "bent",                "cost_min": 2000,  "cost_max": 6000},
    "drainage_channel":    {"damage_type": "crumpled",            "cost_min": 2000,  "cost_max": 6000},
    "sill_clips":          {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "fender_clips":        {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "fender_bolts":        {"damage_type": "missing_part",        "cost_min": 500,   "cost_max": 2000},
    "bumper_clips":        {"damage_type": "missing_part",        "cost_min": 500,   "cost_max": 2000},
    "grille_clips":        {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "trunk_clips":         {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "tailgate_clips":      {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "mounting_clips":      {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "mirror_clips":        {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "headlight_seal":      {"damage_type": "detached_part",       "cost_min": 500,   "cost_max": 2000},
    "taillight_seal":      {"damage_type": "detached_part",       "cost_min": 500,   "cost_max": 2000},
    "fog_lamp_seal":       {"damage_type": "detached_part",       "cost_min": 500,   "cost_max": 1500},
    "wheel_arch_seal":     {"damage_type": "detached_part",       "cost_min": 500,   "cost_max": 2000},
    "quarter_panel_clips": {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "radiator_clips":      {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "radiator_brackets":   {"damage_type": "bent",                "cost_min": 2000,  "cost_max": 6000},
    "support_bolts":       {"damage_type": "missing_part",        "cost_min": 300,   "cost_max": 1000},
    "emblem_mount":        {"damage_type": "detached_part",       "cost_min": 500,   "cost_max": 2000},
    "antenna_mount":       {"damage_type": "detached_part",       "cost_min": 500,   "cost_max": 2000},
    "wheel_weights":       {"damage_type": "missing_part",        "cost_min": 500,   "cost_max": 1500},
    "tow_hook_mount":      {"damage_type": "structural_damage",   "cost_min": 2000,  "cost_max": 5000},
    "exhaust_tips":        {"damage_type": "bent",                "cost_min": 3000,  "cost_max": 8000},
    "fuel_tank_proximity": {"damage_type": "structural_damage",   "cost_min": 15000, "cost_max": 40000},
    "rear_trim_brackets":  {"damage_type": "bent",                "cost_min": 2000,  "cost_max": 5000},
    "reflector_mount":     {"damage_type": "detached_part",       "cost_min": 500,   "cost_max": 2000},
    "rear_window_frame":   {"damage_type": "structural_damage",   "cost_min": 10000, "cost_max": 25000},
    "rear_window_heating_element": {"damage_type": "crack",       "cost_min": 5000,  "cost_max": 15000},
}

def lookup_internal_cost(component: str) -> dict:
    """
    Returns RAW {damage_type, cost_min, cost_max} for an internal component — the full
    repair cost IF damaged. No severity multiplier (severity scales likelihood, not
    cost). The orchestrator applies confidence to derive expected_cost. Falls back to a
    generic structural entry for unknown components (never raises).
    """
    component = component.lower().strip()
    entry     = INTERNAL_COMPONENT_DB.get(component, {
        "damage_type": "structural_damage",
        "cost_min": 3000,
        "cost_max": 8000,
    })
    return {
        "damage_type": entry["damage_type"],
        "cost_min":    int(entry["cost_min"]),
        "cost_max":    int(entry["cost_max"]),
    }
