import type { ReactNode } from "react";
import { prettifyLabel, significantComponents, type CostBreakdown, type InternalDamageInference } from "../../lib/api";

// One external (firm) row for the cost table.
export interface CostTableRow {
  name: string;
  decision?: string;      // repair | replace
  confidence: number;     // 0–100
  breakdown?: CostBreakdown | null;
}

// Repair / Replace pill. Replace = red-ish (parts cost), Repair = green-ish.
export function DecisionBadge({ decision }: { decision?: string }) {
  if (!decision) return null;
  const replace = decision.toLowerCase() === "replace";
  return (
    <span style={{ fontSize: "8px", fontWeight: 800, letterSpacing: "0.4px", textTransform: "uppercase",
      color: replace ? "#b91c1c" : "#15803d", background: replace ? "#fef2f2" : "#f0fdf4",
      borderRadius: "4px", padding: "1px 5px" }}>{decision}</span>
  );
}

// INR formatter; "—" for empty/zero columns (matches estimate sheets).
function inr(n?: number): string {
  return n && n > 0 ? `₹${Math.round(n).toLocaleString("en-IN")}` : "—";
}

// Confidence cell: number + coloured bar (green ≥90, blue ≥80, orange below).
function ConfBar({ pct }: { pct: number }) {
  const color = pct >= 90 ? "#15803d" : pct >= 80 ? "#2563eb" : "#c2410c";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
      <span style={{ fontSize: "10px", color: "#444440", minWidth: "30px" }}>{pct}%</span>
      <div style={{ flex: 1, height: "4px", background: "#ecece6", borderRadius: "2px", overflow: "hidden" }}>
        <div style={{ width: `${Math.max(0, Math.min(100, pct))}%`, height: "100%", background: color }} />
      </div>
    </div>
  );
}

const _COST_GRID = "1.7fr 0.85fr 0.7fr 0.7fr 0.7fr 0.8fr 1.1fr";

function CostCell({ children, bold, right, color }: { children: ReactNode; bold?: boolean; right?: boolean; color?: string }) {
  return (
    <span style={{ fontSize: "10px", fontWeight: bold ? 700 : 400, color: color || "#444440", textAlign: right ? "right" : "left" }}>
      {children}
    </span>
  );
}

// Cost Estimation Breakdown table — Component · Operation · Parts · Labour · Paint ·
// Total · Confidence. External findings are firm; internal "Predicted" rows are
// risk-adjusted (confidence-weighted) and subtotalled SEPARATELY (never in the firm total).
export function CostEstimationTable({
  rows, internalInferences,
}: { rows: CostTableRow[]; internalInferences: InternalDamageInference[] }) {
  let eP = 0, eL = 0, ePaint = 0, eT = 0, eConf = 0;
  const extRows = rows.map((r) => {
    const b = r.breakdown;
    const parts = b?.parts_price ?? 0;
    const labor = b?.body_labor_cost ?? 0;
    const paint = (b?.paint_labor_cost ?? 0) + (b?.paint_material ?? 0);
    const total = parts + labor + paint;
    eP += parts; eL += labor; ePaint += paint; eT += total; eConf += r.confidence;
    return { name: r.name, decision: r.decision, parts, labor, paint, total, conf: r.confidence };
  });
  const avgConf = extRows.length ? Math.round(eConf / extRows.length) : 0;

  let xP = 0, xL = 0, xPaint = 0, xT = 0;
  const predRows: { name: string; parts: number; labor: number; paint: number; total: number; conf: number }[] = [];
  (internalInferences ?? []).forEach((inf) =>
    // Only predicted components above the probability threshold (§significantComponents).
    significantComponents(inf).forEach((c) => {
      const b = c.breakdown;
      const parts = Math.round((b?.parts_price ?? 0) * c.confidence);
      const labor = Math.round((b?.body_labor_cost ?? 0) * c.confidence);
      const paint = Math.round(((b?.paint_labor_cost ?? 0) + (b?.paint_material ?? 0)) * c.confidence);
      const total = parts + labor + paint;
      xP += parts; xL += labor; xPaint += paint; xT += total;
      predRows.push({ name: prettifyLabel(c.component), parts, labor, paint, total, conf: Math.round(c.confidence * 100) });
    }),
  );

  const headerRow = (
    <div style={{ display: "grid", gridTemplateColumns: _COST_GRID, gap: "8px", padding: "0 0 6px", borderBottom: "1px solid rgba(0,0,0,0.12)" }}>
      {["Component", "Operation", "Parts", "Labour", "Paint", "Total", "Confidence"].map((h, i) => (
        <span key={h} style={{ fontSize: "9px", fontWeight: 700, letterSpacing: "0.4px", textTransform: "uppercase", color: "#888882", textAlign: i >= 2 && i <= 5 ? "right" : "left" }}>{h}</span>
      ))}
    </div>
  );

  return (
    <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "16px", marginTop: "14px" }}>
      <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>Cost Estimation Breakdown</h4>
      {headerRow}

      {extRows.map((r, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: _COST_GRID, gap: "8px", padding: "7px 0", borderBottom: "1px solid rgba(0,0,0,0.04)", alignItems: "center" }}>
          <CostCell bold color="#0a0a0a">{r.name}</CostCell>
          <span><DecisionBadge decision={r.decision} /></span>
          <CostCell right>{inr(r.parts)}</CostCell>
          <CostCell right>{inr(r.labor)}</CostCell>
          <CostCell right>{inr(r.paint)}</CostCell>
          <CostCell right bold color="#0a0a0a">{inr(r.total)}</CostCell>
          <ConfBar pct={r.conf} />
        </div>
      ))}

      <div style={{ display: "grid", gridTemplateColumns: _COST_GRID, gap: "8px", padding: "8px 0", borderTop: "2px solid rgba(0,0,0,0.18)", alignItems: "center" }}>
        <CostCell bold color="#0a0a0a">Total Estimate (firm)</CostCell>
        <span />
        <CostCell right bold color="#0a0a0a">{inr(eP)}</CostCell>
        <CostCell right bold color="#0a0a0a">{inr(eL)}</CostCell>
        <CostCell right bold color="#0a0a0a">{inr(ePaint)}</CostCell>
        <CostCell right bold color="#0a0a0a">{inr(eT)}</CostCell>
        <CostCell right color="#888882">{avgConf}% avg</CostCell>
      </div>

      {predRows.length > 0 && (
        <>
          <p style={{ fontSize: "10px", color: "#8a6d1f", margin: "12px 0 4px", fontWeight: 600 }}>
            Predicted internal (risk-adjusted) — probability-weighted, NOT in the firm total
          </p>
          {predRows.map((r, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: _COST_GRID, gap: "8px", padding: "6px 0", borderBottom: "1px solid rgba(0,0,0,0.04)", alignItems: "center" }}>
              <CostCell color="#555550">{r.name}</CostCell>
              <span>
                <span style={{ fontSize: "8px", fontWeight: 800, letterSpacing: "0.4px", textTransform: "uppercase", color: "#7c3aed", background: "#f5f3ff", borderRadius: "4px", padding: "1px 5px" }}>Predicted</span>
              </span>
              <CostCell right>{inr(r.parts)}</CostCell>
              <CostCell right>{inr(r.labor)}</CostCell>
              <CostCell right>{inr(r.paint)}</CostCell>
              <CostCell right bold color="#444440">{inr(r.total)}</CostCell>
              <ConfBar pct={r.conf} />
            </div>
          ))}
          <div style={{ display: "grid", gridTemplateColumns: _COST_GRID, gap: "8px", padding: "8px 0", borderTop: "1px solid rgba(0,0,0,0.12)", alignItems: "center" }}>
            <CostCell bold color="#8a6d1f">Predicted subtotal</CostCell>
            <span />
            <CostCell right bold color="#8a6d1f">{inr(xP)}</CostCell>
            <CostCell right bold color="#8a6d1f">{inr(xL)}</CostCell>
            <CostCell right bold color="#8a6d1f">{inr(xPaint)}</CostCell>
            <CostCell right bold color="#8a6d1f">{inr(xT)}</CostCell>
            <span />
          </div>
        </>
      )}
    </div>
  );
}
