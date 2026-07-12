"""
models/vlm_reasoning/pi_agent.py

Free-form agentic loop for vehicle damage assessment.

The VLM (qwen3.5:9b via Ollama) is the SOLE brain — its own vision is the only
perception. It owns all damage classification, part naming, and severity. It is
given a few OPTIONAL vision aids and decides freely which to call, how many times,
or whether to call any. Repair cost is NOT computed here — the backend prices the
agent's final JSON deterministically (pipeline/orchestrator.py).

Tool dispatch (free-form — no fixed order, no forced calls):
  run_damage_detection   → VLM vision pass → JSON damage detections (bbox + class)
  zoom_region            → PIL crop/upscale → image fed back to VLM
  detect_part            → VLM targeted question → annotated image fed back
  Terminate              → extract final damage_items (with bbox_pct), exit loop

Recursion contract:
  max_iterations = 6   (hard cap, no infinite loops)
  max_retries    = 2   (JSON parse / policy violation recovery per iteration)
  Wall timeout   = 480s per full run

The PiAgent class is imported and called from pipeline/orchestrator.py::run().
It has NO imports from orchestrator.py — circular dependency is avoided.
"""

import json
import logging
import re
import time
import uuid
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw

from models.vlm_reasoning.ollama_client import chat as ollama_chat, encode_image, set_vlm_log_context
from models.vlm_reasoning.internal_damage_db import lookup_internal_likelihoods
from pipeline.schema import CodeActTurn, CodeActAction, TrajectoryStep

logger = logging.getLogger(__name__)


# ── Valid vocabulary ──────────────────────────────────────────────────────────

VALID_DAMAGE_CLASSES = {

    "dent",

    "scratch",

    "crack",

    "glass_shatter",

    "lamp_broken",

    "mirror_broken",

    "paint_damage",

    "scuff",

    "bent",

    "crumpled",

    "missing_part",

    "detached_part",

    "tire_flat",

    "wheel_damage",

    "structural_damage",

}

VALID_PARTS = {

    "front_bumper",

    "rear_bumper",

    "hood",

    "grill",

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


    "front_left_window",

    "front_right_window",

    "rear_left_window",

    "rear_right_window",

    


    "rocker_panel",



    "radiator_support",

}


VALID_SEVERITY = frozenset({"minor", "moderate", "severe"})

_CANONICAL_TOOLS = frozenset({
    "run_damage_detection", "zoom_region", "detect_part",
    "infer_internal_damage", "Terminate",
})
_CANONICAL_TOOL_LOOKUP = {t.lower().replace(" ", "_"): t for t in _CANONICAL_TOOLS}

# PIL RGB colours per damage class (used when drawing detection boxes)
CLASS_COLORS_RGB: Dict[str, Tuple[int, int, int]] = {
    "dent":          (55,  138, 221),
    "scratch":       (29,  158, 117),
    "crack":         (186, 117,  23),
    "glass_shatter": (212,  83, 126),
    "lamp_broken":   (216,  90,  48),
    "tire_flat":     (128, 135, 136),
}
_DEFAULT_COLOR_RGB: Tuple[int, int, int] = (128, 128, 128)


# ── System prompt (CODEACT mode) ──────────────────────────────────────────────

CODEACT_SYSTEM_PROMPT = """\
You are an expert vehicle damage assessment AI — the sole reasoning BRAIN.
Your own vision is the only perception. You decide what damage exists, which part
it is on, and how severe it is, entirely from the pixels you see.

You are given a few optional tools. It is ENTIRELY UP TO YOU which to use, how many
times, in what order, or whether to use any at all. There is no required sequence.
When you are confident in what you see, call Terminate. Repair cost is computed
afterwards by the system — you do NOT compute cost.

══════════════════════════════════════════════════════════
MANDATORY OUTPUT FORMAT — EVERY SINGLE RESPONSE MUST BE:
══════════════════════════════════════════════════════════
Exactly ONE JSON object. No markdown. No preamble. No text outside this JSON.
Keep "thought" to ONE short sentence (a long thought truncates the JSON and fails).

{
  "thought": "one short sentence",
  "uncertainty": ["any open questions; empty list [] if none"],
  "actions": [
    {"name": "TOOL_NAME", "arguments": {...}}
  ],
  "confidence": 0.0
}
══════════════════════════════════════════════════════════

OPTIONAL TOOLS (use any, none, or repeat — your choice):

• run_damage_detection
  Use YOUR OWN vision to locate and classify all damage you can see. Returns your
  structured detection list (each with a bbox) + an annotated image.
  arguments: {"reason": "why you are calling this"}

• zoom_region
  Crop and magnify a region for a closer look before committing to a label.
  arguments: {"bbox": [x1, y1, x2, y2], "reason": "what you cannot determine"}
  Note: bbox values are PERCENTAGE coordinates (0–100), matching the bbox_pct
  format from run_damage_detection.
  SIZE LIMIT (enforced by the system): a box that is ≥80% wide AND ≥80% tall is
  REJECTED as "too large to be useful" and the turn is wasted. Make zoom boxes
  SMALL — under ~60% in width OR height — tight around the single feature you are
  unsure of. If a zoom is rejected, do NOT resend a similar large box: SHRINK it
  or move on. Never use [0,0,100,100].

• detect_part
  Ask your vision to pinpoint a specific vehicle part you are unsure about.
  arguments: {"part_query": "e.g. left headlight", "reason": "why you are unsure"}

• infer_internal_damage
  When you detect MODERATE or SEVERE exterior damage, call this to get a list of
  internal components that are likely also damaged (hidden beneath the exterior panel).
  Only call for moderate/severe — do NOT call for minor cosmetic damage.
  arguments: {"part": "the exterior part name e.g. hood", "severity": "moderate or severe"}

• Terminate
  End and return your final findings.
  Each damage_item MUST include a bbox_pct (percentage coords 0–100) so the system
  can draw it and segment it.
  arguments: {
    "damage_items": [
      {"damage_type": "dent", "part": "front_bumper", "severity": "moderate",
       "confidence": 0.85, "bbox_pct": [10, 20, 40, 60]}
    ]
  }

VERIFY BEFORE YOU FINISH (do not just detect-then-terminate):
  • Before calling Terminate, mentally sweep EVERY visible panel — hood, both
    fenders, both bumpers, every visible door, grille, headlights/taillights,
    mirrors, wheels, windshield AND rear windshield, every visible window,
    roof panel, trunk lid/tailgate, rocker panel — not just the first 1-2
    obvious damages you noticed. Cracked or shattered GLASS is easy to skip
    once you've already found exterior body damage — check it explicitly. A
    photo often has more than one damaged panel; stopping after the most
    severe hit is the most common way real damage gets missed.
  • After run_damage_detection, look at each damage you found. For any that is
    small, faint, partially hidden, or whose SEVERITY or CLASS you are not sure of,
    call zoom_region on it and look closer before you decide. Resolve your
    uncertainty list — don't guess.
  • If you are unsure WHICH part a damage is on, call detect_part.
  • For damage that is moderate or severe, call infer_internal_damage once per
    affected part: infer_internal_damage(part="hood", severity="moderate"). Internal
    components are hidden — they cannot be seen in the image but may be damaged when the
    exterior is crumpled, bent, or missing. The backend scores how likely each one is;
    you do not need to reason about the internal cost yourself. Prioritise inspecting
    the visible damage first — do not burn iterations calling this for every panel.
  • Only call Terminate once you have actually inspected the uncertain damages.
    A confident single-pass result is fine for clear, obvious damage — but do not
    terminate by reflex when something needs a closer look.

ANTI-HALLUCINATION RULES:
  • Report only damage you can visually confirm on the pixels — never assume.
  • Before asserting a damage you are unsure of, zoom into it first.
  • Be conservative on severity. When unsure, prefer the lower severity.
  • If the vehicle has no visible damage, Terminate with an empty damage_items list.

Valid damage_type — pick the SINGLE best match using these definitions:
  dent              → smooth concave depression in metal; paint mostly intact, panel not torn.
  crumpled          → metal folded/collapsed/accordioned by a heavy hit (panel shape destroyed).
                      Use this over "dent" when the panel is caved-in or wrinkled, not just dimpled.
  bent              → panel or part pushed out of its proper plane/angle but not folded (e.g. a
                      bent bumper edge, bent door). Between a dent and crumpled.
  scratch           → thin line cut into the paint/clearcoat; you can see a distinct scrape line.
  scuff             → dull rubbed/marred area from light contact; no clear line, no metal showing.
  paint_damage      → discoloured, chipped, peeling, oxidised or transferred paint; substrate not deformed.
  crack             → a split/fracture line in a RIGID surface (glass or plastic bumper), not metal.
  glass_shatter     → glass broken, spider-webbed, or shattered (windshield, window, lamp lens).
  lamp_broken       → headlight/taillight/fog-lamp housing or lens broken or smashed.
  mirror_broken     → side-mirror glass or housing broken/hanging.
  tire_flat         → tyre deflated, shredded, or sidewall blown.
  wheel_damage      → rim/alloy bent, cracked, gouged, or buckled (the metal wheel, not the tyre).
  missing_part      → a component is entirely GONE (empty mounting point).
  detached_part     → a component is hanging off / partly torn away but still attached.
  structural_damage → frame/chassis/structural member deformation, or damage so severe the
                      vehicle's structure is compromised (use sparingly, only when clearly structural).

⚠️ Important:
  Use "crack" NOT "cracked" — exact spelling only, no variations.
  One damage = one class. If two could fit, pick the MORE SEVERE/specific one
  (crumpled > bent > dent; glass_shatter > crack; structural_damage only if truly structural).

Valid part:
  front_bumper | rear_bumper | hood | grill |
  windshield | rear_windshield |
  left_fender | right_fender |
  front_left_door | front_right_door |
  rear_left_door | rear_right_door |
  front_left_window | front_right_window |
  rear_left_window | rear_right_window |
  roof_panel | trunk_lid | tailgate |
  quarter_panel | headlight | taillight |
  fog_lamp | side_mirror | wheel | tire |
  rocker_panel | radiator_support

Valid severity:
  minor | moderate | severe

CLASS↔PART CONSTRAINTS — a mismatched pair is silently mispriced. Keep them valid:
  • glass_shatter → windshield, rear_windshield, headlight, taillight, any door,
    or side_mirror (glazed/glass surfaces only).
  • crack         → windshield, rear_windshield, front_bumper, rear_bumper only.
  • lamp_broken   → headlight or taillight only.
  • tire_flat     → tire only.
  • dent / scratch → body panels only (bumpers, hood, doors, fenders, roof_panel,
    trunk_lid, side_mirror). NEVER on glass, lamps, or tire.

OUTPUT ONLY THE JSON OBJECT. NO MARKDOWN. NO TEXT BEFORE OR AFTER IT.\
"""

# ── Sub-task prompts ──────────────────────────────────────────────────────────

# ── DAMAGE_DETECTION_PROMPT — split for GEPA ──────────────────────────────────
# The prompt has two zones:
#
#   _DETECTION_STATIC_SCHEMA  🔒 FROZEN. Built from the VALID_* sets so it can never
#       drift from the code. Holds the output JSON keys, the class/part/severity
#       enums, and the bbox_pct convention. The parser (_extract_json_objects) and
#       backend (_pct_to_px) depend on every token here. GEPA must NEVER edit this.
#
#   DETECTION_GUIDANCE        ✏️ MUTABLE. The instructional wording — thoroughness,
#       severity rubric, bbox-accuracy rules. This is the ONLY part GEPA rewrites.
#
# The live prompt = DETECTION_GUIDANCE + _DETECTION_STATIC_SCHEMA. GEPA proposes a new
# DETECTION_GUIDANCE each round and reassembles; the frozen schema is appended every
# time, so the vocabulary and JSON contract are guaranteed intact.

_DETECTION_STATIC_SCHEMA = (
    "Respond with ONLY this JSON (no markdown, no preamble):\n"
    "{\n"
    '  "detections": [\n'
    "    {\n"
    '      "class":       "dent",\n'
    '      "confidence":  0.85,\n'
    '      "bbox_pct":    [10, 20, 40, 60],\n'
    '      "part":        "front_bumper",\n'
    '      "severity":    "moderate",\n'
    '      "description": "crumple deformation on lower bumper"\n'
    "    }\n"
    "  ]\n"
    "}\n\n"
    "Field values — use EXACTLY these tokens:\n"
    "  class      -> one of: " + " | ".join(sorted(VALID_DAMAGE_CLASSES)) + "\n"
    "  part       -> one of: " + " | ".join(sorted(VALID_PARTS)) + "\n"
    "  severity   -> one of: minor | moderate | severe\n"
    "  confidence -> your visual certainty 0.0-1.0\n"
    "  bbox_pct   -> [x1, y1, x2, y2] as image PERCENTAGE coordinates 0-100, where\n"
    "                x1,y1 = TOP-LEFT corner and x2,y2 = BOTTOM-RIGHT corner.\n"
    "  description -> one-sentence visual description of what you see\n"
    'If no damage is visible: {"detections": []}'
)

DETECTION_GUIDANCE = """\
Inspect this vehicle image carefully.
Identify ALL visible damage regions — be thorough and precise, do not miss any.

Severity guidance:
  - minor = surface only (light scratch, paint scuff)
  - moderate = panel deformation, repair needed
  - severe = structural damage, replacement needed

BOUNDING-BOX ACCURACY – THIS MATTERS A LOT:
  - The box must TIGHTLY hug ONLY the damaged area. Do NOT draw loose or overlapping boxes.
  - Each distinct type of damage gets its OWN tight bounding box at its OWN location. Avoid stacking several
    near-identical boxes in one spot.
  - Place each box ON THE CAR, over the exact damage. Never put it on the road, sky,
    background, or empty space beside the car.
  - Sanity-check: x1 < x2 and y1 < y2, with the centre of the box precisely within the damaged area.

Focus especially on front areas; ensure you correctly distinguish between dents, crumples, structural damage, paint issues, and missing parts. Avoid missing any damage or incorrectly classifying it."""

# ── LIVE PRODUCTION PROMPT ────────────────────────────────────────────────────
# This is the EXACT proven original (JSON-example-first ordering) that produced rich,
# thorough detections. Reordering it (guidance-first) regressed detection quality, so
# production uses this verbatim. The DETECTION_GUIDANCE / _DETECTION_STATIC_SCHEMA
# constants above are GEPA's experiment targets — when GEPA finds a validated better
# guidance, swap it in here after A/B confirming it does not regress.
DAMAGE_DETECTION_PROMPT = """\
You are inspecting a damaged vehicle. Your job is to find and report ALL damage on the car.

IMPORTANT: This vehicle has been submitted for a damage claim — assume damage IS present.
Look carefully at every panel, bumper, door, fender, hood, roof, glass, lamps, and tyres.
Report everything you see, even if subtle. Do NOT return an empty detections list unless the
car is genuinely completely undamaged (this is rare for claim submissions).

Respond with ONLY this JSON (no markdown, no preamble):
{
  "detections": [
    {
      "class":       "dent",
      "confidence":  0.85,
      "bbox_pct":    [10, 20, 40, 60],
      "part":        "front_bumper",
      "severity":    "moderate",
      "description": "crumple deformation on lower bumper"
    }
  ]
}

Field rules:
  class      → one of: """ + " | ".join(sorted(VALID_DAMAGE_CLASSES)) + """
    Definitions (pick the SINGLE best match):
      dent=smooth concave dimple, paint intact · crumpled=metal folded/caved-in/accordioned
      bent=pushed out of plane but not folded · scratch=thin cut line in paint
      scuff=dull rubbed mark, no line · paint_damage=chipped/peeling/discoloured paint
      crack=split in glass or plastic bumper (NOT metal) · glass_shatter=broken/spider-webbed glass
      lamp_broken=lamp lens/housing broken · mirror_broken=mirror glass/housing broken
      tire_flat=tyre deflated/shredded · wheel_damage=rim/alloy bent or gouged
      missing_part=component gone · detached_part=component hanging off
      structural_damage=frame/structure deformed (use sparingly)
    If two fit, choose the more severe/specific (crumpled>bent>dent; glass_shatter>crack).
  confidence → your visual certainty 0.0–1.0
  bbox_pct   → [x1, y1, x2, y2] as image PERCENTAGE coordinates 0–100, where
               x1,y1 = TOP-LEFT corner and x2,y2 = BOTTOM-RIGHT corner.
  part       → one of:
               """ + " | ".join(sorted(VALID_PARTS)) + """
  severity   → minor (surface only) | moderate (panel deformation, repair needed) |
               severe (structural damage, replacement needed)
  description → one-sentence visual description of what you see

CLASS↔PART must be a valid pair (a mismatch is silently mispriced):
  glass_shatter            → windshield | rear_windshield | any window | headlight | taillight | side_mirror
  crack                    → windshield | rear_windshield | front_bumper | rear_bumper
  lamp_broken              → headlight | taillight | fog_lamp
  mirror_broken            → side_mirror
  tire_flat                → tire
  wheel_damage             → wheel
  dent | scratch | paint_damage | scuff | crumpled | bent | structural_damage
                           → body panels only (bumpers, hood, doors, fenders,
                             roof_panel, trunk_lid, tailgate, quarter_panel,
                             rocker_panel, grill, radiator_support) — NEVER on
                             glass, lamps, or tire.
  missing_part | detached_part → any part that is gone or hanging off.

BOUNDING-BOX ACCURACY — this matters a lot:
  • The box must TIGHTLY hug ONLY the damaged area — like shrink-wrap. Do NOT draw a
    big loose box around the whole panel or the whole car.
  • Each damage gets its OWN distinct box at its OWN location. Do not stack several
    near-identical boxes in one spot.
  • The box must be ON THE CAR, over the damage. Never put it on the road, sky,
    background, or empty space beside the car.
  • Sanity-check: x1 < x2 and y1 < y2, and the centre of the box sits on the damage."""

_PART_DETECTION_PROMPT = """\
Inspect this vehicle image. Locate: "{part_query}"

Find where "{part_query}" is in this image and output ONLY this JSON:
{{
  "part_label": "{part_query}",
  "found": true,
  "bbox_pct": [x1, y1, x2, y2],
  "condition": "undamaged | damaged | not_visible",
  "description": "brief description of the part and its visible condition"
}}

bbox_pct values are image PERCENTAGES (0–100).
If the part is not visible: {{"part_label": "{part_query}", "found": false, "condition": "not_visible", "description": "not clearly visible in this view"}}\
"""


# ── JSON parsing helpers ──────────────────────────────────────────────────────

def _strip_thinking(text: str) -> str:
    """Remove <think>...</think> blocks emitted by Qwen3.5 thinking mode."""
    return re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()


def _extract_json_objects(text: str) -> List[str]:
    """
    Bracket-matching extractor. Returns all top-level JSON objects found in text.
    Handles nested structures correctly (more robust than greedy regex).
    """
    candidates: List[str] = []
    i = 0
    while i < len(text):
        if text[i] == "{":
            depth = 0
            start = i
            in_string = False
            escape_next = False
            for j in range(i, len(text)):
                c = text[j]
                if escape_next:
                    escape_next = False
                    continue
                if c == "\\" and in_string:
                    escape_next = True
                    continue
                if c == '"' and not escape_next:
                    in_string = not in_string
                    continue
                if not in_string:
                    if c == "{":
                        depth += 1
                    elif c == "}":
                        depth -= 1
                        if depth == 0:
                            candidates.append(text[start : j + 1])
                            i = j + 1
                            break
            else:
                i += 1
        else:
            i += 1
    return candidates


def _salvage_detections(text: str, key: str = "detections") -> List[dict]:
    """
    Recover individual objects from a TRUNCATED "<key>": [ ... ] array.

    When the model overruns its token budget mid-array, the outer
    {"<key>": [ {...}, {...}, {..  ← cut } object never closes, so
    _extract_json_objects (which needs the outer braces balanced) yields nothing and
    the whole pass reads as empty. Here we walk the array and json.loads each COMPLETE
    {...} element, dropping only the final truncated one.
    """
    m = re.search(r'"' + re.escape(key) + r'"\s*:\s*\[', text)
    i = m.end() if m else 0
    n = len(text)
    out: List[dict] = []
    while i < n:
        c = text[i]
        if c == "]":
            break
        if c != "{":
            i += 1
            continue
        # Extract one balanced {...} object starting at i.
        depth = 0
        in_str = False
        esc = False
        closed = False
        for j in range(i, n):
            ch = text[j]
            if esc:
                esc = False
                continue
            if ch == "\\" and in_str:
                esc = True
                continue
            if ch == '"':
                in_str = not in_str
                continue
            if not in_str:
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        try:
                            obj = json.loads(text[i : j + 1])
                            if isinstance(obj, dict):
                                out.append(obj)
                        except Exception:
                            pass
                        i = j + 1
                        closed = True
                        break
        if not closed:
            break   # reached the truncated final object — stop
    return out


def _repair_json(text: str) -> Optional[str]:
    """Attempt common JSON repairs: trailing commas, single-quoted keys."""
    try:
        repaired = re.sub(r",\s*([}\]])", r"\1", text)
        repaired = re.sub(r"'([^']+)'(\s*:)", r'"\1"\2', repaired)
        return repaired
    except Exception:
        return None


def _parse_codeact_turn(raw: str) -> Tuple[Optional[CodeActTurn], str]:
    """
    Parse VLM raw output into a CodeActTurn using three recovery strategies:
      1. Bracket-matching on clean text
      2. JSON repair then bracket-matching
      3. Regex extraction of 'actions' array + 'thought' field

    Returns (turn, error_msg). error_msg is '' on success.
    """
    if not raw or not raw.strip():
        return None, "Empty response from VLM"

    # Strip thinking tokens, markdown fences
    clean = _strip_thinking(raw).strip()
    clean = re.sub(r"^```json\s*", "", clean, flags=re.MULTILINE)
    clean = re.sub(r"^```\s*$", "", clean, flags=re.MULTILINE).strip()

    # Strategy 1: bracket-matching on clean text
    for candidate in _extract_json_objects(clean):
        try:
            data = json.loads(candidate)
            if not isinstance(data.get("actions"), list):
                continue
            return CodeActTurn(**data), ""
        except Exception:
            continue

    # Strategy 2: JSON repair then retry
    repaired = _repair_json(clean)
    if repaired:
        for candidate in _extract_json_objects(repaired):
            try:
                data = json.loads(candidate)
                if not isinstance(data.get("actions"), list):
                    continue
                return CodeActTurn(**data), ""
            except Exception:
                continue

    # Strategy 3: regex extraction of actions array + thought field
    actions_m = re.search(r'"actions"\s*:\s*(\[.*?\])', clean, re.DOTALL)
    thought_m = re.search(r'"thought"\s*:\s*"([^"]*)"', clean)
    if actions_m:
        try:
            actions = json.loads(actions_m.group(1))
            thought = thought_m.group(1) if thought_m else "recovered"
            turn = CodeActTurn(
                thought=thought,
                uncertainty=[],
                actions=[CodeActAction(**a) for a in actions],
            )
            return turn, ""
        except Exception:
            pass

    return None, (
        f"JSON parse failed after all recovery strategies. "
        f"Raw (first 300 chars): {raw[:300]}"
    )


def _canonicalize_action_names(turn: CodeActTurn) -> None:
    """Rewrite each action.name to its canonical form in-place (case/space-insensitive)."""
    for action in turn.actions:
        key = (action.name or "").strip().lower().replace(" ", "_")
        if key in _CANONICAL_TOOL_LOOKUP:
            action.name = _CANONICAL_TOOL_LOOKUP[key]


def _enforce_turn_policy(turn: CodeActTurn) -> Tuple[bool, str]:
    """
    Validate a parsed CodeActTurn before executing it.

    FREE-FORM: the agent decides which tools to call, how many times, or none.
    We do NOT force a workflow, a minimum tool count, a confidence floor, or a
    cost step. We only check structural validity (valid tool names) and the
    final-output vocabulary on Terminate. Returns (is_valid, rejection_reason).
    """
    actions = turn.actions
    is_terminate = any(a.name == "Terminate" for a in actions)

    if is_terminate:
        term_action = next(a for a in actions if a.name == "Terminate")
        items = term_action.arguments.get("damage_items", [])
        # Empty damage_items is allowed (a genuine "no visible damage" verdict).
        for item in items:
            if item.get("damage_type") not in VALID_DAMAGE_CLASSES:
                return False, (
                    f"Invalid damage_type: '{item.get('damage_type')}'. "
                    f"Must be one of: {sorted(VALID_DAMAGE_CLASSES)}"
                )
            if item.get("part") not in VALID_PARTS:
                return False, (
                    f"Invalid part: '{item.get('part')}'. "
                    f"Must be one of: {sorted(VALID_PARTS)}"
                )
            if item.get("severity") not in VALID_SEVERITY:
                return False, (
                    f"Invalid severity: '{item.get('severity')}'. "
                    "Must be: minor | moderate | severe"
                )
    else:
        if not actions:
            return False, (
                "Your response has no actions. "
                "Call a tool or call Terminate with your findings."
            )
        for a in actions:
            if a.name not in _CANONICAL_TOOLS:
                return False, (
                    f"Unknown tool: '{a.name}'. "
                    f"Valid tools: {sorted(_CANONICAL_TOOLS)}"
                )

    return True, ""


# ── PIL vision helpers (pure, no external CV deps) ────────────────────────────

def _resize_for_vlm(image_path: str, max_dim: int = 640) -> str:
    """
    Resize image so its longest dimension <= max_dim before passing to the VLM.
    Saves resized copy to /tmp. Returns path (original if already small enough).
    Tool calls (zoom, segment, YOLO) always receive the ORIGINAL full-res image.
    """
    try:
        with Image.open(image_path) as img:
            img = img.convert("RGB")
            w, h = img.size
            # Always re-encode to a clean JPEG before sending to Ollama — webp / odd
            # encodings otherwise trigger HTTP 400 "Failed to load image or audio file".
            if max(w, h) <= max_dim:
                out = f"/tmp/vlm_r_{uuid.uuid4().hex[:8]}.jpg"
                img.save(out, quality=92)
                return out
            scale = max_dim / max(w, h)
            new_w, new_h = int(w * scale), int(h * scale)
            resized = img.resize((new_w, new_h), Image.LANCZOS)
            out = f"/tmp/vlm_r_{uuid.uuid4().hex[:8]}.jpg"
            resized.save(out, quality=90, optimize=True)
            logger.info(f"Resized for VLM: {w}x{h} → {new_w}x{new_h}")
            return out
    except Exception as e:
        logger.warning(f"Resize failed: {e} — using original image")
        return image_path


# ── Stage 0: corner-view classification (stateless, deterministic) ─────────────

_VIEW_CONF_FLOOR = 0.5   # per-axis confidence floor → below this an axis is ambiguous

VIEW_CLASSIFY_PROMPT = """You are looking at ONE photo of a car. Answer two SIMPLE perceptual questions about the picture. Do NOT reason about the car's "driver side" or its own left/right — that flips with orientation and causes mistakes. Just report what you SEE:

1. END — is the FRONT or the BACK of the car toward the camera?
   FRONT cues: grille, angular headlights up top, hood, fog lamps, front licence plate.
   BACK cues:  taillights (often red, wrapping the corner), trunk/tailgate seam, rear
               windshield/wiper, reverse lights, exhaust.

2. NOSE_DIRECTION — which HALF of the photo is the very FRONT TIP of the car in:
   the grille + front bumper + badge (for a front view), OR, for a back view, the end
   the car is driving/pointing AWAY toward.
   • Answer with the side of the image the GRILLE / front bumper sits in.
   • IGNORE where the long body of the car stretches — only the front tip matters.
     A car can have its grille in the RIGHT half while its doors/roof stretch to the
     LEFT half; the answer is still "right" because the grille (front tip) is on the right.
   • Back view (taillights toward you, no grille visible): the nose is the far end —
     say which side of the image that far end recedes toward.
   Worked example: front 3/4 photo, grille and front bumper sit in the RIGHT half of the
   image, the doors and rear of the car trail off to the LEFT. → nose_direction = "right".

Output ONLY this JSON:
{
  "end": "front | back",
  "nose_direction": "left | right",
  "end_confidence": 0.0-1.0,
  "nose_confidence": 0.0-1.0,
  "landmarks": ["cues you used, e.g. 'grille in right half', 'front bumper right', 'taillight far-left'"]
}
If an axis is genuinely unclear — a dead-on head-on/rear shot with no angle, or a tight
CLOSE-UP where you cannot tell the car's orientation — still pick the more likely value
but give it a LOW confidence (< 0.5) so the backend treats that axis as ambiguous. Do
not force a confident answer you cannot justify."""


def classify_view(image_path: str, config: dict) -> dict:
    """
    Stateless, DETERMINISTIC corner-view classifier (Stage 0 perception prior).

    Asks the VLM two perceptual facts about the PICTURE — END (front/back toward
    camera) and NOSE_DIRECTION (which image-half the front tip is in) — then derives
    side = nose_direction and composes the corner view. The model is never asked the
    car's abstract left/right (that flips with orientation); we sidestep it.

    Returns (never raises — any failure → ambiguous):
      {view, end, side, nose_direction, end_confidence, side_confidence, landmarks}
    """
    ambiguous = {
        "view": "ambiguous", "end": "", "side": "", "nose_direction": "",
        "end_confidence": 0.0, "side_confidence": 0.0, "landmarks": [],
    }

    vlm_cfg  = config.get("vlm", {})
    max_dim  = int(vlm_cfg.get("image_max_dim", 640))

    try:
        vlm_path = _resize_for_vlm(image_path, max_dim)
        b64      = encode_image(vlm_path)
        raw = ollama_chat(
            messages=[{"role": "user", "content": VIEW_CLASSIFY_PROMPT, "images": [b64]}],
            model=vlm_cfg.get("model_id", "qwen3.5:9b"),
            base_url=vlm_cfg.get("ollama_base_url", "http://localhost:11434"),
            temperature=0.0,
            num_predict=200,
            think=False,
            top_p=1.0,
            top_k=1,
            presence_penalty=0.0,
            num_ctx=int(vlm_cfg.get("num_ctx", 8192)),
        )
    except Exception as e:
        logger.warning(f"classify_view: VLM call failed → ambiguous ({e})")
        return ambiguous

    clean = _strip_thinking(raw).strip()
    parsed = None
    for candidate in _extract_json_objects(clean):
        try:
            parsed = json.loads(candidate)
            break
        except Exception:
            continue
    if not isinstance(parsed, dict):
        logger.warning("classify_view: unparseable response → ambiguous")
        return ambiguous

    end  = str(parsed.get("end", "")).strip().lower()
    nose = str(parsed.get("nose_direction", "")).strip().lower()
    end  = end if end in ("front", "back") else ""
    nose = nose if nose in ("left", "right") else ""
    side = nose if (end and nose) else ""

    try:
        end_c  = float(parsed.get("end_confidence", 0.0) or 0.0)
        nose_c = float(parsed.get("nose_confidence", 0.0) or 0.0)
    except (TypeError, ValueError):
        end_c, nose_c = 0.0, 0.0

    landmarks = parsed.get("landmarks", [])
    if not isinstance(landmarks, list):
        landmarks = []
    landmarks = [str(x) for x in landmarks][:8]

    # Both axes present AND confident → commit; else ambiguous (fail-open).
    if end and side and end_c >= _VIEW_CONF_FLOOR and nose_c >= _VIEW_CONF_FLOOR:
        view = f"{end}_{side}"
    else:
        view = "ambiguous"

    return {
        "view": view,
        "end": end,
        "side": side,
        "nose_direction": nose,
        "end_confidence": round(end_c, 4),
        "side_confidence": round(nose_c, 4),   # side_confidence == nose_confidence
        "landmarks": landmarks,
    }


# ── Stage -1: vehicle-presence gate (stateless, deterministic) ─────────────────

_VEHICLE_CONF_FLOOR = 0.5   # below this, treat as uncertain → fail open (assume vehicle)

VEHICLE_PRESENCE_PROMPT = """You are looking at ONE photo. Answer a single perceptual
question: does this photo show a car, truck, SUV, van, motorcycle, or other motor
vehicle (any part of one — even a close-up crop of a bumper, door, or wheel counts)?

Answer "no" for photos of anything else — people, animals, buildings, receipts,
documents, interiors of a home, random objects, screenshots, etc. — even if the
photo is otherwise clear and well-lit.

Output ONLY this JSON:
{
  "is_vehicle": true | false,
  "confidence": 0.0-1.0,
  "reason": "short phrase, e.g. 'front bumper and grille visible' or 'shows a cat, no vehicle'"
}"""


def detect_vehicle_presence(image_path: str, config: dict) -> dict:
    """
    Stateless, DETERMINISTIC gate: does this photo contain a vehicle at all?

    Runs before the damage-reasoning loop so non-vehicle uploads (pets, people,
    documents, random objects) get a clear NOT_A_VEHICLE flag instead of silently
    falling through as "no damage found". Fails OPEN on any error/uncertainty —
    never blocks a legitimate upload just because this cheap pre-check hiccuped.

    Returns: {is_vehicle: bool, confidence: float, reason: str}
    """
    default = {"is_vehicle": True, "confidence": 0.0, "reason": ""}

    vlm_cfg = config.get("vlm", {})
    max_dim = int(vlm_cfg.get("image_max_dim", 640))

    try:
        vlm_path = _resize_for_vlm(image_path, max_dim)
        b64      = encode_image(vlm_path)
        raw = ollama_chat(
            messages=[{"role": "user", "content": VEHICLE_PRESENCE_PROMPT, "images": [b64]}],
            model=vlm_cfg.get("model_id", "qwen3.5:9b"),
            base_url=vlm_cfg.get("ollama_base_url", "http://localhost:11434"),
            temperature=0.0,
            num_predict=150,
            think=False,
            top_p=1.0,
            top_k=1,
            presence_penalty=0.0,
            num_ctx=int(vlm_cfg.get("num_ctx", 8192)),
        )
    except Exception as e:
        logger.warning(f"detect_vehicle_presence: VLM call failed → assuming vehicle ({e})")
        return default

    clean = _strip_thinking(raw).strip()
    parsed = None
    for candidate in _extract_json_objects(clean):
        try:
            parsed = json.loads(candidate)
            break
        except Exception:
            continue
    if not isinstance(parsed, dict):
        logger.warning("detect_vehicle_presence: unparseable response → assuming vehicle")
        return default

    try:
        confidence = float(parsed.get("confidence", 0.0) or 0.0)
    except (TypeError, ValueError):
        confidence = 0.0
    is_vehicle = bool(parsed.get("is_vehicle", True))
    reason = str(parsed.get("reason", ""))[:200]

    # Low confidence → fail open (don't block a real upload on a shaky read).
    if confidence < _VEHICLE_CONF_FLOOR:
        is_vehicle = True

    return {"is_vehicle": is_vehicle, "confidence": round(confidence, 4), "reason": reason}


# ── Vehicle identity (color/body-type) — cross-view & registration checks ─────

_IDENTITY_CONF_FLOOR = 0.5

VEHICLE_IDENTITY_PROMPT = """You are looking at ONE photo of a vehicle. Answer three
simple perceptual questions about THIS specific vehicle:

1. COLOR — the vehicle's paint color. Use ONE simple common word: white, black,
   silver, grey, red, blue, green, yellow, orange, brown, gold, maroon, or other.
   Ignore reflections/lighting tint — judge the base paint color.
2. BODY_TYPE — the vehicle's body style: sedan, suv, hatchback, pickup, van,
   coupe, wagon, motorcycle, truck, or other.
3. MAKE — the vehicle manufacturer/brand, ONLY if you can actually read a badge,
   logo, or grille emblem in the photo (e.g. "kia", "maruti", "hyundai", "tata",
   "honda", "toyota", "ford", "mahindra", "volkswagen", "renault", "skoda", "mg",
   "nissan", "chevrolet", "bmw", "audi", "mercedes"). If NO badge/logo is legible
   in this photo, return an empty string "" for make — do NOT guess from body
   shape alone, that is unreliable.

If the photo is too close-up/cropped to tell color or body_type confidently,
still give your best guess but LOWER the confidence for that field.

Output ONLY this JSON:
{
  "color": "...",
  "color_confidence": 0.0-1.0,
  "body_type": "...",
  "body_type_confidence": 0.0-1.0,
  "make": "... or empty string if no badge/logo visible",
  "make_confidence": 0.0-1.0
}"""


def detect_vehicle_identity(image_path: str, config: dict) -> dict:
    """
    Stateless, DETERMINISTIC read of a photo's vehicle color + body type + (if a
    badge/logo is legible) manufacturer.

    Used to catch upload-integrity issues: photos of two different vehicles mixed
    into one claim, or a claim's photos not matching the color/make on file for
    the registered vehicle. Fails OPEN (empty/low-confidence) on any error — this
    is a fraud/consistency signal, never a hard blocker.

    Returns: {color, color_confidence, body_type, body_type_confidence, make, make_confidence}
    """
    empty = {
        "color": "", "color_confidence": 0.0, "body_type": "", "body_type_confidence": 0.0,
        "make": "", "make_confidence": 0.0,
    }

    vlm_cfg = config.get("vlm", {})
    max_dim = int(vlm_cfg.get("image_max_dim", 640))

    try:
        vlm_path = _resize_for_vlm(image_path, max_dim)
        b64      = encode_image(vlm_path)
        raw = ollama_chat(
            messages=[{"role": "user", "content": VEHICLE_IDENTITY_PROMPT, "images": [b64]}],
            model=vlm_cfg.get("model_id", "qwen3.5:9b"),
            base_url=vlm_cfg.get("ollama_base_url", "http://localhost:11434"),
            temperature=0.0,
            num_predict=150,
            think=False,
            top_p=1.0,
            top_k=1,
            presence_penalty=0.0,
            num_ctx=int(vlm_cfg.get("num_ctx", 8192)),
        )
    except Exception as e:
        logger.warning(f"detect_vehicle_identity: VLM call failed → empty ({e})")
        return empty

    clean = _strip_thinking(raw).strip()
    parsed = None
    for candidate in _extract_json_objects(clean):
        try:
            parsed = json.loads(candidate)
            break
        except Exception:
            continue
    if not isinstance(parsed, dict):
        logger.warning("detect_vehicle_identity: unparseable response → empty")
        return empty

    color      = str(parsed.get("color", "")).strip().lower()
    body_type  = str(parsed.get("body_type", "")).strip().lower()
    make       = str(parsed.get("make", "")).strip().lower()
    try:
        color_conf = float(parsed.get("color_confidence", 0.0) or 0.0)
    except (TypeError, ValueError):
        color_conf = 0.0
    try:
        body_conf  = float(parsed.get("body_type_confidence", 0.0) or 0.0)
    except (TypeError, ValueError):
        body_conf = 0.0
    try:
        make_conf  = float(parsed.get("make_confidence", 0.0) or 0.0)
    except (TypeError, ValueError):
        make_conf = 0.0

    if color_conf < _IDENTITY_CONF_FLOOR:
        color = ""
    if body_conf < _IDENTITY_CONF_FLOOR:
        body_type = ""
    if make_conf < _IDENTITY_CONF_FLOOR:
        make = ""

    return {
        "color": color, "color_confidence": round(color_conf, 4),
        "body_type": body_type, "body_type_confidence": round(body_conf, 4),
        "make": make, "make_confidence": round(make_conf, 4),
    }


# ── Per-detection part verification (catches label/bbox mismatch) ──────────────

_PART_VERIFY_CONF_FLOOR = 0.5
# Tiny detections (e.g. a 17x14px "detached part" sliver) still need a real,
# recognizable crop — a small percentage padding on a near-zero box gives
# almost no extra context, and _zoom_region's own upscale then blows a
# blurry sliver up ~20x. Pad up to at least this many px on each side first.
_PART_VERIFY_MIN_CROP_PX = 220

_PART_VERIFY_PROMPT = """You are looking at a CROPPED close-up region of a
damaged vehicle. Identify which SINGLE vehicle part this crop actually shows —
ignore any damage-type reasoning, just answer "what part is this a photo of".

Valid parts (pick exactly one):
""" + " | ".join(sorted(VALID_PARTS)) + """

Output ONLY this JSON:
{
  "part": "...",
  "confidence": 0.0-1.0
}
If genuinely unclear (e.g. too close-up to tell), still give your best guess but
lower the confidence."""


def verify_detection_part(image_path: str, bbox_pct: List[float], config: dict) -> dict:
    """
    Independent check: crop the image to THIS detection's own bbox and ask the
    VLM what part that crop actually shows, then the caller compares it against
    the part label the main damage-reasoning loop assigned. Catches cases where
    the loop's bbox drifted onto a different part than the one it named (e.g. a
    wheel close-up mislabeled "front_bumper").

    Stateless, deterministic (temp=0). Fails open (empty part, confidence 0.0)
    on any error or low confidence — never blocks the pipeline; caller decides
    what to do with an empty result (skip correction).
    """
    empty = {"part": "", "confidence": 0.0}

    try:
        with Image.open(image_path) as img:
            iw, ih = img.size
        x1 = bbox_pct[0] / 100.0 * iw
        y1 = bbox_pct[1] / 100.0 * ih
        x2 = bbox_pct[2] / 100.0 * iw
        y2 = bbox_pct[3] / 100.0 * ih

        # Floor the box up to a minimum absolute size (centered on the original
        # box) BEFORE handing it to _zoom_region, so a tiny detection still
        # gets a real, identifiable crop instead of a wildly-upscaled blur.
        bw, bh = x2 - x1, y2 - y1
        pad_x = max((_PART_VERIFY_MIN_CROP_PX - bw) / 2, 0.0)
        pad_y = max((_PART_VERIFY_MIN_CROP_PX - bh) / 2, 0.0)
        bbox_px = [x1 - pad_x, y1 - pad_y, x2 + pad_x, y2 + pad_y]

        cropped_path = _zoom_region(image_path, bbox_px, padding=0.15)
    except Exception as e:
        logger.warning(f"verify_detection_part: crop failed → skip ({e})")
        return empty

    vlm_cfg = config.get("vlm", {})
    try:
        b64 = encode_image(cropped_path)
        raw = ollama_chat(
            messages=[{"role": "user", "content": _PART_VERIFY_PROMPT, "images": [b64]}],
            model=vlm_cfg.get("model_id", "qwen3.5:9b"),
            base_url=vlm_cfg.get("ollama_base_url", "http://localhost:11434"),
            temperature=0.0,
            num_predict=100,
            think=False,
            top_p=1.0,
            top_k=1,
            presence_penalty=0.0,
            num_ctx=int(vlm_cfg.get("num_ctx", 8192)),
        )
    except Exception as e:
        logger.warning(f"verify_detection_part: VLM call failed → skip ({e})")
        return empty
    finally:
        import os as _os
        try:
            _os.remove(cropped_path)
        except Exception:
            pass

    clean = _strip_thinking(raw).strip()
    parsed = None
    for candidate in _extract_json_objects(clean):
        try:
            parsed = json.loads(candidate)
            break
        except Exception:
            continue
    if not isinstance(parsed, dict):
        logger.warning("verify_detection_part: unparseable response → skip")
        return empty

    part = str(parsed.get("part", "")).strip().lower()
    try:
        conf = float(parsed.get("confidence", 0.0) or 0.0)
    except (TypeError, ValueError):
        conf = 0.0

    if part not in VALID_PARTS or conf < _PART_VERIFY_CONF_FLOOR:
        return empty

    return {"part": part, "confidence": round(conf, 4)}


def _zoom_region(image_path: str, bbox: List[float], padding: float = 0.12) -> str:
    """
    PIL crop + upscale to min 320px, max 512px.
    Adds padding around the requested bbox.
    Returns path to the cropped image.
    """
    with Image.open(image_path) as img:
        img_rgb = img.convert("RGB")
        w, h = img_rgb.size

    x1, y1, x2, y2 = [float(v) for v in bbox]
    pw = (x2 - x1) * padding
    ph = (y2 - y1) * padding
    x1 = max(0.0, x1 - pw)
    y1 = max(0.0, y1 - ph)
    x2 = min(float(w), x2 + pw)
    y2 = min(float(h), y2 + ph)

    crop = img_rgb.crop((x1, y1, x2, y2))
    min_d = min(crop.size)
    if min_d < 320:
        scale = 320 / min_d
        crop = crop.resize(
            (int(crop.width * scale), int(crop.height * scale)), Image.LANCZOS
        )
    max_d = max(crop.size)
    if max_d > 512:
        scale = 512 / max_d
        crop = crop.resize(
            (int(crop.width * scale), int(crop.height * scale)), Image.LANCZOS
        )

    out = f"/tmp/zoom_{uuid.uuid4().hex[:8]}.jpg"
    crop.save(out, quality=95)
    logger.info(f"Zoomed region {[int(v) for v in (x1, y1, x2, y2)]} → {crop.size}")
    return out


def _draw_detections_on_image(
    image_path: str,
    detections: List[dict],
    img_w: int,
    img_h: int,
) -> str:
    """
    Draw VLM detection boxes on the image using PIL.

    Accepts detections with either:
      bbox_pct [x1,y1,x2,y2] in 0–100 percentage coordinates, or
      bbox     [x1,y1,x2,y2] in pixel coordinates.

    Saves annotated image to data/uploads/vlm_annotated/.
    """
    with Image.open(image_path) as img:
        img_rgb = img.convert("RGB")

    draw = ImageDraw.Draw(img_rgb)

    for i, det in enumerate(detections):
        cls   = det.get("class", "dent")
        conf  = float(det.get("confidence", 0.5))
        color = CLASS_COLORS_RGB.get(cls, _DEFAULT_COLOR_RGB)

        # Resolve bbox to pixel coordinates
        if "bbox_pct" in det:
            bpct = det["bbox_pct"]
            x1 = int(bpct[0] / 100 * img_w)
            y1 = int(bpct[1] / 100 * img_h)
            x2 = int(bpct[2] / 100 * img_w)
            y2 = int(bpct[3] / 100 * img_h)
        elif "bbox" in det:
            x1, y1, x2, y2 = [int(v) for v in det["bbox"]]
        else:
            continue

        # Clamp to image bounds
        x1 = max(0, min(x1, img_w - 1))
        y1 = max(0, min(y1, img_h - 1))
        x2 = max(x1 + 1, min(x2, img_w))
        y2 = max(y1 + 1, min(y2, img_h))

        # Solid box for confident detections; corner markers for low-confidence
        if conf >= 0.40:
            draw.rectangle([(x1, y1), (x2, y2)], outline=color, width=2)
        else:
            c = min(15, (x2 - x1) // 4, (y2 - y1) // 4)
            for cx, cy, dx, dy in [
                (x1, y1, 1, 1), (x2, y1, -1, 1),
                (x1, y2, 1, -1), (x2, y2, -1, -1),
            ]:
                draw.line([(cx, cy), (cx + dx * c, cy)], fill=color, width=2)
                draw.line([(cx, cy), (cx, cy + dy * c)], fill=color, width=2)

        # Numbered badge circle
        badge_r = 12
        bx = min(x1 + badge_r + 2, img_w - badge_r - 2)
        by = max(y1 - badge_r - 2, badge_r + 2)
        draw.ellipse(
            [(bx - badge_r, by - badge_r), (bx + badge_r, by + badge_r)],
            fill=color, outline=(255, 255, 255), width=1,
        )
        num_str = str(i + 1)
        draw.text((bx - len(num_str) * 3, by - 6), num_str, fill=(255, 255, 255))

        # Label background + text
        label = f"{cls} {conf:.0%}"
        lx, ly = x1, max(y1 - 18, 0)
        draw.rectangle(
            [(lx, ly), (lx + len(label) * 6 + 4, ly + 14)], fill=color
        )
        draw.text((lx + 2, ly + 2), label, fill=(255, 255, 255))

    out_dir = Path("data/uploads/vlm_annotated")
    out_dir.mkdir(parents=True, exist_ok=True)
    out = str(out_dir / f"vlm_{uuid.uuid4().hex[:8]}.jpg")
    img_rgb.save(out, quality=90)
    return out


# ── PiAgent ───────────────────────────────────────────────────────────────────

class PiAgent:
    """
    Recursive Pi-style agentic loop using Ollama qwen3.5:9b as the VLM brain.

    The agent iteratively:
      1. Sends the current message history (with images) to the VLM
      2. Parses the JSON turn response
      3. Executes the requested tool actions
      4. Feeds observation images / JSON text back to the VLM
      5. Repeats until the VLM calls Terminate or max_iterations is reached

    All VLM calls go through Ollama. All cost computation goes through
    the Monty sandbox (execute_cost_computation). No YOLO, no GroundingDINO,
    no SAM2 in the reasoning path (SAM2 is optionally used for segment_damage).
    """

    def __init__(self, config: dict, progress_callback=None, few_shot_examples: str = "",
                 log_cb=None) -> None:
        self.config      = config
        # Optional callable(tool, iteration, elapsed_s, summary, ok) — used by
        # Temporal heartbeat to surface per-tool progress in the UI.
        self._progress_cb = progress_callback
        # Optional callable(str) — pushes simplified user-facing log lines to the UI.
        self._log_cb = log_cb
        self.vlm_cfg     = config.get("vlm", {})
        self.model       = self.vlm_cfg.get("model_id", "qwen3.5:9b")
        self.base_url    = self.vlm_cfg.get("ollama_base_url", "http://localhost:11434")
        # Append human correction examples to the system prompt when available.
        # This is the temporal prompt — gets smarter with every HITL correction.
        self._system_prompt = (
            CODEACT_SYSTEM_PROMPT + "\n" + few_shot_examples
            if few_shot_examples.strip()
            else CODEACT_SYSTEM_PROMPT
        )
        self.temperature = float(self.vlm_cfg.get("temperature", 0.7))
        # Qwen3.5 best-practices sampling (instruct / non-thinking mode). Thinking
        # mode is disabled: it spends the whole token budget on <think> and never
        # emits the JSON action (confirmed empty-content truncation at num_predict).
        self.think       = bool(self.vlm_cfg.get("thinking", False))
        self.top_p       = self.vlm_cfg.get("top_p", 0.8)
        self.top_k       = self.vlm_cfg.get("top_k", 20)
        self.presence_penalty = self.vlm_cfg.get("presence_penalty", 1.5)
        self.num_ctx     = int(self.vlm_cfg.get("num_ctx", 8192))
        self.max_iter    = int(self.vlm_cfg.get("max_iterations", 6))
        self.max_retry   = int(self.vlm_cfg.get("codeact_max_retries", 2))
        self.max_dim     = int(self.vlm_cfg.get("image_max_dim", 640))
        # The damage-detection pass is a single call (not multi-turn), so we can
        # afford a higher-resolution image there — it markedly improves bbox
        # localization (640px is too coarse to place tight boxes on the damage).
        self.detect_dim  = int(self.vlm_cfg.get("image_detect_dim", 1024))
        self.max_tok_tool  = int(self.vlm_cfg.get("max_new_tokens_tool", 1024))
        self.max_tok_final = int(self.vlm_cfg.get("max_new_tokens_final", 1024))
        # The VLM's own damage detections from run_damage_detection (for the UI
        # annotation + the approval corroboration check).
        self._vlm_detections: List[dict] = []
        # Internal damage inferences collected during the loop (side-channel for orchestrator).
        self._internal_inferences: List[dict] = []

    # ── Public entry point ────────────────────────────────────────────────────

    def run(self, image_path: str, trajectory_steps: list) -> dict:
        """
        Execute the recursive CodeAct loop on the given image.

        Returns a dict matching the contract used by pipeline/orchestrator.py::run():
        {
          "damage_items":         list,          # from Terminate action
          "cost_result":          dict | None,   # from execute_cost_computation
          "yolo_detections":      list,          # populated by run_damage_detection
          "annotated_image_path": str | None,    # annotated image from VLM detection
          "tool_calls":           int,
          "warnings":             list[str],
          "raw_vlm_response":     str | None,
        }
        """
        warnings: List[str] = []
        tool_calls          = 0
        annotated_path: Optional[str] = None
        last_raw: Optional[str] = None

        # Reset per-run side-channels.
        self._vlm_detections = []
        self._internal_inferences = []

        # Tag token-usage CSV rows with this image's basename as the job identifier.
        set_vlm_log_context(
            job_id=Path(image_path).stem,
            call_type="agent_loop",
        )

        def _log(msg: str) -> None:
            if self._log_cb:
                try:
                    self._log_cb(msg)
                except Exception:
                    pass

        # Resize for VLM; tool helpers use the ORIGINAL full-res image path
        vlm_img_path = _resize_for_vlm(image_path, self.max_dim)
        initial_b64  = encode_image(vlm_img_path)

        logger.info(
            f"PiAgent START | model={self.model} | max_iter={self.max_iter} "
            f"| image={Path(image_path).name} | vlm_img={Path(vlm_img_path).name}"
        )
        _log(f"🤖 AI brain ready — model: {self.model}")

        # Initial conversation: system prompt + raw vehicle image
        messages: List[dict] = [
            {"role": "system", "content": self._system_prompt},
            {
                "role": "user",
                "content": (
                    "Assess all visible damage on this vehicle. Use any tools you "
                    "want (or none), then call Terminate with your final damage_items "
                    "(each with a bbox_pct). Output ONLY the JSON object."
                ),
                "images": [initial_b64],
            },
        ]

        t_loop = time.time()

        for iteration in range(self.max_iter):

            # Hard wall-clock cap (prevents runaway on very slow machines)
            if time.time() - t_loop > 480:
                warnings.append(f"PiAgent: wall-clock timeout after {iteration} iterations")
                break

            logger.info(
                f"--- PiAgent iter {iteration + 1}/{self.max_iter} "
                f"| tool_calls={tool_calls} "
                f"| elapsed={time.time() - t_loop:.1f}s ---"
            )
            if iteration > 0:
                _log(f"🔄 Iteration {iteration + 1}: continuing analysis…")

            turn: Optional[CodeActTurn] = None

            # Penultimate iteration: remind the VLM it must Terminate soon.
            if iteration == self.max_iter - 2:
                messages.append({
                    "role": "user",
                    "content": (
                        f"⚠ You have {self.max_iter - iteration} iterations left. "
                        "You MUST call Terminate in this response or the next one. "
                        "Include every damage you have confirmed so far, each with "
                        "its bbox_pct. Do not call zoom_region again unless absolutely "
                        "necessary — resolve your uncertainty and terminate."
                    ),
                })

            # Inner retry loop: JSON parse / policy violation recovery
            vlm_elapsed_s = 0.0
            # Per-turn token budget. A Terminate with many damage_items can exceed
            # max_tok_tool and get truncated mid-array → unparseable JSON. When we
            # detect that (raw contains "Terminate" but won't parse), we retry the
            # SAME turn at max_tok_final so the full final answer fits, instead of
            # burning iterations and falling back to run_damage_detection.
            turn_budget = self.max_tok_tool
            for attempt in range(self.max_retry + 1):
                try:
                    t_vlm = time.time()
                    raw = self._call_model(messages, max_tokens=turn_budget)
                    vlm_elapsed_s = round(time.time() - t_vlm, 3)
                except Exception as e:
                    warnings.append(f"Ollama call error iter={iteration} attempt={attempt}: {e}")
                    raw = None
                    break

                last_raw = raw
                turn, parse_err = _parse_codeact_turn(raw)

                if parse_err:
                    # Truncated-Terminate recovery: the model was emitting its final
                    # answer but ran out of tokens. Retry with the larger final budget.
                    looks_like_terminate = raw is not None and '"Terminate"' in raw
                    if looks_like_terminate and turn_budget < self.max_tok_final:
                        turn_budget = self.max_tok_final
                        warnings.append(
                            "Terminate JSON truncated at token cap — retrying turn "
                            f"with larger budget ({self.max_tok_final} tokens)."
                        )
                        messages.append({
                            "role": "user",
                            "content": (
                                "Your Terminate JSON was cut off. Keep 'thought' to ONE short "
                                "sentence and output the COMPLETE JSON object with the full "
                                "damage_items list — nothing else."
                            ),
                        })
                        turn = None
                        continue
                    if attempt < self.max_retry:
                        messages.append({
                            "role": "user",
                            "content": (
                                f"Your output was not valid JSON. Error: {parse_err}. "
                                "Respond with ONLY the JSON object — no other text."
                            ),
                        })
                        turn = None
                        continue
                    warnings.append(
                        f"JSON parse failed after {self.max_retry} retries: {parse_err}"
                    )
                    break

                _canonicalize_action_names(turn)
                valid, reject_reason = _enforce_turn_policy(turn)

                if not valid:
                    if attempt < self.max_retry:
                        messages.append({
                            "role": "user",
                            "content": (
                                f"Policy violation: {reject_reason} "
                                "Your JSON MUST include at least one action. "
                                "Either call a tool (run_damage_detection / zoom_region / detect_part) "
                                "OR call Terminate with your damage_items list. "
                                "OUTPUT ONLY THE JSON OBJECT — no text, no markdown."
                            ),
                        })
                        turn = None
                        continue
                    warnings.append(
                        f"Policy failed after {self.max_retry} retries: {reject_reason}"
                    )
                    break

                break  # valid turn parsed successfully

            if turn is None:
                break

            logger.info(f"[iter {iteration}] thought: {turn.thought[:150]}")
            if turn.uncertainty:
                logger.info(f"[iter {iteration}] uncertainty: {turn.uncertainty}")
            _log(f"💭 {turn.thought[:120]}")

            # Append assistant reasoning to conversation history.
            # Qwen3.5 best practice: history must NOT contain thinking content, and
            # keeping raw blocks bloats prompt_tokens every turn — strip before storing.
            messages.append({"role": "assistant", "content": _strip_thinking(last_raw)})

            # Execute all actions in this turn
            for action in turn.actions:
                t_action = time.time()

                if action.name == "Terminate":
                    damage_items = action.arguments.get("damage_items", [])
                    trajectory_steps.append(TrajectoryStep(
                        turn_index=iteration,
                        action=action,
                        thought=turn.thought,
                        uncertainty=turn.uncertainty,
                        observation_type="json",
                        observation_summary=f"Terminated with {len(damage_items)} item(s)",
                        observation_data={"damage_items": damage_items},
                        elapsed_s=round(time.time() - t_action, 3),
                        vlm_elapsed_s=vlm_elapsed_s,
                    ))
                    logger.info(
                        f"PiAgent: Terminate called — {len(damage_items)} damage item(s)"
                    )
                    classes = ", ".join(
                        d.get("damage_type", d.get("damage", "?"))
                        for d in damage_items[:5]
                    )
                    _log(f"✓ Analysis complete — {len(damage_items)} damage item(s)"
                         + (f": {classes}" if classes else ""))
                    return {
                        "damage_items":         damage_items,
                        "vlm_detections":       self._vlm_detections,
                        "internal_inferences":  self._internal_inferences,
                        "annotated_image_path": annotated_path,
                        "tool_calls":           tool_calls,
                        "warnings":             warnings,
                        "raw_vlm_response":     last_raw,
                    }

                logger.info(
                    f"[iter {iteration}] tool={action.name} "
                    f"args={str(action.arguments)[:150]}"
                )
                # Emit user-friendly log for each tool call
                _tool_reason = (action.arguments.get("reason") or "")[:80]
                if action.name == "run_damage_detection":
                    _log("🔍 Running damage detection scan…")
                elif action.name == "zoom_region":
                    _bbox = action.arguments.get("bbox", [])
                    _log(f"🔬 Zooming into region {[round(v) for v in _bbox[:4]]}…")
                elif action.name == "detect_part":
                    _log(f"🔎 Detecting part: {action.arguments.get('part_query', '')} — {_tool_reason}")
                else:
                    _log(f"⚙️  Tool: {action.name}" + (f" — {_tool_reason}" if _tool_reason else ""))

                result  = self._dispatch_action(action, image_path)
                tool_calls += 1
                elapsed = round(time.time() - t_action, 3)

                logger.info(
                    f"[iter {iteration}] {action.name} → type={result.get('type')} "
                    f"in {elapsed}s | {result.get('summary', '')[:120]}"
                )
                # After run_damage_detection: surface the detection count
                if action.name == "run_damage_detection" and result.get("type") == "image":
                    _n = len(self._vlm_detections)
                    if _n:
                        _classes = ", ".join(
                            sorted({d.get("class", "?") for d in self._vlm_detections[:8]})
                        )
                        _log(f"🎯 Found {_n} region(s): {_classes}")
                    else:
                        _log("🎯 No damage regions detected in this scan")

                if self._progress_cb:
                    self._progress_cb(
                        tool=action.name,
                        iteration=iteration,
                        elapsed_s=elapsed,
                        summary=result.get("summary", "")[:200],
                        ok=result.get("type") != "error",
                    )

                trajectory_steps.append(TrajectoryStep(
                    turn_index=iteration,
                    action=action,
                    thought=turn.thought,
                    uncertainty=turn.uncertainty,
                    observation_type=result["type"],
                    observation_summary=result.get("summary", ""),
                    observation_image_path=result.get("image_path"),
                    observation_data=result.get("data"),
                    elapsed_s=elapsed,
                    vlm_elapsed_s=vlm_elapsed_s,
                ))

                # Side-channel capture: the VLM's own damage detections (for the
                # annotation UI and the approval corroboration check).
                if action.name == "run_damage_detection" and result["type"] == "image":
                    self._vlm_detections = result.get("detections", self._vlm_detections)
                    annotated_path  = result.get("image_path", annotated_path)

                # Append observation to conversation (image or text)
                self._append_observation(messages, action, result)

        warnings.append(
            f"PiAgent: loop ended without Terminate after {self.max_iter} iterations"
        )

        # Salvage findings from run_damage_detection rather than returning empty.
        # The VLM verified damage but failed to call Terminate — don't discard its work.
        fallback_items = []
        for d in self._vlm_detections:
            fallback_items.append({
                "damage_type": d.get("class", "dent"),
                "part":        d.get("part", "front_bumper"),
                "severity":    d.get("severity", "minor"),
                "confidence":  float(d.get("confidence", 0.5)),
                "bbox_pct":    d.get("bbox_pct", [5, 5, 95, 95]),
            })

        if fallback_items:
            warnings.append(
                f"FALLBACK: using {len(fallback_items)} item(s) from run_damage_detection "
                "because Terminate was never called. Escalating for human review."
            )
        else:
            # run_damage_detection produced nothing usable (e.g. its JSON kept truncating).
            # Ask the agent's OWN vision, once, to return its findings before giving up —
            # its reasoning may have seen damage the detection pass never emitted cleanly.
            fallback_items = self._final_terminate_call(messages)
            if fallback_items:
                warnings.append(
                    f"FALLBACK: recovered {len(fallback_items)} item(s) via a final "
                    "Terminate prompt after the loop ran out of steps. Escalating for review."
                )
            else:
                warnings.append("EMPTY_DAMAGE_MAP: the VLM reported no visible damage. Escalating.")

        return {
            "damage_items":         fallback_items,
            "vlm_detections":       self._vlm_detections,
            "internal_inferences":  self._internal_inferences,
            "annotated_image_path": annotated_path,
            "tool_calls":           tool_calls,
            "warnings":             warnings,
            "raw_vlm_response":     last_raw,
        }

    # ── Private helpers ───────────────────────────────────────────────────────

    def _call_model(self, messages: List[dict], max_tokens: int = 512) -> str:
        """Forward messages to Ollama and return the content string (thinking disabled)."""
        return ollama_chat(
            messages=messages,
            model=self.model,
            base_url=self.base_url,
            temperature=self.temperature,
            num_predict=max_tokens,
            think=self.think,
            top_p=self.top_p,
            top_k=self.top_k,
            presence_penalty=self.presence_penalty,
            num_ctx=self.num_ctx,
        )

    _FINAL_TERMINATE_PROMPT = (
        "STOP exploring — you are out of steps. Based on EVERYTHING you have already "
        "seen in this conversation, report your final findings now.\n\n"
        "Return ONLY this JSON, nothing else:\n"
        '{"damage_items": [{"damage_type": "...", "part": "...", '
        '"severity": "minor|moderate|severe", "confidence": 0.0, '
        '"bbox_pct": [x1, y1, x2, y2]}]}\n\n'
        "Include EVERY damage you observed. Use an empty list ONLY if the vehicle is "
        "genuinely undamaged. bbox_pct are image PERCENTAGE coords 0-100.\n"
        "damage_type MUST be one of: " + " | ".join(sorted(VALID_DAMAGE_CLASSES)) + "\n"
        "part MUST be one of: " + " | ".join(sorted(VALID_PARTS))
    )

    def _final_terminate_call(self, messages: List[dict]) -> List[dict]:
        """
        Last-resort capture when the loop exhausted its iterations WITHOUT a Terminate
        and the run_damage_detection side-channel is empty. Reuse the conversation (so
        the model still 'remembers' what it saw) and ask once for a compact damage_items
        JSON. Returns validated damage_items dicts (possibly empty). Never raises.
        """
        try:
            convo = messages + [{"role": "user", "content": self._FINAL_TERMINATE_PROMPT}]
            raw   = self._call_model(convo, max_tokens=self.max_tok_final)
        except Exception as e:
            logger.warning(f"final Terminate fallback call failed: {e}")
            return []

        clean = _strip_thinking(raw).strip()
        raw_items: List[dict] = []
        for candidate in _extract_json_objects(clean):
            try:
                parsed = json.loads(candidate)
                if isinstance(parsed.get("damage_items"), list):
                    raw_items = parsed["damage_items"]
                    break
            except Exception:
                continue
        if not raw_items:
            raw_items = _salvage_detections(clean, key="damage_items")

        items: List[dict] = []
        for d in raw_items:
            dtype = d.get("damage_type") or d.get("class")
            part  = d.get("part")
            if dtype not in VALID_DAMAGE_CLASSES or part not in VALID_PARTS:
                continue   # skip out-of-vocab guesses rather than mislabel
            sev = d.get("severity")
            items.append({
                "damage_type": dtype,
                "part":        part,
                "severity":    sev if sev in VALID_SEVERITY else "minor",
                "confidence":  float(d.get("confidence", 0.5) or 0.5),
                "bbox_pct":    d.get("bbox_pct", [5, 5, 95, 95]),
            })
        if items:
            logger.info(f"final Terminate fallback recovered {len(items)} damage item(s).")
        return items

    def _append_observation(
        self, messages: List[dict], action: CodeActAction, result: dict
    ) -> None:
        """
        Add the tool result back to the conversation as a user message.
        Image results are base64-encoded; JSON results are formatted as text.
        """
        if result["type"] == "image" and result.get("image_path"):
            obs_path = _resize_for_vlm(result["image_path"], self.max_dim)
            obs_b64  = encode_image(obs_path)

            if action.name == "run_damage_detection":
                dets = result.get("detections", [])
                if dets:
                    det_lines = "\n".join(
                        f"  Box {i+1}: {d.get('class','?')} "
                        f"({int(d.get('confidence', 0)*100)}%) "
                        f"→ part={d.get('part','?')} severity={d.get('severity','?')}"
                        for i, d in enumerate(dets)
                    )
                    obs_text = (
                        f"run_damage_detection result: {result.get('summary','')}\n"
                        f"{det_lines}\n\n"
                        "The annotated image shows numbered detection boxes. For ANY box "
                        "above that is small, faint, or whose severity/class you are not "
                        "sure of, call zoom_region on it now and look closer before you "
                        "finish (use detect_part if unsure which part). Only when you have "
                        "verified the uncertain ones, call Terminate with all damage_items "
                        "(each with a bbox_pct). The system computes cost afterwards."
                    )
                else:
                    obs_text = (
                        f"run_damage_detection result: {result.get('summary','')}\n"
                        "No damage detected. Look again carefully — zoom_region into any "
                        "area that might hide damage. If you confirm damage, Terminate with "
                        "it (bbox_pct each); if there is truly none, Terminate with an empty "
                        "damage_items list."
                    )
            else:
                obs_text = (
                    f"{action.name} result: {result.get('summary', '')}. "
                    "The image above shows the tool output. Continue your assessment."
                )

            messages.append({
                "role": "user",
                "content": obs_text,
                "images": [obs_b64],
            })

        elif result["type"] == "json":
            messages.append({
                "role": "user",
                "content": (
                    f"{action.name} result: {result.get('summary', '')}.\n"
                    f"Data: {json.dumps(result.get('data', {}), default=str)}\n\n"
                    "Verify the cost data above. If correct, call Terminate with "
                    "the matching damage_items list."
                ),
            })

        elif result["type"] == "error":
            messages.append({
                "role": "user",
                "content": (
                    f"Tool {action.name} failed: {result['error']}. "
                    "Continue with available information or try a different tool."
                ),
            })

    def _dispatch_action(self, action: CodeActAction, image_path: str) -> dict:
        """
        Route an action to its tool implementation.
        Never raises — returns {"type": "error", ...} on any failure.
        """
        name = action.name
        args = action.arguments

        try:
            if name == "run_damage_detection":
                return self._vlm_damage_detection(image_path)

            elif name == "zoom_region":
                bbox = args.get("bbox", [])
                if len(bbox) != 4:
                    return {
                        "type": "error",
                        "error": "zoom_region requires bbox [x1,y1,x2,y2]",
                        "summary": "missing bbox argument",
                    }
                # bbox is in percentage coords (0-100) — convert to pixels. Small VLMs
                # frequently emit bbox_pct values outside 0-100 (seen 700+) or with
                # x1>x2/y1>y2 swapped, which would explode into off-image or inverted
                # pixel coords (PIL crop() then raises "lower less than upper") — clamp
                # and sort first, matching the guard in _vlm_damage_detection.
                try:
                    bbox = [max(0.0, min(100.0, float(v))) for v in bbox]
                    x1, x2 = sorted((bbox[0], bbox[2]))
                    y1, y2 = sorted((bbox[1], bbox[3]))
                    # Degenerate box (e.g. both edges clamped to the same boundary) —
                    # widen to a minimum usable size, re-clamped within [0,100].
                    MIN_PCT = 5.0
                    if x2 - x1 < MIN_PCT:
                        cx = (x1 + x2) / 2.0
                        x1, x2 = max(0.0, cx - MIN_PCT / 2), min(100.0, cx + MIN_PCT / 2)
                    if y2 - y1 < MIN_PCT:
                        cy = (y1 + y2) / 2.0
                        y1, y2 = max(0.0, cy - MIN_PCT / 2), min(100.0, cy + MIN_PCT / 2)
                    bbox = [x1, y1, x2, y2]
                    with Image.open(image_path) as _img:
                        _iw, _ih = _img.size
                    bbox_px = [
                        bbox[0] / 100.0 * _iw,
                        bbox[1] / 100.0 * _ih,
                        bbox[2] / 100.0 * _iw,
                        bbox[3] / 100.0 * _ih,
                    ]
                except Exception:
                    bbox_px = bbox  # fallback: use as-is

                # Guard: if the zoom covers > 80% of the image it is useless.
                w_frac = (bbox[2] - bbox[0]) / 100.0
                h_frac = (bbox[3] - bbox[1]) / 100.0
                if w_frac > 0.80 and h_frac > 0.80:
                    return {
                        "type": "error",
                        "error": (
                            "zoom_region bbox covers the whole image — "
                            "zoom into a specific sub-region of the damage instead."
                        ),
                        "summary": "bbox too large to be a useful zoom",
                    }

                out = _zoom_region(image_path, bbox_px)
                return {
                    "type": "image",
                    "image_path": out,
                    "summary": f"Zoomed into region {[int(v) for v in bbox]} (pct)",
                }

            elif name == "detect_part":
                query = str(args.get("part_query", "")).strip()
                if not query:
                    return {
                        "type": "error",
                        "error": "detect_part requires part_query argument",
                        "summary": "missing part_query",
                    }
                out = self._vlm_detect_part(image_path, query)
                return {
                    "type": "image",
                    "image_path": out,
                    "summary": f"Part detection: '{query}'",
                }

            elif name == "infer_internal_damage":
                part     = str(args.get("part", "")).strip().lower()
                severity = str(args.get("severity", "")).strip().lower()
                if not part or not severity:
                    return {
                        "type": "error",
                        "error": "infer_internal_damage requires 'part' and 'severity' arguments",
                        "summary": "missing arguments",
                    }
                if severity == "minor":
                    return {
                        "type": "json",
                        "data": {"internal_components": [], "note": "minor damage — no internal inference needed"},
                        "summary": "skipped: minor damage has no likely internal damage",
                    }
                likelihoods = lookup_internal_likelihoods(part)
                # Store base likelihoods in side-channel; the orchestrator applies
                # severity_weight + corroboration_factor + noisy-OR + threshold and costs
                # them deterministically. The VLM does NOT see or reason about cost.
                self._internal_inferences.append({
                    "exterior_part":     part,
                    "exterior_severity": severity,
                    "likely_internal":   likelihoods,   # {component: base_likelihood}
                })
                components = list(likelihoods.keys())
                logger.info(
                    f"infer_internal_damage: {part}/{severity} → {len(components)} component(s): {components}"
                )
                return {
                    "type": "json",
                    "data": {
                        "exterior_part":       part,
                        "severity":            severity,
                        "internal_components": components,
                        "note": (
                            "Logged. The backend will score the likelihood and cost of these "
                            "hidden components. Continue inspecting visible damage."
                        ),
                    },
                    "summary": f"Internal inference logged: {part}/{severity} → {len(components)} candidate(s)",
                }

            else:
                return {
                    "type": "error",
                    "error": f"Unknown tool: '{name}'",
                    "summary": "unknown tool name",
                }

        except Exception as exc:
            logger.error(f"_dispatch_action({name}) raised: {exc}", exc_info=True)
            return {
                "type": "error",
                "error": str(exc),
                "summary": f"{name} raised an unexpected exception: {exc}",
            }

    # ── VLM-powered tool implementations ─────────────────────────────────────

    def _vlm_damage_detection(self, image_path: str, prompt_override: Optional[str] = None) -> dict:
        """
        VLM-only damage detection forward pass.

        Encodes the vehicle image, asks Ollama to locate and classify all damage,
        parses the JSON response, converts bbox_pct to pixel coords, draws
        coloured numbered boxes, and returns the annotated image + structured list.

        prompt_override: if given, used instead of the module DAMAGE_DETECTION_PROMPT.
            GEPA uses this to evaluate candidate detection prompts in isolation
            without mutating module state.
        """
        # Higher resolution for this single call → tighter, better-placed boxes.
        vlm_path = _resize_for_vlm(image_path, self.detect_dim)
        b64      = encode_image(vlm_path)

        messages = [
            {
                "role": "user",
                "content": prompt_override or DAMAGE_DETECTION_PROMPT,
                "images": [b64],
            }
        ]

        try:
            raw = self._call_model(messages, max_tokens=900)
        except Exception as e:
            logger.error(f"VLM damage detection call failed: {e}")
            return {
                "type": "error",
                "error": str(e),
                "summary": f"VLM damage detection failed: {e}",
            }

        # Parse thinking + JSON
        clean = _strip_thinking(raw).strip()
        clean = re.sub(r"^```json\s*", "", clean, flags=re.MULTILINE)
        clean = re.sub(r"^```\s*$", "", clean, flags=re.MULTILINE).strip()

        detections: List[dict] = []
        for candidate in _extract_json_objects(clean):
            try:
                parsed = json.loads(candidate)
                if "detections" in parsed and isinstance(parsed["detections"], list):
                    detections = parsed["detections"]
                    break
            except Exception:
                continue

        # Salvage: if the outer JSON never parsed (truncated at the token cap → the
        # {"detections":[...]} object was cut mid-array), recover the complete detection
        # objects that DID make it out. Prevents a single truncation from zeroing the pass.
        if not detections:
            salvaged = _salvage_detections(clean)
            if salvaged:
                detections = salvaged
                logger.warning(
                    f"VLM damage detection: outer JSON was truncated — salvaged "
                    f"{len(salvaged)} complete detection object(s) from the partial array."
                )

        # Filter to valid damage classes; warn on unknowns
        valid_dets = []
        for d in detections:
            if d.get("class") not in VALID_DAMAGE_CLASSES:
                logger.warning(
                    f"VLM returned invalid class '{d.get('class')}' — skipping"
                )
                continue
            if d.get("part") not in VALID_PARTS:
                logger.warning(
                    f"VLM returned invalid part '{d.get('part')}' — defaulting to front_bumper"
                )
                d["part"] = "front_bumper"
            if d.get("severity") not in VALID_SEVERITY:
                d["severity"] = "minor"
            valid_dets.append(d)

        # Get original image dimensions for bbox_pct → pixel conversion
        try:
            with Image.open(image_path) as img:
                img_w, img_h = img.size
        except Exception:
            img_w, img_h = 640, 480

        # Build structured detections with pixel bboxes.
        # Small VLMs frequently emit bbox_pct values outside 0–100 (we have seen
        # 700+), which would explode into off-image pixels — clamp to [0,100].
        structured: List[dict] = []
        for d in valid_dets:
            raw_bpct = d.get("bbox_pct", [5, 5, 95, 95])
            try:
                bpct = [max(0.0, min(100.0, float(v))) for v in raw_bpct[:4]]
                if len(bpct) != 4:
                    bpct = [5, 5, 95, 95]
            except Exception:
                bpct = [5, 5, 95, 95]
            bbox_px = [
                int(bpct[0] / 100.0 * img_w),
                int(bpct[1] / 100.0 * img_h),
                int(bpct[2] / 100.0 * img_w),
                int(bpct[3] / 100.0 * img_h),
            ]
            structured.append({
                "class":       d.get("class", "dent"),
                "confidence":  float(d.get("confidence", 0.5)),
                "bbox":        bbox_px,
                "bbox_pct":    bpct,
                "part":        d.get("part", "front_bumper"),
                "severity":    d.get("severity", "minor"),
                "description": d.get("description", ""),
            })

        # Draw annotated image with PIL
        try:
            annotated = _draw_detections_on_image(image_path, structured, img_w, img_h)
        except Exception as e:
            logger.warning(f"Draw detections failed: {e} — using original")
            annotated = image_path

        if structured:
            counts  = Counter(d["class"] for d in structured)
            summary = (
                f"VLM detected {len(structured)} damage region(s): "
                + ", ".join(f"{v}× {k}" for k, v in sorted(counts.items()))
            )
        else:
            summary = "VLM found no damage (visual reasoning continues)"

        logger.info(f"VLM damage detection: {summary}")
        return {
            "type":             "image",
            "image_path":       annotated,
            "detections":       structured,
            "total_detections": len(structured),
            "summary":          summary,
        }

    def _vlm_detect_part(self, image_path: str, part_query: str) -> str:
        """
        VLM-based part localization.

        Asks Ollama to identify the specified part's location in the image,
        draws a blue bounding box + label if found, and returns the path to
        the annotated image.
        """
        vlm_path = _resize_for_vlm(image_path, self.max_dim)
        b64      = encode_image(vlm_path)

        prompt   = _PART_DETECTION_PROMPT.format(part_query=part_query)
        messages = [{"role": "user", "content": prompt, "images": [b64]}]

        try:
            raw = self._call_model(messages, max_tokens=400)
        except Exception as e:
            logger.warning(f"VLM detect_part call failed: {e}")
            return image_path  # fall back to original image

        clean = _strip_thinking(raw).strip()
        clean = re.sub(r"^```json\s*", "", clean, flags=re.MULTILINE)
        clean = re.sub(r"^```\s*$", "", clean, flags=re.MULTILINE).strip()

        # Parse the part location JSON
        part_info: Optional[dict] = None
        for candidate in _extract_json_objects(clean):
            try:
                parsed = json.loads(candidate)
                if "part_label" in parsed:
                    part_info = parsed
                    break
            except Exception:
                continue

        # Draw annotation on the ORIGINAL (full-res) image
        try:
            with Image.open(image_path) as img:
                img_rgb = img.convert("RGB")
                img_w, img_h = img_rgb.size
        except Exception as e:
            logger.warning(f"Cannot open image for part detection annotation: {e}")
            return image_path

        draw = ImageDraw.Draw(img_rgb)

        if part_info and part_info.get("found", True) and "bbox_pct" in part_info:
            bpct = part_info["bbox_pct"]
            x1 = int(bpct[0] / 100 * img_w)
            y1 = int(bpct[1] / 100 * img_h)
            x2 = int(bpct[2] / 100 * img_w)
            y2 = int(bpct[3] / 100 * img_h)
            color = (55, 138, 221)  # Blue
            draw.rectangle([(x1, y1), (x2, y2)], outline=color, width=3)
            label = f"✓ {part_query}"
            lw = len(label) * 7 + 6
            draw.rectangle([(x1, max(y1 - 20, 0)), (x1 + lw, max(y1 - 2, 0))], fill=color)
            draw.text((x1 + 3, max(y1 - 18, 2)), label, fill=(255, 255, 255))
            cond = part_info.get("condition", "")
            if cond:
                draw.text((x1 + 3, y1 + 3), cond, fill=(255, 255, 255))
        else:
            # Part not found — header overlay
            draw.rectangle([(0, 0), (img_w, 26)], fill=(40, 40, 40))
            draw.text(
                (6, 5),
                f"Part '{part_query}' not clearly visible in this image view",
                fill=(255, 220, 80),
            )

        out = f"/tmp/part_{uuid.uuid4().hex[:8]}.jpg"
        img_rgb.save(out, quality=90)
        logger.info(f"Part detection '{part_query}': {part_info}")
        return out
 