"""
OCR Router – selects and runs the correct pipeline based on document mode.

Usage
-----
>>> from ocr.pipeline.ocr_router import route_image
>>> result = route_image("path/to/image.jpg", mode="rc")
>>> result = route_image("path/to/plate.jpg", mode="plate")
>>> result = route_image("path/to/chassis.jpg", mode="chassis")

Modes
-----
``rc``      – RC certificate scanner (PaddleOCR, field extraction)
``plate``   – Number plate detector + OCR  (YOLO + PaddleOCR)
``chassis`` – Chassis number detector + OCR (YOLO + PaddleOCR)
"""

from __future__ import annotations

from typing import Literal

from ocr.pipeline.rc_pipeline import RCPipeline
from ocr.pipeline.plate_pipeline import PlatePipeline
from ocr.pipeline.chassis_pipeline import ChassisPipeline

# Supported document modes
Mode = Literal["rc", "plate", "chassis"]

# Module-level lazy instances (initialised on first use)
_rc_pipeline: RCPipeline | None = None
_plate_pipeline: PlatePipeline | None = None
_chassis_pipeline: ChassisPipeline | None = None


def _get_rc_pipeline() -> RCPipeline:
    global _rc_pipeline
    if _rc_pipeline is None:
        _rc_pipeline = RCPipeline()
    return _rc_pipeline


def _get_plate_pipeline(model_path: str | None = None) -> PlatePipeline:
    global _plate_pipeline
    if _plate_pipeline is None:
        _plate_pipeline = PlatePipeline(model_path=model_path)
    return _plate_pipeline


def _get_chassis_pipeline(model_path: str | None = None) -> ChassisPipeline:
    global _chassis_pipeline
    if _chassis_pipeline is None:
        _chassis_pipeline = ChassisPipeline(model_path=model_path)
    return _chassis_pipeline


def route_image(
    image_path: str,
    *,
    mode: Mode,
    plate_model_path: str | None = None,
    chassis_model_path: str | None = None,
) -> dict:
    """Run the appropriate OCR pipeline for the given *mode*.

    Args:
        image_path:          Path to the input image file.
        mode:                One of ``"rc"``, ``"plate"``, or ``"chassis"``.
        plate_model_path:    Override path for the plate YOLO model.
        chassis_model_path:  Override path for the chassis YOLO model.

    Returns:
        dict with at least the keys ``mode`` and ``result``.  The structure of
        ``result`` depends on the chosen pipeline:

        * ``"rc"``      → dict from :meth:`RCPipeline.process_image`
        * ``"plate"``   → dict from :meth:`PlatePipeline.process_image` via
                          :meth:`PlateOutput.to_dict`
        * ``"chassis"`` → dict from :meth:`ChassisPipeline.process_image` via
                          :meth:`ChassisOutput.to_dict`

    Raises:
        ValueError:        If *mode* is not one of the supported values.
        FileNotFoundError: If *image_path* does not exist.
    """
    if mode not in ("rc", "plate", "chassis"):
        raise ValueError(
            f"Unsupported mode '{mode}'. Choose from: 'rc', 'plate', 'chassis'."
        )

    if mode == "rc":
        pipeline = _get_rc_pipeline()
        raw = pipeline.process_image(image_path)
        return {"mode": mode, "result": raw}

    if mode == "plate":
        pipeline = _get_plate_pipeline(plate_model_path)
        output = pipeline.process_image(image_path)
        return {"mode": mode, "result": output.to_dict()}

    if mode == "chassis":
        pipeline = _get_chassis_pipeline(chassis_model_path)
        output = pipeline.process_image(image_path)
        return {"mode": mode, "result": output.to_dict()}

    # Unreachable but satisfies type checkers
    raise ValueError(f"Unknown mode: {mode}")


def reset_pipelines() -> None:
    """Reset all cached pipeline instances (useful in tests)."""
    global _rc_pipeline, _plate_pipeline, _chassis_pipeline
    _rc_pipeline = None
    _plate_pipeline = None
    _chassis_pipeline = None
