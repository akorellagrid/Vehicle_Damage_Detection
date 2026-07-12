"""
Output schema for the Chassis Number Detection + OCR pipeline.
Defines the structured result returned by ChassisPipeline.process_image().
"""

from dataclasses import dataclass, field
from typing import Optional


@dataclass
class ChassisDetection:
    """Single detected chassis number region within an image."""

    # Raw concatenated OCR text before normalisation
    raw_text: str = ""

    # Cleaned chassis / VIN string (uppercase, no spaces or dashes)
    chassis_text: str = ""

    # True when the chassis text passes VIN-style validation
    valid_format: bool = False

    # Length of chassis_text (17 for standard WMI-VDS-VIS VIN)
    vin_length: int = 0

    # Bounding box of the detected chassis region [x1, y1, x2, y2]
    bbox: Optional[list] = None

    # YOLO detection confidence for the chassis region
    detection_confidence: float = 0.0

    # Average OCR confidence across recognised characters
    ocr_confidence: float = 0.0


@dataclass
class ChassisOutput:
    """
    Structured output from the ChassisPipeline for a single input image.
    May contain zero or more chassis detections.
    """

    # True when at least one chassis number was detected and read
    success: bool = False

    # All chassis detections found in the image
    detections: list = field(default_factory=list)

    # Best / highest-confidence chassis text, empty if none found
    best_chassis: str = ""

    # Best detection confidence
    best_confidence: float = 0.0

    # Number of chassis regions detected by YOLO
    num_detections: int = 0

    # Diagnostic message
    message: str = ""

    def to_dict(self) -> dict:
        """Serialise to a plain dict."""
        return {
            "success": self.success,
            "detections": [d.__dict__ for d in self.detections],
            "best_chassis": self.best_chassis,
            "best_confidence": self.best_confidence,
            "num_detections": self.num_detections,
            "message": self.message,
        }
