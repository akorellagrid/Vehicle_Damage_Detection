/**
 * frontend/src/app/lib/cropMath.ts
 *
 * Shared crop geometry + rendering — used by both the live `DamageCropTile`
 * component (canvas, React) and the exported PDF/Word report generator
 * (`reportExport.ts`, which needs a static `<img>` data URL instead, since
 * Word documents don't execute JS/render `<canvas>`). Keeping the math in one
 * place means an exported report's crops look identical to the live app's.
 */

// Padding around the raw bbox — generous on purpose. The goal isn't a tight
// crop of just the damage pixels, it's showing more of the part (bumper, door,
// fender...) the damage sits on, since the VLM only gives us a damage-sized
// box, not the part's actual panel boundary. A bigger pad approximates that.
const PAD_RATIO = 0.35;
// Floor so a tiny scratch's crop doesn't render as an unreadable postage-stamp.
const MIN_CROP_PX = 200;
// Hard cap as a fraction of the PHOTO's own size — without this, generous
// padding + the floor above can balloon two nearby damages (e.g. hood + bumper
// on a close-up shot) into nearly the same giant crop, making every tile look
// identical. Capping keeps each crop distinct even on a tightly-framed photo.
const MAX_CROP_RATIO = 0.42;
// Target aspect ratio (w/h) every tile is corrected toward, so a grid of crops
// from wildly different box shapes (thin scratch vs. squarish dent) looks uniform.
export const CROP_TARGET_ASPECT = 4 / 3;
// Low-mounted damage (rocker panels, sills, lower bumper edges) sits right above
// the ground in the photo — splitting vertical padding evenly wastes half the
// crop on plain asphalt. Bias extra room UPWARD (toward the body) instead of
// splitting 50/50, so these crops show more of the actual panel, not the ground.
const VERTICAL_BIAS_UP = 0.7; // 70% of vertical padding goes above the box, 30% below

/** Clamp a padded/aspect-corrected crop rect to stay inside [0, w] x [0, h]. */
export function fitCropRect(
  x1: number, y1: number, x2: number, y2: number,
  imgW: number, imgH: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const bw = x2 - x1, bh = y2 - y1;

  // Pad, then floor the box up to a minimum absolute size. Vertical padding is
  // split unevenly (VERTICAL_BIAS_UP above / rest below) instead of 50/50 — see
  // constant comment. Horizontal stays centered; there's no equivalent "which
  // side is useless" pattern for left/right.
  const padW = Math.max(bw * PAD_RATIO, (MIN_CROP_PX - bw) / 2, 0);
  const padH = Math.max(bh * PAD_RATIO, (MIN_CROP_PX - bh) / 2, 0);
  let cx1 = x1 - padW, cx2 = x2 + padW;
  let cy1 = y1 - padH * 2 * VERTICAL_BIAS_UP, cy2 = y2 + padH * 2 * (1 - VERTICAL_BIAS_UP);

  // Cap absolute crop size relative to the photo — see MAX_CROP_RATIO comment.
  // Shrinks around each dimension's OWN current center (which already reflects
  // the vertical bias above), so capping doesn't undo that bias.
  const maxW = imgW * MAX_CROP_RATIO, maxH = imgH * MAX_CROP_RATIO;
  if (cx2 - cx1 > maxW) {
    const cx = (cx1 + cx2) / 2;
    cx1 = cx - maxW / 2; cx2 = cx + maxW / 2;
  }
  if (cy2 - cy1 > maxH) {
    const cy = (cy1 + cy2) / 2;
    cy1 = cy - maxH / 2; cy2 = cy + maxH / 2;
  }

  // Aspect-correct: expand the SHORTER dimension so every tile is ~TARGET_ASPECT,
  // rather than stretching the drawn image (which would distort it). Any extra
  // vertical growth needed here keeps the same up/down bias.
  let w = cx2 - cx1, h = cy2 - cy1;
  const aspect = w / h;
  if (aspect < CROP_TARGET_ASPECT) {
    const targetW = h * CROP_TARGET_ASPECT;
    const grow = (targetW - w) / 2;
    cx1 -= grow; cx2 += grow;
  } else if (aspect > CROP_TARGET_ASPECT) {
    const targetH = w / CROP_TARGET_ASPECT;
    const grow = targetH - h;
    cy1 -= grow * VERTICAL_BIAS_UP; cy2 += grow * (1 - VERTICAL_BIAS_UP);
  }

  // Clamp into image bounds (shift rather than shrink, so aspect stays correct
  // unless the crop is genuinely larger than the whole image).
  w = Math.min(cx2 - cx1, imgW);
  h = Math.min(cy2 - cy1, imgH);
  if (cx1 < 0) { cx2 -= cx1; cx1 = 0; }
  if (cy1 < 0) { cy2 -= cy1; cy1 = 0; }
  if (cx2 > imgW) { cx1 -= (cx2 - imgW); cx2 = imgW; }
  if (cy2 > imgH) { cy1 -= (cy2 - imgH); cy2 = imgH; }
  cx1 = Math.max(0, cx1);
  cy1 = Math.max(0, cy1);

  return { sx: cx1, sy: cy1, sw: cx2 - cx1, sh: cy2 - cy1 };
}

/**
 * Renders one crop as a static JPEG data URL — used by the PDF/Word export
 * path, which needs a real embedded image (Word doesn't run JS/render canvas
 * at all, and a PDF opened later shouldn't depend on live script re-running).
 * `sourceSize` is the coordinate space `bbox` was computed against, when it
 * differs from `src`'s own actual pixel size (e.g. a downscaled thumbnail).
 */
export function cropToDataUrl(
  src: string,
  bbox: number[],
  sourceSize: { w: number; h: number } | undefined,
  width = 220,
): Promise<string | null> {
  return new Promise((resolve) => {
    const [bx1, by1, bx2, by2] = bbox;
    if (bx2 <= bx1 || by2 <= by1) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const renderedW = img.naturalWidth, renderedH = img.naturalHeight;
        const srcW = sourceSize?.w ?? renderedW, srcH = sourceSize?.h ?? renderedH;
        const scaleX = srcW > 0 ? renderedW / srcW : 1;
        const scaleY = srcH > 0 ? renderedH / srcH : 1;
        const x1 = bx1 * scaleX, y1 = by1 * scaleY, x2 = bx2 * scaleX, y2 = by2 * scaleY;

        const { sx, sy, sw, sh } = fitCropRect(x1, y1, x2, y2, renderedW, renderedH);
        const height = Math.round(width / CROP_TARGET_ASPECT);

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) { resolve(null); return; }
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
