import { useState } from "react";
import type { DetectionWithBBox } from "../../lib/api";
import { prettifyLabel } from "../../lib/api";

// ── Types & constants ──────────────────────────────────────────────────────────

type SevLevel = "none" | "minor" | "moderate" | "severe";
const SEV_SCORE: Record<string, number> = { minor: 1, moderate: 2, severe: 3 };

const SEV = {
  none:     { fill: "transparent", stroke: "transparent", dot: "#d1d5db", label: "No Damage", textColor: "#6b7280", bg: "#f9fafb",  border: "#e5e7eb" },
  minor:    { fill: "#86efac",     stroke: "#16a34a",     dot: "#22c55e", label: "Minor",     textColor: "#15803d", bg: "#f0fdf4",  border: "#86efac" },
  moderate: { fill: "#fdba74",     stroke: "#c2410c",     dot: "#f97316", label: "Moderate",  textColor: "#c2410c", bg: "#fff7ed",  border: "#fdba74" },
  severe:   { fill: "#fca5a5",     stroke: "#b91c1c",     dot: "#ef4444", label: "Severe",    textColor: "#991b1b", bg: "#fef2f2",  border: "#fca5a5" },
} as const;

type Face = "top" | "glass" | "front" | "side" | "rear" | "lamp";
type Angle = "right" | "front" | "left" | "rear";
const ANGLES: Angle[] = ["right", "front", "left", "rear"];
const ANGLE_LABEL: Record<Angle, string> = { right: "Right", front: "Front", left: "Left", rear: "Rear" };

interface CarZone {
  key: string;
  face: Face;
  d?: string;                            // panel path
  e?: [number, number, number, number];  // ellipse [cx,cy,rx,ry]
  c: [number, number];                   // centroid for severity dot
}

// ── 3/4 perspective (front-right) ──────────────────────────────────────────────
// viewBox 50 48 460 210 ; light from upper-left.

const SIDE_BASE =
  "M438,222 L448,205 L452,178 L440,150 L330,128 L300,96 L175,94 L135,122 L95,150 L78,222 Z";
const FRONT_BASE =
  "M440,150 L452,178 L448,205 L438,222 L464,192 L474,175 L478,148 L466,120 Z";

const CAR_ZONES: CarZone[] = [
  { key: "hood",             face: "top",   d: "M440,150 L330,128 L356,98 L466,120 Z",  c: [398, 124] },
  { key: "windshield",       face: "glass", d: "M330,128 L300,96 L326,66 L356,98 Z",    c: [328,  98] },
  { key: "roof_panel",       face: "top",   d: "M300,96 L175,94 L201,64 L326,66 Z",     c: [250,  80] },
  { key: "rear_windshield",  face: "glass", d: "M175,94 L135,122 L161,92 L201,64 Z",    c: [168,  98] },
  { key: "trunk_lid",        face: "top",   d: "M135,122 L95,150 L121,120 L161,92 Z",   c: [128, 121] },
  { key: "front_bumper",     face: "front", d: "M452,178 L448,205 L438,222 L464,192 L474,175 L478,148 Z", c: [460, 190] },
  { key: "right_fender",     face: "side",  d: "M440,150 L350,132 L345,222 L438,222 L448,205 L452,178 Z", c: [398, 188] },
  { key: "front_right_door", face: "side",  d: "M350,132 L250,131 L248,222 L345,222 Z",                   c: [298, 180] },
  { key: "rear_right_door",  face: "side",  d: "M250,131 L155,132 L155,222 L248,222 Z",                   c: [202, 180] },
  { key: "rear_bumper",      face: "rear",  d: "M95,150 L78,222 L132,222 L135,160 Z",                     c: [108, 190] },
  { key: "right_headlight",  face: "lamp",  e: [455, 162, 8, 10], c: [455, 162] },
  { key: "left_headlight",   face: "lamp",  e: [471, 138, 7,  9], c: [471, 138] },
];

// Left side = same geometry mirrored horizontally, with side-specific keys remapped.
const RL_MAP: Record<string, string> = {
  right_fender: "left_fender",
  front_right_door: "front_left_door",
  rear_right_door: "rear_left_door",
  right_headlight: "left_headlight",
  left_headlight: "right_headlight",
};
const ZONES_LEFT: CarZone[] = CAR_ZONES.map((z) => ({ ...z, key: RL_MAP[z.key] ?? z.key }));

// ── Head-on views (front & rear share one symmetric body) ───────────────────────
const HEADON_BODY =
  "M212,74 L348,74 Q360,80 362,100 L372,150 Q378,170 378,196 L378,210 L182,210 L182,196 Q182,170 188,150 L198,100 Q200,80 212,74 Z";

const ZONES_FRONT: CarZone[] = [
  { key: "roof_panel",       face: "top",   d: "M214,76 L346,76 L350,98 L210,98 Z",     c: [280,  87] },
  { key: "windshield",       face: "glass", d: "M210,98 L350,98 L358,128 L202,128 Z",   c: [280, 113] },
  { key: "hood",             face: "top",   d: "M202,128 L358,128 L366,160 L194,160 Z", c: [280, 144] },
  { key: "front_bumper",     face: "front", d: "M190,180 L370,180 L374,208 L186,208 Z", c: [280, 194] },
  { key: "front_left_door",  face: "side",  d: "M188,150 L194,160 L186,208 L176,206 L182,150 Z", c: [184, 182] },
  { key: "front_right_door", face: "side",  d: "M372,150 L366,160 L374,208 L384,206 L378,150 Z", c: [376, 182] },
  { key: "left_headlight",   face: "lamp",  e: [224, 170, 14, 9], c: [224, 170] },
  { key: "right_headlight",  face: "lamp",  e: [336, 170, 14, 9], c: [336, 170] },
];

const ZONES_REAR: CarZone[] = [
  { key: "roof_panel",      face: "top",   d: "M214,76 L346,76 L350,98 L210,98 Z",     c: [280,  87] },
  { key: "rear_windshield", face: "glass", d: "M210,98 L350,98 L358,128 L202,128 Z",   c: [280, 113] },
  { key: "trunk_lid",       face: "top",   d: "M202,128 L358,128 L366,160 L194,160 Z", c: [280, 144] },
  { key: "rear_bumper",     face: "rear",  d: "M190,180 L370,180 L374,208 L186,208 Z", c: [280, 194] },
  { key: "rear_left_door",  face: "side",  d: "M188,150 L194,160 L186,208 L176,206 L182,150 Z", c: [184, 182] },
  { key: "rear_right_door", face: "side",  d: "M372,150 L366,160 L374,208 L384,206 L378,150 Z", c: [376, 182] },
];

// Every part in the model — drives the full affected-panels list regardless of angle.
const ALL_PARTS = [
  "front_bumper", "rear_bumper", "hood", "windshield", "rear_windshield",
  "front_left_door", "front_right_door", "rear_left_door", "rear_right_door",
  "left_fender", "right_fender", "trunk_lid", "roof_panel",
  "left_headlight", "right_headlight", "tire",
];

const FACE_GRAD: Record<Face, string> = {
  top: "topGrad", glass: "glassGrad", front: "frontGrad",
  side: "sideGrad", rear: "rearGrad", lamp: "lampGrad",
};

// ── Helpers ────────────────────────────────────────────────────────────────────

function sevForPart(dets: DetectionWithBBox[], partKey: string): SevLevel {
  const m = dets.filter((d) => d.part === partKey);
  if (!m.length) return "none";
  const max = Math.max(...m.map((d) => SEV_SCORE[d.severity?.toLowerCase()] ?? 0));
  return max >= 3 ? "severe" : max === 2 ? "moderate" : max === 1 ? "minor" : "none";
}

// ── Component ──────────────────────────────────────────────────────────────────

interface SeverityHeatmapProps {
  detections: DetectionWithBBox[];
}

export function SeverityHeatmap({ detections }: SeverityHeatmapProps) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [angle, setAngle]     = useState<Angle>("right");

  const dets = detections;
  const tireSev = sevForPart(dets, "tire");

  // Full coverage for the list — any damaged part, even if hidden at the current angle.
  const damagedParts = ALL_PARTS
    .map((part) => ({ part, sev: sevForPart(dets, part) }))
    .filter((x) => x.sev !== "none")
    .sort((a, b) => SEV_SCORE[b.sev] - SEV_SCORE[a.sev]);

  const hovSev  = hovered ? sevForPart(dets, hovered) : "none";
  const hovDets = hovered ? dets.filter((d) => d.part === hovered) : [];

  // ── Shared zone renderers (used by every view) ──────────────────────────────
  const dmgOverlay = (z: CarZone) => {
    const sev = sevForPart(dets, z.key);
    if (sev === "none") return null;
    const op = hovered === z.key ? 0.92 : 0.68;
    return z.e
      ? <ellipse key={`o-${z.key}`} cx={z.e[0]} cy={z.e[1]} rx={z.e[2]} ry={z.e[3]} fill={SEV[sev].fill} fillOpacity={op} />
      : <path key={`o-${z.key}`} d={z.d} fill={SEV[sev].fill} fillOpacity={op} strokeLinejoin="round" />;
  };
  const zoneBase = (z: CarZone) => {
    const g = `url(#${FACE_GRAD[z.face]})`;
    return z.e
      ? <ellipse key={`b-${z.key}`} cx={z.e[0]} cy={z.e[1]} rx={z.e[2]} ry={z.e[3]} fill={g} stroke="#8593a6" strokeWidth="0.8" />
      : <path key={`b-${z.key}`} d={z.d} fill={g} stroke="#7f8da0" strokeWidth="1" strokeLinejoin="round" />;
  };
  const dmgDot = (z: CarZone) => {
    const sev = sevForPart(dets, z.key);
    if (sev === "none") return null;
    return <circle key={`d-${z.key}`} cx={z.c[0]} cy={z.c[1]} r="4.5" fill={SEV[sev].dot}
      stroke="#ffffff" strokeWidth="1.2" style={{ pointerEvents: "none" } as React.CSSProperties} />;
  };
  const zoneHit = (z: CarZone) => {
    const sev = sevForPart(dets, z.key);
    const common = {
      fill: "transparent",
      style: { cursor: sev !== "none" ? "pointer" : "default" } as React.CSSProperties,
      onMouseEnter: () => setHovered(z.key),
      onMouseLeave: () => setHovered(null),
    };
    return z.e
      ? <ellipse key={`h-${z.key}`} cx={z.e[0]} cy={z.e[1]} rx={z.e[2]} ry={z.e[3]} {...common} />
      : <path key={`h-${z.key}`} d={z.d} {...common} />;
  };
  const hoverRing = (zones: CarZone[]) => {
    if (!hovered) return null;
    const z = zones.find((zz) => zz.key === hovered);
    if (!z) return null;
    const sev = sevForPart(dets, hovered);
    if (sev === "none") return null;
    return z.e
      ? <ellipse cx={z.e[0]} cy={z.e[1]} rx={z.e[2] + 1.5} ry={z.e[3] + 1.5} fill="none"
          stroke={SEV[sev].stroke} strokeWidth="2.5" style={{ pointerEvents: "none" } as React.CSSProperties} />
      : <path d={z.d} fill="none" stroke={SEV[sev].stroke} strokeWidth="2.5" strokeLinejoin="round"
          style={{ pointerEvents: "none" } as React.CSSProperties} />;
  };

  const renderWheels = (positions: [number, number][]) => {
    const tHov = hovered === "tire";
    const archStroke = tireSev !== "none" ? SEV[tireSev].stroke : "#6e7e92";
    return positions.map(([cx, cy], i) => (
      <g key={`wheel${i}`}
        onMouseEnter={() => setHovered("tire")}
        onMouseLeave={() => setHovered(null)}
        style={{ cursor: tireSev !== "none" ? "pointer" : "default" } as React.CSSProperties}>
        <path d={`M${cx - 31},${cy} A31,31 0 0 1 ${cx + 31},${cy}`} fill="none"
          stroke={archStroke} strokeWidth={tireSev !== "none" || tHov ? 4.5 : 3.5} strokeLinecap="round" />
        <ellipse cx={cx} cy={cy} rx="27" ry="27" fill="url(#tireGrad)" stroke="#0e0f12" strokeWidth="1" />
        {tireSev !== "none" && (
          <ellipse cx={cx} cy={cy} rx="27" ry="27" fill={SEV[tireSev].fill} fillOpacity={tHov ? 0.5 : 0.34} />
        )}
        <ellipse cx={cx} cy={cy} rx="15" ry="15" fill="url(#rimGrad)" stroke="#6b7480" strokeWidth="0.8" />
        <circle cx={cx} cy={cy} r="4" fill="#9aa3b0" />
        {[0, 60, 120, 180, 240, 300].map((deg) => {
          const r = (deg * Math.PI) / 180;
          return <line key={deg} x1={cx + Math.cos(r) * 5} y1={cy + Math.sin(r) * 5}
            x2={cx + Math.cos(r) * 14} y2={cy + Math.sin(r) * 14} stroke="#b6bfca" strokeWidth="1.6" strokeLinecap="round" />;
        })}
        {tireSev !== "none" && (
          <circle cx={cx} cy={cy - 31} r="4.5" fill={SEV[tireSev].dot} stroke="#ffffff" strokeWidth="1.2"
            style={{ pointerEvents: "none" } as React.CSSProperties} />
        )}
      </g>
    ));
  };

  // ── 3/4 view (right, or mirrored for left) ──────────────────────────────────
  const renderThreeQuarter = (zones: CarZone[], mirrored: boolean) => {
    const inner = (
      <g>
        <path d={SIDE_BASE}  fill="url(#sideGrad)"  stroke="#6e7e92" strokeWidth="1.4" strokeLinejoin="round" />
        <path d={FRONT_BASE} fill="url(#frontGrad)" stroke="#6e7e92" strokeWidth="1.4" strokeLinejoin="round" />
        {zones.filter((z) => z.face === "top" || z.face === "glass" || z.face === "lamp").map(zoneBase)}
        {zones.map(dmgOverlay)}
        {zones.filter((z) => z.face === "side").map((z) => (
          <path key={`ln-${z.key}`} d={z.d} fill="none" stroke="#9aa7b8" strokeWidth="0.8" />
        ))}
        {/* side greenhouse glass + pillars */}
        <path d="M298,110 L250,109 L249,128 L304,130 Z" fill="url(#glassGrad)" fillOpacity="0.9" stroke="#7f99bd" strokeWidth="0.8" />
        <path d="M242,109 L182,109 L178,128 L242,128 Z" fill="url(#glassGrad)" fillOpacity="0.9" stroke="#7f99bd" strokeWidth="0.8" />
        <line x1="244" y1="109" x2="246" y2="129" stroke="#5c6b7d" strokeWidth="2.6" />
        <line x1="246" y1="131" x2="248" y2="221" stroke="#7f8da0" strokeWidth="1" />
        <path d="M292,114 L258,113 L255,122 L290,123 Z" fill="#ffffff" fillOpacity="0.3" />
        <path d="M236,114 L200,113 L197,122 L234,123 Z" fill="#ffffff" fillOpacity="0.3" />
        <path d="M322,132 q10,-3 12,4 q-2,5 -12,3 z" fill="url(#sideGrad)" stroke="#6e7e92" strokeWidth="0.8" />
        {([[300, 158], [206, 158]] as [number, number][]).map(([x, y], i) => (
          <rect key={`hd${i}`} x={x} y={y} width="16" height="3.4" rx="1.6" fill="#7f8da0" />
        ))}
        <line x1="446" y1="186" x2="470" y2="178" stroke="#8593a6" strokeWidth="1" />
        <line x1="447" y1="192" x2="471" y2="184" stroke="#8593a6" strokeWidth="1" />
        {renderWheels([[372, 216], [132, 216]])}
        {hoverRing(zones)}
        {zones.map(dmgDot)}
        {zones.map(zoneHit)}
      </g>
    );
    return mirrored ? <g transform="matrix(-1,0,0,1,556,0)">{inner}</g> : inner;
  };

  // ── Head-on view (front or rear) ────────────────────────────────────────────
  const renderHeadOn = (zones: CarZone[], kind: "front" | "rear") => (
    <g>
      <path d={HEADON_BODY} fill={`url(#${kind === "front" ? "frontGrad" : "rearGrad"})`}
        stroke="#6e7e92" strokeWidth="1.4" strokeLinejoin="round" />
      {zones.filter((z) => z.face === "top" || z.face === "glass" || z.face === "lamp").map(zoneBase)}
      {/* taillights (rear, decorative) */}
      {kind === "rear" && ([[224, 170], [336, 170]] as [number, number][]).map(([cx, cy], i) => (
        <ellipse key={`tl${i}`} cx={cx} cy={cy} rx="14" ry="9" fill="#fca5a5" stroke="#b91c1c" strokeWidth="0.8" fillOpacity="0.8" />
      ))}
      {zones.map(dmgOverlay)}
      {zones.filter((z) => z.face === "side").map((z) => (
        <path key={`ln-${z.key}`} d={z.d} fill="none" stroke="#9aa7b8" strokeWidth="0.8" />
      ))}
      {renderWheels([[206, 214], [354, 214]])}
      {hoverRing(zones)}
      {zones.map(dmgDot)}
      {zones.map(zoneHit)}
    </g>
  );

  const cycle = (dir: 1 | -1) => {
    const i = ANGLES.indexOf(angle);
    setAngle(ANGLES[(i + dir + ANGLES.length) % ANGLES.length]);
  };

  const arrowBtn: React.CSSProperties = {
    width: "30px", height: "30px", borderRadius: "8px", border: "1px solid #e5e7eb",
    background: "#ffffff", cursor: "pointer", color: "#555550", fontSize: "14px",
    display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
  };

  return (
    <div style={{ display: "flex", gap: "24px", alignItems: "flex-start", fontFamily: "'Inter', system-ui, sans-serif" }}>

      {/* ── Left: rotatable 3D car ──────────────────────────────────────────── */}
      <div style={{ flex: "1 1 620px", minWidth: "500px", maxWidth: "860px" }}>

        {/* Severity legend pills */}
        <div style={{ display: "flex", gap: "5px", marginBottom: "12px", flexWrap: "wrap" }}>
          {(["minor", "moderate", "severe"] as SevLevel[]).map((s) => (
            <div key={s} style={{
              display: "flex", alignItems: "center", gap: "5px",
              padding: "3px 10px", borderRadius: "20px",
              background: SEV[s].bg, border: `1px solid ${SEV[s].border}`,
            }}>
              <div style={{ width: "6px", height: "6px", borderRadius: "50%", background: SEV[s].dot }} />
              <span style={{ fontSize: "10px", fontWeight: 600, color: SEV[s].textColor }}>{SEV[s].label}</span>
            </div>
          ))}
        </div>

        {/* View-angle controls */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: "10px" }}>
          <button style={arrowBtn} onClick={() => cycle(-1)} title="Rotate left" aria-label="Rotate left">◀</button>
          <div style={{ display: "flex", gap: "4px", flex: 1, justifyContent: "center" }}>
            {ANGLES.map((a) => {
              const active = a === angle;
              return (
                <button key={a} onClick={() => setAngle(a)}
                  style={{
                    padding: "6px 12px", borderRadius: "8px", fontSize: "11px", fontWeight: 700,
                    cursor: "pointer", transition: "all 0.12s",
                    border: `1px solid ${active ? "#0a0a0a" : "#e5e7eb"}`,
                    background: active ? "#0a0a0a" : "#ffffff",
                    color: active ? "var(--accent)" : "#555550",
                  }}>
                  {ANGLE_LABEL[a]}
                </button>
              );
            })}
          </div>
          <button style={arrowBtn} onClick={() => cycle(1)} title="Rotate right" aria-label="Rotate right">▶</button>
        </div>

        {/* Car SVG */}
        <div style={{ position: "relative" }}>
          <div style={{
            position: "absolute", bottom: "10px", left: "10%", right: "8%",
            height: "30px", background: "radial-gradient(ellipse, rgba(15,23,42,0.30) 0%, transparent 70%)",
            filter: "blur(9px)", borderRadius: "50%", pointerEvents: "none",
          }} />

          <svg
            viewBox="55 52 446 204"
            style={{
              width: "100%", display: "block", borderRadius: "12px",
              background: "linear-gradient(160deg, #eef2f8 0%, #e3e9f1 60%, #dbe2ec 100%)",
              border: "1px solid #cfd8e3",
              filter: "drop-shadow(0 6px 14px rgba(15,23,42,0.12))",
            }}
          >
            <defs>
              <linearGradient id="topGrad" x1="10%" y1="0%" x2="60%" y2="100%">
                <stop offset="0%" stopColor="#ffffff" /><stop offset="55%" stopColor="#f3f6fb" /><stop offset="100%" stopColor="#dde5ef" />
              </linearGradient>
              <linearGradient id="sideGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#eef3f9" /><stop offset="55%" stopColor="#dbe3ee" /><stop offset="100%" stopColor="#c2cdda" />
              </linearGradient>
              <linearGradient id="frontGrad" x1="0%" y1="0%" x2="100%" y2="60%">
                <stop offset="0%" stopColor="#dde5ef" /><stop offset="100%" stopColor="#b9c5d4" />
              </linearGradient>
              <linearGradient id="rearGrad" x1="100%" y1="0%" x2="0%" y2="60%">
                <stop offset="0%" stopColor="#cdd6e2" /><stop offset="100%" stopColor="#aab7c8" />
              </linearGradient>
              <linearGradient id="glassGrad" x1="0%" y1="0%" x2="40%" y2="100%">
                <stop offset="0%" stopColor="#dbeafe" /><stop offset="55%" stopColor="#a9caf0" /><stop offset="100%" stopColor="#7ba7df" />
              </linearGradient>
              <radialGradient id="lampGrad" cx="38%" cy="34%" r="70%">
                <stop offset="0%" stopColor="#ffffff" /><stop offset="60%" stopColor="#e8eef6" /><stop offset="100%" stopColor="#b6c2d2" />
              </radialGradient>
              <radialGradient id="tireGrad" cx="40%" cy="35%" r="75%">
                <stop offset="0%" stopColor="#4b515a" /><stop offset="70%" stopColor="#2a2e35" /><stop offset="100%" stopColor="#16181c" />
              </radialGradient>
              <radialGradient id="rimGrad" cx="40%" cy="35%" r="75%">
                <stop offset="0%" stopColor="#eef1f5" /><stop offset="55%" stopColor="#c2c9d3" /><stop offset="100%" stopColor="#8b95a3" />
              </radialGradient>
            </defs>

            {angle === "right" && renderThreeQuarter(CAR_ZONES, false)}
            {angle === "left"  && renderThreeQuarter(ZONES_LEFT, true)}
            {angle === "front" && renderHeadOn(ZONES_FRONT, "front")}
            {angle === "rear"  && renderHeadOn(ZONES_REAR, "rear")}

            {/* Orientation labels (outside mirrored group so text never flips) */}
            {angle === "right" && (<>
              <text x="470" y="232" textAnchor="middle" fill="#94a3b8" fontSize="9" fontWeight="700" style={{ pointerEvents: "none" } as React.CSSProperties}>FRONT ▸</text>
              <text x="92" y="240" textAnchor="middle" fill="#94a3b8" fontSize="9" fontWeight="700" style={{ pointerEvents: "none" } as React.CSSProperties}>◂ REAR</text>
            </>)}
            {angle === "left" && (<>
              <text x="92" y="232" textAnchor="middle" fill="#94a3b8" fontSize="9" fontWeight="700" style={{ pointerEvents: "none" } as React.CSSProperties}>◂ FRONT</text>
              <text x="470" y="240" textAnchor="middle" fill="#94a3b8" fontSize="9" fontWeight="700" style={{ pointerEvents: "none" } as React.CSSProperties}>REAR ▸</text>
            </>)}
            {angle === "front" && (
              <text x="280" y="68" textAnchor="middle" fill="#94a3b8" fontSize="9" fontWeight="700" style={{ pointerEvents: "none" } as React.CSSProperties}>FRONT</text>
            )}
            {angle === "rear" && (
              <text x="280" y="68" textAnchor="middle" fill="#94a3b8" fontSize="9" fontWeight="700" style={{ pointerEvents: "none" } as React.CSSProperties}>REAR</text>
            )}
          </svg>
        </div>
      </div>

      {/* ── Right: damage summary ─────────────────────────────────────────────── */}
      <div style={{ flex: "1 1 320px", minWidth: "300px", display: "flex", flexDirection: "column", gap: "12px" }}>

        <div>
          <div style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a" }}>
            {damagedParts.length === 0
              ? "No Damage Detected"
              : `${damagedParts.length} Panel${damagedParts.length !== 1 ? "s" : ""} Affected`}
          </div>
          <div style={{ fontSize: "11px", color: "#888882", marginTop: "2px" }}>
            Rotate the car or hover any panel for details
          </div>
        </div>

        {/* Hover detail card — always rendered (fixed height) to prevent layout shift */}
        <div style={{
          minHeight: "66px", boxSizing: "border-box",
          padding: "12px 14px", borderRadius: "10px",
          background: hovered && hovSev !== "none" ? SEV[hovSev].bg : "#f9fafb",
          border: `1px solid ${hovered && hovSev !== "none" ? SEV[hovSev].border : "#e5e7eb"}`,
          transition: "background 0.12s, border-color 0.12s",
        }}>
          {!hovered ? (
            <div style={{ display: "flex", alignItems: "center", height: "42px", color: "#9ca3af", fontSize: "12px" }}>
              Hover a panel to inspect its damage
            </div>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                <span style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a" }}>
                  {prettifyLabel(hovered)}
                </span>
                <span style={{
                  padding: "2px 9px", borderRadius: "5px", fontSize: "10px", fontWeight: 700,
                  background: SEV[hovSev].fill || "#f3f4f6",
                  color: SEV[hovSev].textColor,
                  border: `1px solid ${SEV[hovSev].border}`,
                }}>
                  {SEV[hovSev].label}
                </span>
              </div>
              {hovDets.length === 0 ? (
                <p style={{ fontSize: "11px", color: "#9ca3af", margin: 0 }}>No damage on this panel</p>
              ) : hovDets.map((d, i) => (
                <div key={i} style={{
                  display: "flex", justifyContent: "space-between",
                  fontSize: "11px", color: "#555550", marginTop: i > 0 ? "4px" : 0,
                  textTransform: "capitalize",
                }}>
                  <span>{d.damage.replace(/_/g, " ")} · {d.severity}</span>
                  <span style={{ color: "#9ca3af" }}>{Math.round(d.confidence * 100)}%</span>
                </div>
              ))}
            </>
          )}
        </div>

        {/* Affected panels list */}
        {damagedParts.length === 0 ? (
          <div style={{
            padding: "28px", textAlign: "center",
            background: "#fafafa", borderRadius: "10px", border: "1px solid rgba(0,0,0,0.06)",
          }}>
            <div style={{ fontSize: "12px", color: "#888882" }}>No damaged panels detected</div>
          </div>
        ) : (
          <div style={{ background: "#ffffff", border: "1px solid rgba(0,0,0,0.06)", borderRadius: "10px", overflow: "hidden" }}>
            <div style={{ padding: "8px 14px", background: "#fafafa", borderBottom: "1px solid rgba(0,0,0,0.05)" }}>
              <span style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em" }}>
                AFFECTED PANELS — SORTED BY SEVERITY
              </span>
            </div>
            {damagedParts.map(({ part, sev }, i) => {
              const partDets = dets.filter((d) => d.part === part);
              const conf = partDets.length
                ? Math.round(partDets.reduce((s, d) => s + d.confidence, 0) / partDets.length * 100)
                : 0;
              const t = SEV[sev];
              const isLast = i === damagedParts.length - 1;
              const isHov = hovered === part;
              return (
                <div
                  key={part}
                  onMouseEnter={() => setHovered(part)}
                  onMouseLeave={() => setHovered(null)}
                  style={{
                    display: "flex", alignItems: "center", gap: "12px", padding: "10px 14px",
                    borderBottom: isLast ? "none" : "1px solid rgba(0,0,0,0.04)",
                    borderLeft: `3px solid ${t.dot}`,
                    background: isHov ? t.bg : "transparent",
                    cursor: "pointer", transition: "background 0.1s",
                  }}
                >
                  <div style={{ width: "8px", height: "8px", borderRadius: "50%", background: t.dot, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "12px", fontWeight: 600, color: "#0a0a0a" }}>
                      {prettifyLabel(part)}
                    </div>
                    <div style={{ fontSize: "10px", color: "#888882", marginTop: "1px", textTransform: "capitalize" }}>
                      {partDets.map((d) => d.damage.replace(/_/g, " ")).join(" · ")}
                    </div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "3px", flexShrink: 0 }}>
                    <span style={{
                      padding: "2px 9px", borderRadius: "5px", fontSize: "10px", fontWeight: 700,
                      background: t.fill, color: t.textColor, border: `1px solid ${t.border}`,
                    }}>
                      {t.label}
                    </span>
                    {conf > 0 && <span style={{ fontSize: "9px", color: "#aaaaaa" }}>{conf}% conf.</span>}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Severity key */}
        <div style={{ display: "flex", gap: "10px", padding: "10px 14px", background: "#fafafa", borderRadius: "8px", border: "1px solid rgba(0,0,0,0.05)" }}>
          <span style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.04em", whiteSpace: "nowrap", alignSelf: "center" }}>SEVERITY</span>
          {(["minor", "moderate", "severe"] as SevLevel[]).map((s) => (
            <div key={s} style={{ display: "flex", alignItems: "center", gap: "5px" }}>
              <div style={{ width: "10px", height: "10px", borderRadius: "2px", background: SEV[s].fill, border: `1px solid ${SEV[s].border}` }} />
              <span style={{ fontSize: "10px", color: SEV[s].textColor, fontWeight: 600 }}>{SEV[s].label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
