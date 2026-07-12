"""
Chassis number detection + OCR pipeline — EasyOCR backend.

Flow
----
1. Load input image.
2. Run YOLO model to detect chassis number bounding boxes.
3. For each detected box, crop the chassis region.
4. Preprocess the crop (upscale if tiny, denoise).
5. Run EasyOCR on the BGR crop.
6. Clean and validate the chassis text with vin_validator.
7. Return a structured ChassisOutput.
"""

from __future__ import annotations

from pathlib import Path

import cv2          # type: ignore
import numpy as np  # type: ignore
from ultralytics import YOLO  # type: ignore

from ocr.models.chassis.vin_validator import clean_chassis_text, validate_vin
from ocr.schemas.chassis_output import ChassisDetection, ChassisOutput

_PACKAGE_ROOT  = Path(__file__).resolve().parent.parent
_DEFAULT_MODEL = _PACKAGE_ROOT / "models" / "chassis" / "detector" / "chassis_detector_best.pt"

# ── EasyOCR singleton ────────────────────────────────────────────────────────
_READER = None

def _get_reader():
    global _READER
    if _READER is None:
        import easyocr  # type: ignore
        _READER = easyocr.Reader(["en"], gpu=False, verbose=False)
    return _READER


class ChassisPipeline:
    """End-to-end pipeline: raw image → chassis number text (EasyOCR backend)."""

    def __init__(
        self,
        model_path: str | None = None,
        conf: float = 0.25,
        imgsz: int = 640,
    ) -> None:
        self._model_path = Path(model_path).resolve() if model_path else _DEFAULT_MODEL.resolve()
        self._conf  = conf
        self._imgsz = imgsz

        if not self._model_path.exists():
            raise FileNotFoundError(f"Chassis model not found: {self._model_path}")

        print(f"   [Chassis] Loading YOLO from {self._model_path.name}...", flush=True)
        self.detector = YOLO(str(self._model_path))
        _get_reader()
        print("   [Chassis] Models ready.", flush=True)

    # ── helpers ──────────────────────────────────────────────────────────────

    def _crop_box(self, image: np.ndarray, box: list[float], padding: int = 6) -> np.ndarray:
        h, w = image.shape[:2]
        x1, y1, x2, y2 = (int(v) for v in box)
        x1 = max(0, x1 - padding)
        y1 = max(0, y1 - padding)
        x2 = min(w, x2 + padding)
        y2 = min(h, y2 + padding)
        return image[y1:y2, x1:x2]

    def _preprocess_crop(self, crop: np.ndarray) -> np.ndarray:
        """Upscale tiny crops; denoise."""
        h, w = crop.shape[:2]
        if h < 48:
            scale = max(2.5, 48 / h)
            crop  = cv2.resize(crop, (int(w * scale), int(h * scale)),
                               interpolation=cv2.INTER_CUBIC)
        return cv2.bilateralFilter(crop, 5, 50, 50)

    def _run_ocr_on_crop(self, crop: np.ndarray) -> tuple[str, float]:
        """Run EasyOCR on a single chassis crop."""
        preprocessed = self._preprocess_crop(crop)
        reader = _get_reader()

        results = reader.readtext(preprocessed, detail=1, paragraph=False)

        texts, confs = [], []
        for (_, text, conf) in results:
            text = str(text).strip()
            if text:
                texts.append(text)
                confs.append(conf)

        combined  = "".join(texts).strip()
        mean_conf = sum(confs) / len(confs) if confs else 0.0
        return combined, mean_conf

    # ── public ────────────────────────────────────────────────────────────────

    def process_image(self, image_path: str) -> ChassisOutput:
        path = Path(image_path)
        if not path.exists():
            raise FileNotFoundError(f"Image not found: {path}")
        image = cv2.imread(str(path))
        if image is None:
            raise ValueError(f"Could not read image: {path}")
        print(f"   [Chassis] Image: {image.shape[1]}x{image.shape[0]} px", flush=True)
        return self.process_array(image)

    def process_array(self, image: np.ndarray) -> ChassisOutput:
        if image is None or image.size == 0:
            return ChassisOutput(success=False, message="Empty image")

        print("   [Chassis] Running YOLO detection...", flush=True)
        try:
            yolo_results = self.detector.predict(
                source=image, imgsz=self._imgsz, conf=self._conf, verbose=False
            )
        except Exception as exc:
            print(f"   [Chassis] YOLO error: {exc}", flush=True)
            return ChassisOutput(success=False, message=f"YOLO error: {exc}")

        all_detections: list[ChassisDetection] = []

        for yolo_result in yolo_results:
            if yolo_result.boxes is None or len(yolo_result.boxes) == 0:
                continue
            print(f"   [Chassis] {len(yolo_result.boxes)} box(es) — running OCR...", flush=True)

            for box in yolo_result.boxes:
                det_conf = float(box.conf[0])
                bbox     = box.xyxy[0].tolist()
                crop     = self._crop_box(image, bbox)
                if crop.size == 0:
                    continue

                try:
                    raw_text, ocr_conf = self._run_ocr_on_crop(crop)
                except Exception as exc:
                    print(f"   [Chassis] OCR error: {exc}", flush=True)
                    raw_text, ocr_conf = "", 0.0

                chassis_text = clean_chassis_text(raw_text)
                is_valid, _  = validate_vin(chassis_text)
                print(f"   [Chassis] det={det_conf:.0%}  raw={raw_text!r}  vin={chassis_text!r}  valid={is_valid}", flush=True)

                all_detections.append(ChassisDetection(
                    raw_text=raw_text,
                    chassis_text=chassis_text,
                    valid_format=is_valid,
                    vin_length=len(chassis_text),
                    bbox=bbox,
                    detection_confidence=det_conf,
                    ocr_confidence=ocr_conf,
                ))

        all_detections.sort(key=lambda d: d.detection_confidence, reverse=True)

        if not all_detections:
            print("   [Chassis] No chassis detected by YOLO.", flush=True)
            return ChassisOutput(success=False, num_detections=0, message="No chassis regions detected")

        best = all_detections[0]
        return ChassisOutput(
            success=True,
            detections=all_detections,
            best_chassis=best.chassis_text,
            best_confidence=best.detection_confidence,
            num_detections=len(all_detections),
            message="OK",
        )