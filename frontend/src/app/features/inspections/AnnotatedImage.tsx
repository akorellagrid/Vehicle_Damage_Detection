import { useEffect, useRef, useState } from "react";
import type { DetectionWithBBox } from "../../lib/api";

// Per-damage-class colours (kept readable; loosely matches the backend palette).
// MUST cover every class in VALID_DAMAGE_CLASSES (models/vlm_reasoning/pi_agent.py)
// so each damage type is visually distinct in the instance overlay.
const CLASS_COLORS: Record<string, string> = {
  dent: "#dd8a37",
  scratch: "#759e1d",
  crack: "#1775ba",
  glass_shatter: "#7e53d4",
  lamp_broken: "#305ad8",
  tire_flat: "#808788",
  mirror_broken: "#0ea5e9",
  paint_damage: "#16a34a",
  scuff: "#a3a30d",
  bent: "#e0731a",
  crumpled: "#c2410c",
  missing_part: "#be123c",
  detached_part: "#db2777",
  wheel_damage: "#6b7280",
  structural_damage: "#991b1b",
};
const DEFAULT_COLOR = "#ef4444";

interface AnnotatedImageProps {
  src: string;
  detections: DetectionWithBBox[];
  /** Hide the label chips, leaving only the boxes. */
  hideLabels?: boolean;
  /**
   * Original image dimensions the bbox coords refer to. Pass this when `src` is a
   * downscaled thumbnail (e.g. a saved claim) so boxes still map correctly. If
   * omitted, the natural size is read from the loaded <img>.
   */
  naturalSize?: { w: number; h: number };
}

/**
 * Renders an image with bounding boxes overlaid exactly where the AI detected
 * damage. Box coordinates are in the ORIGINAL image's pixel space, so we convert
 * them to percentages of the natural dimensions — the overlay then scales with
 * the displayed image at any size (no manual measurement needed).
 */
export function AnnotatedImage({ src, detections, hideLabels, naturalSize }: AnnotatedImageProps) {
  const [loaded, setLoaded] = useState<{ w: number; h: number } | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const nat = naturalSize ?? loaded;

  // A cached image is already `complete` on remount, so its onLoad never fires —
  // read the natural size directly so the boxes don't vanish when returning to
  // the page. Re-runs if the src changes.
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth) {
      setLoaded({ w: img.naturalWidth, h: img.naturalHeight });
    }
  }, [src]);

  return (
    <div style={{ position: "relative", width: "100%", lineHeight: 0 }}>
      <img
        ref={imgRef}
        src={src}
        alt="Damage assessment"
        onLoad={(e) =>
          setLoaded({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
        }
        style={{
          width: "100%",
          height: "auto",
          display: "block",
          borderRadius: "12px",
          border: "1px solid rgba(0,0,0,0.08)",
        }}
      />

      {nat &&
        detections.map((d, i) => {
          const [x1, y1, x2, y2] = d.bbox;
          if (x2 <= x1 || y2 <= y1) return null;

          const left   = (x1 / nat.w) * 100;
          const top    = (y1 / nat.h) * 100;
          const width  = ((x2 - x1) / nat.w) * 100;
          const height = ((y2 - y1) / nat.h) * 100;
          const color  = CLASS_COLORS[d.damage] ?? DEFAULT_COLOR;
          const num    = i + 1;

          return (
            <div
              key={i}
              title={`${num}. ${d.damage.replace(/_/g, " ")}${d.confidence > 0 ? ` · ${Math.round(d.confidence * 100)}%` : ""}`}
              style={{
                position: "absolute",
                left: `${left}%`,
                top: `${top}%`,
                width: `${width}%`,
                height: `${height}%`,
                border: `2px solid ${color}`,
                borderRadius: "4px",
                boxShadow: "0 0 0 1px rgba(0,0,0,0.35)",
                boxSizing: "border-box",
              }}
            >
              {!hideLabels && (
                /* Numbered badge — fixed size, never overlaps adjacent boxes */
                <span
                  style={{
                    position: "absolute",
                    top: top > 6 ? "auto" : "2px",
                    bottom: top > 6 ? "100%" : "auto",
                    left: "-2px",
                    marginBottom: top > 6 ? "3px" : 0,
                    background: color,
                    color: "var(--accent-foreground, #ffffff)",
                    fontSize: "10px",
                    fontWeight: 800,
                    lineHeight: 1,
                    padding: "3px 5px",
                    borderRadius: "4px",
                    fontFamily: "ui-monospace, monospace",
                    whiteSpace: "nowrap",
                    pointerEvents: "none",
                    userSelect: "none",
                  }}
                >
                  {num}
                </span>
              )}
            </div>
          );
        })}
    </div>
  );
}

export { CLASS_COLORS };
