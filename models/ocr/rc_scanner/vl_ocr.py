"""
vl_ocr.py — PaddleOCR-VL via mlx-vlm: Apple Silicon-native VLM OCR backend.

Uses mlx-community/PaddleOCR-VL-1.5-5bit running natively on Apple Silicon
Metal GPU / Neural Engine.  Far more accurate than EasyOCR on noisy/rotated RC scans.

The VLM reads the whole document and outputs plain structured text, e.g.:
    "PB28J1436
     CH. NO. MD626AK47P1K08757
     E. NO.  B4K1007275
     BALI RAM"

We parse this text with label-aware regex rather than expecting JSON.

Usage
-----
    from ocr.models.rc_scanner.vl_ocr import run_vl_ocr

    fields = run_vl_ocr("/path/to/rc.jpg")
    # → {"registrationNumber": "PB28J1436", "owner": "MOHD AKHTER", ...}
    # Returns None  → mlx-vlm not installed, use EasyOCR fallback
    # Returns {}    → inference error, caller falls through to EasyOCR
"""

from __future__ import annotations

import logging
import re
import time
from typing import Optional

logger = logging.getLogger(__name__)

# ── Model ──────────────────────────────────────────────────────────────────────
_MODEL_ID   = "mlx-community/PaddleOCR-VL-1.5-5bit"
_MAX_TOKENS = 800       # Raised so chassis/engine fields near bottom of RC are included

# ── Singleton ─────────────────────────────────────────────────────────────────
_model     = None
_processor = None
_config    = None
_available = None


def _is_mlx_available() -> bool:
    global _available
    if _available is not None:
        return _available
    try:
        import mlx_vlm  # noqa: F401
        _available = True
    except ImportError:
        logger.warning("[VL-OCR] mlx-vlm not installed — falling back to EasyOCR.")
        _available = False
    return _available


def _load_model():
    global _model, _processor, _config
    if _model is not None:
        return _model, _processor, _config
    from mlx_vlm import load
    from mlx_vlm.utils import load_config
    print(f"   [VL-OCR] Loading {_MODEL_ID} ...", flush=True)
    print(f"   [VL-OCR] (First run downloads ~2–3 GB if not cached)", flush=True)
    t0 = time.time()
    _model, _processor = load(_MODEL_ID)
    _config = load_config(_MODEL_ID)
    print(f"   [VL-OCR] Model ready in {time.time()-t0:.1f}s", flush=True)
    return _model, _processor, _config


# ── Prompts ───────────────────────────────────────────────────────────────────
_RC_PROMPT = (
    "Read this Indian vehicle Registration Certificate (RC) document carefully. "
    "Transcribe ALL visible text exactly as it appears, "
    "including all numbers, names, codes and dates."
)

_RC_PROMPT_FOCUSED = (
    "Focus on the lower portion of this Indian vehicle RC document. "
    "Write out: the Chassis Number, Engine/Motor Number, and Owner's full name. "
    "Write each on its own line."
)


# ── Compiled regex patterns ───────────────────────────────────────────────────
# NOTE: these use regular string literals (not raw) so \s, \d, \. work correctly.
#       Equivalent raw-string form would be r"..." with SINGLE backslash.

_LABEL_PATTERNS = {
    "registrationNumber": [
        re.compile(r"Regn?\.?\s*Num(?:ber)?",       re.IGNORECASE),
        re.compile(r"Reg(?:n|istration)?\.?\s*No\.?",re.IGNORECASE),
        re.compile(r"Registration\s+Number",          re.IGNORECASE),
        re.compile(r"Reg\.?\s*Number",                re.IGNORECASE),
        re.compile(r"Regn?\.?\s*:\s*",               re.IGNORECASE),
    ],
    "chassisNumber": [
        re.compile(r"Chassis\s+Num(?:ber)?",         re.IGNORECASE),
        re.compile(r"CHL?\.?\s*NO\.?",               re.IGNORECASE),  # CH. NO. and CHL NO.
        re.compile(r"Chasis\s+No",                   re.IGNORECASE),
    ],
    "engineNumber": [
        re.compile(r"Engine\s*/\s*Motor\s+Num(?:ber)?", re.IGNORECASE),
        re.compile(r"Engine\s+Num(?:ber)?",          re.IGNORECASE),
        re.compile(r"E\.?\s*NO\.?",                  re.IGNORECASE),
        re.compile(r"Motor\s+No",                    re.IGNORECASE),
    ],
    "owner": [
        re.compile(r"Owner\s+Name",                  re.IGNORECASE),
        re.compile(r"Name\s+of\s+Owner",             re.IGNORECASE),
        re.compile(r"Name\s*:",                      re.IGNORECASE),
        re.compile(r"Owner\s*:",                     re.IGNORECASE),
    ],
    "fuelType": [
        re.compile(r"Fuel\s+Type",                   re.IGNORECASE),
        re.compile(r"Fuel\s*:",                      re.IGNORECASE),
        re.compile(r"Propulsion",                    re.IGNORECASE),
    ],
    "makerDescription": [
        re.compile(r"Maker\s*(?:/\s*Model)?",        re.IGNORECASE),
        re.compile(r"Make\s+(?:of\s+)?(?:Vehicle)?", re.IGNORECASE),
        re.compile(r"Manufacturer",                  re.IGNORECASE),
        re.compile(r"Vehicle\s+Make",                re.IGNORECASE),
    ],
    "makerModel": [
        re.compile(r"\bModel\b",                     re.IGNORECASE),
        re.compile(r"\bVariant\b",                   re.IGNORECASE),
    ],
    "registeredDate": [
        re.compile(r"Date\s+of\s+Regn\.?",          re.IGNORECASE),
        re.compile(r"Date\s+of\s+Registration",      re.IGNORECASE),
        re.compile(r"Reg(?:n)?\.?\s*Date",           re.IGNORECASE),
        re.compile(r"REGO?\.?\s*DATE",               re.IGNORECASE),  # REGO. DATE
        re.compile(r"REGD?\.?\s*DATE",               re.IGNORECASE),  # REGD. DATE
        re.compile(r"REGD?\.?\s*:",                  re.IGNORECASE),  # REGD.:
    ],
    "validUpto": [
        re.compile(r"Regn?\.?\s+Validity",           re.IGNORECASE),
        re.compile(r"Valid(?:ity)?\s+Upto?",         re.IGNORECASE),
        re.compile(r"Registration\s+Upto?",          re.IGNORECASE),
    ],
}

# Canonical fuel keywords → value
# Includes common OCR noise variants
_FUEL_MAP = {
    "PETROL":       "PETROL",
    "FETROL":       "PETROL",    # VLM OCR noise
    "PETRL":        "PETROL",
    "DIESEL":       "DIESEL",
    "DEISEL":       "DIESEL",    # OCR noise
    "CNG":          "CNG",
    "ELECTRIC":     "ELECTRIC",
    "EV":           "ELECTRIC",
    "HYBRID":       "HYBRID",
    "LPG":          "LPG",
    "BHARAT STAGE": "PETROL",    # "BHARAT STAGE VI" on RC = petrol/diesel
    "BS VI":        "PETROL",
    "BS IV":        "PETROL",
    "BS-VI":        "PETROL",
    "BS-IV":        "PETROL",
}
_CANONICAL_FUELS = set(_FUEL_MAP.values())

# Indian registration number: state(2) + district(2) + series(1-3) + number(2-4)
_REG_PAT = re.compile(r'\b([A-Z]{2}\d{2}[A-Z]{1,3}\d{2,4})\b')

# Chassis: must start with 2+ letters, 8-20 total alphanumeric
_CHASSIS_PAT = re.compile(r'\b([A-Z]{2,}[A-Z0-9]{6,18})\b')

# Date DD-MM-YYYY or DD/MM/YYYY
_DATE_PAT = re.compile(r'\b(\d{2}[-/]\d{2}[-/]\d{4})\b')

# Lines that start with a compact prefix (E. NO., CH. NO., REGD. DATE …)
_PREFIX_MAP = [
    (re.compile(r'E\.?\s*NO\.?\s*:?\s*',      re.IGNORECASE), 'engineNumber'),
    (re.compile(r'CHL?\.?\s*NO\.?\s*:?\s*',   re.IGNORECASE), 'chassisNumber'),
    (re.compile(r'REGO?\.?\s*DATE\s*:?\s*',   re.IGNORECASE), 'registeredDate'),
    (re.compile(r'REGD?\.?\s*DATE\s*:?\s*',   re.IGNORECASE), 'registeredDate'),
    (re.compile(r'REGD?\.?\s*:\s*',            re.IGNORECASE), 'registeredDate'),
]

# Words that indicate a text segment is a label, not a person/value
_LABEL_WORDS = {
    "number", "name", "address", "date", "type", "validity",
    "chassis", "engine", "owner", "fuel", "maker", "model",
    "issued", "regn", "registration", "son", "wife", "daughter",
    "certificate", "union", "vehicle", "punjab", "state", "national",
    "transport", "non", "serial", "variant", "fitness", "permit",
}

# Values that should always be discarded
_INVALID_VALS = {
    "none", "null", "n/a", "na", "not found", "",
    "serial", "serial 1", "serial no",
    "owner", "chassis", "engine", "fuel", "model", "used",
    "date", "validity", "type", "name", "number",
}


# ── Helpers ───────────────────────────────────────────────────────────────────

def _looks_like_label(text: str) -> bool:
    """True if text is likely a form field label, not a value."""
    words = set(text.lower().split())
    return bool(words & _LABEL_WORDS) and len(text) < 55


def _extract_value_after_label(text: str, compiled_patterns: list) -> str:
    """Search for a label pattern and return the value that follows it."""
    for pat in compiled_patterns:
        m = pat.search(text)
        if not m:
            continue
        after = text[m.end():]
        # Try same-line value (after colon/dash/space)
        line_rest = re.match(r'[\s:–\-]+([^\n]{2,60})', after)
        if line_rest:
            val = line_rest.group(1).strip()
            if not _looks_like_label(val):
                return val
        # Try next non-empty line
        for line in after.splitlines():
            val = line.strip()
            if val and len(val) >= 2 and not _looks_like_label(val):
                return val
        break
    return ""


def _scan_fuel(raw_text: str) -> str:
    """Keyword-scan raw_text for any known fuel type. Returns canonical name or ''."""
    upper = raw_text.upper()
    for kw, canonical in _FUEL_MAP.items():
        if kw in upper:
            return canonical
    return ""


def _scan_owner(raw_text: str) -> str:
    """
    Heuristic: look for lines that look like a person's full name.
    Person name lines: 2-4 words, each word is 2+ uppercase letters,
    no digits, not a known label word.
    """
    name_word = re.compile(r'^[A-Z][A-Z]+$')   # all uppercase, 2+ chars
    for line in raw_text.splitlines():
        line = line.strip()
        # Skip very short or very long lines
        if len(line) < 4 or len(line) > 60:
            continue
        words = line.split()
        if not (2 <= len(words) <= 4):
            continue
        if not all(name_word.match(w) for w in words):
            continue
        if set(w.lower() for w in words) & _LABEL_WORDS:
            continue
        # Also skip if it looks like a reg number (has digits)
        if any(c.isdigit() for c in line):
            continue
        return line
    return ""


# ── Parser ────────────────────────────────────────────────────────────────────

def parse_vl_text(raw_text: str) -> dict:
    """Parse VLM plain-text output into RC field dict."""
    fields: dict = {}

    # Pass 1 — prefix-line scanning: E. NO., CH. NO., REGD. DATE …
    for line in raw_text.splitlines():
        ls = line.strip()
        for prefix_re, field_key in _PREFIX_MAP:
            m = prefix_re.match(ls)
            if m and field_key not in fields:
                val = ls[m.end():].strip()
                val = re.sub(r'[\s"\'\\:,]+$', '', val).strip()
                if val and len(val) >= 2:
                    fields[field_key] = val
                    break

    # Pass 2 — label-pattern matching
    for field, patterns in _LABEL_PATTERNS.items():
        if field in fields:
            continue
        val = _extract_value_after_label(raw_text, patterns)
        if val:
            fields[field] = val

    # Pass 3 — direct regex for registration number
    if not fields.get("registrationNumber"):
        m = _REG_PAT.search(raw_text)
        if m:
            fields["registrationNumber"] = m.group(1)

    # Pass 4 — fuel keyword scan
    # Run if fuelType is missing OR if it's not a canonical fuel value
    current_fuel = fields.get("fuelType", "")
    if not current_fuel or current_fuel.upper() not in _CANONICAL_FUELS:
        fuel = _scan_fuel(raw_text)
        if fuel:
            fields["fuelType"] = fuel

    # Pass 5 — date extraction
    dates = _DATE_PAT.findall(raw_text)
    if dates and not fields.get("registeredDate"):
        fields["registeredDate"] = dates[0]
    if len(dates) >= 2 and not fields.get("validUpto"):
        fields["validUpto"] = dates[1]

    # Pass 6 — owner heuristic scan if label matching missed it
    if not fields.get("owner"):
        name = _scan_owner(raw_text)
        if name:
            fields["owner"] = name

    # Pass 7 — validate and clean
    cleaned = {}
    for k, v in fields.items():
        v = v.strip().strip('"').strip("'")
        v = re.sub(r'["\'\\:,]+$', '', v).strip()

        # Registration: validate against pattern
        if k == "registrationNumber":
            reg_m = _REG_PAT.search(v.upper())
            v = reg_m.group(1) if reg_m else ""

        # Chassis: must start with 2+ letters, 8+ total chars
        if k == "chassisNumber":
            ch_m = re.search(r'[A-Z]{2,}[A-Z0-9]{6,}', v.upper())
            v = ch_m.group(0) if ch_m else v

        # Fuel: final canonical mapping
        if k == "fuelType":
            v = _FUEL_MAP.get(v.upper(), v.upper())
            if v not in _CANONICAL_FUELS:
                v = _scan_fuel(v) or ""   # last resort: scan the value itself

        if v and v.lower() not in _INVALID_VALS:
            cleaned[k] = v

    return cleaned


# ── Inference ─────────────────────────────────────────────────────────────────

def _run_generate(model, processor, config, prompt_text: str,
                  image_path: str, max_tokens: int) -> str:
    """One VLM inference pass → raw text string."""
    from mlx_vlm import generate

    try:
        from mlx_vlm.prompt_utils import apply_chat_template
        prompt = apply_chat_template(processor, config, prompt_text, num_images=1)
    except Exception:
        prompt = prompt_text

    result = generate(
        model, processor, prompt,
        image=image_path,
        max_tokens=max_tokens,
        verbose=False,
    )
    return result.text if hasattr(result, "text") else str(result)


def run_vl_ocr(image_path: str) -> Optional[dict]:
    """Run PaddleOCR-VL on *image_path* → RC field dict.

    Two-pass strategy:
      Pass 1 — Full transcription (800 tokens).
      Pass 2 — Focused chassis/engine/owner prompt (300 tokens) when pass 1 misses them.

    Returns:
        None   → mlx-vlm not installed (caller: use EasyOCR)
        {}     → inference error (caller: use EasyOCR)
        dict   → extracted fields
    """
    if not _is_mlx_available():
        return None

    try:
        model, processor, config = _load_model()

        # ── Pass 1: full transcription ────────────────────────────────────────
        t0 = time.time()
        raw1 = _run_generate(model, processor, config, _RC_PROMPT, image_path, _MAX_TOKENS)
        print(f"   [VL-OCR] Pass 1 in {time.time()-t0:.1f}s ({len(raw1)} chars): {raw1[:120]!r}",
              flush=True)

        fields = parse_vl_text(raw1)

        # ── Pass 2: focused if chassis/engine/owner missing ───────────────────
        missing = (not fields.get("chassisNumber") or
                   not fields.get("engineNumber") or
                   not fields.get("owner"))
        if missing:
            print("   [VL-OCR] Some fields missing — running focused pass 2...", flush=True)
            t0 = time.time()
            raw2 = _run_generate(model, processor, config,
                                  _RC_PROMPT_FOCUSED, image_path, 300)
            print(f"   [VL-OCR] Pass 2 in {time.time()-t0:.1f}s ({len(raw2)} chars): {raw2[:120]!r}",
                  flush=True)

            fields2 = parse_vl_text(raw2)
            for k, v in fields2.items():
                if not fields.get(k) and v:
                    fields[k] = v
                    print(f"   [VL-OCR] Pass 2 filled {k}: {v}", flush=True)

        print(f"   [VL-OCR] Final {len(fields)} fields: {list(fields.keys())}", flush=True)
        return fields

    except Exception as exc:
        logger.error("[VL-OCR] Inference failed: %s", exc, exc_info=True)
        print(f"   [VL-OCR] ERROR: {exc}", flush=True)
        return {}
