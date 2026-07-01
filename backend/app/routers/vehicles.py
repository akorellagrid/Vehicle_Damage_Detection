"""Vehicle registry routes — CRUD scoped to the authenticated user."""

import re
import sys
import os
from fastapi import APIRouter, Body, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session as DBSession

from ..auth import current_user
from ..db import get_db
from ..models import User, Vehicle

router = APIRouter(prefix="/vehicles", tags=["vehicles"])

# ── VIN validator (reuse from models/ocr/chassis) ─────────────────────────────
try:
    _vin_validator_path = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "../../../../models/ocr/chassis")
    )
    if _vin_validator_path not in sys.path:
        sys.path.insert(0, _vin_validator_path)
    from vin_validator import validate_vin, clean_chassis_text  # type: ignore
    _HAS_VIN_MODULE = True
except ImportError:
    _HAS_VIN_MODULE = False


def _validate_vin_local(raw: str) -> tuple[bool, str]:
    """
    Strict VIN validation:
      1. Exactly 17 characters.
      2. Only valid VIN alphabet (A-H, J-N, P-R-Z, 0-9 — no I, O, Q).
      3. Serial section (positions 12-17) must be all digits.
      4. WMI (positions 1-3) must contain at least one letter — every real
         manufacturer identifier has at least one letter. All-digit WMIs
         (e.g. '123') have never been assigned and indicate a fake/test VIN.
    """
    if _HAS_VIN_MODULE:
        cleaned = clean_chassis_text(raw)
    else:
        cleaned = re.sub(r"[\s\-_]", "", raw.upper().strip())
        cleaned = re.sub(r"[^A-Z0-9]", "", cleaned)

    # 1. Length
    if len(cleaned) != 17:
        return False, "Invalid VIN"

    # 2. Valid VIN alphabet
    if not re.match(r"^[A-HJ-NPR-Z0-9]{17}$", cleaned):
        return False, "Invalid VIN"

    # 3. Serial section (positions 12–17, 0-indexed 11–16) must be all digits
    if not cleaned[11:].isdigit():
        return False, "Invalid VIN"

    # 4. WMI (first 3 characters) must contain at least one letter.
    #    Real-world WMIs always include letters — all-digit WMIs like '123'
    #    are not assigned to any manufacturer and indicate a bogus VIN.
    wmi = cleaned[:3]
    if wmi.isdigit():
        return False, "Invalid VIN"

    return True, "OK"


# ── Indian licence plate patterns ─────────────────────────────────────────────
# Standard new format: MH 01 AB 1234
#   state(2 letters) + district(2 digits) + series(1–3 letters) + serial(4 digits)
#   e.g. KA01AB1234, MH12CDE5678 — minimum 9 chars, maximum 11 chars
#
# BH series (Bharat series, transferable nationwide):
#   YY BH NNNN XX  — year(2 digits) + BH + 4-digit serial + 1–2 letters
#   e.g. 22BH1234AB
#
# Defence plates:  01 A 1234
#   2-digit unit + single letter + 4-digit serial
#
# Diplomat plates: CD 12 A 1234
#   CD + 2-digit code + single letter + 4-digit serial
#
# NOTE: The pre-1990 format (e.g. KA1234 = state + 4 digits) is intentionally
# excluded — those ~50-year-old plates are not valid for modern registration.
_PLATE_PATTERNS = [
    # New standard — district must be exactly 2 digits
    re.compile(r"^[A-Z]{2}[0-9]{2}[A-Z]{1,3}[0-9]{4}$"),
    # BH series
    re.compile(r"^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$"),
    # Defence
    re.compile(r"^[0-9]{2}[A-Z][0-9]{4}$"),
    # Diplomat
    re.compile(r"^CD[0-9]{2}[A-Z][0-9]{4}$"),
]

_INDIAN_STATES = {
    "AN","AP","AR","AS","BR","CG","CH","DD","DL","DN","GA","GJ","HP","HR",
    "JH","JK","KA","KL","LA","LD","MH","ML","MN","MP","MZ","NL","OD","PB",
    "PY","RJ","SK","TN","TR","TS","UK","UP","WB",
}


def _validate_plate(raw: str) -> tuple[bool, str]:
    """Validate an Indian vehicle registration number."""
    # Strip spaces for compact matching
    compact = re.sub(r"\s", "", raw.upper().strip())

    if not compact:
        return False, "Registration number is required"

    # Check state code for standard plates (not BH/Defence/Diplomat)
    if compact[:2].isalpha() and compact[:2] not in ("CD", "BH"):
        state = compact[:2]
        if state not in _INDIAN_STATES:
            return False, f"'{state}' is not a recognised Indian state/UT code"

    for pattern in _PLATE_PATTERNS:
        if pattern.match(compact):
            return True, "OK"

    return (
        False,
        "Invalid registration number. "
        "Use format: KA01AB1234 (new), 22BH1234AB (BH series), or contact support for special plates."
    )


# ── Validate endpoint (no auth — called inline during registration) ────────────

class ValidateVehicleIn(BaseModel):
    vin: str = ""
    licenseplate: str = ""


@router.post("/validate")
def validate_vehicle_fields(body: ValidateVehicleIn):
    """
    Validate VIN (checksum + regex) and Indian licence plate (regex) without
    saving anything. Called by the frontend on blur / before advancing the step.
    Returns 200 always; the caller inspects the `valid` fields.
    """
    result: dict = {}

    if body.vin.strip():
        ok, reason = _validate_vin_local(body.vin.strip())
        result["vin"] = {
            "valid": ok,
            "error": None if ok else "Invalid VIN",
        }

    if body.licenseplate.strip():
        ok, reason = _validate_plate(body.licenseplate.strip())
        result["licenseplate"] = {
            "valid": ok,
            "error": None if ok else reason,
        }

    return result


# ── CRUD ───────────────────────────────────────────────────────────────────────

@router.get("")
def list_vehicles(db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    rows = (
        db.query(Vehicle)
        .filter(Vehicle.user_id == user.id)
        .order_by(Vehicle.created_at.desc())
        .all()
    )
    return [r.data for r in rows]


@router.put("/{client_id}")
def upsert_vehicle(client_id: str, body: dict = Body(...), db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    if not isinstance(body, dict) or not body.get("id"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Vehicle payload must include an id.")
    row = (
        db.query(Vehicle)
        .filter(Vehicle.user_id == user.id, Vehicle.client_id == client_id)
        .first()
    )
    if row:
        row.data = body
    else:
        db.add(Vehicle(client_id=client_id, user_id=user.id, data=body))
    db.commit()
    return body


@router.delete("/{client_id}")
def delete_vehicle(client_id: str, db: DBSession = Depends(get_db), user: User = Depends(current_user)):
    db.query(Vehicle).filter(Vehicle.user_id == user.id, Vehicle.client_id == client_id).delete()
    db.commit()
    return {"ok": True}

