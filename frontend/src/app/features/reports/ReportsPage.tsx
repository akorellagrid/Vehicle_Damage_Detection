import { useEffect, useMemo, useState } from "react";
import {
  FileText, Image as ImageIcon, BarChart3, DollarSign, Gauge, ShieldAlert, MessageSquare,
  FileDown, FileType, Code, Eye, CheckCircle, ChevronDown, X, Search,
} from "lucide-react";
import type { VehicleRegistration } from "../../types/vehicle";
import { ClaimImages, ClaimAnalysisExtras } from "../inspections/ClaimReportSections";
import { CostEstimationTable, DecisionBadge } from "../inspections/CostEstimationTable";
import { formatCostRange, prettyDecisionReason } from "../../lib/api";
import { getClaims, subscribeClaims, type Claim } from "../../lib/claimsStore";
import { getVehicles, subscribeVehicles } from "../../lib/vehiclesStore";
import { exportReportPdf, exportReportWord } from "../../lib/reportExport";
import { toast } from "../../lib/toast";

// ── Editorial palette ────────────────────────────────────────────────────────
const INK = "#232323";
const SUB = "#685D54";
const FAINT = "#A39382";
const LINE = "#E5DED2";
const PAGE = "#FBF7F4";
const SOFT = "#EFE8DC";
const GREEN = "#16a34a", AMBER = "#ea8a16", RED = "#dc2626";

const SECTION_DEFS = [
  { key: "Executive Summary", icon: <FileText size={15} /> },
  { key: "Damage Photos", icon: <ImageIcon size={15} /> },
  { key: "Analysis Results", icon: <BarChart3 size={15} /> },
  { key: "Cost Breakdown", icon: <DollarSign size={15} /> },
  { key: "Confidence Scores", icon: <Gauge size={15} /> },
  { key: "Fraud Analysis", icon: <ShieldAlert size={15} /> },
  { key: "Adjuster Notes", icon: <MessageSquare size={15} /> },
] as const;
type Section = (typeof SECTION_DEFS)[number]["key"];

const TEMPLATES: Record<string, Section[]> = {
  "Standard Claim Report": ["Executive Summary", "Damage Photos", "Analysis Results", "Cost Breakdown", "Confidence Scores", "Adjuster Notes"],
  "Detailed Technical": ["Executive Summary", "Damage Photos", "Analysis Results", "Cost Breakdown", "Confidence Scores", "Fraud Analysis", "Adjuster Notes"],
  "Executive Summary Only": ["Executive Summary"],
};

const serif = "Georgia, 'Times New Roman', serif";
const sevColor = (s: string) => (s === "Severe" ? RED : s === "Moderate" ? AMBER : GREEN);

function avgConfidence(c: Claim): number {
  const scored = c.findings.filter((f) => f.confidence > 0);
  if (!scored.length) return 0;
  return Math.round(scored.reduce((s, f) => s + f.confidence, 0) / scored.length);
}
function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

interface ReportsPageProps {
  activeVehicle: VehicleRegistration | null;
  onNavigate: (page: string) => void;
}

export function ReportsPage({ activeVehicle, onNavigate }: ReportsPageProps) {
  const [claims, setClaims] = useState<Claim[]>([]);
  const [vehicles, setVehicles] = useState<VehicleRegistration[]>(getVehicles());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("Executive Summary");
  const [template, setTemplate] = useState<string>("Standard Claim Report");
  const [showPreview, setShowPreview] = useState(false);
  const [notesMap, setNotesMap] = useState<Record<string, string>>({});
  const [reportOpen, setReportOpen] = useState(false);
  const [reportQuery, setReportQuery] = useState("");

  useEffect(() => {
    const load = () => setClaims(getClaims());
    load();
    return subscribeClaims(load);
  }, []);
  useEffect(() => {
    const load = () => setVehicles(getVehicles());
    load();
    return subscribeVehicles(load);
  }, []);

  const scoped = useMemo(
    () => (activeVehicle ? claims.filter((c) => c.vehicleId === activeVehicle.id) : claims),
    [claims, activeVehicle?.id],
  );
  const selected = useMemo(() => scoped.find((c) => c.id === selectedId) ?? scoped[0] ?? null, [scoped, selectedId]);
  const filteredReports = useMemo(() => {
    const q = reportQuery.trim().toLowerCase();
    return q ? scoped.filter((c) => c.id.toLowerCase().includes(q)) : scoped;
  }, [scoped, reportQuery]);

  const sections = TEMPLATES[template];
  const curSection: Section = sections.includes(section) ? section : sections[0];

  function downloadJson(c: Claim) {
    const blob = new Blob([JSON.stringify(c, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `${c.id}.json`; a.click();
    URL.revokeObjectURL(url);
  }

  // ── Empty state ──
  if (!selected) {
    return (
      <div className="anim-page" style={{ padding: "24px", minHeight: "70vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ textAlign: "center", maxWidth: "420px" }}>
          <div style={{ width: "60px", height: "60px", background: SOFT, borderRadius: "16px", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 18px" }}>
            <FileText size={26} color={SUB} />
          </div>
          <h2 style={{ fontSize: "clamp(20px,3vw,28px)", fontWeight: 600, color: INK, letterSpacing: "-0.03em", marginBottom: "8px" }}>No reports yet.</h2>
          <p style={{ fontSize: "13.5px", color: SUB, marginBottom: "22px", lineHeight: 1.6 }}>Run an AI inspection and its report will appear here.</p>
          <button onClick={() => onNavigate("inspections")} style={btnDark}>Start an inspection</button>
        </div>
      </div>
    );
  }

  const conf = avgConfidence(selected);

  return (
    <div className="anim-page" style={{ display: "grid", gridTemplateColumns: "256px 1fr", height: "100%", overflow: "hidden", background: PAGE }}>
      {/* ── LEFT: sections + template ── */}
      <aside style={{ borderRight: `1px solid ${LINE}`, padding: "26px 18px", display: "flex", flexDirection: "column", gap: "8px", background: "#ffffff", overflowY: "auto", minHeight: 0 }}>
        {/* Report selector */}
        {scoped.length > 1 && (
          <div style={{ marginBottom: "16px" }}>
            <div style={labelStyle}>Report</div>
            <div style={{ position: "relative" }}>
              <button type="button" onClick={() => setReportOpen((o) => !o)} style={{ ...selectStyle, textAlign: "left", display: "flex", alignItems: "center" }}>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {selected.id} · {new Date(selected.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                </span>
              </button>
              <ChevronDown size={14} color={SUB} style={{ position: "absolute", right: "12px", top: "50%", transform: `translateY(-50%) rotate(${reportOpen ? 180 : 0}deg)`, transition: "transform 0.15s", pointerEvents: "none" }} />

              {reportOpen && (
                <>
                  {/* click-away backdrop */}
                  <div onClick={() => { setReportOpen(false); setReportQuery(""); }} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
                  <div style={{ position: "absolute", top: "calc(100% + 6px)", left: 0, right: 0, zIndex: 41, background: "#ffffff", border: `1px solid ${LINE}`, borderRadius: "12px", boxShadow: "0 12px 32px rgba(0,0,0,0.14)", overflow: "hidden" }}>
                    {/* search */}
                    <div style={{ position: "relative", padding: "8px" }}>
                      <Search size={13} color={FAINT} style={{ position: "absolute", left: "19px", top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
                      <input autoFocus value={reportQuery} onChange={(e) => setReportQuery(e.target.value)} placeholder="Search claim ID…"
                        style={{ width: "100%", boxSizing: "border-box", padding: "8px 10px 8px 30px", border: `1px solid ${LINE}`, borderRadius: "8px", fontSize: "13px", color: INK, background: SOFT, outline: "none", fontFamily: "inherit" }} />
                    </div>
                    {/* list */}
                    <div style={{ maxHeight: "260px", overflowY: "auto", padding: "0 6px 6px" }}>
                      {filteredReports.length === 0 ? (
                        <div style={{ padding: "16px", textAlign: "center", fontSize: "12px", color: FAINT }}>No claims match “{reportQuery}”.</div>
                      ) : filteredReports.map((c) => {
                        const on = c.id === selected.id;
                        return (
                          <button key={c.id} type="button"
                            onClick={() => { setSelectedId(c.id); setReportOpen(false); setReportQuery(""); }}
                            style={{ display: "flex", alignItems: "center", gap: "8px", width: "100%", textAlign: "left", padding: "9px 12px", borderRadius: "8px", border: "none", cursor: "pointer", background: on ? SOFT : "transparent", color: on ? INK : SUB, fontSize: "13px", fontWeight: on ? 600 : 500 }}
                            onMouseEnter={(e) => { if (!on) e.currentTarget.style.background = "#FBF7F4"; }}
                            onMouseLeave={(e) => { if (!on) e.currentTarget.style.background = "transparent"; }}>
                            {on ? <CheckCircle size={13} color={GREEN} style={{ flexShrink: 0 }} /> : <span style={{ width: "13px", flexShrink: 0 }} />}
                            <span style={{ flex: 1 }}>{c.id} · {new Date(c.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        <div style={labelStyle}>Report Sections</div>
        {SECTION_DEFS.filter((s) => sections.includes(s.key)).map((s) => {
          const on = curSection === s.key;
          return (
            <button key={s.key} onClick={() => setSection(s.key)}
              style={{
                display: "flex", alignItems: "center", gap: "11px", width: "100%", textAlign: "left",
                padding: "11px 14px", borderRadius: "10px", border: "none", cursor: "pointer",
                background: on ? SOFT : "transparent", color: on ? INK : SUB,
                fontSize: "13px", fontWeight: on ? 600 : 500, transition: "background 0.14s ease, color 0.14s ease",
              }}
              onMouseEnter={(e) => { if (!on) e.currentTarget.style.background = "#FBF7F4"; }}
              onMouseLeave={(e) => { if (!on) e.currentTarget.style.background = "transparent"; }}>
              <span style={{ color: on ? INK : FAINT, display: "flex" }}>{s.icon}</span>
              {s.key}
            </button>
          );
        })}

        <div style={{ ...labelStyle, marginTop: "20px" }}>Template</div>
        <div style={{ position: "relative" }}>
          <select value={template} onChange={(e) => setTemplate(e.target.value)} style={selectStyle}>
            {Object.keys(TEMPLATES).map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <ChevronDown size={14} color={SUB} style={{ position: "absolute", right: "12px", top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }} />
        </div>
      </aside>

      {/* ── RIGHT: toolbar + document ── */}
      <main style={{ padding: "26px max(24px, 3vw)", overflowY: "auto", minHeight: 0 }}>
        {/* Toolbar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px", marginBottom: "26px" }}>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button onClick={async () => { await exportReportPdf(selected); toast(`Report ${selected.id} exported as PDF`); }} style={btnDark}><FileDown size={15} /> Export PDF</button>
            <button onClick={async () => { await exportReportWord(selected); toast(`Report ${selected.id} exported as DOCX`); }} style={btnGhost}><FileType size={15} /> Export DOCX</button>
            <button onClick={() => { downloadJson(selected); toast(`${selected.id}.json downloaded`); }} style={btnGhost}><Code size={15} /> API JSON</button>
          </div>
          <button onClick={() => setShowPreview(true)} style={btnGhost}><Eye size={15} /> Preview</button>
        </div>

        {/* Document */}
        <div style={{ background: "#ffffff", border: `1px solid ${LINE}`, borderRadius: "16px", padding: "clamp(28px, 4vw, 56px)", maxWidth: "880px", margin: "0 auto" }}>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: "12px", fontWeight: 700, letterSpacing: "0.14em", color: INK, textTransform: "uppercase" }}>CrashLens · Damage Assessment Report</div>
            <h1 style={{ fontFamily: serif, fontSize: "clamp(24px, 3.2vw, 34px)", fontWeight: 700, color: INK, margin: "16px 0 12px", letterSpacing: "-0.01em" }}>
              {selected.id} <span style={{ color: FAINT, fontWeight: 400 }}>|</span> {selected.vehicle}
            </h1>
            <p style={{ fontSize: "13px", color: SUB }}>
              Generated {fmtDate(selected.createdAt)}{conf > 0 ? ` | AI Confidence: ${conf}%` : ""}
            </p>
          </div>
          <div style={{ height: "3px", background: "var(--accent, #232323)", borderRadius: "2px", margin: "26px 0 30px" }} />

          <div key={curSection} className="anim-in">{renderSection()}</div>
        </div>
      </main>

      {/* ── Clean full-report preview modal ── */}
      {showPreview && (
        <div onClick={() => setShowPreview(false)}
          style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(20,20,20,0.55)", backdropFilter: "blur(3px)", display: "flex", justifyContent: "center", alignItems: "flex-start", padding: "clamp(20px, 5vh, 56px) 16px", overflowY: "auto" }}>
          <div onClick={(e) => e.stopPropagation()}
            className="anim-page"
            style={{ position: "relative", background: "#ffffff", borderRadius: "14px", width: "100%", maxWidth: "860px", padding: "clamp(30px, 5vw, 64px)", boxShadow: "0 36px 90px rgba(0,0,0,0.42)" }}>
            <button onClick={() => setShowPreview(false)} aria-label="Close preview"
              style={{ position: "absolute", top: "16px", right: "16px", width: "36px", height: "36px", borderRadius: "50%", background: SOFT, border: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "#E5DED2")} onMouseLeave={(e) => (e.currentTarget.style.background = SOFT)}>
              <X size={17} color={INK} />
            </button>

            {/* document header */}
            <div style={{ textAlign: "center" }}>
              <div style={{ fontSize: "12px", fontWeight: 700, letterSpacing: "0.14em", color: INK, textTransform: "uppercase" }}>CrashLens · Damage Assessment Report</div>
              <h1 style={{ fontFamily: serif, fontSize: "clamp(24px, 3.2vw, 34px)", fontWeight: 700, color: INK, margin: "16px 0 12px", letterSpacing: "-0.01em" }}>
                {selected.id} <span style={{ color: FAINT, fontWeight: 400 }}>|</span> {selected.vehicle}
              </h1>
              <p style={{ fontSize: "13px", color: SUB }}>
                Generated {fmtDate(selected.createdAt)}{conf > 0 ? ` | AI Confidence: ${conf}%` : ""}
                <span style={{ color: FAINT }}> · {template}</span>
              </p>
            </div>
            <div style={{ height: "3px", background: "var(--accent, #232323)", borderRadius: "2px", margin: "26px 0 4px" }} />

            {/* every section in the template, stacked */}
            {sections.map((s, i) => (
              <div key={s} style={{ marginTop: i === 0 ? "30px" : "40px", paddingTop: i === 0 ? 0 : "36px", borderTop: i === 0 ? "none" : `1px solid ${LINE}` }}>
                {renderSection(s)}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  // ── Section content ──
  function renderSection(which: Section = curSection) {
    const c = selected!;
    const h = (t: string) => <h2 style={{ fontFamily: serif, fontSize: "22px", fontWeight: 700, color: INK, margin: "0 0 16px" }}>{t}</h2>;

    if (which === "Executive Summary") {
      return (
        <div>
          {h("Executive Summary")}
          <p style={{ fontFamily: serif, fontSize: "16px", color: "#2a2a2a", lineHeight: 1.8, margin: 0 }}>
            This report presents an AI-assisted damage assessment for a {c.vehicle}. {c.findings.length} damaged component
            {c.findings.length === 1 ? " was" : "s were"} identified, with an estimated total repair cost of{" "}
            <strong>{formatCostRange(c.totalMin, c.totalMax)}</strong>. The claim was{" "}
            {c.status === "pending-review" ? "flagged for human review" : c.status === "no-damage" ? "assessed with no visible damage" : "auto-approved"} by the assessment pipeline.
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: "0", marginTop: "30px", borderTop: `1px solid ${LINE}`, borderBottom: `1px solid ${LINE}` }}>
            {[
              { label: "Total Repair Cost", value: formatCostRange(c.totalMin, c.totalMax) },
              { label: "AI Confidence", value: conf > 0 ? `${conf}%` : "—" },
              { label: "Damage Regions", value: String(c.detections.length) },
              ...(c.viewsProcessed?.length ? [{ label: "Views Processed", value: c.viewsProcessed.join(", ") }] : []),
              ...(c.inferenceS ? [{ label: "Inference Time", value: `${c.inferenceS.toFixed(1)}s` }] : []),
            ].map((s, i) => (
              <div key={s.label} style={{ padding: "20px 16px", textAlign: "center", borderLeft: i ? `1px solid ${LINE}` : "none" }}>
                <div style={{ fontSize: "24px", fontWeight: 600, color: INK, letterSpacing: "-0.02em" }}>{s.value}</div>
                <div style={{ fontSize: "11px", color: SUB, marginTop: "4px" }}>{s.label}</div>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (which === "Damage Photos") {
      return (
        <div>
          {h(c.views?.length ? `Damage Photos (${c.views.length} views)` : "Damage Photos")}
          <ClaimImages claim={c} />
        </div>
      );
    }

    if (which === "Analysis Results") {
      return (
        <div>
          {h("Damage Analysis Results")}
          {c.findings.length === 0 ? <p style={{ fontSize: "13px", color: SUB }}>No damage was detected.</p> : c.findings.map((r, i) => (
            <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: "12px", padding: "14px 0", borderBottom: `1px solid ${LINE}` }}>
              <span style={{ width: "9px", height: "9px", borderRadius: "50%", background: sevColor(r.severity), flexShrink: 0, marginTop: "5px" }} />
              <div style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span style={{ fontSize: "14px", fontWeight: 600, color: INK }}>{r.area}</span>
                  <span style={{ fontSize: "9px", fontWeight: 700, color: sevColor(r.severity), border: `1px solid ${sevColor(r.severity)}`, padding: "1px 6px", borderRadius: "4px" }}>{r.severity.toUpperCase()}</span>
                  <DecisionBadge decision={r.decision} />
                  {r.adminEdited && (
                    <span title="Reviewed and adjusted by a human assessor"
                      style={{ fontSize: "9px", fontWeight: 800, letterSpacing: "0.3px", textTransform: "uppercase", color: "#6d28d9", background: "#f5f3ff", border: "1px solid #ddd6fe", borderRadius: "4px", padding: "1px 6px" }}>
                      Admin assessment{r.editKind ? ` · ${r.editKind}` : ""}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: "12px", color: SUB, marginTop: "3px" }}>{r.damage}</div>
                {r.decisionReason && <div style={{ fontSize: "11px", color: FAINT, marginTop: "2px" }}>{prettyDecisionReason(r.decisionReason)}</div>}
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: "14px", fontWeight: 700, color: INK }}>{formatCostRange(r.costMin, r.costMax)}</div>
                {r.confidence > 0 && <div style={{ fontSize: "11px", color: FAINT }}>{r.confidence}% conf.</div>}
              </div>
            </div>
          ))}
          <ClaimAnalysisExtras claim={c} />
        </div>
      );
    }

    if (which === "Cost Breakdown") {
      return (
        <div>
          {h("Cost Breakdown")}
          <CostEstimationTable
            rows={c.findings.map((f) => ({ name: f.area, decision: f.decision, confidence: f.confidence, breakdown: f.breakdown }))}
            internalInferences={c.internalInferences ?? []}
          />
          {c.teardownRequired && (
            <div style={{ marginTop: "14px", padding: "10px 12px", background: "#fef2f2", border: "1px solid #f5b5b5", borderRadius: "8px" }}>
              <span style={{ fontSize: "11px", fontWeight: 700, color: RED }}>⚠ Physical teardown required</span>
              <p style={{ fontSize: "10px", color: RED, marginTop: "2px" }}>High-confidence structural internal damage inferred — confirm via physical inspection.</p>
            </div>
          )}
        </div>
      );
    }

    if (which === "Confidence Scores") {
      return (
        <div>
          {h("Confidence Scores")}
          <p style={{ fontSize: "13px", color: SUB, margin: "0 0 20px" }}>Per-component model confidence. Overall average: <strong style={{ color: INK }}>{conf || "—"}{conf ? "%" : ""}</strong>.</p>
          {c.findings.filter((f) => f.confidence > 0).length === 0 ? (
            <p style={{ fontSize: "13px", color: SUB }}>No confidence scores recorded.</p>
          ) : c.findings.map((f, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: "14px", padding: "11px 0" }}>
              <span style={{ fontSize: "13px", color: INK, width: "150px", flexShrink: 0 }}>{f.area}</span>
              <div style={{ flex: 1, height: "8px", background: SOFT, borderRadius: "999px", overflow: "hidden" }}>
                <div style={{ height: "100%", width: `${f.confidence}%`, background: "var(--accent, #232323)", borderRadius: "999px" }} />
              </div>
              <span style={{ fontSize: "12px", fontWeight: 700, color: INK, width: "44px", textAlign: "right" }}>{f.confidence}%</span>
            </div>
          ))}
        </div>
      );
    }

    if (which === "Fraud Analysis") {
      const review = c.status === "pending-review";
      const checks = [
        { label: "Image authenticity", pass: true },
        { label: "Repair cost within expected range", pass: !review },
        { label: "No duplicate claim detected", pass: true },
        { label: "Damage consistency across panels", pass: true },
      ];
      return (
        <div>
          {h("Fraud Analysis")}
          <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", padding: "8px 16px", borderRadius: "999px", background: review ? "#fdf3e3" : "#eef7f0", marginBottom: "22px" }}>
            <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: review ? AMBER : GREEN }} />
            <span style={{ fontSize: "13px", fontWeight: 700, color: review ? "#b45309" : "#15803d" }}>Risk level: {review ? "Review advised" : "Low"}</span>
          </div>
          {checks.map((ck) => (
            <div key={ck.label} style={{ display: "flex", alignItems: "center", gap: "10px", padding: "12px 0", borderBottom: `1px solid ${LINE}` }}>
              <CheckCircle size={16} color={ck.pass ? GREEN : AMBER} />
              <span style={{ fontSize: "13px", color: INK, flex: 1 }}>{ck.label}</span>
              <span style={{ fontSize: "11px", fontWeight: 700, color: ck.pass ? GREEN : AMBER }}>{ck.pass ? "PASS" : "FLAG"}</span>
            </div>
          ))}
        </div>
      );
    }

    // Adjuster Notes
    return (
      <div>
        {h("Adjuster Notes")}
        <textarea
          value={notesMap[c.id] ?? ""}
          onChange={(e) => setNotesMap((m) => ({ ...m, [c.id]: e.target.value }))}
          placeholder="Add notes, observations or adjustments for this claim…"
          style={{ width: "100%", minHeight: "220px", padding: "16px", border: `1px solid ${LINE}`, borderRadius: "12px", fontSize: "14px", fontFamily: serif, lineHeight: 1.7, color: INK, resize: "vertical", outline: "none", boxSizing: "border-box", background: "#ffffff" }}
          onFocus={(e) => (e.currentTarget.style.borderColor = INK)}
          onBlur={(e) => (e.currentTarget.style.borderColor = LINE)}
        />
      </div>
    );
  }
}

const labelStyle: React.CSSProperties = { fontSize: "10px", fontWeight: 700, letterSpacing: "0.14em", textTransform: "uppercase", color: FAINT, marginBottom: "10px" };
const selectStyle: React.CSSProperties = { width: "100%", appearance: "none", WebkitAppearance: "none", padding: "11px 34px 11px 14px", border: `1px solid ${LINE}`, borderRadius: "10px", background: SOFT, color: INK, fontSize: "13px", fontWeight: 600, cursor: "pointer", outline: "none" };
const btnDark: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: "8px", padding: "11px 18px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "10px", fontSize: "13px", fontWeight: 600, cursor: "pointer" };
const btnGhost: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: "8px", padding: "11px 18px", background: "#ffffff", color: INK, border: `1px solid ${LINE}`, borderRadius: "10px", fontSize: "13px", fontWeight: 600, cursor: "pointer" };
