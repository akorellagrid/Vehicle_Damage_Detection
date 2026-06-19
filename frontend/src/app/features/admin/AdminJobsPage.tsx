import { useEffect, useState } from "react";
import { CheckCircle, Clock, AlertTriangle, RefreshCw, Search, ClipboardList } from "lucide-react";
import { listJobs, JobSummary } from "./adminApi";
import { AdminSidebar } from "./AdminSidebar";

interface Props {
  onSelectJob: (jobId: string) => void;
  onNavigate: (page: string) => void;
  adminName: string;
  onLogout: () => void;
}

// ── Stat card ─────────────────────────────────────────────────────────────────

function StatCard({ label, value, icon, sub, accent }: { label: string; value: number | string; icon: React.ReactNode; sub?: string; accent?: string }) {
  return (
    <div style={{ background: "#ffffff", borderRadius: "12px", padding: "20px", border: "1px solid rgba(0,0,0,0.06)", display: "flex", flexDirection: "column", gap: "10px", boxShadow: "0 1px 4px rgba(0,0,0,0.04)", transition: "border-color 0.18s" }}
      onMouseEnter={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
      onMouseLeave={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.06)")}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ color: "#888882", fontSize: "11px", fontWeight: 500 }}>{label}</span>
        <div style={{ width: "34px", height: "34px", background: "#f5f5f0", borderRadius: "8px", display: "flex", alignItems: "center", justifyContent: "center", color: "#0a0a0a" }}>{icon}</div>
      </div>
      <div style={{ color: accent ?? "#0a0a0a", fontSize: "28px", fontWeight: 800, lineHeight: 1.1 }}>{value}</div>
      {sub && <div style={{ fontSize: "10px", color: "#888882" }}>{sub}</div>}
    </div>
  );
}

// ── Badges ────────────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, [string, string, string]> = {
    complete:       ["#d1fae5", "#065f46", "#10b981"],
    processing:     ["#dbeafe", "#1e40af", "#3b82f6"],
    pending_review: ["#fef9c3", "#854d0e", "#f5c518"],
    review_expired: ["#fee2e2", "#991b1b", "#ef4444"],
    failed:         ["#fee2e2", "#991b1b", "#ef4444"],
    queued:         ["#fef9c3", "#854d0e", "#f5c518"],
  };
  const [bg, text, dot] = map[status] ?? ["#f3f4f6", "#6b7280", "#9ca3af"];
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", background: bg, color: text, fontSize: "11px", fontWeight: 600, padding: "3px 9px", borderRadius: "20px" }}>
      <span style={{ width: "5px", height: "5px", borderRadius: "50%", background: dot, flexShrink: 0 }} />
      {status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ")}
    </span>
  );
}

function DecisionBadge({ decision }: { decision: string | null }) {
  if (!decision) return <span style={{ color: "#aaaaaa", fontSize: "12px" }}>—</span>;
  const map: Record<string, [string, string, string]> = {
    AUTO_APPROVED:     ["#d1fae5", "#065f46", "#10b981"],
    ESCALATE_TO_HUMAN: ["#fef9c3", "#854d0e", "#f5c518"],
    UNKNOWN:           ["#f3f4f6", "#6b7280", "#9ca3af"],
  };
  const labels: Record<string, string> = {
    AUTO_APPROVED: "Auto-Approved", ESCALATE_TO_HUMAN: "Escalated", UNKNOWN: "Unknown",
  };
  const [bg, text, dot] = map[decision] ?? ["#f3f4f6", "#6b7280", "#9ca3af"];
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", background: bg, color: text, fontSize: "11px", fontWeight: 600, padding: "3px 9px", borderRadius: "20px" }}>
      <span style={{ width: "5px", height: "5px", borderRadius: "50%", background: dot, flexShrink: 0 }} />
      {labels[decision] ?? decision}
    </span>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export function AdminJobsPage({ onSelectJob, onNavigate, adminName, onLogout }: Props) {
  const [jobs,           setJobs]           = useState<JobSummary[]>([]);
  const [loading,        setLoading]        = useState(true);
  const [error,          setError]          = useState("");
  const [uncorrectedOnly, setUncorrectedOnly] = useState(false);
  const [searchQuery,    setSearchQuery]    = useState("");

  async function loadJobs() {
    setLoading(true);
    setError("");
    try {
      const data = await listJobs(uncorrectedOnly);
      setJobs(data.jobs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load jobs");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadJobs(); }, [uncorrectedOnly]);

  const filtered = jobs.filter((j) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return j.job_id.toLowerCase().includes(q)
      || (j.claim_id ?? "").toLowerCase().includes(q)
      || (j.approval_decision ?? "").toLowerCase().includes(q);
  });

  const stats = {
    total:      jobs.length,
    corrected:  jobs.filter((j) => j.corrected).length,
    pending:    jobs.filter((j) => !j.corrected && j.status === "complete").length,
    processing: jobs.filter((j) => j.status === "processing" || j.status === "queued").length,
  };

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: "#f5f5f0", overflow: "hidden" }}>
      <AdminSidebar adminName={adminName} activePage="jobs" onNavigate={onNavigate} onLogout={onLogout} />

      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Top bar */}
        <div style={{ height: "60px", background: "#ffffff", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 28px", flexShrink: 0, boxShadow: "0 1px 3px rgba(0,0,0,0.04)" }}>
          <div>
            <div style={{ fontSize: "15px", fontWeight: 700, color: "#0a0a0a" }}>Assessment Jobs</div>
            <div style={{ fontSize: "11px", color: "#888882" }}>Review and correct VLM detections</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "7px", fontSize: "13px", color: "#888882", cursor: "pointer", userSelect: "none" }}>
              <input id="admin-uncorrected-toggle" type="checkbox" checked={uncorrectedOnly}
                onChange={(e) => setUncorrectedOnly(e.target.checked)}
                style={{ accentColor: "var(--accent)", width: "14px", height: "14px" }} />
              Uncorrected only
            </label>
            {loading && <RefreshCw size={14} style={{ animation: "spin 1s linear infinite", color: "#aaaaaa", flexShrink: 0 }} />}
          </div>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "24px 28px", display: "flex", flexDirection: "column", gap: "20px" }}>
          {error && (
            <div style={{ display: "flex", alignItems: "center", gap: "10px", background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: "10px", padding: "12px 16px", fontSize: "13px", color: "#991b1b" }}>
              <AlertTriangle size={15} /> {error}
            </div>
          )}

          {/* Stats */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "14px" }}>
            <StatCard label="Total Jobs"     value={stats.total}      icon={<ClipboardList size={16} />} sub="All time" />
            <StatCard label="Corrected"      value={stats.corrected}  icon={<CheckCircle size={16} />}  sub={`${stats.total ? Math.round((stats.corrected / stats.total) * 100) : 0}% coverage`} accent="#10b981" />
            <StatCard label="Pending Review" value={stats.pending}    icon={<Clock size={16} />}        sub="Awaiting correction" accent="#d97706" />
            <StatCard label="Processing"     value={stats.processing} icon={<RefreshCw size={16} />}    sub="In pipeline" accent="#3b82f6" />
          </div>

          {/* Table */}
          <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid rgba(0,0,0,0.06)", overflow: "hidden", boxShadow: "0 1px 4px rgba(0,0,0,0.04)" }}>
            <div style={{ padding: "14px 20px", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", gap: "12px" }}>
              <h3 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", flex: 1 }}>Job Queue</h3>
              <div style={{ position: "relative" }}>
                <Search size={14} style={{ position: "absolute", left: "12px", top: "50%", transform: "translateY(-50%)", color: "#aaaaaa" }} />
                <input id="admin-search" type="search" placeholder="Search job ID, claim ID…" value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{ paddingLeft: "34px", paddingRight: "14px", paddingTop: "8px", paddingBottom: "8px", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "8px", fontSize: "13px", color: "#0a0a0a", background: "#f5f5f0", outline: "none", width: "220px", fontFamily: "inherit" }}
                  onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
                  onBlur={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.1)")} />
              </div>
            </div>

            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ background: "#fafafa" }}>
                    {["Job ID", "Claim ID", "Status", "Detections", "Decision", "Cost (INR)", "Corrected", "Created", "Action"].map((h) => (
                      <th key={h} style={{ padding: "9px 16px", textAlign: "left", fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em", borderBottom: "1px solid rgba(0,0,0,0.05)", whiteSpace: "nowrap" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.length === 0 && !loading && (
                    <tr>
                      <td colSpan={9} style={{ padding: "48px", textAlign: "center", color: "#aaaaaa", fontSize: "14px" }}>
                        {uncorrectedOnly ? "All jobs have been corrected." : "No jobs found."}
                      </td>
                    </tr>
                  )}
                  {filtered.map((job, idx) => (
                    <tr key={job.job_id}
                      style={{ borderBottom: idx < filtered.length - 1 ? "1px solid rgba(0,0,0,0.04)" : "none", opacity: job.corrected ? 0.75 : 1 }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = "#fafafa")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
                      <td style={{ padding: "12px 16px" }}>
                        <code style={{ fontSize: "12px", color: "#2563eb", background: "#eff6ff", padding: "2px 6px", borderRadius: "4px" }}>
                          {job.job_id.slice(0, 12)}…
                        </code>
                        {job.parent_job_id && (
                          <div style={{ marginTop: "3px", fontSize: "10px", color: "#888882", fontStyle: "italic" }}>
                            re-run of {job.parent_job_id.slice(0, 8)}…
                          </div>
                        )}
                      </td>
                      <td style={{ padding: "12px 16px", fontSize: "13px", color: "#0a0a0a" }}>{job.claim_id ?? <span style={{ color: "#aaaaaa" }}>—</span>}</td>
                      <td style={{ padding: "12px 16px" }}><StatusBadge status={job.status} /></td>
                      <td style={{ padding: "12px 16px", fontSize: "13px", color: "#0a0a0a", textAlign: "center", fontWeight: 600 }}>{job.detection_count}</td>
                      <td style={{ padding: "12px 16px" }}><DecisionBadge decision={job.approval_decision} /></td>
                      <td style={{ padding: "12px 16px", fontSize: "13px", color: "#0a0a0a", fontWeight: 600, whiteSpace: "nowrap" }}>
                        {job.total_min != null
                          ? `₹${job.total_min.toLocaleString()}–${job.total_max?.toLocaleString()}`
                          : <span style={{ color: "#aaaaaa" }}>—</span>}
                      </td>
                      <td style={{ padding: "12px 16px", textAlign: "center" }}>
                        {job.corrected
                          ? <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", background: "#d1fae5", color: "#065f46", fontSize: "11px", fontWeight: 600, padding: "3px 9px", borderRadius: "20px" }}>
                              <CheckCircle size={11} /> Done
                            </span>
                          : <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", background: "#fef9c3", color: "#854d0e", fontSize: "11px", fontWeight: 600, padding: "3px 9px", borderRadius: "20px" }}>
                              <Clock size={11} /> Pending
                            </span>}
                      </td>
                      <td style={{ padding: "12px 16px", fontSize: "12px", color: "#888882", whiteSpace: "nowrap" }}>
                        {job.created_at ? new Date(job.created_at).toLocaleString() : "—"}
                      </td>
                      <td style={{ padding: "12px 16px" }}>
                        {job.status === "complete"
                          ? <button id={`review-btn-${job.job_id}`} onClick={() => onSelectJob(job.job_id)}
                              style={{ padding: "7px 16px", background: job.corrected ? "#f5f5f0" : "var(--accent)", color: job.corrected ? "#888882" : "#0a0a0a", border: job.corrected ? "1px solid rgba(0,0,0,0.08)" : "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" }}
                              onMouseEnter={(e) => { if (!job.corrected) e.currentTarget.style.background = "#fde047"; }}
                              onMouseLeave={(e) => { if (!job.corrected) e.currentTarget.style.background = "var(--accent)"; }}>
                              {job.corrected ? "Re-review" : "Review"}
                            </button>
                          : <span style={{ color: "#aaaaaa", fontSize: "12px" }}>—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {loading && (
              <div style={{ padding: "32px", textAlign: "center", color: "#888882", fontSize: "13px", display: "flex", alignItems: "center", justifyContent: "center", gap: "10px" }}>
                <RefreshCw size={16} style={{ animation: "spin 1s linear infinite" }} /> Loading jobs…
              </div>
            )}
          </div>
        </div>
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
