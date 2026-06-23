import { useEffect, useState } from "react";
import { CheckCircle, Clock, AlertTriangle, RefreshCw, Search, ClipboardList, Copy, Check } from "lucide-react";
import { listJobs, JobSummary, overrideDecision } from "./adminApi";
import { AdminSidebar } from "./AdminSidebar";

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

// ── Row border color ──────────────────────────────────────────────────────────

function rowBorderColor(job: JobSummary): string {
  if (job.status === "pending_review" && job.approval_decision === "ESCALATE_TO_HUMAN") return "#f59e0b";
  if (job.status === "complete" && job.approval_decision === "AUTO_APPROVED") return "#10b981";
  if (job.status === "failed" || job.status === "review_expired") return "#ef4444";
  return "transparent";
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
    ADMIN_APPROVED:    ["#d1fae5", "#065f46", "#10b981"],
    ADMIN_REJECTED:    ["#fee2e2", "#991b1b", "#ef4444"],
  };
  const labels: Record<string, string> = {
    AUTO_APPROVED: "Auto-Approved", ESCALATE_TO_HUMAN: "Escalated", UNKNOWN: "Unknown",
    ADMIN_APPROVED: "Admin Approved", ADMIN_REJECTED: "Admin Rejected",
  };
  const [bg, text, dot] = map[decision] ?? ["#f3f4f6", "#6b7280", "#9ca3af"];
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
  const [selected,        setSelected]        = useState<Set<string>>(new Set());
  const [batchLoading,    setBatchLoading]    = useState(false);

  async function loadJobs() {
    setLoading(true);
    setError("");
    try {
      const data = await listJobs(uncorrectedOnly);
      setJobs(data.jobs);
      setSelected(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load jobs");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadJobs(); }, [uncorrectedOnly]);

  // ── Filter + sort ─────────────────────────────────────────────────────────

  let filtered = jobs.filter((j) => {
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
  };

  // ── Batch ops ─────────────────────────────────────────────────────────────

  const completeVisible = filtered.filter((j) => j.status === "complete");
  const allCompleteSelected = completeVisible.length > 0 && completeVisible.every((j) => selected.has(j.job_id));

  function toggleSelectAll() {
    if (allCompleteSelected) {
      setSelected((prev) => {
        const next = new Set(prev);
        completeVisible.forEach((j) => next.delete(j.job_id));
        return next;
      });
    } else {
      setSelected((prev) => {
        const next = new Set(prev);
        completeVisible.forEach((j) => next.add(j.job_id));
        return next;
      });
    }
  }

  function toggleSelect(jobId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(jobId)) next.delete(jobId); else next.add(jobId);
      return next;
    });
  }

  async function batchDecision(decision: "ADMIN_APPROVED" | "ADMIN_REJECTED") {
    setBatchLoading(true);
    try {
      await Promise.all([...selected].map((id) => overrideDecision(id, decision)));
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Batch operation failed");
    } finally {
      setBatchLoading(false);
    }
  }

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: "#f5f5f0", overflow: "hidden" }}>
      <AdminSidebar adminName={adminName} activePage="jobs" onNavigate={onNavigate} onLogout={onLogout} />

      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Top bar */}
        <div style={{ height: "60px", background: "#ffffff", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 28px", flexShrink: 0, boxShadow: "0 1px 3px rgba(0,0,0,0.04)" }}>
          <div>
            <div style={{ fontSize: "15px", fontWeight: 700, color: "#0a0a0a" }}>Assessment Jobs</div>
            <div style={{ fontSize: "11px", color: "#888882" }}>Review and manage assessment jobs</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            {selected.size > 0 && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginRight: "4px" }}>
                <span style={{ fontSize: "13px", color: "#666660" }}>{selected.size} selected</span>
                <button disabled={batchLoading}
                  onClick={() => batchDecision("ADMIN_APPROVED")}
                  style={{ padding: "6px 14px", background: "#10b981", color: "#fff", border: "none", borderRadius: "7px", fontSize: "12px", fontWeight: 700, cursor: batchLoading ? "not-allowed" : "pointer", opacity: batchLoading ? 0.7 : 1 }}>
                  Approve Selected
                </button>
                <button disabled={batchLoading}
                  onClick={() => batchDecision("ADMIN_REJECTED")}
                  style={{ padding: "6px 14px", background: "#ef4444", color: "#fff", border: "none", borderRadius: "7px", fontSize: "12px", fontWeight: 700, cursor: batchLoading ? "not-allowed" : "pointer", opacity: batchLoading ? 0.7 : 1 }}>
                  Reject Selected
                </button>
              </div>
            )}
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
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "14px" }}>
            <StatCard label="Total Jobs"     value={stats.total}      icon={<ClipboardList size={16} />} sub="All time" />
            <StatCard label="Pending Review" value={stats.pending}    icon={<Clock size={16} />}         sub="Awaiting decision" accent="#d97706" />
            <StatCard label="Processing"     value={stats.processing} icon={<RefreshCw size={16} />}     sub="In pipeline" accent="#0a0a0a" />
          </div>

          {/* Table */}
          <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid rgba(0,0,0,0.06)", overflow: "hidden", boxShadow: "0 1px 4px rgba(0,0,0,0.04)" }}>
            <div style={{ padding: "14px 20px", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <h3 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", flex: 1, minWidth: "80px" }}>Job Queue</h3>

              {/* Search */}
              <div style={{ position: "relative" }}>
                <Search size={14} style={{ position: "absolute", left: "12px", top: "50%", transform: "translateY(-50%)", color: "#aaaaaa" }} />
                <input id="admin-search" type="search" placeholder="Search job ID, claim ID…" value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{ paddingLeft: "34px", paddingRight: "14px", paddingTop: "8px", paddingBottom: "8px", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "8px", fontSize: "13px", color: "#0a0a0a", background: "#f5f5f0", outline: "none", width: "200px", fontFamily: "inherit" }}
                  onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
                  onBlur={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.1)")} />
              </div>

              {/* Status filter */}
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
                style={{ padding: "8px 12px", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "8px", fontSize: "13px", color: "#0a0a0a", background: "#f5f5f0", outline: "none", fontFamily: "inherit", cursor: "pointer" }}>
                <option value="">All Statuses</option>
                <option value="complete">complete</option>
                <option value="pending_review">pending_review</option>
                <option value="processing">processing</option>
                <option value="failed">failed</option>
              </select>

              {/* Decision filter */}
              <select value={decisionFilter} onChange={(e) => setDecisionFilter(e.target.value)}
                style={{ padding: "8px 12px", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "8px", fontSize: "13px", color: "#0a0a0a", background: "#f5f5f0", outline: "none", fontFamily: "inherit", cursor: "pointer" }}>
                <option value="">All Decisions</option>
                <option value="AUTO_APPROVED">AUTO_APPROVED</option>
                <option value="ESCALATE_TO_HUMAN">ESCALATE_TO_HUMAN</option>
              </select>
            </div>

            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ background: "#fafafa", position: "sticky", top: 0, zIndex: 1 }}>
                    {/* Checkbox column */}
                    <th style={{ padding: "9px 12px", textAlign: "center", borderBottom: "1px solid rgba(0,0,0,0.05)", width: "36px" }}>
                      <input type="checkbox"
                        checked={allCompleteSelected}
                        onChange={toggleSelectAll}
                        style={{ accentColor: "var(--accent)", width: "14px", height: "14px", cursor: "pointer" }} />
                    </th>
                    {["Job ID", "Claim ID", "Status", "Detections", "Decision", "Cost (INR)", "Age", "Created", "Action"].map((h) => (
                      <th key={h} style={{ padding: "9px 16px", textAlign: "left", fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em", borderBottom: "1px solid rgba(0,0,0,0.05)", whiteSpace: "nowrap" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.length === 0 && !loading && (
                    <tr>
                      <td colSpan={10} style={{ padding: "48px", textAlign: "center", color: "#aaaaaa", fontSize: "14px" }}>
                        No jobs found.
                      </td>
                    </tr>
                  )}
                  {filtered.map((job, idx) => {
                    const sla = slaText(job.created_at, job.status);
                    const borderColor = rowBorderColor(job);
                    const isSelected = selected.has(job.job_id);
                    return (
                      <tr key={job.job_id}
                        style={{ borderBottom: idx < filtered.length - 1 ? "1px solid rgba(0,0,0,0.04)" : "none", borderLeft: `3px solid ${borderColor}`, background: isSelected ? "#fefce8" : "transparent" }}
                        onMouseEnter={(e) => { if (!isSelected) e.currentTarget.style.background = "#fafafa"; }}
                        onMouseLeave={(e) => { if (!isSelected) e.currentTarget.style.background = "transparent"; }}>

                        {/* Checkbox */}
                        <td style={{ padding: "12px 12px", textAlign: "center" }}>
                          {job.status === "complete" && (
                            <input type="checkbox" checked={isSelected}
                              onChange={() => toggleSelect(job.job_id)}
                              style={{ accentColor: "var(--accent)", width: "14px", height: "14px", cursor: "pointer" }} />
                          )}
                        </td>

                        {/* Job ID + copy */}
                        <td style={{ padding: "12px 16px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                            <code style={{ fontSize: "12px", color: "#2563eb", background: "#eff6ff", padding: "2px 6px", borderRadius: "4px" }}>
                              {job.job_id.slice(0, 12)}…
                            </code>
                            <CopyIdButton id={job.job_id} />
                          </div>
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
                        {/* Age / SLA */}
                        <td style={{ padding: "12px 16px", fontSize: "12px", fontWeight: 700, color: sla.color, whiteSpace: "nowrap" }}>
                          {sla.text}
                        </td>

                        <td style={{ padding: "12px 16px", fontSize: "12px", color: "#888882", whiteSpace: "nowrap" }}>
                          {job.created_at ? new Date(job.created_at).toLocaleString() : "—"}
                        </td>
                        <td style={{ padding: "12px 16px" }}>
                          {(job.status === "complete" || job.status === "pending_review")
                            ? <button id={`review-btn-${job.job_id}`} onClick={() => onSelectJob(job.job_id)}
                                style={{ padding: "7px 16px", background: "var(--accent)", color: "#0a0a0a", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" }}
                                onMouseEnter={(e) => { e.currentTarget.style.background = "#fde047"; }}
                                onMouseLeave={(e) => { e.currentTarget.style.background = "var(--accent)"; }}>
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
