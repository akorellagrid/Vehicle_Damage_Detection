import { useEffect, useState } from "react";
import {
  AlertTriangle, CheckCircle, ClipboardList,
  RefreshCw, Users, Wrench, FileText,
} from "lucide-react";
import { AdminSidebar } from "./AdminSidebar";
import { getAdminStats, AdminStats } from "./adminApi";

interface Props {
  adminName: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
  onSelectJob: (jobId: string) => void;
}

// ── helpers ───────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  return "₹" + n.toLocaleString("en-IN");
}

function fmtRelative(iso: string | null): string {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// ── KPI card ──────────────────────────────────────────────────────────────────

interface KpiProps {
  label: string;
  value: string | number;
  sub: string;
  icon: React.ReactNode;
  iconBg: string;
  onClick?: () => void;
}

function KpiCard({ label, value, sub, icon, iconBg, onClick }: KpiProps) {
  return (
    <div onClick={onClick}
      style={{ background: "#fff", borderRadius: "14px", padding: "22px 24px", border: "1px solid rgba(0,0,0,0.06)", boxShadow: "0 1px 3px rgba(0,0,0,0.04)", cursor: onClick ? "pointer" : "default", transition: "box-shadow 0.18s, border-color 0.18s", display: "flex", alignItems: "center", gap: "18px" }}
      onMouseEnter={(e) => { e.currentTarget.style.boxShadow = "0 4px 12px rgba(0,0,0,0.08)"; e.currentTarget.style.borderColor = "var(--accent)"; }}
      onMouseLeave={(e) => { e.currentTarget.style.boxShadow = "0 1px 3px rgba(0,0,0,0.04)"; e.currentTarget.style.borderColor = "rgba(0,0,0,0.06)"; }}>
      <div style={{ width: "48px", height: "48px", borderRadius: "12px", background: iconBg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
        {icon}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: "11px", fontWeight: 600, color: "#888882", letterSpacing: "0.04em", textTransform: "uppercase", marginBottom: "4px" }}>{label}</div>
        <div style={{ fontSize: "26px", fontWeight: 800, color: "#0a0a0a", lineHeight: 1.1 }}>{value}</div>
        <div style={{ fontSize: "11px", color: "#aaaaaa", marginTop: "3px" }}>{sub}</div>
      </div>
    </div>
  );
}

// ── Status pill ───────────────────────────────────────────────────────────────

function StatusPill({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    complete:       ["#d1fae5", "#065f46"],
    processing:     ["#dbeafe", "#1e40af"],
    pending_review: ["#fef9c3", "#854d0e"],
    review_expired: ["#fee2e2", "#991b1b"],
    failed:         ["#fee2e2", "#991b1b"],
  };
  const [bg, text] = map[status] ?? ["#f0f0eb", "#666660"];
  const label = status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    <span style={{ padding: "3px 9px", borderRadius: "20px", fontSize: "11px", fontWeight: 600, background: bg, color: text, whiteSpace: "nowrap" }}>
      {label}
    </span>
  );
}

// ── Horizontal bar ────────────────────────────────────────────────────────────

function HBar({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const pct = total > 0 ? Math.max(2, (value / total) * 100) : 0;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
      <div style={{ width: "130px", fontSize: "12px", color: "#666660", flexShrink: 0 }}>{label}</div>
      <div style={{ flex: 1, height: "8px", background: "#f0f0eb", borderRadius: "4px", overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: color, borderRadius: "4px", transition: "width 0.5s ease" }} />
      </div>
      <div style={{ width: "28px", textAlign: "right", fontSize: "12px", fontWeight: 700, color: "#0a0a0a", flexShrink: 0 }}>{value}</div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export function AdminOverviewPage({ adminName, onNavigate, onLogout, onSelectJob }: Props) {
  const [stats,   setStats]   = useState<AdminStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState("");

  function load() {
    setLoading(true);
    setError("");
    getAdminStats()
      .then(setStats)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: "#f5f5f0" }}>
      <AdminSidebar adminName={adminName} activePage="overview" onNavigate={onNavigate} onLogout={onLogout} />

      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>

        {/* ── Top bar ── */}
        <div style={{ height: "60px", background: "#fff", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", padding: "0 28px", gap: "14px", flexShrink: 0, boxShadow: "0 1px 3px rgba(0,0,0,0.04)" }}>
          <div style={{ flex: 1 }}>
            <span style={{ fontSize: "15px", fontWeight: 700, color: "#0a0a0a" }}>Overview</span>
            <span style={{ marginLeft: "10px", fontSize: "12px", color: "#aaaaaa" }}>{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span>
          </div>
          {loading && <RefreshCw size={13} style={{ animation: "spin 1s linear infinite", color: "#aaaaaa", flexShrink: 0 }} />}
        </div>

        {/* ── Scrollable body ── */}
        <div style={{ flex: 1, overflowY: "auto", padding: "28px" }}>

          {/* Greeting */}
          <div style={{ marginBottom: "28px" }}>
            <div style={{ fontSize: "22px", fontWeight: 800, color: "#0a0a0a" }}>{greeting}, {adminName.split(" ")[0]} 👋</div>
            <div style={{ fontSize: "13px", color: "#888882", marginTop: "4px" }}>Here's what's happening across your pipeline today.</div>
          </div>

          {error && (
            <div style={{ display: "flex", alignItems: "center", gap: "10px", background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: "10px", padding: "12px 16px", marginBottom: "24px", color: "#991b1b", fontSize: "13px" }}>
              <AlertTriangle size={16} /> {error}
            </div>
          )}

          {loading && !stats && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "160px", color: "#aaaaaa", gap: "10px", fontSize: "14px" }}>
              <RefreshCw size={18} style={{ animation: "spin 1s linear infinite" }} /> Loading…
            </div>
          )}

          {stats && (
            <>
              {/* ── KPI row ── */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "16px", marginBottom: "24px" }}>
                <KpiCard
                  label="Registered Users"
                  value={stats.users.total}
                  sub={`${stats.users.active} submitted a claim`}
                  icon={<Users size={22} color="#0a0a0a" />}
                  iconBg="var(--accent)"
                  onClick={() => onNavigate("users")}
                />
                <KpiCard
                  label="Total Claims"
                  value={stats.claims?.total ?? "—"}
                  sub="All time across all users"
                  icon={<FileText size={22} color="#fff" />}
                  iconBg="#0a0a0a"
                />
                <KpiCard
                  label="Assessment Jobs"
                  value={stats.jobs.complete}
                  sub={`${stats.jobs.total} total · ${stats.jobs.by_status["processing"] ?? 0} in progress`}
                  icon={<ClipboardList size={22} color="#fff" />}
                  iconBg="#6366f1"
                  onClick={() => onNavigate("jobs")}
                />
                <KpiCard
                  label="Auto-Approval Rate"
                  value={`${stats.approvals.rate_pct}%`}
                  sub={`${stats.approvals.auto_approved} approved · ${stats.approvals.escalated} escalated`}
                  icon={<CheckCircle size={22} color="#fff" />}
                  iconBg="#10b981"
                />
              </div>

              {/* ── Second row: breakdown + cost + corrections ── */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "16px", marginBottom: "24px" }}>

                {/* Job status */}
                <div style={{ background: "#fff", borderRadius: "14px", border: "1px solid rgba(0,0,0,0.06)", padding: "20px 22px" }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "18px", display: "flex", alignItems: "center", gap: "8px" }}>
                    <ClipboardList size={15} color="#6366f1" /> Job Status
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                    <HBar label="Complete"       value={stats.jobs.by_status["complete"]       ?? 0} total={stats.jobs.total} color="#10b981" />
                    <HBar label="Processing"     value={stats.jobs.by_status["processing"]     ?? 0} total={stats.jobs.total} color="#6366f1" />
                    <HBar label="Pending Review" value={stats.jobs.by_status["pending_review"] ?? 0} total={stats.jobs.total} color="#f59e0b" />
                    <HBar label="Failed"         value={stats.jobs.by_status["failed"]         ?? 0} total={stats.jobs.total} color="#ef4444" />
                  </div>
                  <div style={{ marginTop: "16px", paddingTop: "12px", borderTop: "1px solid rgba(0,0,0,0.06)", fontSize: "11px", color: "#aaaaaa" }}>
                    {stats.jobs.total} total jobs
                  </div>
                </div>

                {/* Cost summary */}
                <div style={{ background: "#fff", borderRadius: "14px", border: "1px solid rgba(0,0,0,0.06)", padding: "20px 22px" }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "18px" }}>₹ Cost Overview</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                    {[
                      { label: "Avg per job (min)", value: fmt(stats.costs.avg_min) },
                      { label: "Avg per job (max)", value: fmt(stats.costs.avg_max) },
                      { label: "Total exposure (min)", value: fmt(stats.costs.total_min) },
                      { label: "Total exposure (max)", value: fmt(stats.costs.total_max) },
                    ].map((row) => (
                      <div key={row.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: "12px", color: "#888882" }}>{row.label}</span>
                        <span style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a" }}>{row.value}</span>
                      </div>
                    ))}
                  </div>
                  <div style={{ marginTop: "16px", paddingTop: "12px", borderTop: "1px solid rgba(0,0,0,0.06)", fontSize: "11px", color: "#aaaaaa" }}>
                    Based on {stats.jobs.complete} completed jobs
                  </div>
                </div>

                {/* Corrections */}
                <div style={{ background: "#fff", borderRadius: "14px", border: "1px solid rgba(0,0,0,0.06)", padding: "20px 22px" }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "18px", display: "flex", alignItems: "center", gap: "8px" }}>
                    <Wrench size={15} color="#f59e0b" /> Corrections
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                    {[
                      { label: "Total corrections",   value: stats.corrections.total },
                      { label: "Coverage",            value: `${stats.corrections.coverage_pct}%` },
                      { label: "Reasoning comments",  value: stats.corrections.reasoning_comments },
                    ].map((row) => (
                      <div key={row.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: "12px", color: "#888882" }}>{row.label}</span>
                        <span style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a" }}>{row.value}</span>
                      </div>
                    ))}
                  </div>
                  {stats.corrections.total > 0 && (
                    <>
                      <div style={{ marginTop: "16px", paddingTop: "12px", borderTop: "1px solid rgba(0,0,0,0.06)", fontSize: "11px", color: "#aaaaaa", marginBottom: "10px" }}>Correction types</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                        {[
                          { key: "no_error",        label: "T1 No Error",    color: "#22c55e" },
                          { key: "wrong_bbox_only", label: "T2 Wrong BBox",  color: "#f59e0b" },
                          { key: "wrong_cls_only",  label: "T3 Wrong Class", color: "#3b82f6" },
                          { key: "wrong_both",      label: "T4 Both Wrong",  color: "#ef4444" },
                          { key: "not_detected",    label: "T5 Missed",      color: "#a855f7" },
                        ].map(({ key, label, color }) => {
                          const bd = stats.corrections.type_breakdown;
                          const total = Object.values(bd).reduce((a, b) => a + b, 0);
                          return <HBar key={key} label={label} value={bd[key] ?? 0} total={total} color={color} />;
                        })}
                      </div>
                    </>
                  )}
                  {stats.corrections.total === 0 && (
                    <div style={{ marginTop: "16px", paddingTop: "12px", borderTop: "1px solid rgba(0,0,0,0.06)", fontSize: "12px", color: "#aaaaaa" }}>
                      No corrections saved yet — review jobs to get started.
                    </div>
                  )}
                </div>
              </div>

              {/* ── Recent jobs table ── */}
              <div style={{ background: "#fff", borderRadius: "14px", border: "1px solid rgba(0,0,0,0.06)", overflow: "hidden" }}>
                <div style={{ padding: "16px 22px", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a" }}>Recent Assessment Jobs</span>
                  <button onClick={() => onNavigate("jobs")}
                    style={{ fontSize: "12px", fontWeight: 600, color: "#0a0a0a", background: "var(--accent)", border: "none", borderRadius: "7px", padding: "5px 12px", cursor: "pointer" }}>
                    View all →
                  </button>
                </div>
                {stats.recent_jobs.length === 0 ? (
                  <div style={{ padding: "48px", textAlign: "center", color: "#aaaaaa", fontSize: "13px" }}>
                    No assessment jobs yet. Submit an image via the API to get started.
                  </div>
                ) : (
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                    <thead>
                      <tr style={{ background: "#fafafa" }}>
                        {["Job ID", "Claim", "Status", "Decision", "Cost Range", "Corrected", "Created"].map((h) => (
                          <th key={h} style={{ padding: "10px 16px", textAlign: "left", fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em", textTransform: "uppercase", whiteSpace: "nowrap" }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {stats.recent_jobs.map((job, i) => (
                        <tr key={job.job_id}
                          onClick={() => onSelectJob(job.job_id)}
                          style={{ borderTop: i === 0 ? "none" : "1px solid rgba(0,0,0,0.05)", cursor: "pointer", transition: "background 0.1s" }}
                          onMouseEnter={(e) => (e.currentTarget.style.background = "#fafafa")}
                          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
                          <td style={{ padding: "11px 16px" }}>
                            <code style={{ fontSize: "11px", color: "#2563eb", background: "#eff6ff", padding: "2px 7px", borderRadius: "4px" }}>
                              {job.job_id.slice(0, 12)}…
                            </code>
                          </td>
                          <td style={{ padding: "11px 16px", fontWeight: 600, color: "#0a0a0a" }}>{job.claim_id ?? <span style={{ color: "#aaaaaa" }}>—</span>}</td>
                          <td style={{ padding: "11px 16px" }}><StatusPill status={job.status} /></td>
                          <td style={{ padding: "11px 16px" }}>
                            {job.approval_decision
                              ? <span style={{ padding: "3px 9px", borderRadius: "20px", fontSize: "11px", fontWeight: 600, background: job.approval_decision === "AUTO_APPROVED" ? "#d1fae5" : "#fef9c3", color: job.approval_decision === "AUTO_APPROVED" ? "#065f46" : "#854d0e" }}>
                                  {job.approval_decision === "AUTO_APPROVED" ? "Auto-Approved" : "Escalated"}
                                </span>
                              : <span style={{ color: "#aaaaaa" }}>—</span>}
                          </td>
                          <td style={{ padding: "11px 16px", fontWeight: 600, color: "#0a0a0a", whiteSpace: "nowrap" }}>
                            {job.total_min != null ? `${fmt(job.total_min)} – ${fmt(job.total_max ?? 0)}` : <span style={{ color: "#aaaaaa" }}>—</span>}
                          </td>
                          <td style={{ padding: "11px 16px" }}>
                            {job.corrected
                              ? <span style={{ color: "#10b981", fontWeight: 700, fontSize: "12px" }}>✓ Yes</span>
                              : <span style={{ color: "#aaaaaa", fontSize: "12px" }}>No</span>}
                          </td>
                          <td style={{ padding: "11px 16px", color: "#888882", whiteSpace: "nowrap" }}>{fmtRelative(job.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
