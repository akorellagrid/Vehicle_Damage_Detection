import { useEffect, useState } from "react";
import { Bell, ShieldAlert, Clock, XCircle, X, Headphones } from "lucide-react";
import { AdminSidebar } from "./AdminSidebar";
import { getAdminStats, AdminStats, listFraudFlags, FraudFlag, getDismissedNotifs, dismissNotifs, listChatInbox } from "./adminApi";

const INK = "#232323", SUB = "#685D54", FAINT = "#9a978f", LINE = "#EAE0D2", SOFT = "#EFE8DC";
const RED = "#dc2626", AMBER = "#ea8a16", GREEN = "#16a34a";

interface Props {
  adminName: string;
  onNavigate: (p: string) => void;
  onLogout: () => void;
  onSelectJob: (id: string) => void;
}

interface Notif {
  id: string; kind: "escalation" | "fraud" | "failed" | "chat";
  title: string; desc: string; ts: string | null; jobId?: string; tone: string;
  roomId?: string;
}

const DISMISSED_KEY = "vda_admin_notif_dismissed";
function getDismissed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) || "[]")); } catch { return new Set(); }
}

function fmtRelative(iso: string | null): string {
  if (!iso) return "—";
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hr${h === 1 ? "" : "s"} ago`;
  return `${Math.floor(h / 24)}d ago`;
}
const inr = (n: number) => "₹" + n.toLocaleString("en-IN");

export function AdminNotificationsPage({ adminName, onNavigate, onLogout, onSelectJob }: Props) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [fraud, setFraud] = useState<FraudFlag[]>([]);
  const [chats, setChats] = useState<Awaited<ReturnType<typeof listChatInbox>>>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(getDismissed);

  useEffect(() => {
    getAdminStats().then(setStats).catch(() => {});
    listFraudFlags().then((r) => setFraud(r.flags)).catch(() => {});
    listChatInbox().then(setChats).catch(() => {});
    // Server is the source of truth for dismissals so "clear all" survives
    // logout/login and works across browsers/devices. Merge with local cache.
    getDismissedNotifs()
      .then((ids) => {
        setDismissed((prev) => {
          const merged = new Set([...prev, ...ids]);
          localStorage.setItem(DISMISSED_KEY, JSON.stringify([...merged]));
          return merged;
        });
      })
      .catch(() => {});
  }, []);

  const all: Notif[] = [];
  stats?.recent_jobs.forEach((j) => {
    if (j.approval_decision === "ESCALATE_TO_HUMAN" || j.status === "pending_review" || j.status === "review_expired") {
      all.push({ id: "esc-" + j.job_id, kind: "escalation", title: `${j.claim_id ?? "Job " + j.job_id.slice(0, 8)} needs review`, desc: `Escalated · ${j.total_min != null ? `${inr(j.total_min)} – ${inr(j.total_max ?? 0)}` : "—"}`, ts: j.created_at, jobId: j.job_id, tone: AMBER });
    } else if (j.status === "failed") {
      all.push({ id: "fail-" + j.job_id, kind: "failed", title: "Assessment job failed", desc: `Job ${j.job_id.slice(0, 12)}…`, ts: j.created_at, jobId: j.job_id, tone: RED });
    }
  });
  fraud.filter((f) => f.status === "OPEN").forEach((f) => {
    all.push({ id: "fraud-" + f.id, kind: "fraud", title: `Fraud flag — ${f.flag_type === "PLATE_MISMATCH" ? "plate mismatch" : "RC mismatch"}`, desc: `User ${f.user_id.slice(0, 10)}… · ${Math.round(f.confidence * (f.confidence <= 1 ? 100 : 1))}% confidence`, ts: f.created_at, tone: RED });
  });
  chats.filter((c) => c.status === "escalated" && !c.operator_joined).forEach((c) => {
    all.push({
      id: "chat-" + c.room_id, kind: "chat",
      title: `${c.claim_id ?? "Chat " + c.room_id.slice(0, 10)} wants a human adjuster`,
      desc: c.summary || c.last_message || "Customer requested a human operator.",
      ts: c.updated_at, roomId: c.room_id, tone: AMBER,
    });
  });
  all.sort((a, b) => (b.ts ?? "").localeCompare(a.ts ?? ""));
  const notifs = all.filter((n) => !dismissed.has(n.id));

  function persist(next: Set<string>, newIds: string[]) {
    setDismissed(new Set(next));
    localStorage.setItem(DISMISSED_KEY, JSON.stringify([...next]));
    if (newIds.length) dismissNotifs(newIds).catch(() => {});  // persist server-side
  }
  const dismissOne = (id: string) => { const n = new Set(dismissed); n.add(id); persist(n, [id]); };
  const clearAll = () => {
    const ids = all.map((x) => x.id);
    const n = new Set(dismissed); ids.forEach((id) => n.add(id));
    persist(n, ids);
  };

  const icon = (k: string) => k === "fraud" ? <ShieldAlert size={16} /> : k === "failed" ? <XCircle size={16} /> : k === "chat" ? <Headphones size={16} /> : <Clock size={16} />;

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: "#FBF7F4" }}>
      <AdminSidebar adminName={adminName} activePage="notifications" onNavigate={onNavigate} onLogout={onLogout} />

      <div className="anim-page" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ height: "60px", background: "#fff", borderBottom: `1px solid ${LINE}`, display: "flex", alignItems: "center", padding: "0 28px", gap: "10px", flexShrink: 0 }}>
          <Bell size={17} color={INK} />
          <span style={{ fontSize: "15px", fontWeight: 700, color: INK }}>Notifications</span>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "28px", display: "flex", flexDirection: "column", gap: "18px" }}>
          {/* Header row */}
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
            <div>
              <h1 style={{ fontSize: "22px", fontWeight: 700, color: INK, display: "flex", alignItems: "center", gap: "9px", margin: 0 }}>
                <Bell size={20} /> Notifications
              </h1>
              <p style={{ fontSize: "12.5px", color: SUB, marginTop: "5px" }}>{notifs.length} {notifs.length === 1 ? "item" : "items"} that need attention</p>
            </div>
            {notifs.length > 0 && (
              <button onClick={clearAll}
                style={{ display: "inline-flex", alignItems: "center", gap: "7px", background: "transparent", color: SUB, border: `1px solid ${LINE}`, borderRadius: "999px", padding: "9px 18px", fontSize: "12.5px", fontWeight: 600, cursor: "pointer" }}
                onMouseEnter={(e) => { e.currentTarget.style.background = SOFT; e.currentTarget.style.color = INK; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = SUB; }}>
                Clear all
              </button>
            )}
          </div>

          {notifs.length === 0 ? (
            <div style={{ background: "#fff", border: `1px solid ${LINE}`, borderRadius: "16px", padding: "56px 24px", textAlign: "center" }}>
              <div style={{ width: "56px", height: "56px", background: "#eef7f0", borderRadius: "16px", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px" }}>
                <Bell size={24} color={GREEN} />
              </div>
              <h3 style={{ fontSize: "16px", fontWeight: 600, color: INK, marginBottom: "6px" }}>You're all caught up.</h3>
              <p style={{ fontSize: "13px", color: SUB }}>No escalations, fraud flags or failed jobs right now.</p>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {notifs.map((n) => (
                <div key={n.id} onClick={() => n.jobId ? onSelectJob(n.jobId) : n.roomId ? onNavigate("chats") : undefined}
                  style={{ display: "flex", alignItems: "center", gap: "14px", background: "#fff", border: `1px solid ${LINE}`, borderRadius: "14px", padding: "16px 18px", cursor: n.jobId || n.roomId ? "pointer" : "default", transition: "border-color 0.14s" }}
                  onMouseEnter={(e) => (e.currentTarget.style.borderColor = INK)}
                  onMouseLeave={(e) => (e.currentTarget.style.borderColor = LINE)}>
                  <span style={{ width: "40px", height: "40px", borderRadius: "11px", background: SOFT, color: n.tone, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{icon(n.kind)}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "14px", fontWeight: 600, color: INK }}>{n.title}</div>
                    <div style={{ fontSize: "12.5px", color: SUB, marginTop: "2px" }}>{n.desc}</div>
                  </div>
                  <span style={{ fontSize: "11.5px", color: FAINT, whiteSpace: "nowrap" }}>{fmtRelative(n.ts)}</span>
                  <span role="button" title="Dismiss"
                    onClick={(e) => { e.stopPropagation(); dismissOne(n.id); }}
                    style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: "28px", height: "28px", borderRadius: "50%", color: FAINT, cursor: "pointer", flexShrink: 0, transition: "background 0.14s, color 0.14s" }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = SOFT; e.currentTarget.style.color = INK; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = FAINT; }}>
                    <X size={15} />
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
