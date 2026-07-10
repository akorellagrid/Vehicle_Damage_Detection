import { useEffect, useRef, useState } from "react";
import { CLASS_COLORS } from "./AnnotatedImage";
import { fitCropRect, CROP_TARGET_ASPECT } from "../../lib/cropMath";

const DEFAULT_COLOR = "#ef4444";

interface DamageCropTileProps {
  src: string;
  /** [x1, y1, x2, y2] — pixel coords in `sourceSize` space (defaults to the
   *  actual pixel size of `src` itself if sourceSize is omitted). Union of ALL
   *  damage instances on this part, if there's more than one. */
  bbox: number[];
  /**
   * The coordinate space `bbox` was computed against, when that's NOT the
   * same as `src`'s own actual pixel dimensions — e.g. a Claims/Reports
   * thumbnail is downscaled for storage, but bbox was computed against the
   * original full-res upload. When provided and it differs from `src`'s
   * loaded size, bbox is rescaled proportionally before cropping. Omit this
   * when `src` IS the original full-res image (e.g. the live Inspection page).
   */
  sourceSize?: { w: number; h: number };
  /** All damage types found on this part (e.g. ["crumpled", "crack"]) — one
   *  crop covers the whole part, listing every damage type found on it,
   *  instead of a separate tile per instance. */
  damages: string[];
  confidence?: number;
  /** Internal render resolution in CSS px (also the tile's fixed width unless
   *  `fill` is set). Height follows CROP_TARGET_ASPECT. */
  width?: number;
  /** Stretch the tile to fill its container (a responsive card-grid cell)
   *  instead of a fixed pixel width. Aspect ratio is preserved either way. */
  fill?: boolean;
}

/**
 * Renders a zoomed-in crop of ONE damaged PART, instead of relying on a box
 * drawn over the full photo — a loose VLM box still fully contains the
 * damage, so cropping+zooming hides box imprecision that a thin rectangle over
 * the whole car would visibly expose. If a part has multiple damage
 * instances, the caller passes the UNION of their boxes plus every damage
 * type found — one tile, one crop, all damages listed on it.
 */
export function DamageCropTile({ src, bbox, sourceSize, damages, confidence, width = 220, fill = false }: DamageCropTileProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const color = CLASS_COLORS[damages[0]] ?? DEFAULT_COLOR;
  // Draw at device-pixel resolution so the crop stays crisp when CSS scales the
  // canvas up to fill a wide card cell.
  const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  const RES = Math.round(width * dpr);
  const RESH = Math.round(RES / CROP_TARGET_ASPECT);

  useEffect(() => {
    setFailed(false);
    if (!src || !bbox || bbox.length < 4) { setFailed(true); return; }
    const [bx1, by1, bx2, by2] = bbox;
    if (bx2 <= bx1 || by2 <= by1) { setFailed(true); return; }

    let cancelled = false;
    const img = new Image();
    // NOTE: intentionally no crossOrigin. This canvas only ever DRAWS the image
    // (never reads pixels back via getImageData/toDataURL), so it doesn't need a
    // CORS-clean canvas — and requesting one ("anonymous") makes a backend image
    // served without CORS headers fail to load entirely, leaving the tile blank.
    img.onload = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      const renderedW = img.naturalWidth, renderedH = img.naturalHeight;
      if (!ctx || !renderedW || !renderedH) { setFailed(true); return; }

      // bbox may be expressed in a different (usually larger, original-photo)
      // coordinate space than the actual pixels of the loaded `src` — rescale
      // proportionally before cropping so we index into the real raster correctly.
      const srcW = sourceSize?.w ?? renderedW, srcH = sourceSize?.h ?? renderedH;
      const scaleX = srcW > 0 ? renderedW / srcW : 1;
      const scaleY = srcH > 0 ? renderedH / srcH : 1;
      const x1 = bx1 * scaleX, y1 = by1 * scaleY, x2 = bx2 * scaleX, y2 = by2 * scaleY;

      const { sx, sy, sw, sh } = fitCropRect(x1, y1, x2, y2, renderedW, renderedH);
      canvas.width = RES;
      canvas.height = RESH;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, RES, RESH);
    };
    img.onerror = () => { if (!cancelled) setFailed(true); };
    img.src = src;
    return () => { cancelled = true; };
  }, [src, sourceSize?.w, sourceSize?.h, bbox?.join(","), RES, RESH]);

  return (
    <div style={{ width: fill ? "100%" : width, maxWidth: "100%", borderRadius: "12px", overflow: "hidden", border: `1px solid ${color}33`, background: "#0a0f14" }}>
      {/* Aspect-ratio box: reserves visible space immediately, so the tile never
          collapses to zero height while the image loads (or if it fails). */}
      <div style={{ position: "relative", width: "100%", aspectRatio: `${CROP_TARGET_ASPECT}` }}>
        <canvas
          ref={canvasRef}
          width={RES}
          height={RESH}
          style={{ display: "block", width: "100%", height: "100%", objectFit: "cover", opacity: failed ? 0 : 1 }}
        />
        {failed && (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: "10px", fontWeight: 600, color: "#8a97a5" }}>
            No preview
          </div>
        )}
      </div>
      <div style={{ padding: "4px 8px", fontSize: "10px", fontWeight: 700, color: "#fff", background: `${color}cc`, display: "flex", justifyContent: "space-between", gap: "6px" }}>
        <span style={{ textTransform: "capitalize", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{damages.map((d) => d.replace(/_/g, " ")).join(" + ")}</span>
        {confidence !== undefined && <span style={{ flexShrink: 0 }}>{Math.round(confidence * 100)}%</span>}
      </div>
    </div>
  );
}
