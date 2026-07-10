import { useEffect, useMemo, useRef, useState } from "react";
import { ZoomIn, ZoomOut, Maximize2, Box as BoxIcon, Layers, Camera, Boxes, Crop } from "lucide-react";
import { jobMaskedImageUrl, jobMergedImageUrl, prettifyLabel } from "../lib/api";
import type { Claim, ClaimDetection } from "../lib/claimsStore";
import { SeverityHeatmap3D } from "../features/inspections/SeverityHeatmap3D";
import { DamageCropTile } from "../features/inspections/DamageCropTile";
import { groupDetectionsByPart } from "../lib/groupDetections";

const CLASS_COLORS: Record<string, string> = {
  dent: "#dd8a37", scratch: "#759e1d", crack: "#1775ba", glass_shatter: "#7e53d4",
  lamp_broken: "#305ad8", tire_flat: "#808788", scuff: "#c026d3", crumpled: "#dc2626",
  detached_part: "#0891b2", missing_part: "#be123c", paint_damage: "#65a30d",
};
const colorFor = (d: string) => CLASS_COLORS[d?.toLowerCase()] ?? "#ef4444";

type Mode = "original" | "boxes" | "crops" | "masks" | "union" | "3d";

interface Photo {
  name: string;
  src: string;
  imgW: number;
  imgH: number;
  detections: ClaimDetection[];
  maskSrc?: string;
  unionSrc?: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export function PhotoGalleryWithAnnotations({ claim }: { claim: Claim }) {
  // ── Build the photo set (multi-view grid, or a single photo) ────────────────
  const photos: Photo[] = useMemo(() => {
    if (claim.views && claim.views.length > 0) {
      return claim.views.map((v) => ({
        name: v.name,
        src: v.thumbnail,
        imgW: v.imgW,
        imgH: v.imgH,
        detections: v.detections,
        maskSrc: claim.jobId ? jobMaskedImageUrl(claim.jobId, v.name.toLowerCase()) : undefined,
        unionSrc: claim.jobId ? jobMergedImageUrl(claim.jobId, v.name.toLowerCase()) : undefined,
      }));
    }
    return [{
      name: "Photo",
      src: claim.thumbnail,
      imgW: claim.imgW,
      imgH: claim.imgH,
      detections: claim.detections,
      maskSrc: claim.maskThumbnail,
      unionSrc: claim.mergedThumbnail,
    }];
  }, [claim]);

  const anyDet = photos.some((p) => p.detections.length > 0);
  const anyMask = photos.some((p) => !!p.maskSrc);
  const anyUnion = photos.some((p) => !!p.unionSrc);

  const modes: { key: Mode; label: string; icon: React.ReactNode; show: boolean }[] = [
    { key: "original", label: "Original", icon: <Camera size={13} />, show: true },
    { key: "boxes", label: "Boxes", icon: <BoxIcon size={13} />, show: anyDet },
    { key: "crops", label: "Close-ups", icon: <Crop size={13} />, show: anyDet },
    { key: "masks", label: "Masks", icon: <Layers size={13} />, show: anyMask },
    { key: "union", label: "Union", icon: <Layers size={13} />, show: anyUnion },
    { key: "3d", label: "3D", icon: <Boxes size={13} />, show: anyDet },
  ].filter((m) => m.show);

  const [mode, setMode] = useState<Mode>(anyDet ? "boxes" : "original");
  const [active, setActive] = useState(0);           // active photo index
  const [selected, setSelected] = useState<number | null>(null); // selected detection idx (in active photo)
  const [hovered, setHovered] = useState<number | null>(null);
  const [overlayErr, setOverlayErr] = useState(false);

  const photo = photos[active] ?? photos[0];
  const allDetections = useMemo(() => photos.flatMap((p) => p.detections), [photos]);

  // Reset transient state when the photo/mode changes.
  const [zoom, setZoom] = useState({ s: 1, x: 0, y: 0 });
  useEffect(() => { setZoom({ s: 1, x: 0, y: 0 }); setOverlayErr(false); }, [active, mode]);

  // ── Zoom / pan / pinch ──────────────────────────────────────────────────────
  const vpRef = useRef<HTMLDivElement | null>(null);
  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ dist: number; s: number } | null>(null);
  const panRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const clampPan = (s: number, x: number, y: number) => {
    const vp = vpRef.current;
    if (!vp) return { s, x, y };
    const w = vp.clientWidth, h = vp.clientHeight;
    return { s, x: clamp(x, w * (1 - s), 0), y: clamp(y, h * (1 - s), 0) };
  };

  const zoomAt = (cx: number, cy: number, factor: number) => {
    setZoom((z) => {
      const ns = clamp(z.s * factor, 1, 5);
      if (ns === z.s) return z;
      const nx = cx - ((cx - z.x) / z.s) * ns;
      const ny = cy - ((cy - z.y) / z.s) * ns;
      return ns <= 1 ? { s: 1, x: 0, y: 0 } : clampPan(ns, nx, ny);
    });
  };

  const onWheel = (e: React.WheelEvent) => {
    if (mode === "3d") return;
    e.preventDefault();
    const rect = vpRef.current!.getBoundingClientRect();
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.18 : 1 / 1.18);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (mode === "3d") return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), s: zoom.s };
      panRef.current = null;
    } else if (zoom.s > 1) {
      panRef.current = { x: e.clientX, y: e.clientY, ox: zoom.x, oy: zoom.y };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const rect = vpRef.current!.getBoundingClientRect();
      const mx = (a.x + b.x) / 2 - rect.left, my = (a.y + b.y) / 2 - rect.top;
      const target = clamp(pinchRef.current.s * (dist / pinchRef.current.dist), 1, 5);
      setZoom((z) => {
        const nx = mx - ((mx - z.x) / z.s) * target;
        const ny = my - ((my - z.y) / z.s) * target;
        return target <= 1 ? { s: 1, x: 0, y: 0 } : clampPan(target, nx, ny);
      });
    } else if (panRef.current) {
      const dx = e.clientX - panRef.current.x, dy = e.clientY - panRef.current.y;
      setZoom((z) => clampPan(z.s, panRef.current!.ox + dx, panRef.current!.oy + dy));
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchRef.current = null;
    if (pointers.current.size === 0) panRef.current = null;
  };

  const resetZoom = () => setZoom({ s: 1, x: 0, y: 0 });
  const btnZoom = (f: number) => {
    const vp = vpRef.current;
    if (vp) zoomAt(vp.clientWidth / 2, vp.clientHeight / 2, f);
  };

  // Clicking a damage in the inventory navigates to its photo + highlights it.
  const focusDetection = (photoIdx: number, detIdx: number) => {
    setActive(photoIdx);
    if (mode === "3d" || mode === "masks" || mode === "union") setMode("boxes");
    setSelected(detIdx);
    resetZoom();
  };

  const baseSrc = mode === "masks" ? photo.maskSrc : mode === "union" ? photo.unionSrc : photo.src;
  const showBoxes = mode === "boxes" && !overlayErr;

  // ── Render ──────────────────────────────────────────────────────────────────
  const chipStyle = (on: boolean): React.CSSProperties => ({
    display: "inline-flex", alignItems: "center", gap: "6px",
    padding: "7px 13px", borderRadius: "999px", cursor: "pointer",
    border: `1px solid ${on ? "#232323" : "#E5DED2"}`,
    background: on ? "var(--accent, #232323)" : "#ffffff",
    color: on ? "var(--accent-foreground, #ffffff)" : "#685D54",
    fontSize: "12px", fontWeight: 700, transition: "all 0.14s ease",
  });

  return (
    <div style={{ display: "grid", gridTemplateColumns: mode === "boxes" ? "minmax(0, 1.7fr) minmax(240px, 1fr)" : "1fr", gap: "18px", alignItems: "start" }}>
      {/* ── Left: viewer ────────────────────────────────────────────────────── */}
      {/* Boxes keeps the 2-col grid; Close-ups/3D fill full width; Original/Masks/
          Union go full-width but are capped so a landscape photo doesn't blow up huge. */}
      <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: "10px", width: "100%", maxWidth: mode === "boxes" || mode === "3d" || mode === "crops" ? "none" : "860px", margin: mode === "boxes" || mode === "3d" || mode === "crops" ? "0" : "0 auto" }}>
        {/* Overlay toggles */}
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          {modes.map((m) => (
            <button key={m.key} style={chipStyle(mode === m.key)} onClick={() => setMode(m.key)}>
              {m.icon}{m.label}
            </button>
          ))}
        </div>

        {mode === "3d" ? (
          <SeverityHeatmap3D detections={allDetections} />
        ) : mode === "crops" ? (
          <CropsView photos={photos} />
        ) : (
          <>
            {/* Zoomable viewport */}
            <div
              ref={vpRef}
              onWheel={onWheel}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onDoubleClick={() => setZoom((z) => (z.s > 1 ? { s: 1, x: 0, y: 0 } : clampPan(2.4, 0, 0)))}
              style={{
                position: "relative", overflow: "hidden", borderRadius: "12px",
                border: "1px solid #E5DED2", background: "#0a0f14",
                aspectRatio: `${photo.imgW} / ${photo.imgH}`, maxHeight: "72vh",
                touchAction: "none", cursor: zoom.s > 1 ? "grab" : "default", userSelect: "none",
              }}
            >
              <div style={{ position: "absolute", inset: 0, transformOrigin: "0 0", transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})` }}>
                {baseSrc && (
                  <img
                    src={baseSrc} alt={`${photo.name} · ${mode}`} draggable={false}
                    onError={() => (mode === "masks" || mode === "union") && setOverlayErr(true)}
                    style={{ width: "100%", height: "100%", objectFit: "fill", display: "block", pointerEvents: "none" }}
                  />
                )}
                {/* Annotation boxes (scale with the image) */}
                {showBoxes && photo.detections.map((d, i) => {
                  const [x1, y1, x2, y2] = d.bbox;
                  const c = colorFor(d.damage);
                  const on = selected === i || hovered === i;
                  const dim = (selected !== null || hovered !== null) && !on;
                  return (
                    <div
                      key={i}
                      onMouseEnter={() => setHovered(i)}
                      onMouseLeave={() => setHovered(null)}
                      onClick={() => setSelected(i)}
                      style={{
                        position: "absolute",
                        left: `${(x1 / photo.imgW) * 100}%`, top: `${(y1 / photo.imgH) * 100}%`,
                        width: `${((x2 - x1) / photo.imgW) * 100}%`, height: `${((y2 - y1) / photo.imgH) * 100}%`,
                        border: `${on ? 3 : 2}px solid ${c}`, borderRadius: "3px",
                        boxShadow: on ? `0 0 0 2px ${c}66` : "none",
                        background: on ? `${c}22` : "transparent",
                        opacity: dim ? 0.35 : 1, transition: "opacity 0.15s, border-width 0.1s",
                        cursor: "pointer",
                      }}
                    >
                      <span style={{
                        position: "absolute", top: 0, left: 0, transform: "translateY(-100%)",
                        background: c, color: "#fff", fontSize: `${11 / zoom.s}px`, fontWeight: 800,
                        padding: `${1 / zoom.s}px ${4 / zoom.s}px`, borderRadius: `${3 / zoom.s}px`,
                        whiteSpace: "nowrap", fontFamily: "monospace",
                      }}>{i + 1}</span>
                    </div>
                  );
                })}
              </div>

              {(overlayErr && (mode === "masks" || mode === "union")) && (
                <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#cbd5e1", fontSize: "12px", textAlign: "center", padding: "20px" }}>
                  {mode === "masks" ? "Mask" : "Union"} overlay isn't available for this photo.
                </div>
              )}

              {/* Zoom controls */}
              <div style={{ position: "absolute", right: "10px", bottom: "10px", display: "flex", flexDirection: "column", gap: "6px" }}>
                {[
                  { icon: <ZoomIn size={15} />, on: () => btnZoom(1.3), title: "Zoom in" },
                  { icon: <ZoomOut size={15} />, on: () => btnZoom(1 / 1.3), title: "Zoom out" },
                  { icon: <Maximize2 size={14} />, on: resetZoom, title: "Reset" },
                ].map((b, i) => (
                  <button key={i} title={b.title} onClick={b.on}
                    style={{ width: "30px", height: "30px", borderRadius: "8px", border: "none", cursor: "pointer",
                      background: "rgba(255,255,255,0.92)", color: "#232323", display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 2px 8px rgba(0,0,0,0.25)" }}>
                    {b.icon}
                  </button>
                ))}
              </div>
              {zoom.s > 1 && (
                <div style={{ position: "absolute", left: "10px", bottom: "10px", background: "rgba(0,0,0,0.6)", color: "#fff", fontSize: "10px", fontWeight: 700, padding: "3px 8px", borderRadius: "20px" }}>
                  {zoom.s.toFixed(1)}×
                </div>
              )}
            </div>

            {/* Thumbnail strip (multi-view) */}
            {photos.length > 1 && (
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                {photos.map((p, i) => (
                  <button key={p.name} onClick={() => { setActive(i); setSelected(null); }}
                    title={p.name}
                    style={{ padding: 0, border: `2px solid ${i === active ? "var(--accent, #232323)" : "#E5DED2"}`, borderRadius: "8px", overflow: "hidden", cursor: "pointer", background: "#000", width: "64px", height: "48px", flexShrink: 0 }}>
                    <img src={p.src} alt={p.name} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                  </button>
                ))}
              </div>
            )}
            <div style={{ fontSize: "10px", color: "#A39382" }}>
              Scroll or pinch to zoom · drag to pan · double-click to reset{photos.length > 1 ? ` · ${photo.name} view` : ""}
            </div>
          </>
        )}
      </div>

      {/* ── Right: damage inventory. Only shown on the Boxes tab, where clicking a
             row highlights its box on the image. Original/Masks/Union show a clean
             full-width image (no sync target); 3D has its own summary. It also
             avoids duplicating the Findings list in the Assessment & Cost card. ── */}
      {mode === "boxes" && (
      <div style={{ minWidth: 0, background: "#ffffff", border: "1px solid #E5DED2", borderRadius: "12px", overflow: "hidden" }}>
        <div style={{ padding: "10px 14px", background: "#EFE8DC", borderBottom: "1px solid rgba(0,0,0,0.05)" }}>
          <span style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em" }}>
            DAMAGE INVENTORY ({allDetections.length})
          </span>
        </div>
        <div style={{ maxHeight: "60vh", overflowY: "auto" }}>
          {allDetections.length === 0 ? (
            <div style={{ padding: "20px", fontSize: "12px", color: "#685D54", textAlign: "center" }}>No damage detected.</div>
          ) : (
            photos.map((p, pi) =>
              p.detections.map((d, di) => {
                const c = colorFor(d.damage);
                const isActiveRow = pi === active && (selected === di || hovered === di) && mode !== "3d";
                return (
                  <div
                    key={`${pi}-${di}`}
                    onClick={() => focusDetection(pi, di)}
                    onMouseEnter={() => { if (pi === active) setHovered(di); }}
                    onMouseLeave={() => setHovered(null)}
                    style={{
                      display: "flex", alignItems: "center", gap: "10px", padding: "10px 12px",
                      borderBottom: "1px solid rgba(0,0,0,0.04)", cursor: "pointer",
                      background: isActiveRow ? `${c}14` : "transparent",
                      borderLeft: `3px solid ${c}`, transition: "background 0.12s",
                    }}
                  >
                    <span style={{ background: c, color: "#fff", fontSize: "10px", fontWeight: 800, borderRadius: "4px", padding: "1px 6px", fontFamily: "monospace", flexShrink: 0 }}>{di + 1}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: "12px", fontWeight: 600, color: "#232323", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {prettifyLabel(d.part)}
                      </div>
                      <div style={{ fontSize: "10px", color: "#685D54", textTransform: "capitalize" }}>
                        {d.damage.replace(/_/g, " ")}{photos.length > 1 ? ` · ${p.name}` : ""}
                      </div>
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "2px", flexShrink: 0 }}>
                      <span style={{ fontSize: "9px", fontWeight: 700, textTransform: "uppercase", color: c }}>{d.severity}</span>
                      {d.confidence > 0 && <span style={{ fontSize: "9px", color: "#A39382" }}>{Math.round(d.confidence * 100)}%</span>}
                    </div>
                  </div>
                );
              }),
            )
          )}
        </div>
      </div>
      )}
    </div>
  );
}

/**
 * "Close-ups" tab — one zoomed, aspect-uniform crop per damaged PART (a part
 * with several damage instances becomes one crop covering all of them). Reuses
 * DamageCropTile so these match the live Inspection page and the exported report.
 * `imgW/imgH` is the ORIGINAL bbox coordinate space; DamageCropTile rescales
 * against the (possibly downscaled) stored thumbnail internally.
 */
function CropsView({ photos }: { photos: Photo[] }) {
  const withDamage = photos.filter((p) => p.detections.length > 0);
  if (!withDamage.length) {
    return (
      <div style={{ padding: "32px", textAlign: "center", color: "#685D54", fontSize: "13px", background: "#ffffff", border: "1px solid #E5DED2", borderRadius: "12px" }}>
        No damage close-ups for this claim.
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      {withDamage.map((p) => {
        const groups = groupDetectionsByPart(p.detections);
        return (
          <div key={p.name}>
            {photos.length > 1 && (
              <div style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "10px" }}>
                {prettifyLabel(p.name)} · {groups.length} area{groups.length === 1 ? "" : "s"}
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "14px" }}>
              {groups.map((g, i) => (
                <div key={i} style={{ minWidth: 0 }}>
                  <DamageCropTile src={p.src} bbox={g.partRoi ?? g.bbox} sourceSize={{ w: p.imgW, h: p.imgH }} damages={g.damages} confidence={g.confidence} fill />
                  <div style={{ marginTop: "6px", fontSize: "11.5px", fontWeight: 700, color: "#232323" }}>{prettifyLabel(g.part)}</div>
                  <div style={{ fontSize: "10px", color: "#685D54", textTransform: "capitalize" }}>{g.severity} · {g.damages.map((d) => d.replace(/_/g, " ")).join(" + ")}</div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
