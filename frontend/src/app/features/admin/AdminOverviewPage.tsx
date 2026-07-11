import { useEffect, useState } from "react";
import {
  AlertTriangle, CheckCircle, ClipboardList, RefreshCw, XCircle,
  Activity, Clock, ArrowRight, Cpu, ArrowUpRight, ArrowDownRight, ShieldAlert, Plus,
} from "lucide-react";
import { AdminSidebar } from "./AdminSidebar";
import { AddAdminModal } from "./AddAdminModal";
import { getAdminStats, AdminStats, listFraudFlags, FraudFlag } from "./adminApi";
import { PASTEL, PASTEL_TINT, PASTEL_BADGE, ADMIN_BG } from "./adminTheme";

interface Props {
  adminName: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
  onSelectJob: (jobId: string) => void;
}

// ── palette ───────────────────────────────────────────────────────────────────
const INK = "#232323", SUB = "#685D54", FAINT = "#9a978f", LINE = "#EAE0D2", SOFT = "#EFE8DC";

// Pastel per correction-type for the "Human corrections" breakdown bars.
const CORR_TYPE_COLOR: Record<string, string> = {
  no_error:        PASTEL.green,
  wrong_bbox_only: PASTEL.gold,
  wrong_cls_only:  PASTEL.blue,
  wrong_both:      PASTEL.pink,
  not_detected:    PASTEL.purple,
};

const fmt = (n: number) => "₹" + n.toLocaleString("en-IN");
function fmtRelative(iso: string | null): string {
  if (!iso) return "—";
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}
const prettyStatus = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const card: React.CSSProperties = { background: "#fff", borderRadius: "16px", border: `1px solid ${LINE}`, boxShadow: "0 1px 2px rgba(130,110,88,0.06)" };

// ── KPI card ──────────────────────────────────────────────────────────────────
function KpiCard({ label, value, sub, icon, accent, tint, onClick }: {
  label: string; value: string | number; sub: React.ReactNode; icon: React.ReactNode; accent: string; tint: string; onClick?: () => void;
}) {
  return (
    <div onClick={onClick}
      style={{ ...card, borderTop: `3px solid ${accent}`, padding: "20px 22px", cursor: onClick ? "pointer" : "default", transition: "box-shadow 0.18s, transform 0.18s, background 0.18s" }}
      onMouseEnter={(e) => { e.currentTarget.style.boxShadow = "0 12px 28px rgba(35,35,35,0.14)"; e.currentTarget.style.transform = "translateY(-4px)"; e.currentTarget.style.background = tint; }}
      onMouseLeave={(e) => { e.currentTarget.style.boxShadow = "0 1px 2px rgba(130,110,88,0.06)"; e.currentTarget.style.transform = "none"; e.currentTarget.style.background = "#fff"; }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px" }}>
        <span style={{ fontSize: "10px", fontWeight: 700, color: SUB, letterSpacing: "0.09em", textTransform: "uppercase" }}>{label}</span>
        <span style={{ width: "34px", height: "34px", borderRadius: "10px", background: tint, color: INK, display: "flex", alignItems: "center", justifyContent: "center" }}>{icon}</span>
      </div>
      <div style={{ fontSize: "30px", fontWeight: 700, color: INK, letterSpacing: "-0.03em", lineHeight: 1 }}>{value}</div>
      <div style={{ fontSize: "11.5px", color: SUB, marginTop: "8px" }}>{sub}</div>
    </div>
  );
}

function HRow({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const pct = total > 0 ? Math.max(3, (value / total) * 100) : 0;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
      <div style={{ width: "110px", fontSize: "12px", color: SUB, flexShrink: 0 }}>{label}</div>
      <div style={{ flex: 1, height: "7px", background: SOFT, borderRadius: "999px", overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: color, borderRadius: "999px", transition: "width 0.5s ease" }} />
      </div>
      <div style={{ width: "26px", textAlign: "right", fontSize: "12px", fontWeight: 700, color: INK, flexShrink: 0 }}>{value}</div>
    </div>
  );
}

export function AdminOverviewPage({ adminName, onNavigate, onLogout, onSelectJob }: Props) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [fraud, setFraud] = useState<FraudFlag[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showAddAdmin, setShowAddAdmin] = useState(false);

  function load() {
    setLoading(true); setError("");
    getAdminStats().then(setStats).catch((e) => setError(e.message)).finally(() => setLoading(false));
    listFraudFlags().then((r) => setFraud(r.flags)).catch(() => {});
  }
  useEffect(() => { load(); }, []);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const pendingTop = stats ? (stats.jobs.by_status["pending_review"] ?? 0) : 0;
  const overdueTop = stats ? (stats.jobs.overdue ?? 0) : 0;
  const openFraudTop = fraud.filter((f) => f.status === "OPEN").length;

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: ADMIN_BG }}>
      <AdminSidebar adminName={adminName} activePage="overview" onNavigate={onNavigate} onLogout={onLogout} />
      <style>{`@keyframes spin { to { transform: rotate(360deg); } } @keyframes apx { from { opacity:0; transform: translateY(10px);} to {opacity:1; transform:none;} } .apx { animation: apx 0.5s cubic-bezier(0.16,1,0.3,1) both; }`}</style>

      <div className="anim-page" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Top bar */}
        <div style={{ height: "60px", background: "#fff", borderBottom: `1px solid ${LINE}`, display: "flex", alignItems: "center", padding: "0 28px", gap: "14px", flexShrink: 0 }}>
          <span style={{ fontSize: "15px", fontWeight: 700, color: INK }}>Operations</span>
          <span style={{ fontSize: "12px", color: FAINT }}>{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span>
          <div style={{ flex: 1 }} />
          {/* Useful quick-actions: jump straight to what needs attention */}
          {overdueTop > 0 && (
            <button onClick={() => onNavigate("jobs")} title="Escalations awaiting review for more than 72 hours — review and approve them in the Job Queue"
              style={{ display: "inline-flex", alignItems: "center", gap: "8px", background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: "999px", padding: "7px 14px", fontSize: "12px", fontWeight: 700, color: "#991b1b", cursor: "pointer" }}>
              <AlertTriangle size={13} /> {overdueTop} overdue &gt;72h <ArrowRight size={13} />
            </button>
          )}
          {openFraudTop > 0 && (
            <button onClick={() => onNavigate("notifications")} title="Open fraud flags"
              style={{ display: "inline-flex", alignItems: "center", gap: "8px", background: "#fdecec", border: "1px solid #f5b5b5", borderRadius: "999px", padding: "7px 14px", fontSize: "12px", fontWeight: 700, color: "#b91c1c", cursor: "pointer" }}>
              <ShieldAlert size={13} /> {openFraudTop} fraud
            </button>
          )}
          <button onClick={() => onNavigate("jobs")} title="Go to the review queue"
            style={{ display: "inline-flex", alignItems: "center", gap: "8px", background: pendingTop ? "#fdf3e3" : SOFT, border: `1px solid ${pendingTop ? "#f3d9a4" : LINE}`, borderRadius: "999px", padding: "7px 16px", fontSize: "12px", fontWeight: 700, color: pendingTop ? "#b45309" : INK, cursor: "pointer" }}>
            <Clock size={13} /> {pendingTop} awaiting review <ArrowRight size={13} />
          </button>
          <button onClick={() => setShowAddAdmin(true)} title="Add a new admin"
            style={{ display: "inline-flex", alignItems: "center", gap: "7px", background: "var(--admin-accent, #232323)", border: "none", borderRadius: "999px", padding: "8px 16px", fontSize: "12px", fontWeight: 700, color: "var(--admin-accent-fg, #fff)", cursor: "pointer" }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.88")}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}>
            <Plus size={14} /> Add Admin
          </button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "28px" }}>
          {/* Greeting + system status */}
          <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", flexWrap: "wrap", gap: "12px", marginBottom: "28px" }}>
            <div>
              <div style={{ fontSize: "24px", fontWeight: 700, color: INK, letterSpacing: "-0.02em" }}>{greeting}, {adminName.split(" ")[0]}.</div>
              <div style={{ fontSize: "13px", color: SUB, marginTop: "5px" }}>What needs your attention across the assessment pipeline.</div>
            </div>
            {stats && (() => {
              const total = stats.jobs.total, failed = stats.jobs.by_status["failed"] ?? 0, processing = stats.jobs.by_status["processing"] ?? 0;
              const failRate = total ? (failed / total) * 100 : 0;
              const h = total === 0 ? { label: "Idle", c: FAINT } : failRate >= 25 ? { label: "Degraded", c: PASTEL.pink } : processing > 0 ? { label: "Processing", c: PASTEL.blue } : { label: "Operational", c: PASTEL.green };
              return (
                <div style={{ display: "inline-flex", alignItems: "center", gap: "9px", background: "#fff", border: `1px solid ${LINE}`, borderRadius: "999px", padding: "8px 16px" }}>
                  <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: h.c, boxShadow: `0 0 0 3px ${h.c}22` }} />
                  <span style={{ fontSize: "12px", fontWeight: 700, color: INK }}>Pipeline {h.label}</span>
                </div>
              );
            })()}
          </div>

          {error && (
            <div style={{ display: "flex", alignItems: "center", gap: "10px", background: "#fdecec", border: "1px solid #f5b5b5", borderRadius: "12px", padding: "12px 16px", marginBottom: "24px", color: "#b91c1c", fontSize: "13px" }}>
              <AlertTriangle size={16} /> {error}
            </div>
          )}
          {loading && !stats && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "200px", color: FAINT, gap: "10px", fontSize: "14px" }}>
              <RefreshCw size={18} style={{ animation: "spin 1s linear infinite" }} /> Loading…
            </div>
          )}

          {stats && (() => {
            const pending = stats.jobs.by_status["pending_review"] ?? 0;
            const failed = stats.jobs.by_status["failed"] ?? 0;
            const processing = stats.jobs.by_status["processing"] ?? 0;
            const wkDelta = stats.jobs.this_week - stats.jobs.last_week;
            const failRate = stats.jobs.total ? Math.round((failed / stats.jobs.total) * 100) : 0;
            const lastJob = stats.recent_jobs[0]?.created_at ?? null;
            const queue = stats.recent_jobs.filter((j) => j.approval_decision === "ESCALATE_TO_HUMAN" || j.status === "pending_review" || j.status === "review_expired");
            // last-7-days volume from recent jobs
            const days = new Array(7).fill(0);
            const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
            stats.recent_jobs.forEach((j) => {
              if (!j.created_at) return;
              const jd = new Date(j.created_at); jd.setHours(0, 0, 0, 0);
              const idx = Math.round((startToday.getTime() - jd.getTime()) / 86400000);
              if (idx >= 0 && idx < 7) days[6 - idx] += 1;
            });
            const dayMax = Math.max(1, ...days);
            const dayLabels = ["6d", "5d", "4d", "3d", "2d", "1d", "Today"];
            const corr = stats.corrections;
            const corrTypes = Object.entries(corr.type_breakdown ?? {});
            const openFraud = fraud.filter((f) => f.status === "OPEN");
            const fraudPretty = (t: string) => t === "PLATE_MISMATCH" ? "Plate mismatch" : t === "RC_MISMATCH" ? "RC mismatch" : prettyStatus(t);
            return (
              <>
                {/* KPI row */}
                <div className="apx" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "16px", marginBottom: "16px" }}>
                  <KpiCard label="Awaiting review" value={pending} accent={PASTEL.gold} tint={PASTEL_TINT.gold}
                    icon={<Clock size={17} />} sub={pending ? "Claims need a human decision" : "Queue is clear"} onClick={() => onNavigate("jobs")} />
                  <KpiCard label="Failed jobs" value={failed} accent={PASTEL.pink} tint={PASTEL_TINT.pink}
                    icon={<XCircle size={17} />} sub={`${failRate}% pipeline failure rate`} onClick={() => onNavigate("jobs")} />
                  <KpiCard label="Assessments this week" value={stats.jobs.this_week} accent={PASTEL.blue} tint={PASTEL_TINT.blue}
                    icon={<Activity size={17} />} sub={
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", color: wkDelta >= 0 ? PASTEL_BADGE.green[1] : PASTEL_BADGE.pink[1], fontWeight: 600 }}>
                        {wkDelta >= 0 ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}{Math.abs(wkDelta)} vs last week
                      </span>} />
                  <KpiCard label="Auto-approval rate" value={`${stats.approvals.rate_pct}%`} accent={PASTEL.green} tint={PASTEL_TINT.green}
                    icon={<CheckCircle size={17} />} sub={`${stats.approvals.auto_approved} approved · ${stats.approvals.escalated} escalated`} />
                  <KpiCard label="Open fraud flags" value={openFraud.length} accent={PASTEL.purple} tint={PASTEL_TINT.purple}
                    icon={<ShieldAlert size={17} />} sub={openFraud.length ? "RC / plate mismatches to review" : "No active fraud signals"} />
                </div>

                {/* Review queue + Pipeline health */}
                <div className="apx" style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr", gap: "16px", marginBottom: "16px" }}>
                  {/* Review queue */}
                  <div style={{ ...card, overflow: "hidden", display: "flex", flexDirection: "column" }}>
                    <div style={{ padding: "16px 20px", borderBottom: `1px solid ${LINE}`, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                        <span style={{ fontSize: "13px", fontWeight: 700, color: INK }}>Review queue</span>
                        {queue.length > 0 && <span style={{ fontSize: "10px", fontWeight: 700, color: "#232323", background: PASTEL.gold, borderRadius: "999px", padding: "2px 8px" }}>{queue.length}</span>}
                      </div>
                      <button onClick={() => onNavigate("jobs")} style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "12px", fontWeight: 600, color: INK, background: "transparent", border: "none", cursor: "pointer" }}>Open jobs <ArrowRight size={13} /></button>
                    </div>
                    {queue.length === 0 ? (
                      <div style={{ padding: "44px 24px", textAlign: "center", flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "10px" }}>
                        <span style={{ width: "46px", height: "46px", borderRadius: "13px", background: PASTEL_TINT.green, display: "flex", alignItems: "center", justifyContent: "center" }}><CheckCircle size={22} color={PASTEL_BADGE.green[1]} /></span>
                        <span style={{ fontSize: "14px", fontWeight: 600, color: INK }}>Nothing awaiting review.</span>
                        <span style={{ fontSize: "12px", color: SUB }}>Every recent claim was auto-approved or already handled.</span>
                      </div>
                    ) : (
                      <div>
                        {queue.map((j, i) => (
                          <div key={j.job_id} onClick={() => onSelectJob(j.job_id)}
                            style={{ display: "flex", alignItems: "center", gap: "14px", padding: "13px 20px", borderTop: i === 0 ? "none" : `1px solid ${LINE}`, cursor: "pointer", transition: "background 0.1s" }}
                            onMouseEnter={(e) => (e.currentTarget.style.background = SOFT)} onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
                            <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: j.status === "review_expired" ? PASTEL.pink : PASTEL.gold, flexShrink: 0 }} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: "13px", fontWeight: 700, color: INK }}>{j.claim_id ?? `Job ${j.job_id.slice(0, 8)}`}</div>
                              <div style={{ fontSize: "11px", color: SUB }}>{prettyStatus(j.status)} · {fmtRelative(j.created_at)}</div>
                            </div>
                            <span style={{ fontSize: "13px", fontWeight: 600, color: INK, whiteSpace: "nowrap" }}>{j.total_min != null ? `${fmt(j.total_min)}–${fmt(j.total_max ?? 0)}` : "—"}</span>
                            <ArrowRight size={15} color={FAINT} />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Pipeline health */}
                  <div style={{ ...card, padding: "20px 22px", display: "flex", flexDirection: "column" }}>
                    <div style={{ fontSize: "13px", fontWeight: 700, color: INK, marginBottom: "18px", display: "flex", alignItems: "center", gap: "8px" }}><Cpu size={15} /> Pipeline health</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: "11px" }}>
                      <HRow label="Complete" value={stats.jobs.by_status["complete"] ?? 0} total={stats.jobs.total} color={PASTEL.green} />
                      <HRow label="Processing" value={processing} total={stats.jobs.total} color={PASTEL.blue} />
                      <HRow label="Pending review" value={pending} total={stats.jobs.total} color={PASTEL.gold} />
                      <HRow label="Failed" value={failed} total={stats.jobs.total} color={PASTEL.pink} />
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginTop: "18px", paddingTop: "16px", borderTop: `1px solid ${LINE}` }}>
                      <div>
                        <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: SUB }}>Last job</div>
                        <div style={{ fontSize: "15px", fontWeight: 700, color: INK, marginTop: "4px" }}>{fmtRelative(lastJob)}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: SUB }}>Total exposure</div>
                        <div style={{ fontSize: "15px", fontWeight: 700, color: INK, marginTop: "4px" }}>{fmt(stats.costs.total_min)}–{fmt(stats.costs.total_max)}</div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Volume trend + human corrections (model quality) */}
                <div className="apx" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", marginBottom: "16px" }}>
                  {/* Volume */}
                  <div style={{ ...card, padding: "20px 22px" }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "6px" }}>
                      <span style={{ fontSize: "13px", fontWeight: 700, color: INK, display: "inline-flex", alignItems: "center", gap: "8px" }}><Activity size={15} /> Assessment volume</span>
                      <span style={{ fontSize: "11px", color: FAINT }}>last 7 days</span>
                    </div>
                    <div style={{ display: "flex", alignItems: "flex-end", gap: "8px", height: "108px", marginTop: "16px" }}>
                      {days.map((n, i) => (
                        <div key={i} title={`${n} ${n === 1 ? "job" : "jobs"}`} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", gap: "8px", height: "100%" }}>
                          <span style={{ fontSize: "10px", fontWeight: 700, color: n ? INK : "transparent" }}>{n || ""}</span>
                          <div style={{ width: "100%", height: `${Math.max(4, (n / dayMax) * 88)}%`, background: i === 6 ? PASTEL.blue : PASTEL_TINT.blue, borderRadius: "6px 6px 0 0", transition: "height 0.6s cubic-bezier(0.16,1,0.3,1)" }} />
                          <span style={{ fontSize: "10px", color: i === 6 ? INK : FAINT, fontWeight: i === 6 ? 700 : 400 }}>{dayLabels[i]}</span>
                        </div>
                      ))}
                    </div>
                    <div style={{ marginTop: "16px", paddingTop: "12px", borderTop: `1px solid ${LINE}`, fontSize: "12px", color: SUB }}>
                      <b style={{ color: INK }}>{stats.jobs.this_week}</b> this week · {stats.jobs.last_week} last week
                    </div>
                  </div>

                  {/* Human corrections */}
                  <div style={{ ...card, padding: "20px 22px" }}>
                    <div style={{ fontSize: "13px", fontWeight: 700, color: INK, marginBottom: "16px", display: "flex", alignItems: "center", gap: "8px" }}><CheckCircle size={15} /> Human corrections</div>
                    <div style={{ display: "flex", gap: "28px", marginBottom: "18px" }}>
                      {[
                        { v: corr.total, l: "Corrections" },
                        { v: `${corr.coverage_pct}%`, l: "Jobs reviewed" },
                        { v: corr.reasoning_comments, l: "Notes" },
                      ].map((s) => (
                        <div key={s.l}>
                          <div style={{ fontSize: "24px", fontWeight: 700, color: INK, letterSpacing: "-0.02em", lineHeight: 1 }}>{s.v}</div>
                          <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: SUB, marginTop: "6px" }}>{s.l}</div>
                        </div>
                      ))}
                    </div>
                    {corrTypes.length === 0 ? (
                      <p style={{ fontSize: "12px", color: FAINT, margin: 0 }}>No corrections recorded yet — the AI's output hasn't needed edits.</p>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: "10px", paddingTop: "14px", borderTop: `1px solid ${LINE}` }}>
                        {corrTypes.map(([t, n]) => <HRow key={t} label={prettyStatus(t)} value={n} total={corr.total || 1} color={CORR_TYPE_COLOR[t] ?? PASTEL.blue} />)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Fraud watch */}
                <div className="apx" style={{ ...card, overflow: "hidden", marginBottom: "16px" }}>
                  <div style={{ padding: "16px 20px", borderBottom: `1px solid ${LINE}`, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <span style={{ fontSize: "13px", fontWeight: 700, color: INK, display: "inline-flex", alignItems: "center", gap: "8px" }}><ShieldAlert size={15} color={openFraud.length ? PASTEL_BADGE.pink[1] : INK} /> Fraud watch</span>
                      {openFraud.length > 0 && <span style={{ fontSize: "10px", fontWeight: 700, color: "#232323", background: PASTEL.pink, borderRadius: "999px", padding: "2px 8px" }}>{openFraud.length} open</span>}
                    </div>
                    <span style={{ fontSize: "11px", color: FAINT }}>RC &amp; plate verification</span>
                  </div>
                  {fraud.length === 0 ? (
                    <div style={{ padding: "40px 24px", textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: "10px" }}>
                      <span style={{ width: "46px", height: "46px", borderRadius: "13px", background: PASTEL_TINT.green, display: "flex", alignItems: "center", justifyContent: "center" }}><CheckCircle size={22} color={PASTEL_BADGE.green[1]} /></span>
                      <span style={{ fontSize: "14px", fontWeight: 600, color: INK }}>No fraud signals.</span>
                      <span style={{ fontSize: "12px", color: SUB }}>Every RC and number plate has matched its registered record.</span>
                    </div>
                  ) : (
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                      <thead>
                        <tr style={{ background: SOFT }}>
                          {["Type", "User", "Confidence", "Status", "Raised"].map((h) => (
                            <th key={h} style={{ padding: "10px 20px", textAlign: "left", fontSize: "10px", fontWeight: 700, color: SUB, letterSpacing: "0.06em", textTransform: "uppercase", whiteSpace: "nowrap" }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {[...fraud].sort((a, b) => (a.status === "OPEN" ? -1 : 1) - (b.status === "OPEN" ? -1 : 1)).slice(0, 6).map((f, i) => (
                          <tr key={f.id} style={{ borderTop: i === 0 ? "none" : `1px solid ${LINE}` }}>
                            <td style={{ padding: "12px 20px", fontWeight: 700, color: INK }}>
                              <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                                <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: f.status === "OPEN" ? PASTEL.pink : f.status === "CONFIRMED" ? PASTEL.purple : PASTEL.green }} />
                                {fraudPretty(f.flag_type)}
                              </span>
                            </td>
                            <td style={{ padding: "12px 20px", color: SUB }}><code style={{ fontSize: "11px" }}>{f.user_id.slice(0, 10)}…</code></td>
                            <td style={{ padding: "12px 20px", fontWeight: 600, color: INK }}>{Math.round(f.confidence * (f.confidence <= 1 ? 100 : 1))}%</td>
                            <td style={{ padding: "12px 20px" }}>
                              <span style={{ padding: "3px 10px", borderRadius: "999px", fontSize: "10.5px", fontWeight: 700, ...(
                                f.status === "OPEN" ? { background: PASTEL_BADGE.pink[0], color: PASTEL_BADGE.pink[1] } :
                                f.status === "CONFIRMED" ? { background: PASTEL_BADGE.purple[0], color: PASTEL_BADGE.purple[1] } :
                                f.status === "CLEARED" ? { background: PASTEL_BADGE.green[0], color: PASTEL_BADGE.green[1] } :
                                { background: SOFT, color: SUB }) }}>{prettyStatus(f.status)}</span>
                            </td>
                            <td style={{ padding: "12px 20px", color: SUB, whiteSpace: "nowrap" }}>{fmtRelative(f.created_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            );
          })()}
        </div>
      </div>

      {showAddAdmin && <AddAdminModal onClose={() => setShowAddAdmin(false)} />}
    </div>
  );
}
