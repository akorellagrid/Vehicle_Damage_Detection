import { useEffect, useState } from "react";

export interface DamageSeverityGaugeProps {
  /** Overall damage severity, 0–100. */
  value: number;
  /** Gauge width in px (height is ~60% of this). Default 260. */
  size?: number;
  /** Small caption above the gauge. Default "Damage Severity". */
  label?: string;
}

// Color-coded zones along the 0–100 arc — warm, muted tones matching the dashboard.
const ZONES = [
  { from: 0,  to: 35,  color: "#5c9e70", label: "Minor" },
  { from: 35, to: 65,  color: "#c79a2e", label: "Moderate" },
  { from: 65, to: 90,  color: "#cf5a2b", label: "Severe" },
  { from: 90, to: 100, color: "#9a2820", label: "Total Loss" },
];

function categoryFor(v: number) {
  return ZONES.find((z) => v < z.to) ?? ZONES[ZONES.length - 1];
}

export function DamageSeverityGauge({ value, size = 260, label = "Damage Severity" }: DamageSeverityGaugeProps) {
  const v = Math.max(0, Math.min(100, value));
  const cat = categoryFor(v);

  // Geometry — a 180° arc with its flat side down.
  const W = size;
  const pad = 14;
  const stroke = Math.round(W * 0.062);
  const R = (W - 2 * pad - stroke) / 2;
  const cx = W / 2;
  const cy = pad + stroke / 2 + R;
  const svgH = cy + stroke / 2 + 2;

  // value (0–100) → point on the arc (0 = left, 100 = right, over the top).
  const pointAt = (val: number) => {
    const ang = Math.PI * (1 - val / 100);
    return { x: cx + R * Math.cos(ang), y: cy - R * Math.sin(ang) };
  };
  const arcPath = (a: number, b: number) => {
    const p1 = pointAt(a);
    const p2 = pointAt(b);
    return `M ${p1.x} ${p1.y} A ${R} ${R} 0 0 1 ${p2.x} ${p2.y}`;
  };

  // Needle rotates from -90° (value 0, left) to +90° (value 100, right).
  // Driven by a rAF ease + the SVG transform attribute (rotate around cx,cy) so it
  // works reliably everywhere — no dependence on CSS transform-box support.
  const [deg, setDeg] = useState(-90);
  useEffect(() => {
    const target = (v / 100) * 180 - 90;
    const start = -90;
    const dur = 1000;
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3); // easeOutCubic
      setDeg(start + (target - start) * eased);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [v]);

  return (
    <div style={{ display: "inline-flex", flexDirection: "column", alignItems: "center", gap: "4px", fontFamily: "'Inter', system-ui, sans-serif" }}>
      {label && (
        <div style={{ fontSize: "11px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "2px" }}>
          {label}
        </div>
      )}

      <svg width={W} height={svgH} style={{ display: "block", overflow: "visible" }}>
        {/* Track */}
        <path d={arcPath(0, 100)} fill="none" stroke="#ececea" strokeWidth={stroke} strokeLinecap="round" />
        {/* Colored zones */}
        {ZONES.map((z) => (
          <path key={z.label} d={arcPath(z.from, z.to)} fill="none" stroke={z.color} strokeWidth={stroke} strokeLinecap="butt" opacity={0.9} />
        ))}

        {/* End labels */}
        <text x={pad} y={cy + 14} fontSize="10" fill="#A39382" textAnchor="start">0</text>
        <text x={W - pad} y={cy + 14} fontSize="10" fill="#A39382" textAnchor="end">100</text>

        {/* Needle */}
        <g transform={`rotate(${deg} ${cx} ${cy})`}>
          <line x1={cx} y1={cy} x2={cx} y2={cy - R * 0.84} stroke="#232323" strokeWidth={Math.max(2, stroke * 0.22)} strokeLinecap="round" />
        </g>
        <circle cx={cx} cy={cy} r={Math.max(5, stroke * 0.42)} fill="#232323" />
        <circle cx={cx} cy={cy} r={Math.max(2, stroke * 0.18)} fill="#ffffff" />
      </svg>

      {/* Numeric readout + category */}
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", marginTop: "-6px" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: "2px" }}>
          <span style={{ fontSize: `${Math.round(W * 0.17)}px`, fontWeight: 800, color: cat.color, letterSpacing: "-0.02em", lineHeight: 1 }}>
            {Math.round(v)}
          </span>
          <span style={{ fontSize: "13px", fontWeight: 700, color: "#A39382" }}>/100</span>
        </div>
        <span style={{
          marginTop: "6px", display: "inline-flex", alignItems: "center", gap: "6px",
          fontSize: "11px", fontWeight: 700, color: cat.color,
          background: `${cat.color}1a`, border: `1px solid ${cat.color}55`,
          borderRadius: "20px", padding: "3px 12px",
        }}>
          <span style={{ width: "7px", height: "7px", borderRadius: "50%", background: cat.color }} />
          {cat.label}
        </span>
      </div>
    </div>
  );
}
