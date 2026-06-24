"""
Number plate text parser for Indian vehicle registration plates.

The parser handles both old (pre-2000) and new (BH-series) Indian plate
formats and returns a normalised string plus a validity flag.

Indian plate formats
--------------------
Standard state plate:  AA 00 AA 0000   (e.g. MH 12 AB 1234)
Old short plate:       AA 0 A 000      (e.g. DL 3 C 001)
BH-series plate:       00BH0000A       (e.g. 22BH1234A)
Army plate:            00 A 0000       (e.g. 01 A 2345)
"""

from __future__ import annotations

import re


# ── Regex patterns ─────────────────────────────────────────────────────────────

# Standard Indian plate:  2 letters + 1-2 digits + 1-3 letters + 4 digits
_STANDARD_PLATE = re.compile(
    r"^([A-Z]{2})\s*([0-9]{1,2})\s*([A-Z]{1,3})\s*([0-9]{4})$"
)

# BH-series (Bharat):  2 digits + BH + 4 digits + 1-2 letters
_BH_PLATE = re.compile(
    r"^([0-9]{2})\s*BH\s*([0-9]{4})\s*([A-Z]{1,2})$"
)

# Diplomat / army:  AA + 0000 + C + 000  (less strict)
_DIPLOMATIC = re.compile(
    r"^CD\s*[0-9]{2}\s*[A-Z]\s*[0-9]{4}$"
)


def clean_plate_text(raw: str) -> str:
    """Normalise raw OCR text for a number plate.

    Steps:
        1. Uppercase and strip whitespace.
        2. Replace common OCR mis-reads (0↔O, 1↔I, etc.) are *not* done here
           because the context (letter vs digit position) determines the
           correction; use :func:`parse_plate_text` for that.
        3. Remove all characters that cannot appear on a plate.

    Args:
        raw: Raw string from OCR.

    Returns:
        Cleaned string (may still contain spaces between segments).
    """
    text = raw.upper().strip()
    # Remove characters that are never on a plate
    text = re.sub(r"[^A-Z0-9\s]", "", text)
    # Collapse multiple spaces
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _fix_ocr_errors_standard(text: str) -> str:
    """Apply position-aware OCR error correction for standard plates.

    E.g. in the state-code segment only letters are valid, so '0' → 'O'.
    In the numeric segments only digits are valid, so 'O' → '0', 'I' → '1'.

    Args:
        text: Cleaned plate text without spaces (e.g. "MH12AB1234").

    Returns:
        Corrected text.
    """
    if len(text) < 6:
        return text

    # Try to match segments: [AA][00][AAA][0000]
    # We use a relaxed pattern to find the boundary
    m = re.match(
        r"^([A-Z0-9]{2})([A-Z0-9]{1,2})([A-Z0-9]{1,3})([A-Z0-9]{4})$", text
    )
    if not m:
        return text

    state = m.group(1)
    district = m.group(2)
    series = m.group(3)
    number = m.group(4)

    # State + series → letters only
    letter_map = {"0": "O", "1": "I", "5": "S", "8": "B"}
    digit_map = {"O": "0", "I": "1", "S": "5", "B": "8"}

    def to_letters(s: str) -> str:
        return "".join(letter_map.get(c, c) for c in s)

    def to_digits(s: str) -> str:
        return "".join(digit_map.get(c, c) for c in s)

    return to_letters(state) + to_digits(district) + to_letters(series) + to_digits(number)


def parse_plate_text(raw: str) -> dict:
    """Parse and validate a raw OCR plate string.

    Args:
        raw: Raw text as returned by PaddleOCR (may contain spaces, lower-case,
             punctuation artefacts, etc.).

    Returns:
        dict with keys:
            - ``plate_text``   (str)  – normalised plate string (no spaces)
            - ``valid_format`` (bool) – True if the format matches a known pattern
            - ``plate_type``   (str)  – one of "standard", "bh", "diplomatic", "unknown"
            - ``raw_text``     (str)  – original input
    """
    cleaned = clean_plate_text(raw)
    compact = cleaned.replace(" ", "")

    # Try OCR error correction
    compact_fixed = _fix_ocr_errors_standard(compact)

    for candidate in [compact_fixed, compact]:
        if _STANDARD_PLATE.match(candidate):
            return {
                "plate_text": candidate,
                "valid_format": True,
                "plate_type": "standard",
                "raw_text": raw,
            }

        if _BH_PLATE.match(candidate):
            return {
                "plate_text": candidate,
                "valid_format": True,
                "plate_type": "bh",
                "raw_text": raw,
            }

        if _DIPLOMATIC.match(candidate):
            return {
                "plate_text": candidate,
                "valid_format": True,
                "plate_type": "diplomatic",
                "raw_text": raw,
            }

    # No known format matched – still return the cleaned text
    return {
        "plate_text": compact_fixed if compact_fixed else compact,
        "valid_format": False,
        "plate_type": "unknown",
        "raw_text": raw,
    }
