import { useEffect, useId, useRef, useState } from "react";

/** One row in the expanded variant's breakdown tooltip. */
export interface ConfidenceBreakdownItem {
  label: string;
  value: number; // 0–100
}

export interface ConfidenceScoreBadgeProps {
  /** Confidence score, 0–100. Values ≤ 0 render as "no score". */
  value: number;
  /**
   * minimal  → ring gauge only
   * compact  → ring gauge + label  (default)
   * expanded → ring gauge + label + breakdown tooltip on hover
   */
  variant?: "minimal" | "compact" | "expanded";
  /** Ring diameter in px. Defaults to 44 (minimal) / 40 (compact/expanded). */
  size?: number;
  /** Label shown for compact/expanded. Defaults to "AI Confidence". */
  label?: string;
  /** Per-factor breakdown shown in the expanded variant's tooltip. */
  breakdown?: ConfidenceBreakdownItem[];
}

// Confidence tiers → warm, muted palette that matches the dashboard theme
// (no bright/blue web colours — green → olive → gold → warm red).
function tierFor(v: number) {
  if (v >= 85) return { level: "High", ring: "#5c9e70", soft: "#edf4ee", text: "#3d7a52" };
  if (v >= 70) return { level: "Good", ring: "#7aa84a", soft: "#f0f4e6", text: "#5a7a2e" };
  if (v >= 50) return { level: "Fair", ring: "#c79a2e", soft: "#faf1d9", text: "#8a6d1e" };
  return          { level: "Low",  ring: "#c0392b", soft: "#fbece9", text: "#a12e21" };
}

/** SVG ring gauge with the score in the centre. Animates the arc on mount. */
function RingGauge({ value, size, hasScore, ringColor }: { value: number; size: number; hasScore: boolean; ringColor: string }) {
  const stroke = Math.max(3, Math.round(size * 0.1));
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, value));

  // Animate from empty to the target arc on mount.
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(hasScore ? pct : 0));
    return () => cancelAnimationFrame(id);
  }, [pct, hasScore]);

  const offset = circ * (1 - shown / 100);
  const font = Math.round(size * 0.3);

  return (
    <svg width={size} height={size} style={{ display: "block", flexShrink: 0 }} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#ececea" strokeWidth={stroke} />
      {hasScore && (
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={ringColor} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={circ} strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: "stroke-dashoffset 0.7s cubic-bezier(0.16,1,0.3,1)" }}
        />
      )}
      <text
        x="50%" y="50%" dominantBaseline="central" textAnchor="middle"
        fontSize={font} fontWeight={700} fill={hasScore ? "#232323" : "#A39382"}
        fontFamily="'Inter', system-ui, sans-serif"
      >
        {hasScore ? `${Math.round(pct)}` : "--"}
      </text>
    </svg>
  );
}

export function ConfidenceScoreBadge({
  value,
  variant = "compact",
  size,
  label = "AI Confidence",
  breakdown,
}: ConfidenceScoreBadgeProps) {
  const hasScore = value > 0;
  const tier = tierFor(value);
  const dim = size ?? (variant === "minimal" ? 44 : 40);
  const titleId = useId();

  // Expanded: tooltip visibility (hover / focus).
  const [openTip, setOpenTip] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const gauge = <RingGauge value={value} size={dim} hasScore={hasScore} ringColor={tier.ring} />;

  // ── minimal ─────────────────────────────────────────────────────────────
  if (variant === "minimal") {
    return (
      <span title={hasScore ? `${label}: ${Math.round(value)}% (${tier.level})` : `${label}: not scored`} style={{ display: "inline-flex" }}>
        {gauge}
      </span>
    );
  }

  // Label block shared by compact + expanded.
  const labelBlock = (
    <div style={{ display: "flex", flexDirection: "column", gap: "3px", minWidth: 0 }}>
      <span style={{ fontSize: "11px", fontWeight: 700, color: "#685D54", letterSpacing: "0.02em", whiteSpace: "nowrap" }}>{label}</span>
      <span style={{
        display: "inline-flex", alignItems: "center", gap: "5px", alignSelf: "flex-start",
        fontSize: "10px", fontWeight: 700, color: tier.text, background: tier.soft,
        border: `1px solid ${tier.ring}33`, borderRadius: "20px", padding: "2px 8px",
      }}>
        <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: hasScore ? tier.ring : "#A39382" }} />
        {hasScore ? tier.level : "Not scored"}
      </span>
    </div>
  );

  // ── compact ─────────────────────────────────────────────────────────────
  if (variant === "compact") {
    return (
      <div style={{ display: "inline-flex", alignItems: "center", gap: "12px" }}>
        {gauge}
        {labelBlock}
      </div>
    );
  }

  // ── expanded (badge + label + breakdown tooltip) ──────────────────────────
  const rows = (breakdown ?? []).filter((b) => b.value > 0).sort((a, b) => b.value - a.value);
  return (
    <div
      ref={wrapRef}
      style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: "12px", cursor: rows.length ? "help" : "default" }}
      onMouseEnter={() => setOpenTip(true)}
      onMouseLeave={() => setOpenTip(false)}
      onFocus={() => setOpenTip(true)}
      onBlur={() => setOpenTip(false)}
      tabIndex={rows.length ? 0 : -1}
      aria-describedby={openTip ? titleId : undefined}
    >
      {gauge}
      {labelBlock}

      {openTip && rows.length > 0 && (
        <div
          id={titleId}
          role="tooltip"
          style={{
            position: "absolute", top: "calc(100% + 10px)", left: 0, zIndex: 50,
            width: "260px", maxWidth: "80vw", padding: "12px 14px",
            background: "#ffffff", borderRadius: "12px",
            border: "1px solid #E5DED2", boxShadow: "0 16px 40px rgba(80,60,40,0.18)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "8px" }}>
            <span style={{ fontSize: "11px", fontWeight: 700, color: "#232323", letterSpacing: "0.02em" }}>Confidence breakdown</span>
            <span style={{ fontSize: "10px", fontWeight: 700, color: tier.text, background: tier.soft, borderRadius: "20px", padding: "1px 7px" }}>
              {Math.round(value)}% avg
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {rows.map((b, i) => {
              const t = tierFor(b.value);
              return (
                <div key={i} style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span style={{ fontSize: "11px", color: "#463d34", flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{b.label}</span>
                  <div style={{ width: "72px", height: "5px", background: "#ececea", borderRadius: "3px", overflow: "hidden", flexShrink: 0 }}>
                    <div style={{ width: `${Math.min(100, b.value)}%`, height: "100%", background: t.ring, borderRadius: "3px" }} />
                  </div>
                  <span style={{ fontSize: "10px", fontWeight: 700, color: "#232323", width: "30px", textAlign: "right", flexShrink: 0 }}>{Math.round(b.value)}%</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
