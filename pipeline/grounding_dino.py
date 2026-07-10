"""
pipeline/grounding_dino.py

Text-prompted part localization — backend-only, UI/geometry aid, never a
decision-maker (same role SAM2 already has). The VLM already decides WHICH
part is damaged; this module answers WHERE that part actually is in the
photo, using Grounding DINO's open-vocabulary detection instead of trusting
the VLM's own (often loose, sometimes mislabeled) damage bbox for that job.

Used by pipeline/orchestrator.py and backend/app/temporal/activities/vlm_loop.py
to attach a `part_roi` box onto each finalized damage item — the crop-tile UI
prefers this box over the raw (unioned) damage bbox when present, so a crop
labeled "front_bumper" actually shows the front bumper's real location.

Model: HuggingFace `IDEA-Research/grounding-dino-tiny` via transformers.
Opt-in (configs/global_config.yaml -> grounding_dino.enabled, default false).
Lazy singleton load, sticky-fail — same pattern as shared/sam_mask.py's
SAM2 loader. Never raises; every entry point fails open (returns None).
"""

from __future__ import annotations

import logging
import threading
from typing import List, Optional

from PIL import Image

logger = logging.getLogger(__name__)

_MODEL = None
_PROC = None
_FAILED = False
_LOCK = threading.Lock()
_DEFAULT_MODEL_ID = "IDEA-Research/grounding-dino-tiny"


def _device() -> str:
    import torch
    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


def _load(config: dict) -> bool:
    """Lazy-load Grounding DINO once. Returns True if usable."""
    global _MODEL, _PROC, _FAILED
    if _MODEL is not None:
        return True
    if _FAILED:
        return False
    with _LOCK:
        if _MODEL is not None:
            return True
        try:
            from transformers import AutoProcessor, AutoModelForZeroShotObjectDetection
            model_id = config.get("grounding_dino", {}).get("model_id", _DEFAULT_MODEL_ID)
            dev = _device()
            _PROC = AutoProcessor.from_pretrained(model_id)
            _MODEL = AutoModelForZeroShotObjectDetection.from_pretrained(model_id).to(dev).eval()
            logger.info(f"Grounding DINO loaded: {model_id} on {dev}")
            return True
        except Exception as e:
            logger.warning(f"Grounding DINO load failed ({e}) — part-ROI grounding disabled")
            _FAILED = True
            return False


def _text_query(part_name: str) -> str:
    # DINO wants a lowercase, space-separated phrase ending in a period.
    q = (part_name or "").replace("_", " ").strip().lower()
    return q + "." if q and not q.endswith(".") else q


def ground_part_roi(image_path: str, part_name: str, config: dict) -> Optional[List[float]]:
    """
    Text-prompt Grounding DINO with a part name (e.g. "front_bumper") and
    return its highest-scoring bounding box in PIXEL coords [x1,y1,x2,y2].

    Returns None on any failure, no match, below-threshold score, or when
    grounding_dino.enabled is false in config — caller falls back to the
    VLM's own damage bbox in that case. Never raises.
    """
    gcfg = config.get("grounding_dino", {})
    if not gcfg.get("enabled", False):
        return None
    query = _text_query(part_name)
    if not query:
        return None
    if not _load(config):
        return None

    import torch

    box_threshold = float(gcfg.get("box_threshold", 0.25))
    text_threshold = float(gcfg.get("text_threshold", 0.25))

    try:
        img = Image.open(image_path).convert("RGB")
    except Exception as e:
        logger.warning(f"ground_part_roi: could not open image ({e})")
        return None
    W, H = img.size

    try:
        inputs = _PROC(images=img, text=query, return_tensors="pt").to(_device())
        with torch.no_grad():
            outputs = _MODEL(**inputs)
        try:
            results = _PROC.post_process_grounded_object_detection(
                outputs, threshold=box_threshold, text_threshold=text_threshold,
                target_sizes=[(H, W)],
            )
        except TypeError:
            # transformers API drifted across versions — older positional form.
            results = _PROC.post_process_grounded_object_detection(
                outputs, inputs["input_ids"], box_threshold, text_threshold,
                target_sizes=[(H, W)],
            )
    except Exception as e:
        logger.warning(f"ground_part_roi: inference failed for '{part_name}' ({e})")
        return None

    r = results[0]
    boxes = r.get("boxes")
    scores = r.get("scores")
    if boxes is None or len(boxes) == 0:
        return None

    i = int(scores.argmax())
    b = [float(v) for v in boxes[i].tolist()]
    return [max(0.0, b[0]), max(0.0, b[1]), min(float(W), b[2]), min(float(H), b[3])]


def refine_with_sam(image_path: str, box_px: List[float], config: dict) -> List[float]:
    """
    SAM2 box-prompt on the DINO box -> tighter mask-bounds box. Only accepted
    if it's smaller than AND centered inside the DINO box (a stray mask can't
    blow the box up past what DINO already localized) — otherwise the raw
    DINO box is returned unchanged. Never raises.
    """
    try:
        import cv2
        from shared.sam_mask import _load_sam, _sam_masks_for_boxes

        sam_cfg = config.get("part_segmentation", {}).get("sam2", {})
        weights = sam_cfg.get("weights_path", "models/damage_detection/models/sam2.1_b.pt")
        if not _load_sam(weights):
            return box_px

        img = cv2.imread(image_path)
        if img is None:
            return box_px
        h, w = img.shape[:2]

        masks = _sam_masks_for_boxes(image_path, [[int(v) for v in box_px]], h, w)
        mask = masks.get(0)
        if mask is None:
            return box_px

        ys, xs = mask.nonzero()
        if xs.size == 0:
            return box_px
        s = [float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max())]
    except Exception as e:
        logger.warning(f"refine_with_sam: failed ({e}) — using raw DINO box")
        return box_px

    d = box_px
    cx, cy = (s[0] + s[2]) / 2, (s[1] + s[3]) / 2
    inside = d[0] <= cx <= d[2] and d[1] <= cy <= d[3]

    def _area(b: List[float]) -> float:
        return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])

    return s if (inside and _area(s) <= _area(d)) else d


def ground_and_refine_part(image_path: str, part_name: str, config: dict) -> Optional[List[float]]:
    """Full pipeline: text -> DINO box -> SAM2 refine. Returns pixel bbox or None."""
    box = ground_part_roi(image_path, part_name, config)
    if box is None:
        return None
    return refine_with_sam(image_path, box, config)
