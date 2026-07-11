import { useEffect, useState } from "react";
import { Clock, AlertTriangle, RefreshCw, Search, ClipboardList, Copy, Check } from "lucide-react";
import { listJobs, JobSummary } from "./adminApi";
import { AdminSidebar } from "./AdminSidebar";
import { PASTEL, PASTEL_TINT, PASTEL_BADGE, ADMIN_BG } from "./adminTheme";

interface Props {
  onSelectJob: (jobId: string) => void;
  onNavigate: (page: string) => void;
  adminName: string;
  onLogout: () => void;
}

// ── SLA timer ─────────────────────────────────────────────────────────────────

function slaText(createdAt: string | null, status: string): { text: string; color: string } {
  if (!createdAt || status === "complete") return { text: "—", color: "#aaaaaa" };
  const ms = Date.now() - new Date(createdAt).getTime();
  const h = Math.floor(ms / 3600000);
  if (h < 1) return { text: `${Math.floor(ms / 60000)}m`, color: "#10b981" };
  if (h < 12) return { text: `${h}h`, color: "#f59e0b" };
  if (h < 24) return { text: `${h}h`, color: "#ef4444" };
  return { text: `${Math.floor(h / 24)}d`, color: "#991b1b" };
}

// A pending review older than the 72h SLA is "overdue". We surface these with an
// alert instead of auto-expiring them, so an admin can still find and approve
// them (approval remains possible past 72h).
const SLA_HOURS = 72;
function isOverdue(job: JobSummary): boolean {
  if (job.status !== "pending_review" || !job.created_at) return false;
  return Date.now() - new Date(job.created_at).getTime() > SLA_HOURS * 3600000;
}

// ── Row border color ──────────────────────────────────────────────────────────

function rowBorderColor(job: JobSummary): string {
  if (job.status === "pending_review" && job.approval_decision === "ESCALATE_TO_HUMAN") return PASTEL.gold;
  if (job.status === "complete" && job.approval_decision === "AUTO_APPROVED") return PASTEL.green;
  if (job.status === "failed" || job.status === "review_expired") return PASTEL.pink;
  return "transparent";
}

// ── Stat card ─────────────────────────────────────────────────────────────────

function StatCard({ label, value, icon, sub, accent, tint }: { label: string; value: number | string; icon: React.ReactNode; sub?: string; accent?: string; tint?: string }) {
  return (
    <div style={{ background: "#ffffff", borderRadius: "12px", padding: "20px", border: "1px solid #EAE0D2", borderTop: `3px solid ${accent ?? "#EAE0D2"}`, display: "flex", flexDirection: "column", gap: "10px", boxShadow: "0 1px 4px rgba(130,110,88,0.07)", transition: "border-color 0.18s" }}
      onMouseEnter={(e) => (e.currentTarget.style.borderColor = "#232323")}
      onMouseLeave={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.06)")}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ color: "#685D54", fontSize: "11px", fontWeight: 500 }}>{label}</span>
        <div style={{ width: "34px", height: "34px", background: tint ?? "#EFE8DC", borderRadius: "8px", display: "flex", alignItems: "center", justifyContent: "center", color: "#232323" }}>{icon}</div>
      </div>
      <div style={{ color: "#232323", fontSize: "28px", fontWeight: 800, lineHeight: 1.1 }}>{value}</div>
      {sub && <div style={{ fontSize: "10px", color: "#685D54" }}>{sub}</div>}
    </div>
  );
}

// ── Badges ────────────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, [string, string, string]> = {
    complete:       PASTEL_BADGE.green,
    processing:     PASTEL_BADGE.blue,
    pending_review: PASTEL_BADGE.gold,
    review_expired: PASTEL_BADGE.pink,
    failed:         PASTEL_BADGE.pink,
    queued:         PASTEL_BADGE.gold,
  };
  const [bg, text, dot] = map[status] ?? PASTEL_BADGE.neutral;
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
    AUTO_APPROVED:     PASTEL_BADGE.green,
    ESCALATE_TO_HUMAN: PASTEL_BADGE.gold,
    UNKNOWN:           PASTEL_BADGE.neutral,
    ADMIN_APPROVED:    PASTEL_BADGE.green,
    ADMIN_REJECTED:    PASTEL_BADGE.pink,
  };
  const labels: Record<string, string> = {
    AUTO_APPROVED: "Auto-Approved", ESCALATE_TO_HUMAN: "Escalated", UNKNOWN: "Unknown",
    ADMIN_APPROVED: "Admin Approved", ADMIN_REJECTED: "Admin Rejected",
  };
  const [bg, text, dot] = map[decision] ?? PASTEL_BADGE.neutral;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", background: bg, color: text, fontSize: "11px", fontWeight: 600, padding: "3px 9px", borderRadius: "20px" }}>
      <span style={{ width: "5px", height: "5px", borderRadius: "50%", background: dot, flexShrink: 0 }} />
      {labels[decision] ?? decision}
    </span>
  );
}

// ── Copy ID button ────────────────────────────────────────────────────────────

function CopyIdButton({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  function handleCopy(e: React.MouseEvent) {
    e.stopPropagation();
    navigator.clipboard.writeText(id).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }
  return (
    <button onClick={handleCopy} title="Copy job ID"
      style={{ background: "transparent", border: "none", cursor: "pointer", padding: "2px 4px", color: copied ? "#10b981" : "#aaaaaa", display: "inline-flex", alignItems: "center" }}
      onMouseEnter={(e) => { if (!copied) e.currentTarget.style.color = "#555"; }}
      onMouseLeave={(e) => { if (!copied) e.currentTarget.style.color = "#aaaaaa"; }}>
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export function AdminJobsPage({ onSelectJob, onNavigate, adminName, onLogout }: Props) {
  const [jobs,            setJobs]            = useState<JobSummary[]>([]);
  const [loading,         setLoading]         = useState(true);
  const [error,           setError]           = useState("");
  const [uncorrectedOnly, setUncorrectedOnly] = useState(false);
  const [searchQuery,     setSearchQuery]     = useState("");
  const [statusFilter,    setStatusFilter]    = useState("");
  const [decisionFilter,  setDecisionFilter]  = useState("");
  const [overdueOnly,     setOverdueOnly]     = useState(false);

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

  // ── Filter + sort ─────────────────────────────────────────────────────────

  let filtered = jobs.filter((j) => {
    if (overdueOnly && !isOverdue(j)) return false;
    if (statusFilter && j.status !== statusFilter) return false;
    if (decisionFilter && j.approval_decision !== decisionFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return j.job_id.toLowerCase().includes(q)
        || (j.claim_id ?? "").toLowerCase().includes(q)
        || (j.approval_decision ?? "").toLowerCase().includes(q);
    }
    return true;
  });

  // Priority sort: escalated pending_review first, then other pending_review, then rest
  filtered = [...filtered].sort((a, b) => {
    const priority = (j: JobSummary) => {
      if (j.status === "pending_review" && j.approval_decision === "ESCALATE_TO_HUMAN") return 0;
      if (j.status === "pending_review") return 1;
      return 2;
    };
    const pa = priority(a), pb = priority(b);
    if (pa !== pb) return pa - pb;
    // Within group: oldest first (most urgent)
    const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
    const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
    return ta - tb;
  });

  const stats = {
    total:      jobs.length,
    corrected:  jobs.filter((j) => j.corrected).length,
    pending:    jobs.filter((j) => !j.corrected && j.status === "complete").length,
    processing: jobs.filter((j) => j.status === "processing" || j.status === "queued").length,
    overdue:    jobs.filter(isOverdue).length,
  };

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: ADMIN_BG, overflow: "hidden" }}>
      <AdminSidebar adminName={adminName} activePage="jobs" onNavigate={onNavigate} onLogout={onLogout} />

      <div className="anim-page" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0 }}>
        {/* Top bar */}
        <div style={{ height: "60px", background: "#ffffff", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 28px", flexShrink: 0, boxShadow: "0 1px 3px rgba(130,110,88,0.07)" }}>
          <div>
            <div style={{ fontSize: "15px", fontWeight: 700, color: "#232323" }}>Assessment Jobs</div>
            <div style={{ fontSize: "11px", color: "#685D54" }}>Review and manage assessment jobs</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            {stats.overdue > 0 && (
              <button onClick={() => setOverdueOnly((v) => !v)}
                title="Escalations awaiting review for more than 72 hours — click to filter. You can still approve them."
                style={{ display: "inline-flex", alignItems: "center", gap: "7px", background: overdueOnly ? "#991b1b" : "#fee2e2", color: overdueOnly ? "#ffffff" : "#991b1b", border: `1px solid ${overdueOnly ? "#991b1b" : "#fca5a5"}`, borderRadius: "999px", padding: "7px 14px", fontSize: "12px", fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" }}>
                <AlertTriangle size={13} /> {stats.overdue} overdue &gt;72h{overdueOnly ? " · showing" : ""}
              </button>
            )}
            {loading && <RefreshCw size={14} style={{ animation: "spin 1s linear infinite", color: "#aaaaaa", flexShrink: 0 }} />}
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: "hidden", padding: "24px 28px", display: "flex", flexDirection: "column", gap: "20px" }}>
          {error && (
            <div style={{ display: "flex", alignItems: "center", gap: "10px", background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: "10px", padding: "12px 16px", fontSize: "13px", color: "#991b1b" }}>
              <AlertTriangle size={15} /> {error}
            </div>
          )}

          {/* Stats */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "14px" }}>
            <StatCard label="Total Jobs"     value={stats.total}      icon={<ClipboardList size={16} />} sub="All time" accent={PASTEL.blue} tint={PASTEL_TINT.blue} />
            <StatCard label="Pending Review" value={stats.pending}    icon={<Clock size={16} />}         sub="Awaiting decision" accent={PASTEL.gold} tint={PASTEL_TINT.gold} />
            <StatCard label="Processing"     value={stats.processing} icon={<RefreshCw size={16} />}     sub="In pipeline" accent={PASTEL.purple} tint={PASTEL_TINT.purple} />
            <StatCard label="Overdue >72h"   value={stats.overdue}    icon={<AlertTriangle size={16} />} sub="Past SLA — still approvable" accent={PASTEL.pink} tint={PASTEL_TINT.pink} />
          </div>

          {/* Table */}
          <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2", overflow: "hidden", boxShadow: "0 1px 4px rgba(130,110,88,0.07)", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
            <div style={{ padding: "14px 20px", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", flexShrink: 0 }}>
              <h3 style={{ fontSize: "13px", fontWeight: 700, color: "#232323", flex: 1, minWidth: "80px" }}>Job Queue</h3>

              {/* Search */}
              <div style={{ position: "relative" }}>
                <Search size={14} style={{ position: "absolute", left: "12px", top: "50%", transform: "translateY(-50%)", color: "#aaaaaa" }} />
                <input id="admin-search" type="search" placeholder="Search job ID, claim ID…" value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{ paddingLeft: "34px", paddingRight: "14px", paddingTop: "8px", paddingBottom: "8px", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "8px", fontSize: "13px", color: "#232323", background: "#EFE8DC", outline: "none", width: "200px", fontFamily: "inherit" }}
                  onFocus={(e) => (e.currentTarget.style.borderColor = "#232323")}
                  onBlur={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.1)")} />
              </div>

              {/* Status filter */}
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
                style={{ padding: "8px 12px", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "8px", fontSize: "13px", color: "#232323", background: "#EFE8DC", outline: "none", fontFamily: "inherit", cursor: "pointer" }}>
                <option value="">All Statuses</option>
                <option value="complete">complete</option>
                <option value="pending_review">pending_review</option>
                <option value="processing">processing</option>
                <option value="failed">failed</option>
              </select>

              {/* Decision filter */}
              <select value={decisionFilter} onChange={(e) => setDecisionFilter(e.target.value)}
                style={{ padding: "8px 12px", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "8px", fontSize: "13px", color: "#232323", background: "#EFE8DC", outline: "none", fontFamily: "inherit", cursor: "pointer" }}>
                <option value="">All Decisions</option>
                <option value="AUTO_APPROVED">AUTO_APPROVED</option>
                <option value="ESCALATE_TO_HUMAN">ESCALATE_TO_HUMAN</option>
              </select>
            </div>

            <div style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ position: "sticky", top: 0, zIndex: 1 }}>
                    {["Job ID", "Claim ID", "Status", "Detections", "Decision", "Cost (INR)", "Age", "Created", "Action"].map((h) => (
                      <th key={h} style={{ padding: "9px 16px", textAlign: "left", fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em", borderBottom: "1px solid rgba(0,0,0,0.05)", whiteSpace: "nowrap", background: "#EFE8DC", position: "sticky", top: 0 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.length === 0 && !loading && (
                    <tr>
                      <td colSpan={9} style={{ padding: "48px", textAlign: "center", color: "#aaaaaa", fontSize: "14px" }}>
                        No jobs found.
                      </td>
                    </tr>
                  )}
                  {filtered.map((job, idx) => {
                    const sla = slaText(job.created_at, job.status);
                    const borderColor = rowBorderColor(job);
                    return (
                      <tr key={job.job_id}
                        style={{ borderBottom: idx < filtered.length - 1 ? "1px solid rgba(130,110,88,0.07)" : "none", borderLeft: `3px solid ${borderColor}`, background: "transparent" }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = "#EFE8DC"; }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}>

                        {/* Job ID + copy */}
                        <td style={{ padding: "12px 16px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                            <code style={{ fontSize: "12px", color: "#2563eb", background: "#eff6ff", padding: "2px 6px", borderRadius: "4px" }}>
                              {job.job_id.slice(0, 12)}…
                            </code>
                            <CopyIdButton id={job.job_id} />
                          </div>
                          {job.parent_job_id && (
                            <div style={{ marginTop: "3px", fontSize: "10px", color: "#685D54", fontStyle: "italic" }}>
                              re-run of {job.parent_job_id.slice(0, 8)}…
                            </div>
                          )}
                        </td>

                        <td style={{ padding: "12px 16px", fontSize: "13px", color: "#232323" }}>{job.claim_id ?? <span style={{ color: "#aaaaaa" }}>—</span>}</td>
                        <td style={{ padding: "12px 16px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                            <StatusBadge status={job.status} />
                            {isOverdue(job) && (
                              <span title="Awaiting review more than 72h — you can still approve it"
                                style={{ display: "inline-flex", alignItems: "center", gap: "3px", background: "#fee2e2", color: "#991b1b", fontSize: "10px", fontWeight: 800, padding: "2px 7px", borderRadius: "20px", textTransform: "uppercase", letterSpacing: "0.3px" }}>
                                <AlertTriangle size={10} /> Overdue
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: "12px 16px", fontSize: "13px", color: "#232323", textAlign: "center", fontWeight: 600 }}>{job.detection_count}</td>
                        <td style={{ padding: "12px 16px" }}><DecisionBadge decision={job.approval_decision} /></td>
                        <td style={{ padding: "12px 16px", fontSize: "13px", color: "#232323", fontWeight: 600, whiteSpace: "nowrap" }}>
                          {job.total_min != null
                            ? `₹${job.total_min.toLocaleString()}–${job.total_max?.toLocaleString()}`
                            : <span style={{ color: "#aaaaaa" }}>—</span>}
                        </td>
                        {/* Age / SLA */}
                        <td style={{ padding: "12px 16px", fontSize: "12px", fontWeight: 700, color: sla.color, whiteSpace: "nowrap" }}>
                          {sla.text}
                        </td>

                        <td style={{ padding: "12px 16px", fontSize: "12px", color: "#685D54", whiteSpace: "nowrap" }}>
                          {job.created_at ? new Date(job.created_at).toLocaleString() : "—"}
                        </td>
                        <td style={{ padding: "12px 16px" }}>
                          {(job.status === "complete" || job.status === "pending_review")
                            ? <button id={`review-btn-${job.job_id}`} onClick={() => onSelectJob(job.job_id)}
                                style={{ padding: "7px 16px", background: "var(--admin-accent, #232323)", color: "var(--admin-accent-fg, #ffffff)", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", transition: "opacity 0.15s" }}
                                onMouseEnter={(e) => { e.currentTarget.style.opacity = "0.85"; }}
                                onMouseLeave={(e) => { e.currentTarget.style.opacity = "1"; }}>
                                Review
                              </button>
                            : <span style={{ color: "#aaaaaa", fontSize: "12px" }}>—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {loading && (
              <div style={{ padding: "32px", textAlign: "center", color: "#685D54", fontSize: "13px", display: "flex", alignItems: "center", justifyContent: "center", gap: "10px" }}>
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
