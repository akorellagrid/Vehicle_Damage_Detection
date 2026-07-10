import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronsLeftRight } from "lucide-react";

export interface ComparisonSliderProps {
  /** "split" = two side-by-side panels; "overlay" = before/after image wipe. */
  mode?: "split" | "overlay";
  /** Split mode content. */
  left?: React.ReactNode;
  right?: React.ReactNode;
  /** Overlay mode images. */
  beforeSrc?: string;
  afterSrc?: string;
  beforeLabel?: string;
  afterLabel?: string;
  /** Initial divider position (0–100). */
  initial?: number;
  /** Overlay height (split mode auto-heights to content). */
  height?: number | string;
  /** How close to an edge the divider can go (split mode), in %. */
  minPct?: number;
}

export function ComparisonSlider({
  mode = "split",
  left,
  right,
  beforeSrc,
  afterSrc,
  beforeLabel = "Before",
  afterLabel = "After",
  initial = 50,
  height = 380,
  minPct = 20,
}: ComparisonSliderProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState(initial);
  const [width, setWidth] = useState(0);
  const dragging = useRef(false);

  // Track container width (for sizing the overlay's "after" image).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const clampFor = mode === "overlay" ? 0 : minPct;
  const setFromClientX = useCallback((clientX: number) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const p = ((clientX - r.left) / r.width) * 100;
    setPos(Math.max(clampFor, Math.min(100 - clampFor, p)));
  }, [clampFor]);

  const onDown = (e: React.PointerEvent) => {
    dragging.current = true;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setFromClientX(e.clientX);
  };
  const onMove = (e: React.PointerEvent) => { if (dragging.current) setFromClientX(e.clientX); };
  const onUp = () => { dragging.current = false; };

  const accent = "var(--accent, #232323)";

  // Draggable divider handle (shared by both modes).
  const Divider = (
    <div
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      role="separator" aria-label="Drag to compare"
      style={{
        position: "absolute", top: 0, bottom: 0, left: `${pos}%`, transform: "translateX(-50%)",
        width: "26px", cursor: "ew-resize", zIndex: 6, touchAction: "none",
        display: "flex", alignItems: "center", justifyContent: "center",
      }}
    >
      <div style={{ position: "absolute", top: 0, bottom: 0, width: "2px", background: accent, opacity: 0.85 }} />
      <div style={{
        width: "32px", height: "32px", borderRadius: "50%", background: "#ffffff",
        border: `2px solid ${accent}`, display: "flex", alignItems: "center", justifyContent: "center",
        boxShadow: "0 2px 8px rgba(0,0,0,0.18)", color: accent,
      }}>
        <ChevronsLeftRight size={16} />
      </div>
    </div>
  );

  // ── Overlay (before/after image wipe) ───────────────────────────────────────
  if (mode === "overlay") {
    return (
      <div
        ref={ref}
        onPointerMove={onMove} onPointerUp={onUp}
        style={{ position: "relative", width: "100%", height, borderRadius: "14px", overflow: "hidden", userSelect: "none", touchAction: "none", background: "#0a0f14" }}
      >
        {beforeSrc && <img src={beforeSrc} alt={beforeLabel} draggable={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />}
        {/* "after" clipped to the divider position; inner image sized to full width so it doesn't squish */}
        <div style={{ position: "absolute", top: 0, left: 0, bottom: 0, width: `${pos}%`, overflow: "hidden" }}>
          {afterSrc && <img src={afterSrc} alt={afterLabel} draggable={false} style={{ position: "absolute", top: 0, left: 0, height: "100%", width: `${width}px`, maxWidth: "none", objectFit: "cover" }} />}
        </div>
        <span style={{ position: "absolute", top: "10px", left: "12px", fontSize: "10px", fontWeight: 700, color: "#fff", background: "rgba(0,0,0,0.55)", padding: "3px 9px", borderRadius: "20px", zIndex: 4 }}>{afterLabel}</span>
        <span style={{ position: "absolute", top: "10px", right: "12px", fontSize: "10px", fontWeight: 700, color: "#fff", background: "rgba(0,0,0,0.55)", padding: "3px 9px", borderRadius: "20px", zIndex: 4 }}>{beforeLabel}</span>
        {Divider}
      </div>
    );
  }

  // ── Split (side-by-side panels) ─────────────────────────────────────────────
  return (
    <div
      ref={ref}
      onPointerMove={onMove} onPointerUp={onUp}
      style={{ position: "relative", display: "flex", alignItems: "stretch", width: "100%", userSelect: dragging.current ? "none" : "auto" }}
    >
      <div style={{ width: `${pos}%`, minWidth: 0, overflow: "hidden", paddingRight: "14px" }}>{left}</div>
      <div style={{ width: `${100 - pos}%`, minWidth: 0, overflow: "hidden", paddingLeft: "14px" }}>{right}</div>
      {Divider}
    </div>
  );
}
