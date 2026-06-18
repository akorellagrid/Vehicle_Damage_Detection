import { useEffect, useState } from "react";
import { listJobs, JobSummary } from "./adminApi";

interface Props {
  onSelectJob: (jobId: string) => void;
  adminName: string;
  onLogout: () => void;
}

export function AdminJobsPage({ onSelectJob, adminName, onLogout }: Props) {
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [uncorrectedOnly, setUncorrectedOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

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
    return (
      j.job_id.toLowerCase().includes(q) ||
      (j.claim_id ?? "").toLowerCase().includes(q) ||
      (j.approval_decision ?? "").toLowerCase().includes(q)
    );
  });

  const stats = {
    total: jobs.length,
    corrected: jobs.filter((j) => j.corrected).length,
    pending: jobs.filter((j) => !j.corrected && j.status === "complete").length,
    processing: jobs.filter((j) => j.status === "processing" || j.status === "queued").length,
  };

  return (
    <div style={styles.root}>
      {/* Top bar */}
      <div style={styles.topbar}>
        <div style={styles.topbarLeft}>
          <span style={styles.logo}>🛡️</span>
          <div>
            <div style={styles.topbarTitle}>Admin Panel</div>
            <div style={styles.topbarSub}>Vehicle Damage HITL Correction</div>
          </div>
        </div>
        <div style={styles.topbarRight}>
          <span style={styles.adminBadge}>👤 {adminName}</span>
          <button onClick={onLogout} style={styles.logoutBtn}>Sign Out</button>
        </div>
      </div>

      <div style={styles.content}>
        {/* Stats row */}
        <div style={styles.statsRow}>
          {[
            { label: "Total Jobs", value: stats.total, color: "#6366f1" },
            { label: "Corrected", value: stats.corrected, color: "#22c55e" },
            { label: "Pending Review", value: stats.pending, color: "#f59e0b" },
            { label: "Processing", value: stats.processing, color: "#3b82f6" },
          ].map((s) => (
            <div key={s.label} style={styles.statCard}>
              <div style={{ ...styles.statValue, color: s.color }}>{s.value}</div>
              <div style={styles.statLabel}>{s.label}</div>
            </div>
          ))}
        </div>

        {/* Toolbar */}
        <div style={styles.toolbar}>
          <input
            id="admin-search"
            type="search"
            placeholder="Search by job ID, claim ID…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={styles.searchInput}
          />
          <label style={styles.toggleLabel}>
            <input
              id="admin-uncorrected-toggle"
              type="checkbox"
              checked={uncorrectedOnly}
              onChange={(e) => setUncorrectedOnly(e.target.checked)}
              style={{ marginRight: "6px" }}
            />
            Show uncorrected only
          </label>
          <button
            id="admin-refresh-btn"
            onClick={loadJobs}
            style={styles.refreshBtn}
            disabled={loading}
          >
            {loading ? "⟳ Loading…" : "⟳ Refresh"}
          </button>
        </div>

        {/* Error */}
        {error && (
          <div style={styles.errorBox}>⚠️ {error}</div>
        )}

        {/* Table */}
        <div style={styles.tableWrap}>
          <table style={styles.table}>
            <thead>
              <tr style={styles.thead}>
                {["Job ID", "Claim ID", "Status", "Detections", "Decision", "Cost (INR)", "Corrected", "Created", "Action"].map((h) => (
                  <th key={h} style={styles.th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && !loading && (
                <tr>
                  <td colSpan={9} style={styles.emptyCell}>
                    {uncorrectedOnly ? "🎉 All jobs have been corrected!" : "No jobs found."}
                  </td>
                </tr>
              )}
              {filtered.map((job) => (
                <tr
                  key={job.job_id}
                  style={{
                    ...styles.tr,
                    ...(job.corrected ? styles.trCorrected : {}),
                  }}
                >
                  <td style={styles.td}>
                    <code style={styles.jobIdCode}>{job.job_id.slice(0, 12)}…</code>
                    {job.parent_job_id && (
                      <div style={styles.rerunTag} title={`Re-run of ${job.parent_job_id}`}>
                        🔄 re-run of {job.parent_job_id.slice(0, 8)}…
                      </div>
                    )}
                  </td>
                  <td style={styles.td}>{job.claim_id ?? <span style={styles.muted}>—</span>}</td>
                  <td style={styles.td}>
                    <StatusBadge status={job.status} />
                  </td>
                  <td style={{ ...styles.td, textAlign: "center" }}>{job.detection_count}</td>
                  <td style={styles.td}>
                    <DecisionBadge decision={job.approval_decision} />
                  </td>
                  <td style={styles.td}>
                    {job.total_min != null
                      ? `₹${job.total_min.toLocaleString()}–${job.total_max?.toLocaleString()}`
                      : <span style={styles.muted}>—</span>}
                  </td>
                  <td style={{ ...styles.td, textAlign: "center" }}>
                    {job.corrected ? (
                      <span style={styles.correctedBadge}>✓ Done</span>
                    ) : (
                      <span style={styles.pendingBadge}>Pending</span>
                    )}
                  </td>
                  <td style={styles.td}>
                    <span style={styles.muted}>
                      {job.created_at ? new Date(job.created_at).toLocaleString() : "—"}
                    </span>
                  </td>
                  <td style={styles.td}>
                    {job.status === "complete" ? (
                      <button
                        id={`review-btn-${job.job_id}`}
                        onClick={() => onSelectJob(job.job_id)}
                        style={{
                          ...styles.reviewBtn,
                          ...(job.corrected ? styles.reviewBtnCorrected : {}),
                        }}
                      >
                        {job.corrected ? "Re-review" : "Review"}
                      </button>
                    ) : (
                      <span style={styles.muted}>—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {loading && (
          <div style={styles.loadingOverlay}>
            <div style={styles.spinner}>⟳</div>
            <span>Loading jobs…</span>
          </div>
        )}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    complete: ["#22c55e", "Complete"],
    processing: ["#3b82f6", "Processing"],
    queued: ["#f59e0b", "Queued"],
    failed: ["#ef4444", "Failed"],
  };
  const [color, label] = map[status] ?? ["#94a3b8", status];
  return (
    <span style={{ ...styles.badge, background: color + "22", color, border: `1px solid ${color}44` }}>
      {label}
    </span>
  );
}

function DecisionBadge({ decision }: { decision: string | null }) {
  if (!decision) return <span style={styles.muted}>—</span>;
  const map: Record<string, [string, string]> = {
    AUTO_APPROVED: ["#22c55e", "Auto-Approved"],
    ESCALATE_TO_HUMAN: ["#f59e0b", "Escalated"],
    UNKNOWN: ["#94a3b8", "Unknown"],
  };
  const [color, label] = map[decision] ?? ["#94a3b8", decision];
  return (
    <span style={{ ...styles.badge, background: color + "22", color, border: `1px solid ${color}44` }}>
      {label}
    </span>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: {
    minHeight: "100vh",
    background: "#0f1117",
    fontFamily: "'Inter', system-ui, -apple-system, sans-serif",
    color: "#e2e8f0",
  },
  topbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "0 28px",
    height: "60px",
    background: "rgba(255,255,255,0.04)",
    borderBottom: "1px solid rgba(255,255,255,0.08)",
    position: "sticky",
    top: 0,
    zIndex: 10,
    backdropFilter: "blur(10px)",
  },
  topbarLeft: { display: "flex", alignItems: "center", gap: "12px" },
  logo: { fontSize: "24px" },
  topbarTitle: { fontSize: "15px", fontWeight: 700, color: "#fff" },
  topbarSub: { fontSize: "11px", color: "rgba(255,255,255,0.4)" },
  topbarRight: { display: "flex", alignItems: "center", gap: "12px" },
  adminBadge: {
    background: "rgba(99,102,241,0.15)",
    color: "#818cf8",
    border: "1px solid rgba(99,102,241,0.3)",
    borderRadius: "20px",
    padding: "4px 12px",
    fontSize: "13px",
    fontWeight: 500,
  },
  logoutBtn: {
    background: "rgba(239,68,68,0.1)",
    color: "#f87171",
    border: "1px solid rgba(239,68,68,0.2)",
    borderRadius: "8px",
    padding: "6px 14px",
    fontSize: "13px",
    cursor: "pointer",
    fontWeight: 500,
  },
  content: { padding: "28px" },
  statsRow: {
    display: "grid",
    gridTemplateColumns: "repeat(4, 1fr)",
    gap: "16px",
    marginBottom: "24px",
  },
  statCard: {
    background: "rgba(255,255,255,0.04)",
    border: "1px solid rgba(255,255,255,0.08)",
    borderRadius: "14px",
    padding: "20px 24px",
  },
  statValue: { fontSize: "32px", fontWeight: 800, lineHeight: 1 },
  statLabel: { fontSize: "13px", color: "rgba(255,255,255,0.4)", marginTop: "6px" },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: "14px",
    marginBottom: "16px",
  },
  searchInput: {
    flex: 1,
    background: "rgba(255,255,255,0.06)",
    border: "1px solid rgba(255,255,255,0.12)",
    borderRadius: "10px",
    padding: "10px 14px",
    fontSize: "14px",
    color: "#e2e8f0",
    outline: "none",
  },
  toggleLabel: {
    display: "flex",
    alignItems: "center",
    fontSize: "13px",
    color: "rgba(255,255,255,0.6)",
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  refreshBtn: {
    background: "rgba(99,102,241,0.15)",
    color: "#818cf8",
    border: "1px solid rgba(99,102,241,0.3)",
    borderRadius: "8px",
    padding: "10px 16px",
    fontSize: "13px",
    cursor: "pointer",
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  errorBox: {
    background: "rgba(239,68,68,0.1)",
    border: "1px solid rgba(239,68,68,0.2)",
    borderRadius: "10px",
    padding: "12px 16px",
    fontSize: "13px",
    color: "#fca5a5",
    marginBottom: "16px",
  },
  tableWrap: {
    background: "rgba(255,255,255,0.03)",
    border: "1px solid rgba(255,255,255,0.08)",
    borderRadius: "14px",
    overflow: "hidden",
    overflowX: "auto",
  },
  table: { width: "100%", borderCollapse: "collapse" },
  thead: { background: "rgba(255,255,255,0.05)" },
  th: {
    padding: "12px 16px",
    textAlign: "left",
    fontSize: "11px",
    fontWeight: 600,
    color: "rgba(255,255,255,0.4)",
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    borderBottom: "1px solid rgba(255,255,255,0.08)",
    whiteSpace: "nowrap",
  },
  tr: {
    borderBottom: "1px solid rgba(255,255,255,0.06)",
    transition: "background 0.15s",
  },
  trCorrected: { opacity: 0.7 },
  td: { padding: "12px 16px", fontSize: "13px", verticalAlign: "middle" },
  muted: { color: "rgba(255,255,255,0.3)" },
  jobIdCode: {
    fontFamily: "monospace",
    fontSize: "12px",
    color: "#94a3b8",
    background: "rgba(255,255,255,0.05)",
    padding: "2px 6px",
    borderRadius: "4px",
  },
  rerunTag: {
    marginTop: "4px",
    fontSize: "10px",
    color: "#c084fc",
    fontStyle: "italic",
  },
  badge: {
    display: "inline-block",
    padding: "3px 8px",
    borderRadius: "20px",
    fontSize: "11px",
    fontWeight: 600,
    whiteSpace: "nowrap",
  },
  correctedBadge: {
    display: "inline-block",
    padding: "3px 8px",
    borderRadius: "20px",
    fontSize: "11px",
    fontWeight: 600,
    background: "rgba(34,197,94,0.15)",
    color: "#4ade80",
    border: "1px solid rgba(34,197,94,0.3)",
  },
  pendingBadge: {
    display: "inline-block",
    padding: "3px 8px",
    borderRadius: "20px",
    fontSize: "11px",
    fontWeight: 600,
    background: "rgba(245,158,11,0.15)",
    color: "#fbbf24",
    border: "1px solid rgba(245,158,11,0.3)",
  },
  reviewBtn: {
    background: "linear-gradient(135deg, #6366f1, #8b5cf6)",
    color: "#fff",
    border: "none",
    borderRadius: "7px",
    padding: "6px 14px",
    fontSize: "12px",
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  reviewBtnCorrected: {
    background: "rgba(255,255,255,0.08)",
    color: "rgba(255,255,255,0.5)",
  },
  emptyCell: {
    textAlign: "center",
    padding: "48px",
    color: "rgba(255,255,255,0.3)",
    fontSize: "14px",
  },
  loadingOverlay: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    padding: "32px",
    color: "rgba(255,255,255,0.4)",
    fontSize: "14px",
  },
  spinner: {
    fontSize: "20px",
    animation: "spin 1s linear infinite",
  },
};
