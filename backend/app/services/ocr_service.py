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
_rc_pipeline      = None
_plate_pipeline   = None
_chassis_pipeline = None


def _get_rc_pipeline():
    global _rc_pipeline
    if _rc_pipeline is None:
        try:
            from ocr.pipeline.rc_pipeline import RCPipeline  # type: ignore
            _rc_pipeline = RCPipeline()
            logger.info("RCPipeline loaded")
        except Exception as e:
            logger.error("Failed to load RCPipeline: %s", e)
            raise
    return _rc_pipeline


def _get_plate_pipeline():
    global _plate_pipeline
    if _plate_pipeline is None:
        try:
            from ocr.pipeline.plate_pipeline import PlatePipeline  # type: ignore
            _plate_pipeline = PlatePipeline(model_path=str(_PLATE_PT))
            logger.info("PlatePipeline loaded from %s", _PLATE_PT)
        except Exception as e:
            logger.error("Failed to load PlatePipeline: %s", e)
            raise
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

    Uses RCPipeline from ocr/pipeline/rc_pipeline.py which automatically:
        1. Detects and corrects orientation (4-way rotation tournament)
        2. Tries PaddleOCR-VL (mlx-vlm) on Apple Silicon if available
        3. Falls back to EasyOCR
        4. Parses fields via rc_parser / field_parser

    Returns:
        {
          "ocr_fields":   dict,    # registrationNumber, chassisNumber, engineNumber, owner, …
          "raw_text":     str,     # raw OCR text (joined from ocr_lines)
          "confidence":   float,   # average OCR confidence across all words
          "method":       str,     # "paddleocr_vl" | "easyocr" | "failed"
          "ocr_lines":    list,    # [{text, confidence, bbox}, …]
        }
    """
    tmp_path = _write_tmp(image_bytes)
    try:
        pipeline = _get_rc_pipeline()
        result   = pipeline.process_image(tmp_path)

        if not result.get("success"):
            logger.warning("RC pipeline returned success=False: %s", result)
            return {
                "ocr_fields": {},
                "raw_text":   "",
                "confidence": 0.0,
                "method":     "failed",
                "ocr_lines":  [],
            }

        fields     = result.get("fields", {})
        ocr_lines  = result.get("ocr_lines", [])
        confidence = result.get("ocr_confidence", 0.0)
        backend    = result.get("backend", "easyocr")

        # Build raw text from ocr_lines for storage / debugging
        raw_text = "\n".join(
            ln.text if hasattr(ln, "text") else str(ln.get("text", ""))
            for ln in ocr_lines
        )

        # Flatten field_parser output — each field may be a FieldResult dataclass or dict
        flat_fields: dict = {}
        for key, val in fields.items():
            if hasattr(val, "value"):
                # FieldResult dataclass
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
                {"text": ln.text if hasattr(ln, "text") else ln.get("text", ""),
                 "confidence": ln.confidence if hasattr(ln, "confidence") else ln.get("confidence", 0.0)}
                for ln in ocr_lines
            ],
        }
    except Exception as e:
        logger.error("RC OCR failed: %s", e, exc_info=True)
        return {"ocr_fields": {}, "raw_text": "", "confidence": 0.0, "method": "failed", "ocr_lines": []}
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
          "best_plate":      str,
          "best_confidence": float,       # YOLO detection confidence
          "valid_format":    bool,
          "num_detections":  int,
        }
    """
    tmp_path = _write_tmp(image_bytes)
    try:
        pipeline = _get_plate_pipeline()
        output   = pipeline.process_image(tmp_path)

        if not output.success:
            logger.info("Plate OCR: %s", output.message)
            return {
                "detections": [], "best_plate": "",
                "best_confidence": 0.0, "valid_format": False, "num_detections": 0,
            }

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

        logger.info("Plate OCR: best=%s valid=%s det_conf=%.2f",
                    output.best_plate, output.plates[0].valid_format if output.plates else False,
                    output.best_confidence)

        return {
            "detections":      detections,
            "best_plate":      output.best_plate,
            "best_confidence": round(output.best_confidence, 4),
            "valid_format":    output.plates[0].valid_format if output.plates else False,
            "num_detections":  output.num_detections,
        }
    except Exception as e:
        logger.error("Plate OCR failed: %s", e, exc_info=True)
        return {"detections": [], "best_plate": "", "best_confidence": 0.0, "valid_format": False, "num_detections": 0}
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

def verify_rc_against_api(ocr_fields: dict, api_data: dict, confidence: float) -> dict:
    """
    Cross-check OCR-extracted RC fields against RC API response.

    Checks three critical fields (any one match → VERIFIED):
        registrationNumber  ↔  api_data["regn_no" | "rc_no" | …]
        chassisNumber       ↔  api_data["chassis_no" | …]
        engineNumber        ↔  api_data["engine_no" | …]

    Returns:
        {
          "match_result":      str,    # VERIFIED | MISMATCH | LOW_CONFIDENCE | PENDING_API
          "matched_fields":    list,
          "mismatched_fields": list,
          "detail":            dict,   # per-field {ocr_val, api_val, similarity}
        }
    """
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
            continue   # Field not extracted by OCR — cannot compare

        # Find the API value using any known alias
        api_val = ""
        for alias in api_aliases:
            v = api_data.get(alias, "") or ""
            if v:
                api_val = str(v).strip()
                break

        if not api_val:
            continue   # API doesn't provide this field — skip

        sim = _fuzzy_ratio(ocr_val, api_val)
        detail[ocr_key] = {
            "ocr_val":    ocr_val,
            "api_val":    api_val,
            "similarity": round(sim, 3),
        }

        if sim >= FUZZY_MATCH_THRESHOLD:
            matched.append(ocr_key)
        else:
            mismatched.append(ocr_key)

    # Decision logic
    if matched:
        match_result = "VERIFIED"
    elif mismatched:
        match_result = "MISMATCH" if confidence > FRAUD_CONFIDENCE_THRESHOLD else "LOW_CONFIDENCE"
    else:
        match_result = "PENDING_API"  # couldn't compare any fields

    logger.info("RC verify: %s | matched=%s mismatched=%s conf=%.3f",
                match_result, matched, mismatched, confidence)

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

    sim    = _fuzzy_ratio(plate_text, expected)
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

    sim    = _fuzzy_ratio(detected_plate, expected_plate)
    status = "MATCH" if sim >= FUZZY_MATCH_THRESHOLD else "MISMATCH"
    logger.info("Plate vs user-input: %s | detected=%s expected=%s sim=%.3f",
                status, detected_plate, expected_plate, sim)
    return {"status": status, "expected": expected_plate, "detected": detected_plate, "similarity": round(sim, 3)}
