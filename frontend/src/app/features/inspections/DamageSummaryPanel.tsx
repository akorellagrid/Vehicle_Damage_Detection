import type { DetectionWithBBox } from "../../lib/api";
import { prettifyLabel } from "../../lib/api";
import { ALL_PARTS, SEV, SEV_SCORE, sevForPart, type SevLevel } from "./severity";

interface DamageSummaryPanelProps {
  detections: DetectionWithBBox[];
  hovered: string | null;
  onHoverPart: (part: string | null) => void;
}

export function DamageSummaryPanel({ detections, hovered, onHoverPart }: DamageSummaryPanelProps) {
  const dets = detections;

  // Full coverage for the list — any damaged part, even if hidden at the current angle.
  const damagedParts = ALL_PARTS
    .map((part) => ({ part, sev: sevForPart(dets, part) }))
    .filter((x) => x.sev !== "none")
    .sort((a, b) => SEV_SCORE[b.sev] - SEV_SCORE[a.sev]);

  const hovSev  = hovered ? sevForPart(dets, hovered) : "none";
  const hovDets = hovered ? dets.filter((d) => d.part === hovered) : [];

  return (
    <div style={{ flex: "0 1 320px", minWidth: "300px", display: "flex", flexDirection: "column", gap: "12px" }}>

      <div>
        <div style={{ fontSize: "13px", fontWeight: 700, color: "#232323" }}>
          {damagedParts.length === 0
            ? "No Damage Detected"
            : `${damagedParts.length} Panel${damagedParts.length !== 1 ? "s" : ""} Affected`}
        </div>
        <div style={{ fontSize: "11px", color: "#685D54", marginTop: "2px" }}>
          Rotate the car or hover any panel for details
        </div>
      </div>

      {/* Hover detail card — FIXED height (not min-height) so hovering a panel with
          many damages can't grow the box, shift the list below, and yank the row
          out from under the cursor → that reflow was an endless hover/leave loop
          (the "shaking"). Overflow scrolls internally for 5+ damages. */}
      <div style={{
        height: "112px", boxSizing: "border-box", overflowY: "auto",
        padding: "12px 14px", borderRadius: "10px",
        background: hovered && hovSev !== "none" ? SEV[hovSev].bg : "#f9fafb",
        border: `1px solid ${hovered && hovSev !== "none" ? SEV[hovSev].border : "#e5e7eb"}`,
        transition: "background 0.12s, border-color 0.12s",
      }}>
        {!hovered ? (
          <div style={{ display: "flex", alignItems: "center", height: "42px", color: "#A39382", fontSize: "12px" }}>
            Hover a panel to inspect its damage
          </div>
        ) : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
              <span style={{ fontSize: "13px", fontWeight: 700, color: "#232323" }}>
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
              <p style={{ fontSize: "11px", color: "#A39382", margin: 0 }}>No damage on this panel</p>
            ) : hovDets.map((d, i) => (
              <div key={i} style={{
                display: "flex", justifyContent: "space-between",
                fontSize: "11px", color: "#555550", marginTop: i > 0 ? "4px" : 0,
                textTransform: "capitalize",
              }}>
                <span>{d.damage.replace(/_/g, " ")} · {d.severity}</span>
                <span style={{ color: "#A39382" }}>{Math.round(d.confidence * 100)}%</span>
              </div>
            ))}
          </>
        )}
      </div>

      {/* Affected panels list */}
      {damagedParts.length === 0 ? (
        <div style={{
          padding: "28px", textAlign: "center",
          background: "#EFE8DC", borderRadius: "10px", border: "1px solid #E5DED2",
        }}>
          <div style={{ fontSize: "12px", color: "#685D54" }}>No damaged panels detected</div>
        </div>
      ) : (
        <div style={{ background: "#ffffff", border: "1px solid #E5DED2", borderRadius: "10px", overflow: "hidden" }}>
          <div style={{ padding: "8px 14px", background: "#EFE8DC", borderBottom: "1px solid rgba(0,0,0,0.05)" }}>
            <span style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em" }}>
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
                onMouseEnter={() => onHoverPart(part)}
                onMouseLeave={() => onHoverPart(null)}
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
                  <div style={{ fontSize: "12px", fontWeight: 600, color: "#232323" }}>
                    {prettifyLabel(part)}
                  </div>
                  <div style={{ fontSize: "10px", color: "#685D54", marginTop: "1px", textTransform: "capitalize" }}>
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
      <div style={{ display: "flex", gap: "10px", padding: "10px 14px", background: "#EFE8DC", borderRadius: "8px", border: "1px solid #E5DED2" }}>
        <span style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.04em", whiteSpace: "nowrap", alignSelf: "center" }}>SEVERITY</span>
        {(["minor", "moderate", "severe"] as SevLevel[]).map((s) => (
          <div key={s} style={{ display: "flex", alignItems: "center", gap: "5px" }}>
            <div style={{ width: "10px", height: "10px", borderRadius: "2px", background: SEV[s].fill, border: `1px solid ${SEV[s].border}` }} />
            <span style={{ fontSize: "10px", color: SEV[s].textColor, fontWeight: 600 }}>{SEV[s].label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
