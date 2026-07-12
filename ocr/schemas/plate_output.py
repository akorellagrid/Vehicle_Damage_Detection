"""
Output schema for the Number Plate Detection + OCR pipeline.
Defines the structured result returned by PlatePipeline.process_image().
"""

from dataclasses import dataclass, field
from typing import Optional


@dataclass
class PlateDetection:
    """Single detected number plate within an image."""

    # Raw OCR text before any normalisation
    raw_text: str = ""

    # Cleaned / normalised plate string (e.g. "MH12AB1234")
    plate_text: str = ""

    # True if the plate text matches a known Indian plate pattern
    valid_format: bool = False

    # Bounding box of the detected plate [x1, y1, x2, y2]
    bbox: Optional[list] = None

    # YOLO detection confidence for the plate region
    detection_confidence: float = 0.0

    # Average OCR confidence across all characters on the plate
    ocr_confidence: float = 0.0


@dataclass
class PlateOutput:
    """
    Structured output from the PlatePipeline for a single input image.
    May contain zero or more plate detections.
    """

    # True when at least one valid plate was detected and read
    success: bool = False

    # All plate detections found in the image (ordered by confidence desc)
    plates: list = field(default_factory=list)

    # Best/highest-confidence plate text, empty string if none found
    best_plate: str = ""

    # Best plate detection confidence
    best_confidence: float = 0.0

    # Number of plates detected by YOLO (before OCR filtering)
    num_detections: int = 0

    # Diagnostic message (e.g. "no plates detected", "low confidence")
    message: str = ""

    def to_dict(self) -> dict:
        """Serialise to a plain dict."""
        return {
            "success": self.success,
            "plates": [p.__dict__ for p in self.plates],
            "best_plate": self.best_plate,
            "best_confidence": self.best_confidence,
            "num_detections": self.num_detections,
            "message": self.message,
        }
