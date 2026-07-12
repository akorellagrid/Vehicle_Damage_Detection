"""
Output formatting helpers for the Chassis pipeline.

Provides :func:`format_chassis_output` which converts the raw list of YOLO
detections + PaddleOCR results into a clean :class:`~schemas.chassis_output.ChassisOutput`.
"""

from __future__ import annotations

from ocr.models.chassis.vin_validator import validate_vin, clean_chassis_text
from ocr.schemas.chassis_output import ChassisDetection, ChassisOutput


def format_chassis_output(
    detections: list[dict],
    *,
    min_ocr_confidence: float = 0.0,
) -> ChassisOutput:
    """Build a :class:`ChassisOutput` from a list of raw detection dicts.

    Each *detection* dict is expected to have:
        - ``raw_text``   (str)  – concatenated OCR text for the crop
        - ``bbox``       (list) – [x1, y1, x2, y2] bounding box
        - ``det_conf``   (float) – YOLO detection confidence
        - ``ocr_conf``   (float) – mean OCR character confidence

    Args:
        detections:          List of raw detection dicts from the pipeline.
        min_ocr_confidence:  Discard detections below this OCR confidence.

    Returns:
        :class:`ChassisOutput` instance.
    """
    chassis_detections: list[ChassisDetection] = []

    for det in detections:
        raw_text = det.get("raw_text", "")
        ocr_conf = det.get("ocr_conf", 0.0)
        det_conf = det.get("det_conf", 0.0)
        bbox = det.get("bbox")

        if ocr_conf < min_ocr_confidence:
            continue

        chassis_text = clean_chassis_text(raw_text)
        is_valid, _ = validate_vin(chassis_text)

        chassis_detections.append(
            ChassisDetection(
                raw_text=raw_text,
                chassis_text=chassis_text,
                valid_format=is_valid,
                vin_length=len(chassis_text),
                bbox=bbox,
                detection_confidence=det_conf,
                ocr_confidence=ocr_conf,
            )
        )

    # Sort by detection confidence descending
    chassis_detections.sort(key=lambda d: d.detection_confidence, reverse=True)

    if not chassis_detections:
        return ChassisOutput(
            success=False,
            detections=[],
            best_chassis="",
            best_confidence=0.0,
            num_detections=0,
            message="No chassis detections found",
        )

    best = chassis_detections[0]
    return ChassisOutput(
        success=True,
        detections=chassis_detections,
        best_chassis=best.chassis_text,
        best_confidence=best.detection_confidence,
        num_detections=len(chassis_detections),
        message="OK",
    )
