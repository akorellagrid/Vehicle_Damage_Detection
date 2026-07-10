import { useEffect, useRef } from "react";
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
  /** Rendered canvas width in CSS px — height follows TARGET_ASPECT. */
  width?: number;
}

/**
 * Renders a zoomed-in crop of ONE damaged PART, instead of relying on a box
 * drawn over the full photo — a loose VLM box still fully contains the
 * damage, so cropping+zooming hides box imprecision that a thin rectangle over
 * the whole car would visibly expose. If a part has multiple damage
 * instances, the caller passes the UNION of their boxes plus every damage
 * type found — one tile, one crop, all damages listed on it.
 */
export function DamageCropTile({ src, bbox, sourceSize, damages, confidence, width = 220 }: DamageCropTileProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const height = Math.round(width / CROP_TARGET_ASPECT);
  const color = CLASS_COLORS[damages[0]] ?? DEFAULT_COLOR;

  useEffect(() => {
    const [bx1, by1, bx2, by2] = bbox;
    if (bx2 <= bx1 || by2 <= by1) return;

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      // bbox may be expressed in a different (usually larger, original-photo)
      // coordinate space than the actual pixels of the loaded `src` — rescale
      // proportionally before cropping so we index into the real raster correctly.
      const renderedW = img.naturalWidth, renderedH = img.naturalHeight;
      const srcW = sourceSize?.w ?? renderedW, srcH = sourceSize?.h ?? renderedH;
      const scaleX = srcW > 0 ? renderedW / srcW : 1;
      const scaleY = srcH > 0 ? renderedH / srcH : 1;
      const x1 = bx1 * scaleX, y1 = by1 * scaleY, x2 = bx2 * scaleX, y2 = by2 * scaleY;

      const { sx, sy, sw, sh } = fitCropRect(x1, y1, x2, y2, renderedW, renderedH);
      canvas.width = width;
      canvas.height = height;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);
    };
    img.src = src;
  }, [src, sourceSize?.w, sourceSize?.h, bbox.join(","), width, height]);

  return (
    <div style={{ width, borderRadius: "12px", overflow: "hidden", border: `1px solid ${color}33`, background: "#0a0f14" }}>
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        style={{ display: "block", width: "100%", height: "auto" }}
      />
      <div style={{ padding: "4px 8px", fontSize: "10px", fontWeight: 700, color: "#fff", background: `${color}cc`, display: "flex", justifyContent: "space-between", gap: "6px" }}>
        <span style={{ textTransform: "capitalize" }}>{damages.map((d) => d.replace(/_/g, " ")).join(" + ")}</span>
        {confidence !== undefined && <span style={{ flexShrink: 0 }}>{Math.round(confidence * 100)}%</span>}
      </div>
    </div>
  );
}
