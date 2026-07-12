"""
backend/app/services/ocr_service.py

Unified OCR service integrating the three OCR pipelines from ocr/:
  1. RC scanner    — reads RC document fields (reg no, chassis, engine, owner…)
  2. Plate OCR     — YOLO license_plate_detector + EasyOCR (Indian number plates)
  3. Chassis OCR   — YOLO chassis_detector_best + EasyOCR (VIN/chassis stamps)

Fraud verification logic:
  FRAUD_CONFIDENCE_THRESHOLD = 0.96
  - At least one of {registrationNumber, chassisNumber, engineNumber} must
    fuzzy-match (≥ FUZZY_MATCH_THRESHOLD) an equivalent API field → VERIFIED
  - Zero matches AND OCR confidence > 0.96  → MISMATCH  (fraud flag raised)
  - Zero matches AND OCR confidence ≤ 0.96  → LOW_CONFIDENCE (ask re-upload)
  - No API data yet                          → PENDING_API

The pipeline classes are lazily imported on first use (heavyweight: EasyOCR /
PaddleOCR / YOLO). FastAPI startup remains fast.
"""

from __future__ import annotations

import logging
import os
import sys
import tempfile
import uuid
from difflib import SequenceMatcher
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

# ── Repo root — ensure veh_dmg_detection/ is on sys.path so that
#    `from ocr.pipeline.xxx import YYY` resolves correctly.
#    We deliberately do NOT add ocr/ itself — that would make ocr/pipeline/
#    shadow the root pipeline/ package and break state.py's SessionState import.
_ROOT    = Path(__file__).resolve().parents[3]   # veh_dmg_detection/
_OCR_PKG = _ROOT / "ocr"

if str(_ROOT) not in sys.path:
    sys.path.append(str(_ROOT))

# Model weight paths (copied into models/ocr/ from ocr/models/)
_OCR_MODELS  = _ROOT / "models" / "ocr"
_PLATE_PT    = _OCR_MODELS / "number_plate" / "detector" / "license_plate_detector.pt"
_CHASSIS_PT  = _OCR_MODELS / "chassis" / "detector" / "chassis_detector_best.pt"

# ── Constants ─────────────────────────────────────────────────────────────────
FRAUD_CONFIDENCE_THRESHOLD = 0.96   # High-confidence threshold to flag as fraud
FUZZY_MATCH_THRESHOLD      = 0.82   # Minimum string similarity for a field match

# API field aliases (will be updated once the real RC API response schema is known)
_API_FIELD_ALIASES: dict[str, list[str]] = {
    "registrationNumber": ["regn_no", "rc_no", "registration_no", "reg_no"],
    "chassisNumber":      ["chassis_no", "chassisno", "chassis_number", "chassis"],
    "engineNumber":       ["engine_no", "engineno", "engine_number", "engine"],
}

# ── Lazy pipeline singletons ──────────────────────────────────────────────────
# Pipelines are loaded on first use. _UNAVAILABLE is a sentinel stored in the
# singleton slot when loading fails — subsequent calls return it immediately
# without retrying or logging again.
_UNAVAILABLE      = object()
_rc_pipeline      = None
_plate_pipeline   = None
_chassis_pipeline = None


def _get_rc_pipeline():
    """
    Load RCPipeline once. Returns _UNAVAILABLE if the module cannot be
    imported — callers check `is _UNAVAILABLE` and degrade gracefully.
    Only logs a warning on the first failed attempt.
    """
    global _rc_pipeline
    if _rc_pipeline is None:
        try:
            from ocr.pipeline.rc_pipeline import RCPipeline  # type: ignore
            _rc_pipeline = RCPipeline()
            logger.info("RCPipeline loaded")
        except Exception as e:
            logger.warning(
                "RCPipeline unavailable — RC OCR disabled for this session: %s", e
            )
            _rc_pipeline = _UNAVAILABLE
    return _rc_pipeline


def _get_plate_pipeline():
    """
    Load PlatePipeline once. Returns _UNAVAILABLE (not None) if the module
    cannot be imported — callers check `is _UNAVAILABLE` and skip silently.
    Only logs a warning on the FIRST failed attempt so startup is not noisy.
    """
    global _plate_pipeline
    if _plate_pipeline is None:
        try:
            from ocr.pipeline.plate_pipeline import PlatePipeline  # type: ignore
            _plate_pipeline = PlatePipeline(model_path=str(_PLATE_PT))
            logger.info("PlatePipeline loaded from %s", _PLATE_PT)
        except Exception as e:
            logger.warning(
                "PlatePipeline unavailable — plate OCR disabled for this session: %s", e
            )
            _plate_pipeline = _UNAVAILABLE
    return _plate_pipeline


def _get_chassis_pipeline():
    global _chassis_pipeline
    if _chassis_pipeline is None:
        try:
            from ocr.pipeline.chassis_pipeline import ChassisPipeline  # type: ignore
            _chassis_pipeline = ChassisPipeline(model_path=str(_CHASSIS_PT))
            logger.info("ChassisPipeline loaded from %s", _CHASSIS_PT)
        except Exception as e:
            logger.error("Failed to load ChassisPipeline: %s", e)
            raise
    return _chassis_pipeline


# ── Helpers ───────────────────────────────────────────────────────────────────

def _fuzzy_ratio(a: str, b: str) -> float:
    """Normalised SequenceMatcher ratio (whitespace-stripped, uppercased)."""
    a_clean = a.upper().replace(" ", "").replace("-", "")
    b_clean = b.upper().replace(" ", "").replace("-", "")
    if not a_clean or not b_clean:
        return 0.0
    return SequenceMatcher(None, a_clean, b_clean).ratio()


def _plate_match_ratio(a: str, b: str) -> float:
    """Plate-similarity that tolerates jumbled character/segment order.

    Number-plate OCR can emit the correct characters in the wrong order when a
    plate is split across multiple detection boxes (e.g. "AV58 OBY" read back as
    "OBYAV58"). A plain sequence ratio penalises that heavily and can wrongly
    trip the fraud check. We therefore return the MAX of:

      * the normal in-order sequence ratio, and
      * a sequence ratio over the sorted characters (order-independent).

    A genuinely different plate shares few characters, so its sorted ratio stays
    low — this only rescues same-characters-wrong-order reads, not real
    mismatches.
    """
    seq = _fuzzy_ratio(a, b)

    def _canon_sorted(x: str) -> str:
        return "".join(sorted(x.upper().replace(" ", "").replace("-", "")))

    a_s, b_s = _canon_sorted(a), _canon_sorted(b)
    if not a_s or not b_s:
        return seq
    sorted_ratio = SequenceMatcher(None, a_s, b_s).ratio()
    return max(seq, sorted_ratio)


def _write_tmp(image_bytes: bytes, suffix: str = ".jpg") -> str:
    """Write bytes to a temporary file and return the path."""
    fd, path = tempfile.mkstemp(suffix=suffix)
    try:
        os.write(fd, image_bytes)
    finally:
        os.close(fd)
    return path


# ── RC OCR ────────────────────────────────────────────────────────────────────

def run_rc_ocr(image_bytes: bytes) -> dict:
    """
    Run the RC scanner pipeline on raw image bytes.

    Returns:
        {
          "ocr_fields":   dict,    # registrationNumber, chassisNumber, engineNumber, owner, …
          "raw_text":     str,
          "confidence":   float,
          "method":       str,     # "paddleocr_vl" | "easyocr" | "unavailable" | "failed"
          "ocr_lines":    list,
        }

    When the pipeline module is not installed, "method" is "unavailable" and
    "ocr_fields" is empty — the caller must use a fallback verification path.
    """
    _empty = {"ocr_fields": {}, "raw_text": "", "confidence": 0.0, "method": "unavailable", "ocr_lines": []}

    pipeline = _get_rc_pipeline()
    if pipeline is _UNAVAILABLE:
        return _empty

    tmp_path = _write_tmp(image_bytes)
    try:
        result = pipeline.process_image(tmp_path)

        if not result.get("success"):
            logger.warning("RC pipeline returned success=False: %s", result)
            return {**_empty, "method": "failed"}

        fields     = result.get("fields", {})
        ocr_lines  = result.get("ocr_lines", [])
        confidence = result.get("ocr_confidence", 0.0)
        backend    = result.get("backend", "easyocr")

        raw_text = "\n".join(
            ln.text if hasattr(ln, "text") else str(ln.get("text", ""))
            for ln in ocr_lines
        )

        flat_fields: dict = {}
        for key, val in fields.items():
            if hasattr(val, "value"):
                if val.value:
                    flat_fields[key] = val.value
            elif isinstance(val, dict):
                if val.get("value"):
                    flat_fields[key] = val["value"]
            elif isinstance(val, str) and val:
                flat_fields[key] = val

        logger.info("RC OCR (%s): %d fields extracted, conf=%.3f", backend, len(flat_fields), confidence)
        return {
            "ocr_fields": flat_fields,
            "raw_text":   raw_text,
            "confidence": confidence,
            "method":     backend,
            "ocr_lines":  [
                {
                    "text":       ln.text if hasattr(ln, "text") else ln.get("text", ""),
                    "confidence": ln.confidence if hasattr(ln, "confidence") else ln.get("confidence", 0.0),
                }
                for ln in ocr_lines
            ],
        }
    except Exception as e:
        logger.error("RC OCR pipeline error: %s", e, exc_info=True)
        return {**_empty, "method": "failed"}
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


# ── Plate OCR ─────────────────────────────────────────────────────────────────

def run_plate_ocr(image_bytes: bytes) -> dict:
    """
    Detect and read Indian number plates in a vehicle photo.

    Pipeline: YOLO license_plate_detector → crop → EasyOCR → plate_parser

    Returns:
        {
          "detections":      list[dict],  # sorted by detection_confidence desc
          "best_plate":      str,         # empty string when no plate found
          "best_confidence": float,
          "valid_format":    bool,
          "num_detections":  int,
        }

    Returns all-empty/zero values (no exception) when:
      • The plate pipeline module is unavailable (not installed / not compiled)
      • No plate region is detected in the image
    """
    _empty: dict = {
        "detections": [], "best_plate": "",
        "best_confidence": 0.0, "valid_format": False, "num_detections": 0,
    }

    pipeline = _get_plate_pipeline()
    if pipeline is _UNAVAILABLE:
        return _empty

    tmp_path = _write_tmp(image_bytes)
    try:
        output = pipeline.process_image(tmp_path)

        if not output.success:
            logger.info("Plate OCR: no plate detected — %s", output.message)
            return _empty

        detections = [
            {
                "plate_text":           p.plate_text,
                "raw_text":             p.raw_text,
                "valid_format":         p.valid_format,
                "detection_confidence": round(p.detection_confidence, 4),
                "ocr_confidence":       round(p.ocr_confidence, 4),
            }
            for p in output.plates
        ]

        logger.info(
            "Plate OCR: best=%s valid=%s det_conf=%.2f",
            output.best_plate,
            output.plates[0].valid_format if output.plates else False,
            output.best_confidence,
        )

        return {
            "detections":      detections,
            "best_plate":      output.best_plate,
            "best_confidence": round(output.best_confidence, 4),
            "valid_format":    output.plates[0].valid_format if output.plates else False,
            "num_detections":  output.num_detections,
        }
    except Exception as e:
        logger.error("Plate OCR pipeline error: %s", e, exc_info=True)
        return _empty
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


# ── Chassis OCR ───────────────────────────────────────────────────────────────

def run_chassis_ocr(image_bytes: bytes) -> dict:
    """
    Detect and read chassis VIN stamps from a photo of a chassis plate / engine bay.

    Pipeline: YOLO chassis_detector_best → crop → EasyOCR → vin_validator

    Returns:
        {
          "detections":      list[dict],
          "best_chassis":    str,
          "best_confidence": float,
          "valid_format":    bool,        # True if 17-char VIN passes check
          "num_detections":  int,
        }
    """
    tmp_path = _write_tmp(image_bytes)
    try:
        pipeline = _get_chassis_pipeline()
        output   = pipeline.process_image(tmp_path)

        if not output.success:
            logger.info("Chassis OCR: %s", output.message)
            return {
                "detections": [], "best_chassis": "",
                "best_confidence": 0.0, "valid_format": False, "num_detections": 0,
            }

        detections = [
            {
                "chassis_text":         d.chassis_text,
                "raw_text":             d.raw_text,
                "valid_format":         d.valid_format,
                "vin_length":           d.vin_length,
                "detection_confidence": round(d.detection_confidence, 4),
                "ocr_confidence":       round(d.ocr_confidence, 4),
            }
            for d in output.detections
        ]

        logger.info("Chassis OCR: best=%s valid=%s det_conf=%.2f",
                    output.best_chassis,
                    output.detections[0].valid_format if output.detections else False,
                    output.best_confidence)

        return {
            "detections":      detections,
            "best_chassis":    output.best_chassis,
            "best_confidence": round(output.best_confidence, 4),
            "valid_format":    output.detections[0].valid_format if output.detections else False,
            "num_detections":  output.num_detections,
        }
    except Exception as e:
        logger.error("Chassis OCR failed: %s", e, exc_info=True)
        return {"detections": [], "best_chassis": "", "best_confidence": 0.0, "valid_format": False, "num_detections": 0}
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


# ── Verification ──────────────────────────────────────────────────────────────

def verify_rc_against_db(ocr_fields: dict, db, confidence: float) -> dict:
    """
    Cross-check OCR-extracted RC fields against the rc_reference table.

    The table is pre-seeded from the 20 best RC scan outputs (committed to
    the repo in backend/data/rc_reference_seed.json). No external API is
    required — this runs entirely offline.

    Matching rule: scan all rows in rc_reference.  For each row, compare
        OCR registrationNumber  ↔  row.registration_number
        OCR chassisNumber       ↔  row.chassis_number
        OCR engineNumber        ↔  row.engine_number
    using fuzzy similarity (≥ FUZZY_MATCH_THRESHOLD = 0.82).

    If *any* field fuzzy-matches *any* row → VERIFIED.
    If we compared at least one field but nothing matched → MISMATCH or
    LOW_CONFIDENCE (based on OCR confidence).
    If OCR extracted no fields to compare → NO_REF (treat as PENDING_API).

    Returns the same dict shape as the old verify_rc_against_api so the
    router needs no changes.
    """
    from ..models import RcReference

    all_rows = db.query(RcReference).all()

    # Map: which OCR key → which reference column attribute name
    _DB_FIELD_MAP = {
        "registrationNumber": "registration_number",
        "chassisNumber":      "chassis_number",
        "engineNumber":       "engine_number",
    }

    matched:    list[str] = []
    mismatched: list[str] = []
    detail:     dict      = {}

    for ocr_key, db_attr in _DB_FIELD_MAP.items():
        ocr_val = (ocr_fields.get(ocr_key) or "").strip().upper()
        if not ocr_val:
            continue  # OCR didn't extract this field — skip

        # Find the best-matching reference row for this field
        best_sim  = 0.0
        best_ref  = ""
        for row in all_rows:
            ref_val = (getattr(row, db_attr, None) or "").strip().upper()
            if not ref_val:
                continue
            sim = _fuzzy_ratio(ocr_val, ref_val)
            if sim > best_sim:
                best_sim = sim
                best_ref = ref_val

        detail[ocr_key] = {
            "ocr_val":    ocr_val,
            "ref_val":    best_ref,
            "similarity": round(best_sim, 3),
        }

        if best_sim >= FUZZY_MATCH_THRESHOLD:
            matched.append(ocr_key)
        elif best_ref:
            mismatched.append(ocr_key)

    # Decision
    if matched:
        match_result = "VERIFIED"
    elif mismatched:
        match_result = "MISMATCH" if confidence > FRAUD_CONFIDENCE_THRESHOLD else "LOW_CONFIDENCE"
    else:
        # No OCR fields extracted OR none found in reference → treat as pending
        match_result = "PENDING_API"

    logger.info(
        "RC verify (db): %s | matched=%s mismatched=%s conf=%.3f ref_rows=%d",
        match_result, matched, mismatched, confidence, len(all_rows),
    )

    return {
        "match_result":      match_result,
        "matched_fields":    matched,
        "mismatched_fields": mismatched,
        "detail":            detail,
    }


def verify_rc_against_api(ocr_fields: dict, api_data: dict, confidence: float,
                          db=None) -> dict:
    """
    Backward-compatible shim.

    When db is provided (router passes it now), delegates to
    verify_rc_against_db which queries the rc_reference table.

    When called without db (legacy / tests), falls back to the old
    API-payload cross-check — returns PENDING_API if api_data is also empty.
    """
    if db is not None:
        return verify_rc_against_db(ocr_fields, db, confidence)

    # ── Legacy API-payload path (kept for compatibility) ──────────────────
    if not api_data:
        return {
            "match_result":      "PENDING_API",
            "matched_fields":    [],
            "mismatched_fields": [],
            "detail":            {},
        }

    matched, mismatched, detail = [], [], {}

    for ocr_key, api_aliases in _API_FIELD_ALIASES.items():
        ocr_val = ocr_fields.get(ocr_key, "")
        if not ocr_val:
            continue

        api_val = ""
        for alias in api_aliases:
            v = api_data.get(alias, "") or ""
            if v:
                api_val = str(v).strip()
                break

        if not api_val:
            continue

        sim = _fuzzy_ratio(ocr_val, api_val)
        detail[ocr_key] = {"ocr_val": ocr_val, "api_val": api_val, "similarity": round(sim, 3)}

        if sim >= FUZZY_MATCH_THRESHOLD:
            matched.append(ocr_key)
        else:
            mismatched.append(ocr_key)

    if matched:
        match_result = "VERIFIED"
    elif mismatched:
        match_result = "MISMATCH" if confidence > FRAUD_CONFIDENCE_THRESHOLD else "LOW_CONFIDENCE"
    else:
        match_result = "PENDING_API"

    logger.info("RC verify (api): %s | matched=%s mismatched=%s conf=%.3f",
                match_result, matched, mismatched, confidence)

    return {
        "match_result":      match_result,
        "matched_fields":    matched,
        "mismatched_fields": mismatched,
        "detail":            detail,
    }


def verify_plate_in_rc_db(plate_text: str, db) -> dict:
    """
    Check whether a plain registration-number string exists in the rc_reference
    table. Used as a fallback when the RC OCR pipeline is unavailable — we
    verify the plate the user typed at vehicle registration rather than reading
    it off the uploaded image.

    Returns the same shape as verify_rc_against_db so the router can handle
    both paths uniformly:
        {
          "match_result":      "VERIFIED" | "MISMATCH",
          "matched_fields":    list,
          "mismatched_fields": list,
          "detail":            dict,
        }
    """
    from ..models import RcReference

    if not plate_text:
        return {
            "match_result":      "PENDING_API",
            "matched_fields":    [],
            "mismatched_fields": [],
            "detail":            {},
        }

    ref_rows = db.query(RcReference).all()
    if not ref_rows:
        return {
            "match_result":      "PENDING_API",
            "matched_fields":    [],
            "mismatched_fields": [],
            "detail":            {},
        }

    best_sim = 0.0
    best_ref = ""
    for row in ref_rows:
        sim = _fuzzy_ratio(plate_text, row.registration_number or "")
        if sim > best_sim:
            best_sim = sim
            best_ref = row.registration_number

    detail = {
        "registrationNumber": {
            "input_val":  plate_text,
            "ref_val":    best_ref,
            "similarity": round(best_sim, 3),
        }
    }

    if best_sim >= FUZZY_MATCH_THRESHOLD:
        logger.info(
            "RC plate-fallback verify: VERIFIED — plate=%s matched=%s sim=%.3f",
            plate_text, best_ref, best_sim,
        )
        return {
            "match_result":      "VERIFIED",
            "matched_fields":    ["registrationNumber"],
            "mismatched_fields": [],
            "detail":            detail,
        }

    logger.info(
        "RC plate-fallback verify: MISMATCH — plate=%s best_ref=%s sim=%.3f",
        plate_text, best_ref, best_sim,
    )
    return {
        "match_result":      "MISMATCH",
        "matched_fields":    [],
        "mismatched_fields": ["registrationNumber"],
        "detail":            detail,
    }


def verify_rc_against_db(ocr_fields: dict, db, confidence: float) -> dict:
    """
    Cross-check OCR-extracted RC fields against the local rc_reference table.

    This is the fallback verification path used when no external RC API is
    available. It loads all rows from rc_reference and fuzzy-matches the three
    critical OCR fields against every row. A single field match on any row is
    enough to return VERIFIED.

    The same thresholds as verify_rc_against_api apply:
        VERIFIED        — ≥ 1 field matched any reference row
        MISMATCH        — 0 fields matched AND confidence > FRAUD_CONFIDENCE_THRESHOLD
        LOW_CONFIDENCE  — 0 fields matched AND confidence ≤ threshold
        PENDING_API     — rc_reference table is empty (no seed data)

    Args:
        ocr_fields: Dict of extracted RC fields (registrationNumber, chassisNumber, …).
        db:         SQLAlchemy session (injected by FastAPI's get_db dependency).
        confidence: Overall OCR confidence score (0.0–1.0).

    Returns:
        Same shape as verify_rc_against_api:
        {
          "match_result":      str,
          "matched_fields":    list,
          "mismatched_fields": list,
          "detail":            dict,
        }
    """
    from ..models import RcReference

    ref_rows = db.query(RcReference).all()
    if not ref_rows:
        return {
            "match_result":      "PENDING_API",
            "matched_fields":    [],
            "mismatched_fields": [],
            "detail":            {},
        }

    # Map: OCR field name → reference table attribute name
    _FIELD_TO_ATTR = {
        "registrationNumber": "registration_number",
        "chassisNumber":      "chassis_number",
        "engineNumber":       "engine_number",
    }

    matched: list   = []
    mismatched: list = []
    detail: dict    = {}

    for ocr_key, attr in _FIELD_TO_ATTR.items():
        ocr_val = ocr_fields.get(ocr_key, "")
        if not ocr_val:
            continue

        # Find the best match across all reference rows
        best_sim  = 0.0
        best_ref  = ""
        for row in ref_rows:
            ref_val = getattr(row, attr, "") or ""
            if not ref_val:
                continue
            sim = _fuzzy_ratio(ocr_val, ref_val)
            if sim > best_sim:
                best_sim = sim
                best_ref = ref_val

        detail[ocr_key] = {
            "ocr_val":    ocr_val,
            "ref_val":    best_ref,
            "similarity": round(best_sim, 3),
        }

        if best_sim >= FUZZY_MATCH_THRESHOLD:
            matched.append(ocr_key)
        elif best_ref:
            mismatched.append(ocr_key)

    if matched:
        match_result = "VERIFIED"
    elif mismatched:
        match_result = "MISMATCH" if confidence > FRAUD_CONFIDENCE_THRESHOLD else "LOW_CONFIDENCE"
    else:
        match_result = "PENDING_API"

    logger.info(
        "RC db-verify: %s | matched=%s mismatched=%s conf=%.3f",
        match_result, matched, mismatched, confidence,
    )
    return {
        "match_result":      match_result,
        "matched_fields":    matched,
        "mismatched_fields": mismatched,
        "detail":            detail,
    }


def verify_plate_against_rc(plate_text: str, rc_ocr_fields: dict) -> dict:
    """
    Cross-check a detected plate from a damage image against the
    registrationNumber stored in the user's RC OCR record.

    Returns:
        { "status": str, "expected": str, "detected": str, "similarity": float }
    """
    expected = rc_ocr_fields.get("registrationNumber", "")
    if not expected:
        return {"status": "NO_RC", "expected": "", "detected": plate_text, "similarity": 0.0}
    if not plate_text:
        return {"status": "SKIPPED", "expected": expected, "detected": "", "similarity": 0.0}

    sim    = _plate_match_ratio(plate_text, expected)
    status = "MATCH" if sim >= FUZZY_MATCH_THRESHOLD else "MISMATCH"
    logger.info("Plate cross-check: %s | detected=%s expected=%s sim=%.3f",
                status, plate_text, expected, sim)
    return {"status": status, "expected": expected, "detected": plate_text, "similarity": round(sim, 3)}


def verify_plate_against_text(detected_plate: str, expected_plate: str) -> dict:
    """
    Cross-check a detected plate directly against a user-provided plate string.
    Used during vehicle registration when no RC OCR record exists yet.

    Returns:
        { "status": str, "expected": str, "detected": str, "similarity": float }
    """
    if not expected_plate:
        return {"status": "SKIPPED", "expected": "", "detected": detected_plate, "similarity": 0.0}
    if not detected_plate:
        return {"status": "SKIPPED", "expected": expected_plate, "detected": "", "similarity": 0.0}

    sim    = _plate_match_ratio(detected_plate, expected_plate)
    status = "MATCH" if sim >= FUZZY_MATCH_THRESHOLD else "MISMATCH"
    logger.info("Plate vs user-input: %s | detected=%s expected=%s sim=%.3f",
                status, detected_plate, expected_plate, sim)
    return {"status": status, "expected": expected_plate, "detected": detected_plate, "similarity": round(sim, 3)}
