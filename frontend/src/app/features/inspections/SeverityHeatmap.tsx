import { useState } from "react";
import type { DetectionWithBBox } from "../../lib/api";
import { prettifyLabel } from "../../lib/api";

// ── Types & constants ──────────────────────────────────────────────────────────

type SevLevel = "none" | "minor" | "moderate" | "severe";
const SEV_SCORE: Record<string, number> = { minor: 1, moderate: 2, severe: 3 };

const SEV = {
  none:     { fill: "transparent", stroke: "transparent", dot: "#d1d5db", label: "No Damage", textColor: "#6b7280", bg: "#f9fafb",  border: "#e5e7eb" },
  minor:    { fill: "#bbf7d0",     stroke: "#16a34a",     dot: "#22c55e", label: "Minor",     textColor: "#15803d", bg: "#f0fdf4",  border: "#86efac" },
  moderate: { fill: "#fed7aa",     stroke: "#c2410c",     dot: "#f97316", label: "Moderate",  textColor: "#c2410c", bg: "#fff7ed",  border: "#fdba74" },
  severe:   { fill: "#fecaca",     stroke: "#b91c1c",     dot: "#ef4444", label: "Severe",    textColor: "#991b1b", bg: "#fef2f2",  border: "#fca5a5" },
} as const;

// ── Car zones — top-down sedan schematic (front = top) ─────────────────────────
// SVG viewBox 200 × 460
// Three columns: L=16–72 · C=72–128 · R=128–184

interface HeatZone { key: string; rect: [number, number, number, number] }

const ZONES: HeatZone[] = [
  { key: "left_headlight",   rect: [16,  12, 56,  38] },
  { key: "front_bumper",     rect: [72,  12, 56,  38] },
  { key: "right_headlight",  rect: [128, 12, 56,  38] },
  { key: "left_fender",      rect: [16,  50, 56, 105] },
  { key: "hood",             rect: [72,  50, 56, 105] },
  { key: "right_fender",     rect: [128, 50, 56, 105] },
  { key: "front_left_door",  rect: [16,  155, 56, 160] },
  { key: "windshield",       rect: [72,  155, 56,  50] },
  { key: "roof_panel",       rect: [72,  205, 56, 110] },
  { key: "front_right_door", rect: [128, 155, 56, 160] },
  { key: "rear_left_door",   rect: [16,  315, 56, 100] },
  { key: "rear_windshield",  rect: [72,  315, 56,  50] },
  { key: "trunk_lid",        rect: [72,  365, 56,  50] },
  { key: "rear_right_door",  rect: [128, 315, 56, 100] },
  { key: "rear_bumper",      rect: [16,  415, 168, 33] },
];

const CAR_BODY_PATH = `
  M 76 14
  Q 100 6 124 14
  L 164 44
  Q 180 62 182 90
  L 182 142  L 184 154
  L 184 306  L 182 318
  L 182 372
  Q 180 400 164 418
  Q 100 448  36 418
  Q  20 400  18 372
  L  18 318  L  16 306
  L  16 154  L  18 142
  L  18  90
  Q  20  62  36  44
  Z
`;

// ── Helpers ────────────────────────────────────────────────────────────────────

function worstSev(dets: DetectionWithBBox[], partKey: string): SevLevel {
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

  const damagedZones = ZONES
    .map((z) => ({ zone: z, sev: worstSev(detections, z.key) }))
    .filter((x) => x.sev !== "none")
    .sort((a, b) => SEV_SCORE[b.sev] - SEV_SCORE[a.sev]);

  const hovSev  = hovered ? worstSev(detections, hovered) : "none";
  const hovDets = hovered ? detections.filter((d) => d.part === hovered) : [];
  const hovZone = ZONES.find((z) => z.key === hovered);

  return (
    <div style={{ display: "flex", gap: "24px", alignItems: "flex-start", fontFamily: "'Inter', system-ui, sans-serif" }}>

      {/* ── Left: SVG schematic ─────────────────────────────────────────────── */}
      <div style={{ flexShrink: 0, width: "230px" }}>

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

        {/* Car SVG */}
        <svg
          viewBox="0 0 200 460"
          style={{ width: "100%", display: "block", borderRadius: "10px", background: "#f1f5f9", border: "1px solid #e2e8f0" }}
        >
          <defs>
            <clipPath id="hm-clip">
              <path d={CAR_BODY_PATH} />
            </clipPath>
          </defs>

          {/* 1. Car body base */}
          <path d={CAR_BODY_PATH} fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.5" />

          {/* 2. Severity fills — clipped to car body */}
          <g clipPath="url(#hm-clip)">
            {ZONES.map((zone) => {
              const [x, y, w, h] = zone.rect;
              const sev = worstSev(detections, zone.key);
              if (sev === "none") return null;
              const isHov = hovered === zone.key;
              return (
                <rect key={zone.key}
                  x={x} y={y} width={w} height={h}
                  fill={SEV[sev].fill}
                  fillOpacity={isHov ? 0.92 : 0.70}
                />
              );
            })}
          </g>

          {/* 3. Subtle panel grid */}
          <g clipPath="url(#hm-clip)" stroke="#cbd5e1" strokeWidth="0.6" strokeDasharray="3 3" opacity="0.7">
            {[50, 155, 205, 315, 365, 415].map((y) => (
              <line key={`h${y}`} x1="16" y1={y} x2="184" y2={y} />
            ))}
            <line x1="72"  y1="12" x2="72"  y2="415" />
            <line x1="128" y1="12" x2="128" y2="415" />
          </g>

          {/* 4. Car body outline on top */}
          <path d={CAR_BODY_PATH} fill="none" stroke="#94a3b8" strokeWidth="1.5" />

          {/* 5. Hover highlight ring */}
          {hovered && hovSev !== "none" && (() => {
            const z = ZONES.find((z) => z.key === hovered);
            if (!z) return null;
            const [x, y, w, h] = z.rect;
            return (
              <rect x={x} y={y} width={w} height={h}
                fill="none"
                stroke={SEV[hovSev].stroke}
                strokeWidth="2"
                clipPath="url(#hm-clip)"
                style={{ pointerEvents: "none" } as React.CSSProperties}
              />
            );
          })()}

          {/* 6. Windshield + rear glass */}
          <rect x="78" y="162" width="44" height="36" rx="3"
            fill="#dbeafe" fillOpacity="0.55" stroke="#93c5fd" strokeWidth="0.6"
            clipPath="url(#hm-clip)" style={{ pointerEvents: "none" } as React.CSSProperties} />
          <rect x="78" y="320" width="44" height="36" rx="3"
            fill="#dbeafe" fillOpacity="0.55" stroke="#93c5fd" strokeWidth="0.6"
            clipPath="url(#hm-clip)" style={{ pointerEvents: "none" } as React.CSSProperties} />

          {/* 7. Door handles */}
          {([
            [22, 225], [166, 225],
            [22, 358], [166, 358],
          ] as [number, number][]).map(([x, y], i) => (
            <rect key={i} x={x} y={y} width="12" height="2.5" rx="1.2"
              fill="#94a3b8" fillOpacity="0.6"
              clipPath="url(#hm-clip)"
              style={{ pointerEvents: "none" } as React.CSSProperties} />
          ))}

          {/* 8. Wheel arch overlays */}
          {([
            [16, 112], [184, 112],
            [16, 358], [184, 358],
          ] as [number, number][]).map(([cx, cy], i) => (
            <ellipse key={i} cx={cx} cy={cy} rx="13" ry="18"
              fill="#f1f5f9" stroke="#cbd5e1" strokeWidth="1" />
          ))}

          {/* 9. Severity dot inside damaged zone */}
          {ZONES.map((zone) => {
            const [x, y, w, h] = zone.rect;
            const sev = worstSev(detections, zone.key);
            if (sev === "none" || w < 30 || h < 20) return null;
            return (
              <circle key={`dot-${zone.key}`}
                cx={x + w / 2} cy={y + h / 2} r="4"
                fill={SEV[sev].dot}
                style={{ pointerEvents: "none" } as React.CSSProperties}
                clipPath="url(#hm-clip)"
              />
            );
          })}

          {/* 10. Hit areas */}
          {ZONES.map((zone) => {
            const [x, y, w, h] = zone.rect;
            const sev = worstSev(detections, zone.key);
            return (
              <rect key={`hit-${zone.key}`}
                x={x} y={y} width={w} height={h}
                fill="transparent"
                style={{ cursor: sev !== "none" ? "pointer" : "default" } as React.CSSProperties}
                onMouseEnter={() => setHovered(zone.key)}
                onMouseLeave={() => setHovered(null)}
              />
            );
          })}

          {/* FRONT / REAR labels */}
          <text x="100" y="8" textAnchor="middle" fill="#94a3b8"
            fontSize="6" fontFamily="system-ui" fontWeight="600"
            style={{ pointerEvents: "none" } as React.CSSProperties}>▲ FRONT</text>
          <text x="100" y="458" textAnchor="middle" fill="#94a3b8"
            fontSize="6" fontFamily="system-ui" fontWeight="600"
            style={{ pointerEvents: "none" } as React.CSSProperties}>▼ REAR</text>
        </svg>
      </div>

      {/* ── Right: damage summary ─────────────────────────────────────────────── */}
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "12px" }}>

        <div>
          <div style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a" }}>
            {damagedZones.length === 0
              ? "No Damage Detected"
              : `${damagedZones.length} Panel${damagedZones.length !== 1 ? "s" : ""} Affected`}
          </div>
          <div style={{ fontSize: "11px", color: "#888882", marginTop: "2px" }}>
            Hover any panel on the schematic for details
          </div>
        </div>

        {/* Hover detail card */}
        {hovZone && (
          <div style={{
            padding: "12px 14px", borderRadius: "10px",
            background: hovSev !== "none" ? SEV[hovSev].bg : "#f9fafb",
            border: `1px solid ${hovSev !== "none" ? SEV[hovSev].border : "#e5e7eb"}`,
            transition: "all 0.12s",
          }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
              <span style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a" }}>
                {prettifyLabel(hovZone.key)}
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
          </div>
        )}

        {/* Affected panels list */}
        {damagedZones.length === 0 ? (
          <div style={{
            padding: "28px", textAlign: "center",
            background: "#fafafa", borderRadius: "10px",
            border: "1px solid rgba(0,0,0,0.06)",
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
            {damagedZones.map(({ zone, sev }, i) => {
              const partDets = detections.filter((d) => d.part === zone.key);
              const conf = partDets.length
                ? Math.round(partDets.reduce((s, d) => s + d.confidence, 0) / partDets.length * 100)
                : 0;
              const t = SEV[sev];
              const isLast = i === damagedZones.length - 1;
              const isHov = hovered === zone.key;
              return (
                <div
                  key={zone.key}
                  onMouseEnter={() => setHovered(zone.key)}
                  onMouseLeave={() => setHovered(null)}
                  style={{
                    display: "flex", alignItems: "center", gap: "12px",
                    padding: "10px 14px",
                    borderBottom: isLast ? "none" : "1px solid rgba(0,0,0,0.04)",
                    borderLeft: `3px solid ${t.dot}`,
                    background: isHov ? t.bg : "transparent",
                    cursor: "pointer",
                    transition: "background 0.1s",
                  }}
                >
                  <div style={{ width: "8px", height: "8px", borderRadius: "50%", background: t.dot, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "12px", fontWeight: 600, color: "#0a0a0a" }}>
                      {prettifyLabel(zone.key)}
                    </div>
                    <div style={{ fontSize: "10px", color: "#888882", marginTop: "1px", textTransform: "capitalize" }}>
                      {partDets.map((d) => d.damage.replace(/_/g, " ")).join(" · ")}
                    </div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "3px", flexShrink: 0 }}>
                    <span style={{
                      padding: "2px 9px", borderRadius: "5px",
                      fontSize: "10px", fontWeight: 700,
                      background: t.fill, color: t.textColor,
                      border: `1px solid ${t.border}`,
                    }}>
                      {t.label}
                    </span>
                    {conf > 0 && (
                      <span style={{ fontSize: "9px", color: "#aaaaaa" }}>{conf}% conf.</span>
                    )}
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
