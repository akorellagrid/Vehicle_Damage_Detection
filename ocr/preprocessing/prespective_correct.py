"""
Perspective correction helpers for OCR pipelines.

When a document or number plate is photographed at an angle the text becomes
skewed which degrades OCR accuracy.  These utilities detect the dominant
quadrilateral in the image and warp it to a flat, axis-aligned rectangle.
"""

import cv2          # type: ignore
import numpy as np  # type: ignore


def _order_points(pts: np.ndarray) -> np.ndarray:
    """Return four corner points in top-left, top-right, bottom-right, bottom-left order.

    Args:
        pts: (4, 2) array of corner coordinates.

    Returns:
        Ordered (4, 2) float32 array.
    """
    rect = np.zeros((4, 2), dtype="float32")
    s = pts.sum(axis=1)
    rect[0] = pts[np.argmin(s)]   # top-left     (smallest x+y)
    rect[2] = pts[np.argmax(s)]   # bottom-right (largest  x+y)

    diff = np.diff(pts, axis=1)
    rect[1] = pts[np.argmin(diff)]  # top-right    (smallest y-x)
    rect[3] = pts[np.argmax(diff)]  # bottom-left  (largest  y-x)

    return rect


def four_point_transform(image: np.ndarray, pts: np.ndarray) -> np.ndarray:
    """Apply a perspective warp using exactly four corner points.

    The output image is a top-down, axis-aligned view of the region defined
    by *pts*.

    Args:
        image: Input BGR or grayscale image.
        pts:   (4, 2) array of (x, y) corner coordinates.

    Returns:
        Warped image.
    """
    if image is None:
        raise ValueError("image must not be None")
    if pts.shape != (4, 2):
        raise ValueError(f"pts must have shape (4, 2), got {pts.shape}")

    rect = _order_points(pts.astype("float32"))
    tl, tr, br, bl = rect

    # Compute output width
    width_a = np.linalg.norm(br - bl)
    width_b = np.linalg.norm(tr - tl)
    max_width = int(max(width_a, width_b))

    # Compute output height
    height_a = np.linalg.norm(tr - br)
    height_b = np.linalg.norm(tl - bl)
    max_height = int(max(height_a, height_b))

    if max_width <= 0 or max_height <= 0:
        raise ValueError(
            f"Degenerate quadrilateral: computed size {max_width}×{max_height}"
        )

    dst = np.array(
        [[0, 0], [max_width - 1, 0], [max_width - 1, max_height - 1], [0, max_height - 1]],
        dtype="float32",
    )

    M = cv2.getPerspectiveTransform(rect, dst)
    warped = cv2.warpPerspective(image, M, (max_width, max_height))
    return warped


def correct_perspective(image: np.ndarray, *, debug: bool = False) -> np.ndarray:
    """Auto-detect the largest quadrilateral and apply perspective correction.

    The function:
        1. Converts to grayscale and blurs.
        2. Detects edges with Canny.
        3. Finds contours and picks the largest 4-sided one.
        4. Applies :func:`four_point_transform`.

    If no suitable quadrilateral is found the original image is returned
    unchanged.

    Args:
        image: Input BGR image.
        debug: If True, draw contour on a copy and print diagnostic info.

    Returns:
        Perspective-corrected image (BGR), or the original image on failure.
    """
    if image is None:
        raise ValueError("image must not be None")

    orig = image.copy()

    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image.copy()
    gray = cv2.GaussianBlur(gray, (5, 5), 0)
    edged = cv2.Canny(gray, 75, 200)

    contours, _ = cv2.findContours(edged.copy(), cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    contours = sorted(contours, key=cv2.contourArea, reverse=True)[:10]

    screen_cnt = None
    for cnt in contours:
        peri = cv2.arcLength(cnt, True)
        approx = cv2.approxPolyDP(cnt, 0.02 * peri, True)
        if len(approx) == 4:
            screen_cnt = approx
            break

    if screen_cnt is None:
        if debug:
            print("[perspective] No quadrilateral found – returning original image.")
        return orig

    pts = screen_cnt.reshape(4, 2).astype("float32")

    if debug:
        dbg = orig.copy()
        cv2.drawContours(dbg, [screen_cnt], -1, (0, 255, 0), 2)
        print(f"[perspective] Detected quad corners: {pts}")

    try:
        return four_point_transform(orig, pts)
    except ValueError as exc:
        if debug:
            print(f"[perspective] Transform failed: {exc} – returning original image.")
        return orig
