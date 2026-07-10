"""
pipeline/bg_removal.py

Background-removal preprocessing (rembg, local/offline ONNX u2net model). Runs BEFORE
Stage 1 so the VLM sees a background-stripped image instead of the raw upload.

This is NOT noise reduction — it is a foreground cutout (rembg segments the vehicle and
replaces everything else with a flat colour). Opt-in and off by default: stripping the
background also strips context (ground shadows, scale reference, environmental damage
clues) the VLM sometimes uses, and there is no measured evidence yet that it improves
detection accuracy on this pipeline's images. Config: perception.remove_background.

Fail-open throughout — matches the SAM2 / Grounding-DINO degradation pattern in this
codebase: any failure (model download failure, corrupt image, missing rembg) returns the
ORIGINAL image path unchanged. Never raises, never blocks the pipeline.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

_SESSION = None          # rembg session singleton (holds the loaded ONNX model)
_LOAD_FAILED = False     # sticky: don't retry a broken load every call


def _get_session(model_name: str):
    global _SESSION, _LOAD_FAILED
    if _SESSION is not None:
        return _SESSION
    if _LOAD_FAILED:
        return None
    try:
        from rembg import new_session
        _SESSION = new_session(model_name)
        logger.info(f"bg_removal: loaded rembg session '{model_name}'")
        return _SESSION
    except Exception as e:
        _LOAD_FAILED = True
        logger.warning(f"bg_removal: session load failed ({e}) - background removal disabled")
        return None


def remove_background(image_path: str, config: dict, warnings_list: Optional[list] = None) -> str:
    """
    Strip the background from `image_path` via rembg, replacing it with a flat colour,
    and return the path to the new image. Returns `image_path` UNCHANGED on any failure
    or when disabled (config: perception.remove_background, default False).
    """
    pcfg = config.get("perception", {})
    if not pcfg.get("remove_background", False):
        return image_path

    model_name = pcfg.get("bg_removal_model", "u2net")
    bgcolor = tuple(pcfg.get("bg_removal_color", [255, 255, 255, 255]))

    session = _get_session(model_name)
    if session is None:
        if warnings_list is not None:
            warnings_list.append("BG_REMOVAL_UNAVAILABLE: rembg session failed to load - using original image.")
        return image_path

    try:
        from PIL import Image
        from rembg import remove

        img = Image.open(image_path).convert("RGB")
        cutout = remove(img, session=session, bgcolor=bgcolor).convert("RGB")

        out_path = Path(image_path).parent / f"_nobg_{Path(image_path).name}"
        cutout.save(out_path)
        if warnings_list is not None:
            warnings_list.append("BG_REMOVAL: background stripped before VLM analysis (rembg/u2net).")
        return str(out_path)
    except Exception as e:
        logger.warning(f"bg_removal: remove_background failed ({e}) - using original image")
        if warnings_list is not None:
            warnings_list.append(f"BG_REMOVAL_FAILED: {e} - using original image.")
        return image_path
