"""
Per-step VLM loop activities — each step is a separate Temporal activity so
every tool call appears as its own bar in the Temporal timeline UI.

Conversation state (messages + accumulated context) is persisted to a JSON
file in the system temp directory between activities. All activities on the
same job share one file keyed by job_id. This works because the MVP runs
everything on a single machine.

Activity graph per job
──────────────────────
  get_image                  ← read DB → write temp image file
  init_conversation          ← build initial messages, write state file
  vlm_turn × N              ← single Ollama inference pass, returns actions
    └─ run_damage_detection  ← VLM internal detection pass
    └─ zoom_region           ← crop + zoom tool
    └─ detect_part           ← part classification tool
  finalize_report            ← SAM2 + cost + FinalDamageReport dict
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import time
from pathlib import Path
from typing import Any

from temporalio import activity

logger = logging.getLogger(__name__)

_TMP = tempfile.gettempdir()


# ── State file helpers ────────────────────────────────────────────────────────
#
# Design: the main state file is a small JSON (~5KB) containing only text data
# (tool_steps, vlm_detections, warnings, etc.). The messages list is stored
# separately as a pickle binary because it contains large base64 image strings
# that are slow to JSON-encode/decode. This keeps every read/write fast even
# after 4-5 tool calls with images.
#
# File layout:
#   /tmp/vda_{job_id}_state.json   ← small text state
#   /tmp/vda_{job_id}_msgs.pkl     ← messages list (with base64 images)
#   /tmp/vda_{job_id}_image.jpg    ← original image temp file

import pickle


def _state_path(job_id: str) -> str:
    return os.path.join(_TMP, f"vda_{job_id}_state.json")


def _msgs_path(job_id: str) -> str:
    return os.path.join(_TMP, f"vda_{job_id}_msgs.pkl")


def _img_path(job_id: str) -> str:
    return os.path.join(_TMP, f"vda_{job_id}_image.jpg")


def _load_state(job_id: str) -> dict:
    with open(_state_path(job_id)) as f:
        state = json.load(f)
    with open(_msgs_path(job_id), "rb") as f:
        state["messages"] = pickle.load(f)
    return state


def _save_state(job_id: str, state: dict) -> None:
    messages = state.pop("messages", [])
    with open(_state_path(job_id), "w") as f:
        json.dump(state, f)
    with open(_msgs_path(job_id), "wb") as f:
        pickle.dump(messages, f)
    state["messages"] = messages  # restore for the caller


# ── Activity 1: load original image from DB ───────────────────────────────────

@activity.defn(name="get_image")
def get_image_activity(job_id: str) -> str:
    """Read original image bytes from Postgres → write to a shared temp file."""
    from backend.app.db import SessionLocal
    from backend.app.models import ClaimImage

    db = SessionLocal()
    try:
        row = (
            db.query(ClaimImage)
            .filter(ClaimImage.job_id == job_id, ClaimImage.image_type == "original")
            .first()
        )
        if not row:
            raise FileNotFoundError(f"No original image for job {job_id}")
        data = bytes(row.data)
    finally:
        db.close()

    path = _img_path(job_id)
    with open(path, "wb") as f:
        f.write(data)
    logger.info(f"Job {job_id}: image written ({len(data):,} bytes) → {path}")
    return path


# ── Activity 1a.5: preprocess (color-mode normalize + optional bg removal) ─────
# Mirrors pipeline/orchestrator.py's own preprocessing order exactly (RGB
# normalize, then rembg background removal if enabled) — this Temporal path
# never calls orchestrator.run(), so without this activity that preprocessing
# silently never happened here even when perception.remove_background=true.

@activity.defn(name="preprocess_image")
def preprocess_image_activity(job_id: str, image_path: str) -> str:
    from backend.app.core import config as app_config
    from pipeline.orchestrator import _preprocess_image
    from pipeline.bg_removal import remove_background

    cfg = app_config.load_config()
    image_path = _preprocess_image(image_path)  # raises on a genuinely bad/tiny image
    image_path = remove_background(image_path, cfg)  # fails open internally
    return image_path


# ── Activity 1b: upload-integrity gate (BEFORE the damage-reasoning loop) ──────
# Is this even a vehicle, and does it match the vehicle the claim is registered
# against? Runs first so a bad upload (wrong car, no car) is rejected in ~5-10s
# instead of only being caught after the full 6-iteration VLM loop (~20-40s) has
# already run to completion for nothing.

@activity.defn(name="check_intake")
def check_intake_activity(job_id: str, image_path: str, vehicle_id: str | None) -> dict:
    """Returns {"warnings": list[str]} — non-empty means the upload is rejected."""
    from backend.app.core import config as app_config
    from models.vlm_reasoning.pi_agent import detect_vehicle_presence, detect_vehicle_identity
    from pipeline.vehicle_consistency import check_registered_vehicle_match

    cfg = app_config.load_config()
    warnings: list[str] = []

    try:
        vinfo = detect_vehicle_presence(image_path, cfg)
        if not vinfo.get("is_vehicle", True):
            reason = vinfo.get("reason", "")
            warnings.append(
                "NOT_A_VEHICLE: this photo does not appear to show a vehicle"
                + (f" ({reason})." if reason else ".")
                + " Escalating for human review."
            )
    except Exception as e:
        logger.warning(f"Job {job_id}: detect_vehicle_presence failed — {e} — skipping this check")

    if not warnings and vehicle_id:
        try:
            from backend.app.db import SessionLocal
            from backend.app.models import Vehicle
            db = SessionLocal()
            try:
                veh = db.query(Vehicle).filter(Vehicle.client_id == vehicle_id).first()
                registered_vehicle = None
                if veh and isinstance(veh.data, dict):
                    reg = {}
                    if veh.data.get("color"):
                        reg["color"] = veh.data["color"]
                    if veh.data.get("make"):
                        reg["make"] = veh.data["make"]
                    if reg:
                        registered_vehicle = reg
            finally:
                db.close()
            if registered_vehicle:
                identity_info = detect_vehicle_identity(image_path, cfg)
                warnings.extend(
                    check_registered_vehicle_match({"main": identity_info}, registered_vehicle)
                )
        except Exception as e:
            logger.warning(f"Job {job_id}: registered-vehicle check failed — {e}")

    if warnings:
        logger.warning(f"Job {job_id}: intake check REJECTED — {warnings}")
    else:
        logger.info(f"Job {job_id}: intake check passed")
    return {"warnings": warnings}


# ── Activity 1c: build a minimal report for a rejected upload ──────────────────
# No VLM calls — pure Python. Used when check_intake_activity finds a problem,
# so the workflow can skip straight to persistence without ever starting the
# damage-reasoning loop.

@activity.defn(name="build_rejected_report")
def build_rejected_report_activity(job_id: str, image_path: str, warnings: list[str]) -> dict:
    from pipeline.schema import FinalDamageReport
    from pipeline.vehicle_consistency import extract_intake_failure_reason

    report = FinalDamageReport(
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
        total_inference_s=0.0,
        warnings=list(dict.fromkeys(warnings)),
        raw_vlm_response=None,
        annotated_image_path=None,
        merged_image_path=None,
        masked_image_path=None,
        view="ambiguous",
        view_confidence=0.0,
        intake_failed=True,
        intake_failure_reason=extract_intake_failure_reason(warnings),
    )
    logger.info(f"Job {job_id}: rejected report built — skipping VLM loop entirely")
    try:
        os.unlink(_img_path(job_id))
    except Exception:
        pass
    return report.model_dump()


# ── Activity 2: build initial conversation ────────────────────────────────────

@activity.defn(name="init_conversation")
def init_conversation_activity(job_id: str, image_path: str) -> None:
    """Resize image, encode to base64, build initial Ollama messages, write state file."""
    from backend.app.core import config as app_config
    from models.vlm_reasoning.pi_agent import (
        PiAgent, CODEACT_SYSTEM_PROMPT, _resize_for_vlm,
    )
    from models.vlm_reasoning.ollama_client import encode_image

    cfg = app_config.load_config()
    agent = PiAgent(cfg)

    vlm_img = _resize_for_vlm(image_path, agent.max_dim)
    img_b64 = encode_image(vlm_img)

    messages: list[dict] = [
        {"role": "system", "content": CODEACT_SYSTEM_PROMPT},
        {
            "role": "user",
            "content": (
                "Assess all visible damage on this vehicle. Use any tools you "
                "want (or none), then call Terminate with your final damage_items "
                "(each with a bbox_pct). Output ONLY the JSON object."
            ),
            "images": [img_b64],
        },
    ]

    state: dict[str, Any] = {
        "messages": messages,       # stored in .pkl sidecar by _save_state
        "vlm_detections": [],
        "annotated_image_path": None,
        "tool_calls": 0,
        "warnings": [],
        "tool_steps": [],           # [{tool, args, summary, ok, elapsed_s}]
    }
    _save_state(job_id, state)
    logger.info(f"Job {job_id}: conversation initialised (vlm_img={Path(vlm_img).name})")


# ── Activity 2b: seed conversation from admin corrections ────────────────────

@activity.defn(name="init_conversation_with_corrections")
def init_conversation_with_corrections_activity(
    job_id: str, image_path: str, corrections: list[dict],
) -> None:
    """
    Seeds the VLM conversation with reviewer-confirmed corrections from a prior
    admin review, instead of the generic "assess from scratch" prompt used by
    init_conversation_activity. The VLM is told these are human-confirmed but
    is still free to use tools to verify and to adjust/add/drop items in its
    final Terminate call — it is never forced to blindly accept them, which
    preserves the anti-hallucination contract (visual confirmation required).
    """
    from PIL import Image as PILImage
    from backend.app.core import config as app_config
    from models.vlm_reasoning.pi_agent import (
        PiAgent, CODEACT_SYSTEM_PROMPT, _resize_for_vlm,
    )
    from models.vlm_reasoning.ollama_client import encode_image

    cfg = app_config.load_config()
    agent = PiAgent(cfg)

    vlm_img = _resize_for_vlm(image_path, agent.max_dim)
    img_b64 = encode_image(vlm_img)

    with PILImage.open(image_path) as img:
        img_w, img_h = img.size

    lines = []
    for c in corrections:
        bbox = c.get("bbox") or [0, 0, 0, 0]
        x1, y1, x2, y2 = (float(v) for v in bbox)
        bbox_pct = [
            round(x1 / img_w * 100, 1), round(y1 / img_h * 100, 1),
            round(x2 / img_w * 100, 1), round(y2 / img_h * 100, 1),
        ]
        lines.append(
            f"- {c.get('damage_type')} on {c.get('part')} "
            f"(severity: {c.get('severity')}, bbox_pct: {bbox_pct})"
        )
    corrections_text = "\n".join(lines) if lines else "(reviewer found no damage)"

    user_prompt = (
        "A human reviewer has corrected a prior AI assessment of this vehicle photo. "
        "Reviewer-confirmed damage:\n"
        f"{corrections_text}\n\n"
        "Visually verify these against the image. Use any tools you want "
        "(zoom_region, run_damage_detection, detect_part) if you need to double-check "
        "a region, or none if the corrections already match what you see. Then call "
        "Terminate with your final damage_items (each with a bbox_pct) — you may keep, "
        "adjust, add, or remove items based on what you actually observe in the image. "
        "Output ONLY the JSON object."
    )

    messages: list[dict] = [
        {"role": "system", "content": CODEACT_SYSTEM_PROMPT},
        {"role": "user", "content": user_prompt, "images": [img_b64]},
    ]

    state: dict[str, Any] = {
        "messages": messages,
        "vlm_detections": [],
        "annotated_image_path": None,
        "tool_calls": 0,
        "warnings": [],
        "tool_steps": [],
    }
    _save_state(job_id, state)
    logger.info(
        f"Job {job_id}: conversation initialised with {len(corrections)} "
        f"admin-corrected detection(s)"
    )


# ── Activity 3: single VLM inference turn ─────────────────────────────────────

@activity.defn(name="vlm_turn")
def vlm_turn_activity(job_id: str, iteration: int, max_iter: int) -> dict:
    """
    One Ollama forward pass. Returns a dict:
      {
        is_terminate: bool,
        damage_items: list,          # populated when is_terminate=True
        actions:      [{name, args}],# tool calls when is_terminate=False
        thought:      str,
        uncertainty:  list[str],
      }
    Appends the assistant message to the state file before returning so the
    next tool activity or vlm_turn reads the updated context.
    """
    from backend.app.core import config as app_config
    from models.vlm_reasoning.pi_agent import (
        PiAgent, _parse_codeact_turn, _strip_thinking,
    )

    cfg = app_config.load_config()
    agent = PiAgent(cfg)
    state = _load_state(job_id)
    messages = state["messages"]

    # Penultimate-iteration nudge (mirrors pi_agent.py)
    if iteration == max_iter - 2:
        messages.append({
            "role": "user",
            "content": (
                f"⚠ You have {max_iter - iteration} iterations left. "
                "You MUST call Terminate in this response or the next one. "
                "Include every damage you have confirmed so far, each with "
                "its bbox_pct. Do not call zoom_region again unless absolutely "
                "necessary — resolve your uncertainty and terminate."
            ),
        })

    max_retry = int(cfg.get("vlm", {}).get("codeact_max_retries", 2))
    raw = None
    turn = None

    for attempt in range(max_retry + 1):
        try:
            raw = agent._call_model(messages, max_tokens=agent.max_tok_tool)
        except Exception as exc:
            state["warnings"].append(f"Ollama error iter={iteration}: {exc}")
            break

        turn, parse_err = _parse_codeact_turn(raw)
        if not parse_err:
            break
        if attempt < max_retry:
            messages.append({
                "role": "user",
                "content": (
                    f"Your output was not valid JSON. Error: {parse_err}. "
                    "Respond with ONLY the JSON object."
                ),
            })

    if turn is None or not turn.actions:
        logger.warning(f"Job {job_id} iter={iteration}: no valid turn — forcing Terminate")
        state["messages"] = messages
        _save_state(job_id, state)
        return {
            "is_terminate": True,
            "damage_items": [],
            "actions": [],
            "thought": "forced terminate — VLM produced no valid action",
            "uncertainty": [],
        }

    logger.info(f"Job {job_id} iter={iteration} thought: {turn.thought[:120]}")
    if turn.uncertainty:
        logger.info(f"Job {job_id} iter={iteration} uncertainty: {turn.uncertainty}")

    # Append the assistant turn to history BEFORE returning so tool activities
    # read updated context (mirrors pi_agent: history must not include thinking).
    messages.append({"role": "assistant", "content": _strip_thinking(raw)})
    state["messages"] = messages
    _save_state(job_id, state)

    # Check for Terminate action
    for action in turn.actions:
        if action.name == "Terminate":
            damage_items = action.arguments.get("damage_items", [])
            logger.info(f"Job {job_id} iter={iteration}: Terminate with {len(damage_items)} item(s)")
            return {
                "is_terminate": True,
                "damage_items": damage_items,
                "actions": [],
                "thought": turn.thought,
                "uncertainty": turn.uncertainty,
            }

    return {
        "is_terminate": False,
        "damage_items": [],
        "actions": [{"name": a.name, "args": a.arguments or {}} for a in turn.actions],
        "thought": turn.thought,
        "uncertainty": turn.uncertainty,
    }


# ── Tool dispatch helper ──────────────────────────────────────────────────────

def _run_tool(job_id: str, tool_name: str, args: dict, image_path: str) -> dict:
    """
    Shared logic for all tool activities.
    Instantiates a throwaway PiAgent (cheap — no model loading), dispatches
    the tool, appends the observation to the state file.
    """
    from backend.app.core import config as app_config
    from models.vlm_reasoning.pi_agent import PiAgent, CodeActAction

    cfg = app_config.load_config()
    agent = PiAgent(cfg)
    state = _load_state(job_id)
    messages = state["messages"]

    # Restore VLM context so tools have access to prior detections.
    agent._vlm_detections = state.get("vlm_detections", [])

    # Zoom images accumulate fast: each adds ~1700 tokens to context. Before
    # appending a new zoom, strip images from all prior tool observations so only
    # the latest crop is visible to the VLM. The original vehicle photo at
    # messages[1] is never touched.
    if tool_name == "zoom_region":
        for i in range(2, len(messages)):
            msg = messages[i]
            if isinstance(msg, dict) and msg.get("role") == "user" and "images" in msg:
                messages[i] = {k: v for k, v in msg.items() if k != "images"}

    action = CodeActAction(name=tool_name, arguments=args)
    t0 = time.time()
    result = agent._dispatch_action(action, image_path)
    elapsed = round(time.time() - t0, 3)

    logger.info(
        f"Job {job_id} {tool_name} → {result.get('type')} "
        f"in {elapsed}s | {result.get('summary', '')[:100]}"
    )

    # Update shared VLM context when run_damage_detection succeeds.
    if tool_name == "run_damage_detection" and result.get("type") == "image":
        state["vlm_detections"] = result.get("detections", state["vlm_detections"])
        state["annotated_image_path"] = result.get("image_path", state["annotated_image_path"])

    state["tool_calls"] = state.get("tool_calls", 0) + 1

    # Append observation to conversation (mirrors PiAgent._append_observation).
    agent._append_observation(messages, action, result)
    state["messages"] = messages

    # Accumulate tool step for the iteration log in finalize_report.
    state["tool_steps"].append({
        "tool": tool_name,
        "args": args,
        "summary": result.get("summary", ""),
        "ok": result.get("type") != "error",
        "elapsed_s": elapsed,
    })

    _save_state(job_id, state)
    return {
        "tool": tool_name,
        "summary": result.get("summary", ""),
        "ok": result.get("type") != "error",
        "elapsed_s": elapsed,
    }


# ── Activity 4a: run_damage_detection ─────────────────────────────────────────

@activity.defn(name="run_damage_detection")
def run_damage_detection_activity(job_id: str, args: dict, image_path: str) -> dict:
    return _run_tool(job_id, "run_damage_detection", args, image_path)


# ── Activity 4b: zoom_region ──────────────────────────────────────────────────

@activity.defn(name="zoom_region")
def zoom_region_activity(job_id: str, args: dict, image_path: str) -> dict:
    return _run_tool(job_id, "zoom_region", args, image_path)


# ── Activity 4c: detect_part ──────────────────────────────────────────────────

@activity.defn(name="detect_part")
def detect_part_activity(job_id: str, args: dict, image_path: str) -> dict:
    return _run_tool(job_id, "detect_part", args, image_path)


# ── Activity 5: finalize report ───────────────────────────────────────────────

@activity.defn(name="finalize_report")
def finalize_report_activity(
    job_id: str,
    damage_items: list,
    image_path: str,
    incident_description: str | None = None,
    claim_metadata: dict | None = None,
    vehicle_id: str | None = None,
) -> dict:
    """
    Stages 2-5 of the pipeline: cost lookup, SAM2, approval, FinalDamageReport.
    Reads vlm_detections and tool_steps from the conversation state file.
    Cleans up temp files when done.

    Also runs Stage 0 corner-view classification (reconcile mislabeled part sides)
    and the text-only incident corroboration check (story verification).
    """
    import time as _time
    from PIL import Image as PILImage
    from backend.app.core import config as app_config
    from models.vlm_reasoning.cost_db import lookup_cost
    from pipeline.schema import (
        FinalDamageReport, DamagePartEntry, DetectionWithBBox, ToolCallRecord,
        IncidentAssessment,
    )
    from pipeline.orchestrator import (
        _pct_to_px, _sam2_damage, _merge_union, _sam2_masked_overlay,
        _draw_boxes, _iou, resolve_detection_confidence,
    )

    cfg = app_config.load_config()
    state = _load_state(job_id)

    vlm_detections: list = state.get("vlm_detections", [])
    annotated_fallback: str | None = state.get("annotated_image_path")
    warnings_list: list[str] = state.get("warnings", [])
    tool_steps: list = state.get("tool_steps", [])

    t_start = _time.time()

    try:
        with PILImage.open(image_path) as img:
            img_w, img_h = img.size
    except Exception:
        img_w, img_h = 1920, 1080
        warnings_list.append("Could not read image dimensions — using fallback 1920×1080")

    # If the VLM's Terminate was malformed (forced with empty damage_items) but
    # run_damage_detection already found things, fall back to those detections
    # rather than producing an empty report.
    if not damage_items and vlm_detections:
        warnings_list.append(
            "VLM Terminate had empty damage_items — falling back to run_damage_detection results."
        )
        damage_items = [
            {
                "damage_type": str(d.get("class", d.get("damage_type", "unknown"))),
                "part": str(d.get("part", "unknown")),
                "severity": str(d.get("severity", "moderate")),
                "confidence": float(d.get("confidence", 0.5)),
                "bbox_pct": d.get("bbox_pct", [5, 5, 95, 95]),
            }
            for d in vlm_detections
        ]
        logger.info(
            f"Job {job_id}: fallback to {len(damage_items)} vlm_detection(s) from detection pass"
        )

    # Dedup near-duplicate Terminate items: the VLM routinely emits multiple
    # entries for the SAME physical damage (same part, heavily overlapping
    # box, sometimes a different damage_type label each time) — left unmerged
    # this inflates cost and produces duplicate-looking crop tiles in the UI.
    if damage_items:
        from pipeline.dedup_detections import dedupe_damage_items
        damage_items, dedup_warnings = dedupe_damage_items(damage_items)
        if dedup_warnings:
            logger.info(f"Job {job_id}: {dedup_warnings}")
        warnings_list.extend(dedup_warnings)

    # Part verification: does each detection's OWN crop actually show the part
    # it's labeled with? Catches the loop's bbox drifting onto a different part
    # than the one it named (e.g. a wheel closeup labeled "front_bumper"). One
    # extra VLM call per detection — deliberate accuracy/latency tradeoff
    # (confirmed). Auto-corrects on a confident disagreement; leaves the label
    # alone on any failure/low confidence.
    if damage_items:
        from models.vlm_reasoning.pi_agent import verify_detection_part
        for item in damage_items:
            labeled_part = str(item.get("part", ""))
            bbox_pct = item.get("bbox_pct")
            if not labeled_part or not bbox_pct:
                continue
            result = verify_detection_part(image_path, bbox_pct, cfg)
            seen_part = result.get("part", "")
            if seen_part and seen_part != labeled_part:
                item["part"] = seen_part
                item["_needs_review"] = True
                warnings_list.append(
                    f"PART_MISMATCH: labeled '{labeled_part}' but the crop actually "
                    f"shows '{seen_part}' ({round(result['confidence'] * 100)}% confidence) "
                    "— corrected, flagged for review."
                )

    # ── Stage 0 + 1b: corner-view classify + reconcile part sides ──────────────
    from models.vlm_reasoning.pi_agent import classify_view
    from pipeline.view_parts import reconcile_part
    view_info  = classify_view(image_path, cfg)
    view_label = view_info.get("view", "ambiguous")
    view_conf  = round(min(
        float(view_info.get("end_confidence", 0.0) or 0.0),
        float(view_info.get("side_confidence", 0.0) or 0.0),
    ), 4)
    logger.info(f"Job {job_id}: view={view_label} (conf={view_conf})")
    if view_label != "ambiguous" and damage_items:
        for item in damage_items:
            orig_part = str(item.get("part", ""))
            if not orig_part:
                continue
            fixed, needs_review = reconcile_part(orig_part, view_label)
            if fixed != orig_part:
                item["part"] = fixed
                warnings_list.append(
                    f"VIEW_PART_FIX: '{orig_part}' mirrored to '{fixed}' for view '{view_label}'."
                )
            if needs_review:
                item["_needs_review"] = True
                warnings_list.append(
                    f"VIEW_PART_MISMATCH: '{item['part']}' cannot normally appear in "
                    f"view '{view_label}' — kept but flagged for review."
                )

    # NOTE: the registered-vehicle identity check now runs upfront in
    # check_intake_activity (before the damage-reasoning loop even starts — see
    # ClaimAssessmentWorkflow). By the time this activity runs, intake has
    # already passed, so there's no need to repeat that check here.

    # ── Grounding DINO: real geometric box per PART (opt-in) ───────────────────
    # The VLM already decided WHICH part is damaged; ground THAT part's actual
    # location in the photo instead of trusting its own (often loose/mislabeled)
    # damage bbox for crop-tile display. One DINO call per UNIQUE part (not per
    # item). No-op when grounding_dino.enabled is false.
    if damage_items:
        from pipeline.grounding_dino import ground_and_refine_part
        part_roi_cache: dict = {}
        for item in damage_items:
            part = str(item.get("part", ""))
            if not part:
                continue
            if part not in part_roi_cache:
                part_roi_cache[part] = ground_and_refine_part(image_path, part, cfg)
            roi = part_roi_cache[part]
            if roi:
                item["_part_roi_px"] = roi

    # ── Stage 2-3: BACKEND cost — hours-forward, PART-LEVEL (repair/replace) ────
    # Group damages by part (one physical unit → one repair/replace decision + one
    # cost with a full parts/labour/paint breakdown) via assess_part — the SAME path
    # as the single-image orchestrator, so the UI's Cost Estimation Breakdown table is
    # populated (lookup_cost alone left breakdown/decision empty → blank table).
    from collections import OrderedDict
    from pipeline.repair_replace import assess_part
    from pipeline.schema import CostBreakdown

    by_part: "OrderedDict[str, list]" = OrderedDict()
    for item in damage_items:
        by_part.setdefault(str(item.get("part", "")), []).append(item)

    # ── Live pricing: resolve make/model/year from the vehicle record ──────────
    # Master on/off switch (configs/global_config.yaml → live_pricing.enabled).
    # When false, skip live pricing entirely → cost_db / repair_replace only.
    _live_enabled = bool(cfg.get("live_pricing", {}).get("enabled", True))
    _v_make = _v_model = ""
    _v_year = 0
    if _live_enabled and vehicle_id:
        try:
            from backend.app.db import SessionLocal
            from backend.app.models import Vehicle
            _db = SessionLocal()
            try:
                _veh = _db.query(Vehicle).filter(Vehicle.client_id == vehicle_id).first()
                if _veh and isinstance(_veh.data, dict):
                    _v_make  = str(_veh.data.get("make", "") or "")
                    _v_model = str(_veh.data.get("model", "") or "")
                    _v_year  = int(_veh.data.get("year", 0) or 0)
            finally:
                _db.close()
        except Exception as _ve:
            logger.warning(f"[LIVEPRICE] could not resolve vehicle {vehicle_id!r}: {_ve}")
    _has_vehicle = _live_enabled and bool(_v_make and _v_model and _v_year)
    logger.info(
        f"[LIVEPRICE] finalize: enabled={_live_enabled} vehicle_id={vehicle_id!r} → "
        f"make={_v_make!r} model={_v_model!r} year={_v_year} has_vehicle={_has_vehicle}"
    )

    # ── RLM repair/replace decision (one batched call for all parts) ────────────
    # Master switch (configs/global_config.yaml → rlm.enabled). When true, the VLM
    # REASONS about repair-vs-replace per part; the cost math stays deterministic
    # unless rlm.mode == "full" (below), in which case cost is also model-reasoned.
    # Fails safe: empty dict → assess_part uses the rule table.
    _rlm_enabled = bool(cfg.get("rlm", {}).get("enabled", False))
    _rlm_mode    = str(cfg.get("rlm", {}).get("mode", "decision")).lower()
    _rlm_decisions: dict = {}
    if _rlm_enabled and by_part:
        try:
            from pipeline.rlm_cost import decide_all_parts
            _parts_damages = [
                {"part": part,
                 "damages": [{"damage_type": i.get("damage_type", ""),
                              "severity": i.get("severity", "minor")} for i in items]}
                for part, items in by_part.items()
            ]
            _rlm_decisions = decide_all_parts(_parts_damages, cfg)
        except Exception as _re:
            logger.warning(f"[RLM] decision call failed: {_re} — using rule table")
            _rlm_decisions = {}
    logger.info(f"[RLM] finalize: enabled={_rlm_enabled} mode={_rlm_mode} decided={list(_rlm_decisions.keys())}")

    # cost.yaml params for full-RLM code-gen (rates, factors) — loaded once.
    _cost_cfg = {}
    if _rlm_enabled and _rlm_mode == "full":
        try:
            import yaml as _yaml
            from pathlib import Path as _Path
            _cost_cfg = _yaml.safe_load(
                (_Path(__file__).resolve().parents[4] / "configs" / "cost.yaml").read_text())
        except Exception as _ce:
            logger.warning(f"[RLM-FULL] could not load cost.yaml: {_ce} — full mode disabled this run")
            _rlm_mode = "decision"

    part_assess: dict = {}
    for part, items in by_part.items():
        dmgs = [{"damage_type": i.get("damage_type", ""), "severity": i.get("severity", "minor")} for i in items]
        # RLM decision override (if present) replaces the rule-table decision.
        _rd = _rlm_decisions.get(part)
        _override = None
        if _rd:
            _override = (_rd["decision"], f"[RLM] {_rd['reason']} (complexity: {_rd['complexity']})")
        pa = dict(assess_part(part, dmgs, decision_override=_override))
        pa["pricing_source"] = "cost_db"
        if _has_vehicle:
            try:
                from pipeline.live_pricing import get_live_price_with_source
                _top = dmgs[0]["damage_type"] if dmgs else "dent"
                _lmin, _lmax, _src = get_live_price_with_source(
                    part=part, make=_v_make, model=_v_model, year=_v_year, damage=_top)
                pa["pricing_source"] = _src
                if _src in ("spareshub", "cache"):
                    pa["cost_min"] = _lmin
                    pa["cost_max"] = _lmax
                logger.info(
                    f"[LIVEPRICE] {_src}: {_v_make} {_v_model} {_v_year} {part} "
                    f"→ ₹{pa['cost_min']}–{pa['cost_max']}")
            except Exception as _lpe:
                logger.warning(f"[LIVEPRICE] failed for {part}: {_lpe} — using cost_db")

        # ── Full RLM: generate + sandbox-execute cost code, verify by constraints ──
        # Uses the live-scraped (or cost_db) part price as the C5 anchor. On success it
        # overrides the cost; on any failure it keeps the deterministic pa untouched.
        if _rlm_enabled and _rlm_mode == "full":
            try:
                from pipeline.rlm_cost import compute_cost_rlm
                from models.vlm_reasoning.labor_db import lookup_part_labor
                _static = lookup_part_labor(part)
                # CLEAN part price = a DB FACT, never a computed total. RLM writes the
                # LOGIC; the numbers come from the DBs. Prefer the live-scraped part
                # price (its range IS the part price); else the labor_db part price.
                if pa.get("pricing_source") in ("spareshub", "cache"):
                    _ref_price = (pa.get("cost_min", 0) + pa.get("cost_max", 0)) / 2
                else:
                    _ref_price = _static.get("parts_price", 8000)
                _ref_price = _ref_price or _static.get("parts_price", 8000)
                # Damage context so RLM can REASON the labour hours.
                _dtype = dmgs[0].get("damage_type", "damage") if dmgs else "damage"
                _sev   = pa.get("severity", "moderate")
                _rlm_c = compute_cost_rlm(
                    part=part, decision=pa.get("decision", "replace"),
                    part_static=_static, rates=_cost_cfg.get("rates", {}),
                    reference_parts_price=float(_ref_price),
                    repair_parts_factor=float(_cost_cfg.get("repair_parts_factor", 0.1)),
                    estimate_band=float(_cost_cfg.get("estimate_band", 0.15)),
                    config=cfg, damage_type=_dtype, severity=_sev)
                if _rlm_c:
                    pa["cost_min"] = _rlm_c["cost_min"]
                    pa["cost_max"] = _rlm_c["cost_max"]
                    pa["pricing_source"] = "rlm"
                    pa["reason"] = _rlm_c["reason"]
                    # Reconcile the breakdown so the UI line items match RLM's total
                    # (parts + labour + paint = total). Use RLM's REASONED hours + costs.
                    _bd = dict(pa.get("breakdown") or {})
                    _bd["parts_price"]      = _rlm_c["parts"]
                    _bd["body_labor_hours"] = _rlm_c.get("body_hours", _bd.get("body_labor_hours", 0))
                    _bd["body_labor_cost"]  = _rlm_c["labour"]
                    _bd["refinish_hours"]   = _rlm_c.get("refinish_hours", _bd.get("refinish_hours", 0))
                    _bd["paint_labor_cost"] = _rlm_c["paint"]
                    _bd["paint_material"]   = 0
                    pa["breakdown"] = _bd
            except Exception as _fe:
                logger.warning(f"[RLM-FULL] {part} failed: {_fe} — keeping deterministic cost")
        part_assess[part] = pa

    # detections_with_bbox stay per-detection (one box each); cost shown is the part's.
    detections_with_bbox: list[DetectionWithBBox] = []
    for i, item in enumerate(damage_items):
        bbox_px = _pct_to_px(item.get("bbox_pct", [5, 5, 95, 95]), img_w, img_h)
        pa = part_assess.get(str(item.get("part", "")), {})
        detections_with_bbox.append(DetectionWithBBox(
            index=i + 1,
            bbox=[float(v) for v in bbox_px],
            damage=item.get("damage_type", "unknown"),
            part=item.get("part", "unknown"),
            severity=item.get("severity", "minor"),
            confidence=resolve_detection_confidence(item, vlm_detections),
            source="vlm",
            cost_min=pa.get("cost_min", 0),
            cost_max=pa.get("cost_max", 0),
            needs_review=bool(item.get("_needs_review", False)),
            part_roi=item.get("_part_roi_px"),
        ))

    # costed: ONE entry per part (grouped), WITH breakdown + repair/replace decision.
    costed: list[DamagePartEntry] = []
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
            pricing_source  = pa.get("pricing_source", "cost_db"),
        ))
    total_min = sum(e.cost_min for e in costed)
    total_max = sum(e.cost_max for e in costed)
    if not costed:
        warnings_list.append("EMPTY_DAMAGE_MAP: the VLM reported no visible damage. Escalating.")

    # ── Stage 3b: internal (hidden) damage — probabilistic, NOT in firm total ──
    # Internal inference is BACKEND-DERIVED from the final damage_items (the VLM
    # routinely skips infer_internal_damage / burns iterations on zoom). Gated by an
    # impact_score — severity ALONE does not trigger it: a finding must also carry
    # enough damage-class energy and detection confidence.
    from pipeline.orchestrator import _compute_internal_damage
    from models.vlm_reasoning.internal_damage_db import (
        lookup_internal_likelihoods, damage_energy, impact_score,
    )
    _icfg     = cfg.get("internal_damage", {})
    _sev_w    = _icfg.get("severity_weight", {"minor": 0.3, "moderate": 0.6, "severe": 1.0})
    _trigger  = float(_icfg.get("trigger_threshold", 0.35))
    _conf_flr = float(_icfg.get("detection_confidence_floor", 0.5))

    _best: dict = {}   # part -> (impact, severity)
    for item in damage_items:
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
        derived_inferences, costed, corroborated_parts, cfg,
        make=_v_make, model=_v_model, year=_v_year)
    warnings_list.extend(internal_warnings)

    # ── Stage 4: SAM2 + merged union ──────────────────────────────────────────
    sam2_boxes, vlm_masked_path = _sam2_damage(image_path, detections_with_bbox, cfg)

    # Replace each VLM bbox with the SAM2 tight box (part-shaped) where possible.
    # SAM2 boxes come from actual segmentation so they outline the real part boundary.
    # Matching uses IoU first; falls back to nearest center when IoU is low (happens
    # when the VLM bbox was too small/wrong to overlap cleanly with the SAM2 mask).
    if sam2_boxes and detections_with_bbox:
        for i, d in enumerate(detections_with_bbox):
            dbox = [float(v) for v in d.bbox]
            best_sb, best_score = None, -1.0
            # IoU pass
            for sb in sam2_boxes:
                o = _iou(dbox, [float(v) for v in sb])
                if o > best_score:
                    best_score = o
                    best_sb = sb
            # Center-distance pass (fallback for degenerate VLM bboxes)
            if best_score < 0.05:
                dcx = (dbox[0] + dbox[2]) / 2
                dcy = (dbox[1] + dbox[3]) / 2
                max_dist = min(img_w, img_h) * 0.35
                best_dist, best_sb = max_dist, None
                for sb in sam2_boxes:
                    scx = (sb[0] + sb[2]) / 2
                    scy = (sb[1] + sb[3]) / 2
                    dist = ((dcx - scx) ** 2 + (dcy - scy) ** 2) ** 0.5
                    if dist < best_dist:
                        best_dist = dist
                        best_sb = sb
            if best_sb is not None:
                detections_with_bbox[i] = DetectionWithBBox(
                    **{**d.model_dump(), "bbox": [float(v) for v in best_sb]}
                )

    merged = _merge_union(detections_with_bbox, sam2_boxes)
    masked_image_path = _sam2_masked_overlay(image_path, merged, cfg) or vlm_masked_path
    n_both = sum(1 for m in merged if m["source"] == "both")
    logger.info(
        f"Merged union: {len(detections_with_bbox)} VLM + "
        f"{len(sam2_boxes)} SAM2 → {len(merged)} item(s) ({n_both} confirmed)"
    )

    # ── Stage 5: annotated image + approval ───────────────────────────────────
    if detections_with_bbox:
        annotated_path = _draw_boxes(
            image_path, detections_with_bbox, "data/uploads/annotated", color_by="class"
        )
    else:
        annotated_path = annotated_fallback or image_path

    merged_image_path = (
        _draw_boxes(image_path, merged, "data/uploads/merged", color_by="source")
        if merged else annotated_path
    )

    det_classes = {str(d.get("class", "")).lower() for d in vlm_detections}
    uncorroborated = [
        it.get("damage_type") for it in damage_items
        if det_classes and str(it.get("damage_type", "")).lower() not in det_classes
    ]
    if not damage_items:
        # NOTE: "is this even a vehicle" is now checked upfront in
        # check_intake_activity, before the damage-reasoning loop ever starts —
        # if that check had failed we'd never reach this activity. Zero damage
        # items here means a genuine vehicle with no visible damage
        # (EMPTY_DAMAGE_MAP warning already appended above).
        approval = "ESCALATE_TO_HUMAN"
    elif uncorroborated:
        approval = "ESCALATE_TO_HUMAN"
        warnings_list.append(
            f"ESCALATED: {uncorroborated} not corroborated by detection pass."
        )
    else:
        approval = "AUTO_APPROVED"

    # High-confidence structural internal damage can't be confirmed from the photo
    # (3D problem) — force escalation for physical teardown regardless of exterior.
    if teardown_required and approval != "ESCALATE_TO_HUMAN":
        approval = "ESCALATE_TO_HUMAN"
        warnings_list.append(
            "ESCALATED: high-confidence structural internal damage was inferred — a "
            "physical teardown is required to confirm hidden 3D damage that a photo cannot show."
        )

    # ── Incident corroboration (text-only, post-detection) ────────────────────
    from pipeline.incident_match import evaluate_incident
    incident_assessment = evaluate_incident(
        incident_description,
        [{"damage": e.damage, "part": e.part, "severity": e.severity} for e in costed],
        cfg,
    )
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

    # ── Build tool_call_log + iterations ──────────────────────────────────────
    tool_log = [
        ToolCallRecord(
            tool=s["tool"],
            args_summary=str(s.get("args", {}))[:80],
            elapsed_s=s["elapsed_s"],
            result_keys=[],
            success=s["ok"],
        )
        for s in tool_steps
    ]
    iterations = [
        {
            "turn": i,
            "tool": s["tool"],
            "thought": s.get("thought", ""),
            "uncertainty": s.get("uncertainty", []),
            "reason": s.get("args", {}).get("reason", "") if isinstance(s.get("args"), dict) else "",
            "output": s["summary"],
            "ok": s["ok"],
            "tool_elapsed_s": s["elapsed_s"],
            "vlm_elapsed_s": 0.0,
            "total_elapsed_s": s["elapsed_s"],
        }
        for i, s in enumerate(tool_steps)
    ]

    elapsed = round(_time.time() - t_start, 2)
    logger.info(
        f"Job {job_id}: finalize done — approval={approval} "
        f"items={len(costed)} min={total_min} max={total_max} INR"
    )

    from pipeline.vehicle_consistency import extract_intake_failure_reason
    _intake_reason = extract_intake_failure_reason(warnings_list)

    report = FinalDamageReport(
        image_path=image_path,
        damage_part_map=costed,
        detections_with_bbox=detections_with_bbox,
        merged_detections=merged,
        internal_damage_inferences=internal_inference_objs,
        internal_expected_min=internal_expected_min,
        internal_expected_max=internal_expected_max,
        physical_teardown_required=teardown_required,
        total_min=total_min,
        total_max=total_max,
        currency="INR",
        approval_decision=approval,
        tool_call_log=tool_log,
        iterations=iterations,
        total_inference_s=elapsed,
        warnings=list(dict.fromkeys(warnings_list)),
        raw_vlm_response=None,
        annotated_image_path=annotated_path,
        merged_image_path=merged_image_path or "",
        masked_image_path=masked_image_path or "",
        view=view_label,
        view_confidence=view_conf,
        incident_assessment=(
            IncidentAssessment(**incident_assessment) if incident_assessment else None
        ),
        intake_failed=bool(_intake_reason),
        intake_failure_reason=_intake_reason,
    )

    # Clean up all temp files for this job.
    for p in (_state_path(job_id), _msgs_path(job_id), _img_path(job_id)):
        try:
            os.unlink(p)
        except FileNotFoundError:
            pass

    return report.model_dump()
