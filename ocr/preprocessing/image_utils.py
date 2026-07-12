"""
Shared image pre-processing helpers used by all OCR pipelines.

Functions
---------
preprocess_for_ocr      High-level one-shot preprocessing (grayscale → resize → denoise → CLAHE)
resize_image            Aspect-ratio-preserving resize
apply_clahe             Contrast Limited Adaptive Histogram Equalisation
to_grayscale            BGR → grayscale conversion
bilateral_denoise       Bilateral filter denoising
sharpen_image           Unsharp-mask sharpening
"""

import cv2          # type: ignore
import numpy as np  # type: ignore


def to_grayscale(image: np.ndarray) -> np.ndarray:
    """Convert a BGR image to grayscale.

    If the image is already single-channel it is returned unchanged.
    """
    if image is None:
        raise ValueError("image must not be None")
    if len(image.shape) == 2:
        return image
    return cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)


def resize_image(
    image: np.ndarray,
    scale: float = 1.5,
    *,
    max_width: int = 4096,
    max_height: int = 4096,
    interpolation: int = cv2.INTER_CUBIC,
) -> np.ndarray:
    """Resize *image* by *scale*, capping at *max_width* × *max_height*.

    Args:
        image:         Input image (any number of channels).
        scale:         Uniform scale factor (e.g. 1.5 → 50 % larger).
        max_width:     Hard cap on the output width in pixels.
        max_height:    Hard cap on the output height in pixels.
        interpolation: OpenCV interpolation flag (default INTER_CUBIC).

    Returns:
        Resized image as a numpy array.
    """
    if image is None:
        raise ValueError("image must not be None")
    if scale <= 0:
        raise ValueError(f"scale must be positive, got {scale}")

    h, w = image.shape[:2]
    new_w = min(int(w * scale), max_width)
    new_h = min(int(h * scale), max_height)
    return cv2.resize(image, (new_w, new_h), interpolation=interpolation)


def apply_clahe(
    image: np.ndarray,
    clip_limit: float = 2.0,
    tile_grid_size: tuple = (8, 8),
) -> np.ndarray:
    """Apply CLAHE (Contrast Limited Adaptive Histogram Equalisation).

    Args:
        image:          Grayscale image.
        clip_limit:     Threshold for contrast limiting.
        tile_grid_size: Size of the grid for histogram equalisation.

    Returns:
        Contrast-enhanced grayscale image.
    """
    if image is None:
        raise ValueError("image must not be None")
    if len(image.shape) != 2:
        raise ValueError("apply_clahe expects a single-channel (grayscale) image")

    clahe = cv2.createCLAHE(clipLimit=clip_limit, tileGridSize=tile_grid_size)
    return clahe.apply(image)


def bilateral_denoise(
    image: np.ndarray,
    d: int = 9,
    sigma_color: float = 75,
    sigma_space: float = 75,
) -> np.ndarray:
    """Apply bilateral filtering to reduce noise while preserving edges.

    Args:
        image:       Grayscale or colour image.
        d:           Diameter of each pixel neighbourhood.
        sigma_color: Filter sigma in colour space.
        sigma_space: Filter sigma in coordinate space.

    Returns:
        Denoised image.
    """
    if image is None:
        raise ValueError("image must not be None")
    return cv2.bilateralFilter(image, d, sigma_color, sigma_space)


def sharpen_image(image: np.ndarray, strength: float = 1.5) -> np.ndarray:
    """Sharpen *image* using an unsharp-mask technique.

    Args:
        image:    Grayscale or colour image.
        strength: How strongly to add the detail layer (default 1.5).

    Returns:
        Sharpened image (same dtype as input).
    """
    if image is None:
        raise ValueError("image must not be None")

    blurred = cv2.GaussianBlur(image, (0, 0), 3)
    sharpened = cv2.addWeighted(image, 1 + strength, blurred, -strength, 0)
    return sharpened


def preprocess_for_ocr(
    image: np.ndarray,
    *,
    scale: float = 1.5,
    clahe_clip: float = 2.0,
    denoise_d: int = 9,
    sharpen: bool = False,
) -> np.ndarray:
    """High-level preprocessing pipeline for OCR.

    Steps:
        1. Convert to grayscale
        2. Resize (upscale) for better OCR accuracy
        3. Bilateral denoise
        4. CLAHE contrast enhancement
        5. (Optional) Unsharp-mask sharpening

    Args:
        image:       BGR or grayscale input image.
        scale:       Upscale factor applied before OCR.
        clahe_clip:  Clip limit for CLAHE.
        denoise_d:   Diameter for bilateral filter.
        sharpen:     Whether to apply unsharp-mask sharpening.

    Returns:
        Preprocessed grayscale numpy array ready for PaddleOCR.
    """
    if image is None:
        raise ValueError("image must not be None")

    gray = to_grayscale(image)
    gray = resize_image(gray, scale=scale)
    gray = bilateral_denoise(gray, d=denoise_d)
    gray = apply_clahe(gray, clip_limit=clahe_clip)
    if sharpen:
        gray = sharpen_image(gray)
    return gray
