"""
Number-plate detection + OCR pipeline — EasyOCR backend.

Flow
----
1. Load input image.
2. Run YOLO model to detect plate bounding boxes.
3. For each detected box, crop the plate region.
4. Preprocess the crop (resize if tiny, denoise).
5. Run EasyOCR on the BGR crop directly.
6. Parse and validate the OCR text with plate_parser.
7. Return a structured PlateOutput.
"""

from __future__ import annotations

from pathlib import Path

import cv2          # type: ignore
import numpy as np  # type: ignore
from ultralytics import YOLO  # type: ignore

from ocr.models.number_plate.plate_parser import parse_plate_text
from ocr.schemas.plate_output import PlateDetection, PlateOutput

_PACKAGE_ROOT  = Path(__file__).resolve().parent.parent
_DEFAULT_MODEL = _PACKAGE_ROOT / "license_plate_detector.pt"

# ── EasyOCR singleton ────────────────────────────────────────────────────────
_READER = None

def _get_reader():
    global _READER
    if _READER is None:
        import easyocr  # type: ignore
        _READER = easyocr.Reader(["en"], gpu=False, verbose=False)
    return _READER


class PlatePipeline:
    """End-to-end pipeline: raw image → plate text (EasyOCR backend)."""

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
            raise FileNotFoundError(f"Plate model not found: {self._model_path}")

        print(f"   [Plate] Loading YOLO from {self._model_path.name}...", flush=True)
        self.detector = YOLO(str(self._model_path))
        # Pre-load EasyOCR
        _get_reader()
        print("   [Plate] Models ready.", flush=True)

    # ── helpers ──────────────────────────────────────────────────────────────

    def _crop_box(self, image: np.ndarray, box: list[float], padding: int = 4) -> np.ndarray:
        h, w = image.shape[:2]
        x1, y1, x2, y2 = (int(v) for v in box)
        x1 = max(0, x1 - padding)
        y1 = max(0, y1 - padding)
        x2 = min(w, x2 + padding)
        y2 = min(h, y2 + padding)
        return image[y1:y2, x1:x2]

    def _preprocess_crop(self, crop: np.ndarray) -> np.ndarray:
        """Upscale very small crops; denoise."""
        h, w = crop.shape[:2]
        if h < 64:
            scale = max(2.0, 64 / h)
            crop  = cv2.resize(crop, (int(w * scale), int(h * scale)),
                               interpolation=cv2.INTER_CUBIC)
        return cv2.bilateralFilter(crop, 5, 50, 50)

    def _run_ocr_on_crop(self, crop: np.ndarray) -> tuple[str, float]:
        """Run EasyOCR on a single plate crop. Returns (text, mean_conf).

        EasyOCR returns each detected text box in its own internal order, which
        is NOT guaranteed to be left-to-right / top-to-bottom reading order. For
        a plate split across boxes (e.g. "AV58" + "OBY") that meant the pieces
        could be concatenated backwards ("OBYAV58"). We reorder the boxes into
        proper reading order using each box's top-left corner before joining.
        """
        preprocessed = self._preprocess_crop(crop)
        reader = _get_reader()

        results = reader.readtext(preprocessed, detail=1, paragraph=False)

        boxes = []
        for (bbox, text, conf) in results:
            text = str(text).strip()
            if not text:
                continue
            xs = [float(pt[0]) for pt in bbox]
            ys = [float(pt[1]) for pt in bbox]
            boxes.append({
                "text": text,
                "conf": float(conf),
                "x": min(xs),          # left edge
                "y": min(ys),          # top edge
                "h": max(ys) - min(ys),
            })

        if not boxes:
            return "", 0.0

        # Reading order: group boxes into rows (top-to-bottom), then sort
        # left-to-right within each row. Row tolerance = ~60% of the median box
        # height, so slight vertical jitter on a single-line plate does not
        # spuriously split it into two rows.
        heights = sorted(b["h"] for b in boxes)
        med_h   = heights[len(heights) // 2] or 1.0
        tol     = max(med_h * 0.6, 1.0)
        boxes.sort(key=lambda b: (round(b["y"] / tol), b["x"]))

        combined  = "".join(b["text"] for b in boxes).strip()
        confs     = [b["conf"] for b in boxes]
        mean_conf = sum(confs) / len(confs) if confs else 0.0
        return combined, mean_conf

    # ── public ────────────────────────────────────────────────────────────────

    def process_image(self, image_path: str) -> PlateOutput:
        path = Path(image_path)
        if not path.exists():
            raise FileNotFoundError(f"Image not found: {path}")
        image = cv2.imread(str(path))
        if image is None:
            raise ValueError(f"Could not read image: {path}")
        print(f"   [Plate] Image: {image.shape[1]}x{image.shape[0]} px", flush=True)
        return self.process_array(image)

    def process_array(self, image: np.ndarray) -> PlateOutput:
        if image is None or image.size == 0:
            return PlateOutput(success=False, message="Empty image")

        print("   [Plate] Running YOLO detection...", flush=True)
        try:
            yolo_results = self.detector.predict(
                source=image, imgsz=self._imgsz, conf=self._conf, verbose=False
            )
        except Exception as exc:
            print(f"   [Plate] YOLO error: {exc}", flush=True)
            return PlateOutput(success=False, message=f"YOLO error: {exc}")

        all_detections: list[PlateDetection] = []

        for yolo_result in yolo_results:
            if yolo_result.boxes is None or len(yolo_result.boxes) == 0:
                continue
            print(f"   [Plate] {len(yolo_result.boxes)} box(es) — running OCR...", flush=True)

            for box in yolo_result.boxes:
                det_conf = float(box.conf[0])
                bbox     = box.xyxy[0].tolist()
                crop     = self._crop_box(image, bbox)
                if crop.size == 0:
                    continue

                try:
                    raw_text, ocr_conf = self._run_ocr_on_crop(crop)
                except Exception as exc:
                    print(f"   [Plate] OCR error: {exc}", flush=True)
                    raw_text, ocr_conf = "", 0.0

                parsed = parse_plate_text(raw_text)
                print(f"   [Plate] det={det_conf:.0%}  raw={raw_text!r}  parsed={parsed['plate_text']!r}", flush=True)

                all_detections.append(PlateDetection(
                    raw_text=raw_text,
                    plate_text=parsed["plate_text"],
                    valid_format=parsed["valid_format"],
                    bbox=bbox,
                    detection_confidence=det_conf,
                    ocr_confidence=ocr_conf,
                ))

        all_detections.sort(key=lambda d: d.detection_confidence, reverse=True)

        if not all_detections:
            print("   [Plate] No plates detected.", flush=True)
            return PlateOutput(success=False, num_detections=0, message="No plates detected")

        best = all_detections[0]
        return PlateOutput(
            success=True,
            plates=all_detections,
            best_plate=best.plate_text,
            best_confidence=best.detection_confidence,
            num_detections=len(all_detections),
            message="OK",
        )