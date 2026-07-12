"""
VIN / chassis number validation utilities.

A standard VIN (Vehicle Identification Number) is 17 characters long and
follows the ISO 3779 / FMVSS 115 specification:
  - Position  1–3 : WMI  (World Manufacturer Identifier)
  - Position  4–8 : VDS  (Vehicle Descriptor Section)
  - Position  9   : Check digit (0-9 or X) – used only for North American VINs
  - Position 10   : Model year
  - Position 11   : Plant code
  - Position 12-17: Sequential serial number

Indian market VINs are typically 17 characters and follow the same WMI / VDS /
VIS structure but **may not** carry the North American check digit.

References
----------
ISO 3779:2009 – Road vehicles – Vehicle identification number (VIN)
"""

from __future__ import annotations

import re

# Characters that are never valid in a VIN (to avoid confusion with 0/1)
_ILLEGAL_VIN_CHARS = set("IOQ")

# Only these characters are valid in a VIN
_VALID_VIN_CHARS = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$")

# Transliteration table for the North American check-digit calculation
_TRANSLITERATION: dict[str, int] = {
    "A": 1, "B": 2, "C": 3, "D": 4, "E": 5, "F": 6, "G": 7, "H": 8,
    "J": 1, "K": 2, "L": 3, "M": 4, "N": 5, "P": 7, "R": 9,
    "S": 2, "T": 3, "U": 4, "V": 5, "W": 6, "X": 7, "Y": 8, "Z": 9,
    **{str(d): d for d in range(10)},
}

# Position weights (1-indexed positions 1–17)
_POSITION_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2]


def clean_chassis_text(raw: str) -> str:
    """Normalise raw OCR chassis text for validation.

    Steps:
        1. Uppercase and strip whitespace.
        2. Remove all characters that cannot appear in a VIN.

    Args:
        raw: Raw string from OCR output.

    Returns:
        Cleaned chassis string (no spaces, uppercase, illegal chars removed).
    """
    text = raw.upper().strip()
    # Remove spaces and dashes (common OCR artefacts)
    text = re.sub(r"[\s\-_]", "", text)
    # Remove characters that are not valid VIN characters
    text = re.sub(r"[^A-Z0-9]", "", text)
    return text


def _check_digit(vin: str) -> str:
    """Compute the North American VIN check digit for position 9.

    Args:
        vin: A 17-character candidate VIN (positions 1–17).

    Returns:
        Expected check digit character ('0'–'9' or 'X').
    """
    total = 0
    for char, weight in zip(vin, _POSITION_WEIGHTS):
        value = _TRANSLITERATION.get(char)
        if value is None:
            raise ValueError(f"Invalid VIN character '{char}' in '{vin}'")
        total += value * weight
    remainder = total % 11
    return "X" if remainder == 10 else str(remainder)


def validate_vin(chassis: str) -> tuple[bool, str]:
    """Validate a chassis / VIN string.

    Validation steps (in order):
        1. Length must be exactly 17 characters.
        2. Characters must be from the valid VIN alphabet (no I, O, Q).
        3. Positions 12–17 (serial section) must be all digits.
        4. North American check-digit verification (position 9) is attempted
           but treated as a *warning* not a hard failure, because Indian VINs
           sometimes skip it.

    Args:
        chassis: Cleaned chassis string (output of :func:`clean_chassis_text`).

    Returns:
        Tuple of (is_valid: bool, reason: str).
        *reason* is "OK" on success or a short description of the failure.
    """
    if not chassis:
        return False, "Empty chassis string"

    if len(chassis) != 17:
        return False, f"Invalid length {len(chassis)} (expected 17)"

    if not _VALID_VIN_CHARS.match(chassis):
        illegal = [c for c in chassis if c in _ILLEGAL_VIN_CHARS]
        return False, f"Illegal characters found: {illegal}"

    # Serial section (positions 12-17, 0-indexed 11-16) must be numeric
    serial = chassis[11:]
    if not serial.isdigit():
        return False, f"Serial section '{serial}' must be all digits"

    # Attempt North American check digit – warn but don't fail
    try:
        expected = _check_digit(chassis)
        actual = chassis[8]
        checkdigit_ok = expected == actual
    except ValueError:
        checkdigit_ok = False

    if not checkdigit_ok:
        # Valid structure, but check digit mismatch (common for Indian VINs)
        return True, "OK (check digit mismatch – acceptable for Indian VINs)"

    return True, "OK"


def is_valid_chassis(raw: str) -> bool:
    """Convenience wrapper: return True if *raw* is a valid 17-char VIN.

    Args:
        raw: Raw chassis text (will be cleaned automatically).

    Returns:
        True if valid, False otherwise.
    """
    cleaned = clean_chassis_text(raw)
    valid, _ = validate_vin(cleaned)
    return valid
