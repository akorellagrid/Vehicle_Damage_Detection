"""
pipeline/dino_localizer.py

Single-part open-vocabulary localizer (Grounding DINO, local/offline).

The VLM is reliable at WHAT (part + damage), unreliable at WHERE (boxes drift, or a
multi-part crumple's box lands on the connected cluster, not the actual part). Grounding
DINO, prompted with ONE part phrase at a time (e.g. "front bumper."), returns a box for
THAT part - validated to localize salient parts (bumper, headlight, wheel) tightly.

Caveat (measured): with a single phrase DINO often ALSO emits a whole-image box, and for
some parts (grille/hood on a smashed front) the whole-image box is the only one. So we
DROP whole-image / degenerate boxes and take the best remaining; if nothing survives we
return None and the caller keeps its own box (fail-open). No new training, weights are the
HF cache already on disk.

This is deliberately part-scoped: never a free "find all damage" call (that whole-images).
"""

from __future__ import annotations

import logging
import os
from typing import List, Optional

from PIL import Image

logger = logging.getLogger(__name__)

# Phrase overrides where the bare "part.replace('_',' ')" reads badly to DINO.
_PHRASE_OVERRIDE = {
    "grill": "car grille",
    "side_mirror": "side mirror",
    "rocker_panel": "rocker panel",
    "quarter_panel": "quarter panel",
    "radiator_support": "radiator support",
    "fog_lamp": "fog light",
}

_MODEL = None            # (processor, model) singleton
_LOAD_FAILED = False     # sticky: don't retry a broken load every call


def part_to_phrase(part: str) -> str:
    return _PHRASE_OVERRIDE.get(part, part.replace("_", " "))


def _load(hf_id: str):
    """Load Grounding DINO once (offline). Returns (proc, model) or None on failure."""
    global _MODEL, _LOAD_FAILED
    if _MODEL is not None:
        return _MODEL
    if _LOAD_FAILED:
        return None
    try:
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
        import torch
        from transformers import AutoModelForZeroShotObjectDetection, AutoProcessor
        proc = AutoProcessor.from_pretrained(hf_id)
        model = AutoModelForZeroShotObjectDetection.from_pretrained(hf_id).eval()
        _MODEL = (proc, model, torch)
        logger.info(f"dino_localizer: loaded {hf_id}")
        return _MODEL
    except Exception as e:
        _LOAD_FAILED = True
        logger.warning(f"dino_localizer: load failed ({e}) - localizer disabled")
        return None


def localize_part(
    image: Image.Image,
    part: str,
    config: dict,
) -> Optional[List[float]]:
    """
    Best box (pixels [x1,y1,x2,y2]) for `part` via a single-phrase Grounding DINO query,
    or None if DINO only produced whole-image/degenerate boxes. Never raises.
    """
    pcfg = config.get("perception", {})
    hf_id = pcfg.get("dino_model", "IDEA-Research/grounding-dino-tiny")
    box_thr = float(pcfg.get("dino_box_thr", 0.25))
    text_thr = float(pcfg.get("dino_text_thr", 0.20))
    max_area = float(pcfg.get("dino_max_area", 0.70))   # drop whole-image boxes
    min_area = float(pcfg.get("dino_min_area", 0.004))  # drop specks

    loaded = _load(hf_id)
    if loaded is None:
        return None
    proc, model, torch = loaded

    try:
        W, H = image.size
        frame = float(W * H) or 1.0
        caption = part_to_phrase(part).lower().strip() + "."
        inp = proc(images=image, text=caption, return_tensors="pt")
        with torch.no_grad():
            out = model(**inp)
        try:
            r = proc.post_process_grounded_object_detection(
                out, inp.input_ids, threshold=box_thr, text_threshold=text_thr,
                target_sizes=[(H, W)])[0]
        except TypeError:
            r = proc.post_process_grounded_object_detection(
                out, inp.input_ids, box_threshold=box_thr, text_threshold=text_thr,
                target_sizes=[(H, W)])[0]

        best, best_score = None, -1.0
        for b, s in zip(r["boxes"], r["scores"]):
            box = [float(v) for v in b.tolist()]
            area = (box[2] - box[0]) * (box[3] - box[1]) / frame
            if area > max_area or area < min_area:
                continue                       # whole-image or speck - reject
            if float(s) > best_score:
                best, best_score = box, float(s)
        return best
    except Exception as e:
        logger.warning(f"dino_localizer: localize '{part}' failed ({e})")
        return None
