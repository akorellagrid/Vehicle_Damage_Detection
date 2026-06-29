import { useEffect, useState } from "react";
import { Bell, CheckCircle, Clock, AlertTriangle, X } from "lucide-react";
import {
  getClaims,
  subscribeClaims,
  markNotificationsSeen,
  lastSeen,
  relativeTime,
  getDismissedNotifications,
  dismissNotification,
  dismissAllNotifications,
  type Claim,
} from "../../lib/claimsStore";
import { toast } from "../../lib/toast";

interface NotificationsPageProps {
  onNavigate: (page: string) => void;
}

type Kind = "review" | "approved" | "info";

interface Notif {
  id: string;
  kind: Kind;
  title: string;
  desc: string;
  createdAt: string;
  unread: boolean;
}

const KIND_META: Record<Kind, { icon: React.ReactNode }> = {
  review: { icon: <Clock size={16} /> },
  approved: { icon: <CheckCircle size={16} /> },
  info: { icon: <AlertTriangle size={16} /> },
};

function toNotif(c: Claim, seen: string): Notif {
  const unread = c.createdAt > seen;
  if (c.status === "pending-review") {
    return { id: c.id, kind: "review", title: `Claim ${c.id} needs review`, desc: `${c.vehicle} — flagged for human review`, createdAt: c.createdAt, unread };
  }
  if (c.status === "no-damage") {
    return { id: c.id, kind: "info", title: `Claim ${c.id}: no damage detected`, desc: c.vehicle, createdAt: c.createdAt, unread };
  }
  const count = c.findings.length;
  return { id: c.id, kind: "approved", title: `Claim ${c.id} auto-approved`, desc: `${c.vehicle} — ${count} damage ${count === 1 ? "region" : "regions"}`, createdAt: c.createdAt, unread };
}

export function NotificationsPage({ onNavigate }: NotificationsPageProps) {
  const [notifs, setNotifs] = useState<Notif[]>([]);

  useEffect(() => {
    // Snapshot the "last seen" BEFORE marking, so this view still highlights
    // what was unread when the user opened it.
    const seen = lastSeen();
    const build = () => {
      const dismissed = getDismissedNotifications();
      setNotifs(getClaims().filter((c) => !dismissed.has(c.id)).map((c) => toNotif(c, seen)));
    };
    build();
    const unsub = subscribeClaims(build);
    markNotificationsSeen(); // clears the badge elsewhere
    return unsub;
  }, []);

  const unreadCount = notifs.filter((n) => n.unread).length;

  return (
    <div className="anim-page" style={{ padding: "24px", display: "flex", flexDirection: "column", gap: "18px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ fontSize: "20px", fontWeight: 800, color: "#232323", display: "flex", alignItems: "center", gap: "8px" }}>
            <Bell size={20} color="#232323" /> Notifications
          </h1>
          <p style={{ fontSize: "12px", color: "#685D54", marginTop: "2px" }}>
            {notifs.length} total · {unreadCount} new
          </p>
        </div>
        {notifs.length > 0 && (
          <button
            onClick={() => { const count = notifs.length; dismissAllNotifications(notifs.map((n) => n.id)); toast(`${count} notification${count === 1 ? "" : "s"} cleared`); }}
            style={{ display: "inline-flex", alignItems: "center", gap: "7px", background: "transparent", color: "#685D54", border: "1px solid #E5DED2", borderRadius: "999px", padding: "9px 16px", fontSize: "12.5px", fontWeight: 600, cursor: "pointer" }}
            onMouseEnter={(e) => { e.currentTarget.style.background = "#EFE8DC"; e.currentTarget.style.color = "#232323"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "#685D54"; }}
          >
            Clear all
          </button>
        )}
      </div>

      {notifs.length === 0 ? (
        <div style={{ background: "#ffffff", borderRadius: "12px", border: "1px dashed rgba(0,0,0,0.12)", padding: "56px 24px", textAlign: "center" }}>
          <div style={{ width: "56px", height: "56px", background: "#EFE8DC", borderRadius: "16px", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px" }}>
            <Bell size={26} color="#685D54" />
          </div>
          <h3 style={{ fontSize: "15px", fontWeight: 700, color: "#232323", marginBottom: "6px" }}>You're all caught up</h3>
          <p style={{ fontSize: "12px", color: "#685D54" }}>Notifications appear here when you run inspections.</p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {notifs.map((n) => {
            const m = KIND_META[n.kind];
            return (
              <button
                key={n.id}
                onClick={() => onNavigate("claims")}
                style={{
                  display: "flex", alignItems: "center", gap: "14px", textAlign: "left", width: "100%",
                  background: n.unread ? "#EFE8DC" : "#ffffff",
                  border: "1px solid #E5DED2",
                  borderRadius: "12px", padding: "14px 16px", cursor: "pointer",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.borderColor = "#232323")}
                onMouseLeave={(e) => (e.currentTarget.style.borderColor = "#E5DED2")}
              >
                <div style={{ width: "38px", height: "38px", borderRadius: "10px", background: n.unread ? "#ffffff" : "#EFE8DC", color: "#232323", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  {m.icon}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: "#232323", display: "flex", alignItems: "center", gap: "8px" }}>
                    {n.title}
                    {n.unread && <span style={{ width: "7px", height: "7px", borderRadius: "50%", background: "var(--accent, #232323)" }} />}
                  </div>
                  <div style={{ fontSize: "11px", color: "#685D54", marginTop: "2px" }}>{n.desc}</div>
                </div>
                <span style={{ fontSize: "11px", color: "#A39382", whiteSpace: "nowrap" }}>{relativeTime(n.createdAt)}</span>
                <span
                  role="button"
                  title="Dismiss"
                  onClick={(e) => { e.stopPropagation(); dismissNotification(n.id); toast("Notification dismissed", "info"); }}
                  style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: "28px", height: "28px", borderRadius: "50%", color: "#A39382", cursor: "pointer", flexShrink: 0, transition: "background 0.14s ease, color 0.14s ease" }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = "#EFE8DC"; e.currentTarget.style.color = "#232323"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "#A39382"; }}
                >
                  <X size={15} />
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
