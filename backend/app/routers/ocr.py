"""
backend/app/routers/ocr.py

OCR API endpoints.

Flow — Step 1: Vehicle signup RC verification
    POST /ocr/rc
        • User uploads RC image (multipart)
        • RC scanner OCR runs → fields extracted
        • Fields cross-checked against RC API (if api_data provided)
        • Result stored in vehicle_rc_ocr table
        • If high-confidence mismatch → fraud_flags entry created
        • Returns OCR result + verification status

Flow — Step 2: Plate OCR during damage assessment
    POST /ocr/plate
        • User uploads car image with /ocr/plate?job_id=<damage_job_id>
        • Plate YOLO + OCR runs → plate text extracted
        • Cross-checked against user's latest RC OCR registration number
        • Result stored in plate_ocr_results table
        • Returns plate text + cross-check status

Other:
    GET  /ocr/rc/status          — current user's RC verification status
    GET  /ocr/chassis            — (optional) chassis OCR endpoint
    GET  /admin/ocr/fraud-flags  — admin: list all fraud flags
    PATCH /admin/ocr/fraud-flags/{id} — admin: update flag status
"""

from __future__ import annotations

import io
import logging
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status  # type: ignore
from pydantic import BaseModel  # type: ignore
from sqlalchemy.orm import Session as DBSession  # type: ignore

from ..auth import current_user
from ..auth_admin import current_admin
from ..db import get_db
from ..models import AdminUsers, FraudFlag, PlateOcrResult, User, VehicleRcOcr
from ..services.ocr_service import (
    FRAUD_CONFIDENCE_THRESHOLD,
    run_chassis_ocr,
    run_plate_ocr,
    run_rc_ocr,
    verify_plate_against_rc,
    verify_plate_against_text,
    verify_rc_against_api,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/ocr", tags=["ocr"])


# ── Helpers ───────────────────────────────────────────────────────────────────

async def _read_image(file: UploadFile) -> bytes:
    """Read uploaded image bytes and validate MIME type."""
    if file.content_type and not file.content_type.startswith("image/"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Only image files are accepted.")
    data = await file.read()
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Uploaded file is empty.")
    if len(data) > 20 * 1024 * 1024:  # 20 MB cap
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Image must be under 20 MB.")
    return data


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ── Step 1: RC OCR at vehicle signup ─────────────────────────────────────────

@router.post("/rc")
async def rc_ocr_upload(
    rc_image: UploadFile = File(..., description="Photo of the vehicle's RC certificate"),
    api_data: Optional[str] = Form(None, description="JSON string from RC API (optional, for cross-check)"),
    vehicle_client_id: Optional[str] = Form(None, description="Client-side vehicle ID to link this scan to a vehicle"),
    db: DBSession = Depends(get_db),
    user: User = Depends(current_user),
):
    """
    Run OCR on a Registration Certificate (RC) image uploaded during vehicle signup.

    Steps:
        1. Run RC scanner OCR → extract fields
        2. If api_data provided → cross-check fields (registrationNumber, chassisNumber, engineNumber)
        3. Store result in vehicle_rc_ocr table
        4. If high-confidence mismatch → raise fraud flag in fraud_flags table
        5. Return structured response

    Returns:
        {
          "rc_ocr_id":     int,
          "ocr_fields":    dict,           # All extracted RC fields
          "confidence":    float,          # Average OCR confidence
          "match_result":  str,            # VERIFIED | MISMATCH | LOW_CONFIDENCE | PENDING_API
          "matched_fields":    list,
          "mismatched_fields": list,
          "fraud_flagged": bool,
          "message":       str,            # Human-readable status message
        }
    """
    image_bytes = await _read_image(rc_image)
    mime_type   = rc_image.content_type or "image/jpeg"

    # Parse optional api_data
    api_payload: dict = {}
    if api_data:
        import json
        try:
            api_payload = json.loads(api_data)
        except json.JSONDecodeError:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "api_data must be valid JSON.")

    # ── Run OCR ───────────────────────────────────────────────────────────────
    logger.info("[RC OCR] Starting for user=%s", user.id)
    try:
        ocr_result = run_rc_ocr(image_bytes)
    except Exception as e:
        logger.error("[RC OCR] Pipeline error: %s", e, exc_info=True)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, f"OCR pipeline failed: {e}")

    ocr_fields = ocr_result.get("ocr_fields", {})
    confidence = ocr_result.get("confidence", 0.0)
    raw_text   = ocr_result.get("raw_text", "")

    # ── Cross-check ───────────────────────────────────────────────────────────
    verify = verify_rc_against_api(ocr_fields, api_payload, confidence)
    match_result      = verify["match_result"]
    matched_fields    = verify["matched_fields"]
    mismatched_fields = verify["mismatched_fields"]

    # ── Store in DB ───────────────────────────────────────────────────────────
    job_id = uuid.uuid4().hex
    # Merge vehicle_client_id into api_data storage so we can trace it back
    stored_api_data: Optional[dict] = dict(api_payload) if api_payload else None
    if vehicle_client_id:
        stored_api_data = stored_api_data or {}
        stored_api_data["_vehicle_client_id"] = vehicle_client_id

    rc_ocr_row = VehicleRcOcr(
        user_id          = user.id,
        job_id           = job_id,
        image_data       = image_bytes,
        image_mime       = mime_type,
        ocr_fields       = ocr_fields,
        raw_ocr_text     = raw_text[:8000] if raw_text else None,  # cap for DB
        confidence       = confidence,
        api_data         = stored_api_data,
        match_result     = match_result,
        matched_fields   = matched_fields,
        mismatched_fields= mismatched_fields,
    )
    db.add(rc_ocr_row)
    db.flush()  # get auto-increment id

    # ── Fraud flag ────────────────────────────────────────────────────────────
    fraud_flagged = False
    if match_result == "MISMATCH":
        flag = FraudFlag(
            user_id        = user.id,
            rc_ocr_id      = rc_ocr_row.id,
            flag_type      = "RC_MISMATCH",
            confidence     = confidence,
            mismatch_detail= {
                "ocr_fields":        ocr_fields,
                "api_data":          api_payload,
                "mismatched_fields": mismatched_fields,
                "detail":            verify["detail"],
            },
        )
        db.add(flag)
        fraud_flagged = True
        logger.warning("[RC OCR] FRAUD FLAG raised for user=%s confidence=%.3f", user.id, confidence)

    db.commit()

    # ── Message ───────────────────────────────────────────────────────────────
    messages = {
        "VERIFIED":       "RC verified successfully. At least one key field matches the provided data.",
        "MISMATCH":       (
            "⚠️ The RC document fields do not match the provided data. "
            "We have flagged this for review. If you believe this is an error, "
            "please re-upload a clearer image of your RC certificate."
        ),
        "LOW_CONFIDENCE": (
            "The RC image quality is too low for reliable verification. "
            "Please re-upload a clearer, well-lit photo of your RC certificate."
        ),
        "PENDING_API":    "RC OCR complete. Verification against the RC database is pending (API not yet connected).",
    }

    return {
        "rc_ocr_id":          rc_ocr_row.id,
        "job_id":             job_id,
        "ocr_fields":         ocr_fields,
        "confidence":         round(confidence, 4),
        "ocr_method":         ocr_result.get("method", "unknown"),
        "match_result":       match_result,
        "matched_fields":     matched_fields,
        "mismatched_fields":  mismatched_fields,
        "verification_detail":verify.get("detail", {}),
        "fraud_flagged":      fraud_flagged,
        "message":            messages.get(match_result, "Verification complete."),
    }


# ── Step 2: Plate OCR during damage assessment ────────────────────────────────

@router.post("/plate")
async def plate_ocr_upload(
    vehicle_image: UploadFile = File(..., description="Vehicle photo (front/rear showing number plate)"),
    job_id: str = Query(..., description="Damage assessment job_id or vehicle client_id"),
    expected_plate: Optional[str] = Query(None, description="User-provided plate to cross-check against (overrides RC OCR lookup)"),
    db: DBSession  = Depends(get_db),
    user: User     = Depends(current_user),
):
    """
    Detect and read the number plate from a vehicle damage assessment image.

    Runs automatically when images are uploaded for damage detection.
    Cross-checks the detected plate against the user's stored RC OCR registration number.

    Returns:
        {
          "plate_ocr_id":       int,
          "detections":         list,
          "best_plate":         str,
          "best_confidence":    float,
          "valid_format":       bool,
          "cross_check":        {status, expected, detected, similarity},
          "message":            str,
        }
    """
    image_bytes = await _read_image(vehicle_image)

    logger.info("[Plate OCR] job_id=%s user=%s", job_id, user.id)
    try:
        plate_result = run_plate_ocr(image_bytes)
    except Exception as e:
        logger.error("[Plate OCR] Pipeline error: %s", e, exc_info=True)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, f"Plate OCR failed: {e}")

    # ── Cross-check: prefer user-provided plate, fall back to RC OCR ─────────
    detected = plate_result.get("best_plate", "")
    if expected_plate:
        # Direct comparison against what the user typed during registration
        cross_check = verify_plate_against_text(detected, expected_plate)
    else:
        # Legacy: compare against the reg number extracted from RC OCR scan
        latest_rc = (
            db.query(VehicleRcOcr)
            .filter(VehicleRcOcr.user_id == user.id)
            .order_by(VehicleRcOcr.created_at.desc())
            .first()
        )
        rc_fields   = latest_rc.ocr_fields if latest_rc else {}
        cross_check = verify_plate_against_rc(detected, rc_fields)
    status_code = cross_check["status"]  # MATCH | MISMATCH | NO_RC | SKIPPED

    # ── Store result ──────────────────────────────────────────────────────────
    # Store the best detected plate crop image bytes if available
    # (plate_result doesn't include crop bytes — store None)
    row = PlateOcrResult(
        job_id             = job_id,
        user_id            = user.id,
        image_data         = None,   # could store full image or crop in future
        detections         = plate_result.get("detections", []),
        best_plate         = plate_result.get("best_plate"),
        best_confidence    = plate_result.get("best_confidence"),
        valid_format       = plate_result.get("valid_format"),
        cross_check_status = status_code,
        expected_plate     = cross_check.get("expected"),
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    message = {
        "MATCH":       f"✓ Plate {plate_result.get('best_plate')} matches the registered plate.",
        "MISMATCH":    f"⚠️ Detected plate {plate_result.get('best_plate')} does not match the registered plate {cross_check.get('expected')}.",
        "NO_RC":       "No prior RC verification found. Plate stored but cross-check skipped.",
        "SKIPPED":     "No plate detected in the uploaded image.",
        "PENDING_API": "Plate detected. Cross-check pending RC API connection.",
    }.get(status_code, "Plate OCR complete.")

    return {
        "plate_ocr_id":    row.id,
        "job_id":          job_id,
        "detections":      plate_result.get("detections", []),
        "best_plate":      plate_result.get("best_plate", ""),
        "best_confidence": plate_result.get("best_confidence", 0.0),
        "valid_format":    plate_result.get("valid_format", False),
        "num_detections":  plate_result.get("num_detections", 0),
        "cross_check":     cross_check,
        "message":         message,
    }


# ── Chassis OCR ───────────────────────────────────────────────────────────────

@router.post("/chassis")
async def chassis_ocr_upload(
    chassis_image: UploadFile = File(..., description="Photo of chassis stamp / underbody / engine bay"),
    db: DBSession  = Depends(get_db),
    user: User     = Depends(current_user),
):
    """
    Run chassis number OCR on a photo of a VIN/chassis stamp.

    Detected chassis number is cross-checked against the user's RC OCR chassisNumber.

    Returns raw detections — future work: store in a chassis_ocr_results table.
    """
    image_bytes = await _read_image(chassis_image)

    logger.info("[Chassis OCR] user=%s", user.id)
    try:
        result = run_chassis_ocr(image_bytes)
    except Exception as e:
        logger.error("[Chassis OCR] Pipeline error: %s", e, exc_info=True)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, f"Chassis OCR failed: {e}")

    # Cross-check against RC OCR
    latest_rc    = (
        db.query(VehicleRcOcr)
        .filter(VehicleRcOcr.user_id == user.id)
        .order_by(VehicleRcOcr.created_at.desc())
        .first()
    )
    rc_chassis = (latest_rc.ocr_fields or {}).get("chassisNumber", "") if latest_rc else ""
    detected   = result.get("best_chassis", "")

    from ..services.ocr_service import _fuzzy_ratio, FUZZY_MATCH_THRESHOLD as FMT
    sim    = _fuzzy_ratio(detected, rc_chassis) if (detected and rc_chassis) else 0.0
    c_status = "MATCH" if sim >= FMT else ("MISMATCH" if (detected and rc_chassis) else "NO_RC")

    return {
        "detections":      result.get("detections", []),
        "best_chassis":    detected,
        "best_confidence": result.get("best_confidence", 0.0),
        "valid_vin":       result.get("valid_format", False),
        "num_detections":  result.get("num_detections", 0),
        "cross_check": {
            "status":    c_status,
            "detected":  detected,
            "expected":  rc_chassis,
            "similarity": round(sim, 3),
        },
    }


# ── User RC status ────────────────────────────────────────────────────────────

@router.get("/rc/status")
def get_rc_status(
    db: DBSession = Depends(get_db),
    user: User    = Depends(current_user),
):
    """Return the latest RC OCR verification status for the current user."""
    latest = (
        db.query(VehicleRcOcr)
        .filter(VehicleRcOcr.user_id == user.id)
        .order_by(VehicleRcOcr.created_at.desc())
        .first()
    )
    if not latest:
        return {"status": "NO_RC_UPLOADED", "message": "No RC has been uploaded yet."}

    fraud = (
        db.query(FraudFlag)
        .filter(FraudFlag.rc_ocr_id == latest.id)
        .first()
    )

    return {
        "rc_ocr_id":       latest.id,
        "job_id":          latest.job_id,
        "match_result":    latest.match_result,
        "confidence":      latest.confidence,
        "matched_fields":  latest.matched_fields,
        "mismatched_fields": latest.mismatched_fields,
        "ocr_fields":      latest.ocr_fields,
        "fraud_flag": {
            "flagged":  fraud is not None,
            "status":   fraud.status if fraud else None,
            "flag_type":fraud.flag_type if fraud else None,
        },
        "created_at": latest.created_at.isoformat() if latest.created_at else None,
    }


# ── Admin: fraud flags ────────────────────────────────────────────────────────

class FraudFlagUpdate(BaseModel):
    status:     str             # REVIEWED | CLEARED | CONFIRMED
    admin_note: Optional[str]   = None


@router.get("/admin/fraud-flags", tags=["admin"])
def list_fraud_flags(
    flag_type: Optional[str] = None,
    flag_status: Optional[str] = None,
    db: DBSession   = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Admin: list all fraud flags (optionally filter by type or status)."""
    q = db.query(FraudFlag)
    if flag_type:
        q = q.filter(FraudFlag.flag_type == flag_type)
    if flag_status:
        q = q.filter(FraudFlag.status == flag_status)
    flags = q.order_by(FraudFlag.created_at.desc()).all()

    return {
        "total": len(flags),
        "flags": [
            {
                "id":              f.id,
                "user_id":         f.user_id,
                "flag_type":       f.flag_type,
                "confidence":      f.confidence,
                "status":          f.status,
                "admin_note":      f.admin_note,
                "mismatch_detail": f.mismatch_detail,
                "rc_ocr_id":       f.rc_ocr_id,
                "created_at":      f.created_at.isoformat() if f.created_at else None,
                "reviewed_at":     f.reviewed_at.isoformat() if f.reviewed_at else None,
            }
            for f in flags
        ],
    }


@router.patch("/admin/fraud-flags/{flag_id}", tags=["admin"])
def update_fraud_flag(
    flag_id: int,
    body: FraudFlagUpdate,
    db: DBSession     = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Admin: update a fraud flag's status (REVIEWED | CLEARED | CONFIRMED)."""
    valid_statuses = {"OPEN", "REVIEWED", "CLEARED", "CONFIRMED"}
    if body.status not in valid_statuses:
        raise HTTPException(status.HTTP_400_BAD_REQUEST,
                            f"status must be one of {valid_statuses}")

    flag = db.get(FraudFlag, flag_id)
    if not flag:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Fraud flag not found")

    flag.status      = body.status
    flag.admin_note  = body.admin_note
    flag.reviewed_at = _now()
    db.commit()

    return {"ok": True, "flag_id": flag_id, "new_status": body.status}


# ── Admin: RC OCR records ─────────────────────────────────────────────────────

@router.get("/admin/rc-records", tags=["admin"])
def list_rc_records(
    match_result: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
    db: DBSession     = Depends(get_db),
    admin: AdminUsers = Depends(current_admin),
):
    """Admin: list RC OCR records (with optional filter by match_result)."""
    q = db.query(VehicleRcOcr)
    if match_result:
        q = q.filter(VehicleRcOcr.match_result == match_result)
    total  = q.count()
    rows   = q.order_by(VehicleRcOcr.created_at.desc()).offset(offset).limit(limit).all()

    return {
        "total": total,
        "records": [
            {
                "id":                row.id,
                "user_id":           row.user_id,
                "job_id":            row.job_id,
                "match_result":      row.match_result,
                "confidence":        row.confidence,
                "matched_fields":    row.matched_fields,
                "mismatched_fields": row.mismatched_fields,
                "ocr_fields":        row.ocr_fields,
                "created_at":        row.created_at.isoformat() if row.created_at else None,
            }
            for row in rows
        ],
    }
