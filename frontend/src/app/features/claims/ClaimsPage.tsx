import { useEffect, useMemo, useState } from "react";
import { ClipboardCheck, Plus, ArrowLeft, Trash2, AlertTriangle, CheckCircle, Clock, Search, Zap, ShieldCheck } from "lucide-react";
import { ClaimAnalysisExtras } from "../inspections/ClaimReportSections";
import { ConfidenceScoreBadge } from "../../components/ConfidenceScoreBadge";
import { PhotoGalleryWithAnnotations } from "../../components/PhotoGalleryWithAnnotations";
import { ClaimStatusTimeline } from "../../components/ClaimStatusTimeline";
import { ClaimChatWidget } from "./ClaimChatWidget";
import { formatCostRange, prettyDecisionReason } from "../../lib/api";
import {
  getClaims,
  deleteClaim,
  subscribeClaims,
  claimSeverity,
  claimSeverityScore,
  claimConfidence,
  relativeTime,
  type Claim,
  type ClaimStatus,
  type SeverityLevel,
} from "../../lib/claimsStore";
import { getVehicles, subscribeVehicles } from "../../lib/vehiclesStore";
import { useNarrow } from "../../lib/useNarrow";
import { DamageSeverityGauge } from "../../components/DamageSeverityGauge";
import type { VehicleRegistration } from "../../types/vehicle";

interface ClaimsPageProps {
  onNavigate: (page: string) => void;
  activeVehicle: VehicleRegistration | null;
}

const STATUS_META: Record<ClaimStatus, { label: string; bg: string; fg: string; icon: React.ReactNode }> = {
  "auto-approved": { label: "Auto-Approved", bg: "#eaf3ec", fg: "#3d7a52", icon: <CheckCircle size={12} /> },
  "pending-review": { label: "Pending Review", bg: "#fef9c3", fg: "#854d0e", icon: <Clock size={12} /> },
  "no-damage": { label: "No Damage", bg: "#EFE8DC", fg: "#685D54", icon: <AlertTriangle size={12} /> },
};

const SEVERITY_META: Record<SeverityLevel, { bg: string; fg: string }> = {
  Low: { bg: "#eaf3ec", fg: "#3d7a52" },
  Med: { bg: "#fff7ed", fg: "#c2410c" },
  High: { bg: "#fee2e2", fg: "#b91c1c" },
};

function StatusBadge({ status }: { status: ClaimStatus }) {
  const m = STATUS_META[status];
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", background: m.bg, color: m.fg, fontSize: "10px", fontWeight: 700, padding: "3px 8px", borderRadius: "20px", whiteSpace: "nowrap" }}>
      {m.icon} {m.label}
    </span>
  );
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function fmtAvg(seconds: number): string {
  if (!seconds) return "--";
  if (seconds < 90) return `${Math.round(seconds)}s`;
  return `${(seconds / 60).toFixed(1)} min`;
}

export function ClaimsPage({ onNavigate, activeVehicle }: ClaimsPageProps) {
  const [claims, setClaims] = useState<Claim[]>([]);
  const [vehicles, setVehicles] = useState<VehicleRegistration[]>(getVehicles());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const narrow = useNarrow(720);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<ClaimStatus | "all">("all");
  const [vehicleFilter, setVehicleFilter] = useState<string>(activeVehicle?.id ?? "all");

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

  // When the user switches the active vehicle, scope the dashboard to it.
  useEffect(() => {
    if (activeVehicle) setVehicleFilter(activeVehicle.id);
  }, [activeVehicle?.id]);

  const selected = claims.find((c) => c.id === selectedId) ?? null;

  // Vehicle scope drives both the stat cards and the table.
  const scoped = useMemo(
    () => (vehicleFilter === "all" ? claims : claims.filter((c) => c.vehicleId === vehicleFilter)),
    [claims, vehicleFilter],
  );

  const stats = useMemo(() => {
    const total = scoped.length;
    const auto = scoped.filter((c) => c.status === "auto-approved").length;
    const pending = scoped.filter((c) => c.status === "pending-review").length;
    const timed = scoped.filter((c) => c.inferenceS);
    const avg = timed.length ? timed.reduce((s, c) => s + (c.inferenceS ?? 0), 0) / timed.length : 0;
    return { total, auto, pending, rate: total ? Math.round((auto / total) * 100) : 0, avg };
  }, [scoped]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scoped.filter((c) => {
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.id.toLowerCase().includes(q) ||
        c.vehicle.toLowerCase().includes(q) ||
        c.findings.some((f) => f.damage.toLowerCase().includes(q) || f.area.toLowerCase().includes(q))
      );
    });
  }, [scoped, query, statusFilter]);

  // ── Detail view ──────────────────────────────────────────────────────────
  if (selected) {
    // Shared section-card + label styling for a consistent, uncluttered layout.
    const card: React.CSSProperties = { background: "#ffffff", borderRadius: "16px", border: "1px solid #ECE3D6", padding: "22px 24px", boxShadow: "0 1px 2px rgba(80,60,40,0.05)" };
    const sectionLabel: React.CSSProperties = { fontSize: "11px", fontWeight: 700, color: "#232323", textTransform: "uppercase", letterSpacing: "0.09em", marginBottom: "16px" };
    const hasAnalysis = !!(selected.impactZones?.length || selected.contradictions?.length || (selected.corroborationMap && Object.keys(selected.corroborationMap).length));
    return (
      <>
      <div className="anim-page" style={{
        padding: "24px",
        // When the chat opens on a wide screen, reserve room on the right so the
        // docked panel never covers the claim info — the content shifts left.
        // On small screens the panel overlays full-width, so we don't reserve.
        // On wide screens EVERY tab (including 3D) reserves room so the content
        // shifts left and the chat never overlaps it. The 3D no longer shakes on
        // resize — the canvas now measures in integer px (SeverityHeatmap3D).
        paddingRight: chatOpen && !narrow ? "424px" : "24px",
        paddingBottom: "44px",
        transition: "padding-right 0.22s ease",
        display: "flex", flexDirection: "column", gap: "16px", maxWidth: "1280px",
      }}>
        <button
          onClick={() => setSelectedId(null)}
          style={{ alignSelf: "flex-start", display: "flex", alignItems: "center", gap: "6px", background: "#ffffff", border: "1px solid rgba(0,0,0,0.08)", borderRadius: "8px", padding: "8px 14px", fontSize: "12px", fontWeight: 600, color: "#463d34", cursor: "pointer" }}
        >
          <ArrowLeft size={14} /> All claims
        </button>

        {selected.humanRevised && (() => {
          const rejected = selected.adminDecision === "ADMIN_REJECTED";
          const c = rejected
            ? { bg: "#fef2f2", border: "#fecaca", icon: "#dc2626", title: "#b91c1c", body: "#dc2626" }
            : { bg: "#eaf3ec", border: "#c3ddca", icon: "#5c9e70", title: "#3d7a52", body: "#5c9e70" };
          return (
            <div style={{ display: "flex", alignItems: "center", gap: "10px", background: c.bg, border: `1px solid ${c.border}`, borderRadius: "10px", padding: "12px 16px" }}>
              <ShieldCheck size={18} color={c.icon} />
              <div>
                <div style={{ fontSize: "13px", fontWeight: 700, color: c.title }}>
                  {rejected ? "Claim Reviewed & Rejected by Human Adjuster" : "Assessment Updated By Human Adjuster"}
                </div>
                <div style={{ fontSize: "11px", color: c.body, marginTop: "2px" }}>
                  {rejected
                    ? "A licensed adjuster reviewed this assessment and declined the claim. Please contact your agent for next steps."
                    : "Detections and cost estimates have been reviewed and corrected by a licensed adjuster."}
                  {selected.reviewedBy && <span style={{ marginLeft: "8px", opacity: 0.85 }}>· Reviewed by {selected.reviewedBy}</span>}
                  {selected.adminRevisionAt && (
                    <span style={{ marginLeft: "8px", opacity: 0.8 }}>
                      · Updated {new Date(selected.adminRevisionAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </span>
                  )}
                </div>
                {selected.adminNotes && (
                  <div style={{ fontSize: "11px", color: c.body, marginTop: "4px", fontStyle: "italic" }}>Reviewer note: {selected.adminNotes}</div>
                )}
              </div>
            </div>
          );
        })()}

        <div style={{ ...card, ...(selected.humanRevised ? { border: "1px solid #c3ddca" } : {}) }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "16px" }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "5px", flexWrap: "wrap" }}>
                <h2 style={{ fontSize: "22px", fontWeight: 800, color: "#232323", letterSpacing: "-0.02em" }}>{selected.id}</h2>
                <StatusBadge status={selected.status} />
                {selected.humanRevised && (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "10px", fontWeight: 700, background: "#eaf3ec", color: "#3d7a52", padding: "3px 8px", borderRadius: "20px" }}>
                    <ShieldCheck size={10} /> Adjuster Verified
                  </span>
                )}
              </div>
              <p style={{ fontSize: "13px", color: "#685D54" }}>{selected.vehicle} · {fmtDate(selected.createdAt)}</p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "16px", flexWrap: "wrap" }}>
              <ConfidenceScoreBadge
                variant="expanded"
                value={claimConfidence(selected)}
                breakdown={selected.findings.map((f) => ({ label: f.area, value: f.confidence }))}
              />
              <button
                onClick={() => { deleteClaim(selected.id); setSelectedId(null); }}
                style={{ display: "flex", alignItems: "center", gap: "6px", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "8px", padding: "8px 14px", fontSize: "12px", fontWeight: 600, color: "#b91c1c", cursor: "pointer" }}
              >
                <Trash2 size={13} /> Delete
              </button>
            </div>
          </div>

        </div>

        {/* Claim lifecycle */}
        <div style={card}>
          <div style={sectionLabel}>Claim Lifecycle</div>
          <ClaimStatusTimeline claim={selected} />
        </div>

        {/* Damage photos */}
        <div style={card}>
          <div style={sectionLabel}>Damage Photos</div>
          <PhotoGalleryWithAnnotations claim={selected} />
        </div>

        {/* Assessment & cost */}
        <div style={card}>
          <div style={sectionLabel}>Assessment &amp; Cost</div>
          <div style={{ display: "grid", gridTemplateColumns: narrow ? "1fr" : "minmax(0, 1.6fr) minmax(240px, 1fr)", gap: "24px", alignItems: "start" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              <div style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "2px" }}>
                Findings ({selected.findings.length})
              </div>
              {selected.findings.length === 0 ? (
                <p style={{ fontSize: "12px", color: "#685D54" }}>No damage was detected.</p>
              ) : (
                selected.findings.map((f, i) => (
                  <div key={i} style={{ padding: "10px 12px", background: "#EFE8DC", borderRadius: "10px", border: "1px solid #E5DED2" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "2px" }}>
                      <span style={{ background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", fontSize: "10px", fontWeight: 800, borderRadius: "4px", padding: "1px 5px", fontFamily: "monospace", flexShrink: 0 }}>{i + 1}</span>
                      <span style={{ fontSize: "12px", fontWeight: 600, color: "#232323" }}>{f.area}</span>
                      {f.confidence > 0 && <span style={{ fontSize: "9px", color: "#685D54" }}>{f.confidence}% conf.</span>}
                      <span style={{ fontSize: "9px", fontWeight: 700, color: f.severity === "Severe" ? "#b91c1c" : f.severity === "Moderate" ? "#c2410c" : "#854d0e", background: f.severity === "Severe" ? "#fee2e2" : f.severity === "Moderate" ? "#fff7ed" : "#fef9c3", padding: "1px 6px", borderRadius: "4px" }}>
                        {f.severity.toUpperCase()}
                      </span>
                      {f.adminEdited && (
                        <span title="Reviewed and adjusted by a human assessor"
                          style={{ fontSize: "9px", fontWeight: 800, letterSpacing: "0.3px", textTransform: "uppercase", color: "#6d28d9", background: "#f5f3ff", border: "1px solid #ddd6fe", borderRadius: "4px", padding: "1px 6px" }}>
                          Admin assessment{f.editKind ? ` · ${f.editKind}` : ""}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: "11px", color: "#685D54" }}>{f.damage} — {formatCostRange(f.costMin, f.costMax)}</div>
                    {f.decisionReason && <div style={{ fontSize: "10px", color: "#685D54", marginTop: "2px" }}>{prettyDecisionReason(f.decisionReason)}</div>}
                  </div>
                ))
              )}
            </div>

            {/* Severity gauge + total cost */}
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              {selected.findings.length > 0 && (
                <div style={{ display: "flex", justifyContent: "center", padding: "16px 8px", background: "#EFE8DC", borderRadius: "12px", border: "1px solid #E5DED2" }}>
                  <DamageSeverityGauge value={claimSeverityScore(selected)} size={240} />
                </div>
              )}
              <div style={{ padding: "18px", background: "linear-gradient(135deg, #FFF6DE, #FCEEC4)", border: "1px solid #F0D98A", borderRadius: "14px" }}>
                <div style={{ fontSize: "10px", fontWeight: 700, color: "#8a6d1e", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "5px" }}>Estimated Total Repair Cost</div>
                <div style={{ fontSize: "24px", fontWeight: 800, color: "#232323", letterSpacing: "-0.02em", lineHeight: 1.1 }}>{formatCostRange(selected.totalMin, selected.totalMax)}</div>
              </div>
            </div>
          </div>
        </div>

        {hasAnalysis && (
          <div style={card}>
            <div style={sectionLabel}>Impact Analysis</div>
            <ClaimAnalysisExtras claim={selected} />
          </div>
        )}
      </div>

      {/* Docked AI assistant, grounded in this claim's findings. Rendered OUTSIDE
          .anim-page: that class keeps a `filter` in its end-state, which would
          create a containing block and make this fixed panel scroll with the
          page. As a sibling it stays pinned to the viewport. */}
      <ClaimChatWidget
        title={selected.id}
        jobId={selected.jobId}
        claimId={selected.id}
        claim={selected}
        onOpenChange={setChatOpen}
        context={{
          vehicle: selected.vehicle,
          findings: selected.findings.map((f) => ({
            area: f.area, damage: f.damage, severity: f.severity,
            confidence: f.confidence, costMin: f.costMin, costMax: f.costMax,
            // Forward human-adjuster provenance so the chat AI can explain what
            // an admin added/changed (drives the "ADMIN ASSESSMENT" badge above).
            adminEdited: f.adminEdited, editKind: f.editKind,
          })),
          total_min: selected.totalMin,
          total_max: selected.totalMax,
          approval: selected.approval,
          status: selected.status,
        }}
      />
      </>
    );
  }

  // ── Dashboard (list) view ─────────────────────────────────────────────────
  const statCards = [
    { label: "Total claims", value: String(stats.total), sub: "From inspections", icon: <ClipboardCheck size={17} />, color: "#232323", bg: "#EFE8DC" },
    { label: "Auto-approved", value: String(stats.auto), sub: `${stats.rate}% approval rate`, icon: <CheckCircle size={17} />, color: "#5c9e70", bg: "#eaf3ec" },
    { label: "Avg assessment", value: fmtAvg(stats.avg), sub: "Per claim", icon: <Zap size={17} />, color: "#232323", bg: "#EFE8DC" },
    { label: "Pending review", value: String(stats.pending), sub: stats.pending ? `${stats.pending} escalated` : "All clear", icon: <Clock size={17} />, color: stats.pending ? "#ea8a16" : "#5c9e70", bg: stats.pending ? "#fdf3e3" : "#eaf3ec" },
  ];

  return (
    <div className="anim-page" style={{ padding: "max(28px, 3vw)", display: "flex", flexDirection: "column", gap: "20px", maxWidth: "1320px" }}>
      <style>{`@keyframes clmIn { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: none; } }`}</style>

      {/* Header */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", flexWrap: "wrap", gap: "16px", animation: "clmIn 0.5s cubic-bezier(0.16,1,0.3,1) both" }}>
        <div>
          <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.16em", textTransform: "uppercase", color: "#685D54", marginBottom: "12px" }}>Overview</div>
          <h1 style={{ fontSize: "clamp(30px, 4vw, 46px)", fontWeight: 600, color: "#232323", letterSpacing: "-0.035em", margin: 0, lineHeight: 1 }}>
            Claims, <span style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontStyle: "italic", fontWeight: 500 }}>in order.</span>
          </h1>
          <p style={{ fontSize: "14px", color: "#685D54", marginTop: "12px" }}>
            {(() => {
              if (vehicleFilter === "all") return "Every claim across every vehicle, in real time.";
              const v = vehicles.find((x) => x.id === vehicleFilter);
              return v ? `Showing claims for ${v.year} ${v.make} ${v.model}.` : "Real-time overview of claims.";
            })()}
          </p>
        </div>
        <button
          onClick={() => onNavigate("inspections")}
          style={{ display: "inline-flex", alignItems: "center", gap: "8px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "999px", padding: "12px 20px", fontSize: "13px", fontWeight: 600, cursor: "pointer", transition: "opacity 0.15s ease" }}
          onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
        >
          New inspection <Plus size={15} />
        </button>
      </div>

      {/* KPI tiles */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: "16px", animation: "clmIn 0.55s cubic-bezier(0.16,1,0.3,1) 0.05s both" }}>
        {statCards.map((s) => (
          <div key={s.label} style={{ background: "#ffffff", borderRadius: "16px", border: "1px solid #E5DED2", padding: "20px 22px", display: "flex", flexDirection: "column", gap: "16px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.09em", textTransform: "uppercase" }}>{s.label}</span>
              <div style={{ width: "34px", height: "34px", background: s.bg, borderRadius: "10px", display: "flex", alignItems: "center", justifyContent: "center", color: s.color }}>{s.icon}</div>
            </div>
            <div>
              <div style={{ fontSize: "30px", fontWeight: 600, color: "#232323", lineHeight: 1, letterSpacing: "-0.03em" }}>{s.value}</div>
              <div style={{ fontSize: "11px", color: s.color, fontWeight: 600, marginTop: "8px" }}>{s.sub}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Search + filter */}
      {claims.length > 0 && (
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <div style={{ position: "relative", flex: 1, minWidth: "240px", maxWidth: "520px" }}>
            <Search size={16} color="#A39382" style={{ position: "absolute", left: "14px", top: "50%", transform: "translateY(-50%)" }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search claims by ID, vehicle, or damage…"
              style={{ width: "100%", padding: "12px 14px 12px 38px", fontSize: "13px", border: "1px solid #E5DED2", borderRadius: "999px", outline: "none", background: "#EFE8DC", color: "#232323", boxSizing: "border-box" }}
            />
          </div>
          <select
            value={vehicleFilter}
            onChange={(e) => setVehicleFilter(e.target.value)}
            style={{ padding: "12px 14px", fontSize: "13px", border: "1px solid #E5DED2", borderRadius: "999px", background: "#ffffff", color: "#463d34", cursor: "pointer", outline: "none", maxWidth: "220px" }}
          >
            <option value="all">All vehicles</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>{v.year} {v.make} {v.model}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as ClaimStatus | "all")}
            style={{ padding: "12px 14px", fontSize: "13px", border: "1px solid #E5DED2", borderRadius: "999px", background: "#ffffff", color: "#463d34", cursor: "pointer", outline: "none" }}
          >
            <option value="all">All statuses</option>
            <option value="auto-approved">Auto-Approved</option>
            <option value="pending-review">Pending Review</option>
            <option value="no-damage">No Damage</option>
          </select>
        </div>
      )}

      {/* Empty state */}
      {claims.length === 0 ? (
        <div style={{ background: "#ffffff", borderRadius: "12px", border: "1px dashed rgba(0,0,0,0.12)", padding: "56px 24px", textAlign: "center" }}>
          <div style={{ width: "56px", height: "56px", background: "var(--accent, #232323)", borderRadius: "16px", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px" }}>
            <ClipboardCheck size={26} color="var(--accent-foreground, #ffffff)" />
          </div>
          <h3 style={{ fontSize: "15px", fontWeight: 700, color: "#232323", marginBottom: "6px" }}>No claims yet</h3>
          <p style={{ fontSize: "12px", color: "#685D54", marginBottom: "20px", maxWidth: "320px", margin: "0 auto 20px" }}>
            Run an AI inspection on a vehicle photo and the result will appear here as a claim.
          </p>
          <button
            onClick={() => onNavigate("inspections")}
            style={{ display: "inline-flex", alignItems: "center", gap: "6px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "8px", padding: "10px 20px", fontSize: "13px", fontWeight: 700, cursor: "pointer" }}
          >
            <Plus size={15} /> Start an inspection
          </button>
        </div>
      ) : (
        <div style={{ background: "#ffffff", borderRadius: "12px", border: "1px solid #E5DED2", overflow: "hidden" }}>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "820px" }}>
              <thead>
                <tr style={{ background: "#EFE8DC" }}>
                  {["CLAIM ID", "VEHICLE", "STATUS", "SEVERITY", "ESTIMATE", "CONFIDENCE", "SUBMITTED"].map((h) => (
                    <th key={h} style={{ padding: "12px 20px", textAlign: "left", fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em", borderBottom: "1px solid rgba(0,0,0,0.06)" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((c, i) => {
                  const sev = claimSeverity(c);
                  const conf = claimConfidence(c);
                  return (
                    <tr
                      key={c.id}
                      onClick={() => setSelectedId(c.id)}
                      style={{ borderBottom: i < filtered.length - 1 ? "1px solid rgba(0,0,0,0.04)" : "none", cursor: "pointer" }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = "#EFE8DC")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                    >
                      <td style={{ padding: "14px 20px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <span style={{ fontSize: "13px", fontWeight: 700, color: "#2563eb" }}>{c.id}</span>
                          {c.humanRevised && (
                            <span title="Reviewed by human adjuster" style={{ display: "inline-flex", alignItems: "center", gap: "3px", fontSize: "9px", fontWeight: 700, background: "#eaf3ec", color: "#3d7a52", padding: "2px 6px", borderRadius: "20px", whiteSpace: "nowrap" }}>
                              <ShieldCheck size={9} /> Verified
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ padding: "14px 20px", fontSize: "13px", color: "#232323", whiteSpace: "nowrap" }}>{c.vehicle}</td>
                      <td style={{ padding: "14px 20px" }}><StatusBadge status={c.status} /></td>
                      <td style={{ padding: "14px 20px" }}>
                        {sev ? (
                          <span style={{ fontSize: "11px", fontWeight: 700, color: SEVERITY_META[sev].fg, background: SEVERITY_META[sev].bg, padding: "3px 10px", borderRadius: "20px" }}>{sev}</span>
                        ) : (
                          <span style={{ fontSize: "12px", color: "#aaaaaa" }}>--</span>
                        )}
                      </td>
                      <td style={{ padding: "14px 20px", fontSize: "13px", fontWeight: 600, color: "#232323", whiteSpace: "nowrap" }}>
                        {c.totalMin || c.totalMax ? formatCostRange(c.totalMin, c.totalMax) : "--"}
                      </td>
                      <td style={{ padding: "14px 20px" }}><ConfidenceScoreBadge variant="minimal" value={conf} size={34} /></td>
                      <td style={{ padding: "14px 20px", fontSize: "12px", color: "#685D54", whiteSpace: "nowrap" }}>{relativeTime(c.createdAt)}</td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ padding: "32px", textAlign: "center", fontSize: "12px", color: "#685D54" }}>
                      {vehicleFilter !== "all" ? "No claims for this vehicle yet." : "No claims match your search."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
