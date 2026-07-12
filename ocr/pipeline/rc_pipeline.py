"""
RC Scanner Pipeline — PaddleOCR-VL-MLX primary, EasyOCR fallback.

Backend selection
-----------------
1. **PaddleOCR-VL via mlx-vlm** (primary):
   - Uses `mlx-community/PaddleOCR-VL-1.5-5bit` running natively on Apple Silicon Metal GPU.
   - Reads the whole document + structured prompt → extracts all RC fields as JSON.
   - Dramatically more accurate on noisy/rotated scans.
   - First run downloads ~2–3 GB of model weights (cached permanently after).

2. **EasyOCR** (fallback):
   - Used if mlx-vlm is not installed, or if the VLM call returns empty/fails.
   - 4-way rotation tournament to handle rotated images.
   - field_parser.py with fuzzy label matching.

Both paths return the same dict structure so all existing tests and
downstream code continue to work unchanged.
"""

from __future__ import annotations

import logging
import time
from pathlib import Path

import cv2
import numpy as np

from ocr.models.rc_scanner.field_parser import OCRLine
from ocr.models.rc_scanner.rc_parser import parse_rc_text

logger = logging.getLogger(__name__)

# ── EasyOCR singleton (fallback) ──────────────────────────────────────────────
_READER = None


def _get_reader():
    global _READER
    if _READER is None:
        import easyocr  # type: ignore
        print("   [RC] Loading EasyOCR fallback models...", flush=True)
        _READER = easyocr.Reader(["en"], gpu=False, verbose=False)
        print("   [RC] EasyOCR ready.", flush=True)
    return _READER


# ── Image preprocessing ───────────────────────────────────────────────────────

def _preprocess(image: np.ndarray, max_side: int = 960) -> np.ndarray:
    h, w = image.shape[:2]
    if max(h, w) > max_side:
        scale = max_side / max(h, w)
        image = cv2.resize(image, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    blur = cv2.GaussianBlur(image, (0, 0), 1.5)
    return cv2.addWeighted(image, 1.4, blur, -0.4, 0)


def _rotate(image: np.ndarray, degrees: int) -> np.ndarray:
    if degrees == 0:   return image
    if degrees == 90:  return cv2.rotate(image, cv2.ROTATE_90_CLOCKWISE)
    if degrees == 180: return cv2.rotate(image, cv2.ROTATE_180)
    if degrees == 270: return cv2.rotate(image, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return image


# ── EasyOCR orientation detection ────────────────────────────────────────────

def _ocr_score(raw_results: list) -> float:
    if not raw_results:
        return 0.0
    confs = [c for (_, _, c) in raw_results if c > 0.2]
    if not confs:
        return 0.0
    word_lines = sum(1 for (_, t, c) in raw_results if c > 0.3 and len(str(t).strip()) >= 3)
    return word_lines * float(np.mean(confs))


def _detect_and_correct_orientation(image: np.ndarray) -> tuple[np.ndarray, int]:
    """Try all 4 rotations at low-res, keep the best-scoring orientation."""
    reader = _get_reader()
    h, w = image.shape[:2]
    scale = min(320 / max(h, w), 1.0)
    small = cv2.resize(image, (int(w * scale), int(h * scale)))

    best_angle, best_score = 0, -1.0
    for angle in (0, 90, 180, 270):
        raw = reader.readtext(_rotate(small, angle), detail=1, paragraph=False)
        score = _ocr_score(raw)
        if score > best_score:
            best_score = score
            best_angle = angle

    return _rotate(image, best_angle), best_angle


def _run_easyocr(image: np.ndarray) -> tuple[list[OCRLine], float]:
    reader = _get_reader()
    raw = reader.readtext(image, detail=1, paragraph=False)
    lines, confs = [], []
    for (bbox, text, conf) in raw:
        text = str(text).strip()
        if text:
            lines.append(OCRLine(text=text, confidence=conf, bbox=bbox))
            confs.append(conf)
    avg_conf = float(np.mean(confs)) if confs else 0.0
    return lines, avg_conf


# ── VLM path ──────────────────────────────────────────────────────────────────

def _is_good_result(fields: dict) -> bool:
    """Return True if the VLM returned meaningful data (at least 2 non-empty fields)."""
    key_fields = ["registrationNumber", "chassisNumber", "engineNumber",
                  "owner", "fuelType", "makerDescription"]
    found = sum(1 for k in key_fields if fields.get(k, "").strip())
    return found >= 2


def _run_vl_pipeline(image_path: str, image: np.ndarray) -> tuple[dict, str, int]:
    """
    Try PaddleOCR-VL.

    Returns (fields_dict, backend_used, rotation_degrees).
    backend_used is "vlm" or "easyocr".
    """
    # Import here so failure is graceful
    try:
        from ocr.models.rc_scanner.vl_ocr import run_vl_ocr
    except ImportError:
        return {}, "easyocr", 0

    # Detect rotation first (using EasyOCR at low-res — fast)
    corrected, rotation = _detect_and_correct_orientation(image)
    if rotation:
        print(f"   [RC] Orientation corrected: {rotation}°", flush=True)
        # Save the corrected image to a temp file for mlx-vlm (needs a path)
        import tempfile, os
        tmp = tempfile.NamedTemporaryFile(suffix=".jpg", delete=False)
        cv2.imwrite(tmp.name, corrected)
        tmp.close()
        vl_image_path = tmp.name
    else:
        vl_image_path = image_path

    print("   [RC] Running PaddleOCR-VL (Apple Silicon MLX)...", flush=True)
    fields = run_vl_ocr(vl_image_path)

    # Clean up temp file if created
    if rotation and vl_image_path != image_path:
        try:
            import os; os.unlink(vl_image_path)
        except OSError:
            pass

    if fields is None:
        # mlx-vlm not installed → use EasyOCR
        return {}, "easyocr", 0

    if _is_good_result(fields):
        print(f"   [RC] VLM extracted {sum(1 for v in fields.values() if v)} fields", flush=True)
        return fields, "vlm", rotation

    # VLM returned too little → fall through to EasyOCR
    print("   [RC] VLM result sparse — trying EasyOCR fallback...", flush=True)
    return {}, "easyocr", rotation


def _run_easyocr_pipeline(image: np.ndarray, rotation: int) -> tuple[dict, int]:
    """EasyOCR path with optional pre-rotation."""
    if rotation == 0:
        corrected, rotation = _detect_and_correct_orientation(image)
    else:
        corrected = _rotate(image, rotation)

    ocr_lines, avg_conf = _run_easyocr(corrected)
    raw_text = "\n".join(ln.text for ln in ocr_lines)
    print(
        f"   [RC] EasyOCR: {len(ocr_lines)} lines, avg conf={avg_conf:.0%}"
        + (f", rotation={rotation}°" if rotation else ""),
        flush=True,
    )
    parsed_fields = parse_rc_text(raw_text, ocr_lines)
    return parsed_fields, avg_conf, ocr_lines, rotation


# ── Public pipeline ───────────────────────────────────────────────────────────

class RCPipeline:
    """End-to-end RC certificate scanner.

    Tries PaddleOCR-VL-MLX first (Apple Silicon native).
    Falls back to EasyOCR + field_parser if VLM is unavailable or returns sparse data.
    """

    def __init__(self):
        # Warm up whichever backend is available
        try:
            from ocr.models.rc_scanner.vl_ocr import _load_model
            _load_model()
        except Exception:
            _get_reader()

    def process_image(self, image_path: str) -> dict:
        """Run the full RC pipeline on *image_path*.

        Returns dict with keys:
            success, backend, ocr_confidence, rotation_corrected, fields, ocr_lines
        """
        path = Path(image_path)
        if not path.exists():
            raise FileNotFoundError(f"Image not found: {path}")

        image = cv2.imread(str(path))
        if image is None:
            raise ValueError(f"Could not read image: {path}")

        print(f"   [RC] Image: {image.shape[1]}x{image.shape[0]} px", flush=True)
        processed = _preprocess(image)

        t0 = time.time()

        # ── Try VLM first ────────────────────────────────────────────────────
        fields, backend, rotation = _run_vl_pipeline(image_path, processed)

        # ── Fallback to EasyOCR ──────────────────────────────────────────────
        if backend == "easyocr":
            fields, avg_conf, ocr_lines, rotation = _run_easyocr_pipeline(processed, rotation)
        else:
            avg_conf = 1.0   # VLM doesn't give word-level confidence
            ocr_lines = []

        elapsed = time.time() - t0
        print(f"   [RC] Done ({backend}) in {elapsed:.1f}s", flush=True)

        # A result is "successful" only if it produced non-empty field values or OCR lines.
        # The EasyOCR path returns a fully-structured dict even when nothing was found,
        # so we check for at least one non-empty, non-False field value.
        key_fields = ["registrationNumber", "chassisNumber", "engineNumber",
                      "owner", "fuelType", "makerDescription"]
        has_data = bool(ocr_lines) or any(
            fields.get(k) for k in key_fields
        )
        return {
            "success":            has_data,
            "backend":            backend,
            "ocr_confidence":     avg_conf,
            "rotation_corrected": rotation,
            "fields":             fields,
            "ocr_lines": [
                {"text": ln.text, "confidence": ln.confidence, "bbox": ln.bbox}
                for ln in ocr_lines
            ],
        }