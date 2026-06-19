import { useEffect, useState } from "react";
import {
  AlertTriangle, ArrowLeft, Car, ChevronRight, RefreshCw,
  Search, User, Users,
} from "lucide-react";
import { AdminSidebar } from "./AdminSidebar";
import { listAdminUsers, getAdminUser, UserSummary, UserDetail } from "./adminApi";

interface Props {
  adminName: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
  onSelectJob: (jobId: string) => void;
}

const T = {
  bg:      "#f5f5f0",
  surface: "#ffffff",
  border:  "rgba(0,0,0,0.06)",
  borderM: "rgba(0,0,0,0.1)",
  text:    "#0a0a0a",
  sub:     "#888882",
  muted:   "#aaaaaa",
};

function fmt(n: number | null | undefined): string {
  if (n == null) return "—";
  return "₹" + n.toLocaleString("en-IN");
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function fmtRelative(iso: string | null | undefined): string {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// ── Badges ────────────────────────────────────────────────────────────────────
function StatusBadge({ status }: { status: string | null }) {
  if (!status) return <span style={{ color: T.muted, fontSize: "11px" }}>—</span>;
  const MAP: Record<string, { bg: string; text: string; label: string }> = {
    "auto-approved":  { bg: "#d1fae5", text: "#065f46", label: "Auto-Approved" },
    "pending-review": { bg: "#fef9c3", text: "#854d0e", label: "Pending Review" },
    "no-damage":      { bg: "#e8e8e3", text: "#666660", label: "No Damage" },
  };
  const s = MAP[status] ?? { bg: "#e8e8e3", text: "#666660", label: status };
  return <span style={{ padding: "2px 8px", borderRadius: "20px", fontSize: "11px", fontWeight: 700, background: s.bg, color: s.text }}>{s.label}</span>;
}

function JobStatusBadge({ status }: { status: string }) {
  const MAP: Record<string, { bg: string; text: string }> = {
    complete:       { bg: "#d1fae5", text: "#065f46" },
    processing:     { bg: "#dbeafe", text: "#1e40af" },
    pending_review: { bg: "#fef9c3", text: "#854d0e" },
    review_expired: { bg: "#fee2e2", text: "#991b1b" },
    failed:         { bg: "#fee2e2", text: "#991b1b" },
  };
  const s = MAP[status] ?? { bg: "#e8e8e3", text: "#666660" };
  return <span style={{ padding: "2px 8px", borderRadius: "20px", fontSize: "11px", fontWeight: 700, background: s.bg, color: s.text }}>{status}</span>;
}

// ── User avatar ───────────────────────────────────────────────────────────────
function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const initials = name.trim().split(" ").map((w) => w[0] ?? "").slice(0, 2).join("").toUpperCase() || "?";
  return (
    <div style={{ width: `${size}px`, height: `${size}px`, borderRadius: "50%", background: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center", color: "#0a0a0a", fontSize: `${Math.round(size * 0.33)}px`, fontWeight: 800, flexShrink: 0 }}>
      {initials}
    </div>
  );
}

// ── Section card ──────────────────────────────────────────────────────────────
function SectionCard({ title, count, icon, children }: { title: string; count: number; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div style={{ background: T.surface, borderRadius: "12px", border: `1px solid ${T.border}` }}>
      <div style={{ padding: "14px 18px", borderBottom: `1px solid ${T.border}`, display: "flex", alignItems: "center", gap: "10px" }}>
        <span style={{ color: T.sub }}>{icon}</span>
        <span style={{ fontSize: "13px", fontWeight: 700, color: T.text }}>{title}</span>
        <span style={{ marginLeft: "auto", fontSize: "11px", fontWeight: 700, background: "#f5f5f0", color: T.sub, padding: "2px 8px", borderRadius: "20px" }}>{count}</span>
      </div>
      {children}
    </div>
  );
}

// ── User Detail View ──────────────────────────────────────────────────────────
function UserDetailView({ userId, onBack, onSelectJob }: { userId: string; onBack: () => void; onSelectJob: (id: string) => void }) {
  const [user, setUser]     = useState<UserDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]   = useState("");

  useEffect(() => {
    setLoading(true);
    getAdminUser(userId)
      .then(setUser)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [userId]);

  if (loading) return (
    <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", height: "100%", color: T.muted, gap: "10px" }}>
      <RefreshCw size={18} style={{ animation: "spin 1s linear infinite" }} /> Loading user…
    </div>
  );

  if (error) return (
    <div style={{ padding: "24px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: "10px", padding: "12px 16px", color: "#991b1b", fontSize: "13px" }}>
        <AlertTriangle size={16} /> {error}
      </div>
    </div>
  );

  if (!user) return null;

  const totalMin = user.claims.reduce((s, c) => s + (c.total_min ?? 0), 0);
  const totalMax = user.claims.reduce((s, c) => s + (c.total_max ?? 0), 0);

  return (
    <div style={{ flex: 1, overflowY: "auto", padding: "24px", display: "flex", flexDirection: "column", gap: "20px" }}>
      {/* Back + user header */}
      <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
        <button onClick={onBack}
          style={{ display: "flex", alignItems: "center", gap: "6px", background: "#f5f5f0", border: `1px solid ${T.borderM}`, borderRadius: "8px", padding: "7px 12px", fontSize: "12px", fontWeight: 600, color: T.text, cursor: "pointer" }}
          onMouseEnter={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
          onMouseLeave={(e) => (e.currentTarget.style.borderColor = T.borderM)}>
          <ArrowLeft size={13} /> All Users
        </button>
      </div>

      {/* User profile card */}
      <div style={{ background: T.surface, borderRadius: "12px", border: `1px solid ${T.border}`, padding: "20px 24px", display: "flex", alignItems: "center", gap: "18px" }}>
        <Avatar name={user.name} size={52} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: "18px", fontWeight: 800, color: T.text }}>{user.name}</div>
          <div style={{ fontSize: "13px", color: T.sub, marginTop: "2px" }}>{user.phone}</div>
          <div style={{ fontSize: "11px", color: T.muted, marginTop: "4px" }}>Joined {fmtDate(user.created_at)}</div>
        </div>
        <div style={{ display: "flex", gap: "20px" }}>
          {[
            { label: "Claims", value: user.claims.length },
            { label: "Vehicles", value: user.vehicles.length },
            { label: "Jobs", value: user.jobs.length },
          ].map((stat) => (
            <div key={stat.label} style={{ textAlign: "center" }}>
              <div style={{ fontSize: "22px", fontWeight: 800, color: T.text }}>{stat.value}</div>
              <div style={{ fontSize: "11px", color: T.sub }}>{stat.label}</div>
            </div>
          ))}
        </div>
        {totalMax > 0 && (
          <div style={{ background: "#fefce8", border: "1px solid #fde68a", borderRadius: "10px", padding: "10px 16px", textAlign: "right" }}>
            <div style={{ fontSize: "10px", fontWeight: 700, color: "#854d0e", letterSpacing: "0.05em" }}>TOTAL EXPOSURE</div>
            <div style={{ fontSize: "16px", fontWeight: 800, color: T.text, marginTop: "2px" }}>{fmt(totalMin)} – {fmt(totalMax)}</div>
          </div>
        )}
      </div>

      {/* Vehicles */}
      <SectionCard title="Registered Vehicles" count={user.vehicles.length} icon={<Car size={15} />}>
        {user.vehicles.length === 0
          ? <div style={{ padding: "20px", textAlign: "center", color: T.muted, fontSize: "13px" }}>No vehicles registered</div>
          : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                <thead>
                  <tr style={{ background: "#fafafa" }}>
                    {["Vehicle ID", "Make", "Model", "Year", "License Plate", "Added"].map((h) => (
                      <th key={h} style={{ padding: "9px 14px", textAlign: "left", fontWeight: 700, fontSize: "10px", color: T.sub, letterSpacing: "0.06em", textTransform: "uppercase", whiteSpace: "nowrap" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {user.vehicles.map((v, i) => (
                    <tr key={v.client_id} style={{ borderTop: i === 0 ? "none" : `1px solid ${T.border}` }}>
                      <td style={{ padding: "10px 14px" }}><code style={{ fontSize: "11px", color: "#2563eb", background: "#eff6ff", padding: "2px 6px", borderRadius: "4px" }}>{v.client_id}</code></td>
                      <td style={{ padding: "10px 14px", color: T.text, fontWeight: 500 }}>{v.make ?? "—"}</td>
                      <td style={{ padding: "10px 14px", color: T.text }}>{v.model ?? "—"}</td>
                      <td style={{ padding: "10px 14px", color: T.sub }}>{v.year ?? "—"}</td>
                      <td style={{ padding: "10px 14px", color: T.text, fontFamily: "monospace" }}>{v.license ?? "—"}</td>
                      <td style={{ padding: "10px 14px", color: T.sub }}>{fmtDate(v.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </SectionCard>

      {/* Claims */}
      <SectionCard title="Damage Claims" count={user.claims.length} icon={<User size={15} />}>
        {user.claims.length === 0
          ? <div style={{ padding: "20px", textAlign: "center", color: T.muted, fontSize: "13px" }}>No claims submitted</div>
          : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                <thead>
                  <tr style={{ background: "#fafafa" }}>
                    {["Claim ID", "Vehicle", "Status", "Findings", "Cost Range", "Submitted"].map((h) => (
                      <th key={h} style={{ padding: "9px 14px", textAlign: "left", fontWeight: 700, fontSize: "10px", color: T.sub, letterSpacing: "0.06em", textTransform: "uppercase", whiteSpace: "nowrap" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {user.claims.map((c, i) => (
                    <tr key={c.client_id} style={{ borderTop: i === 0 ? "none" : `1px solid ${T.border}` }}>
                      <td style={{ padding: "10px 14px" }}><code style={{ fontSize: "11px", color: "#2563eb", background: "#eff6ff", padding: "2px 6px", borderRadius: "4px" }}>{c.client_id}</code></td>
                      <td style={{ padding: "10px 14px", color: T.text, fontWeight: 500 }}>{c.vehicle ?? "—"}</td>
                      <td style={{ padding: "10px 14px" }}><StatusBadge status={c.status} /></td>
                      <td style={{ padding: "10px 14px", color: T.text }}>{c.findings_count} item{c.findings_count !== 1 ? "s" : ""}</td>
                      <td style={{ padding: "10px 14px", color: T.text, whiteSpace: "nowrap" }}>
                        {c.total_min != null ? `${fmt(c.total_min)} – ${fmt(c.total_max)}` : "—"}
                      </td>
                      <td style={{ padding: "10px 14px", color: T.sub }}>{fmtDate(c.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </SectionCard>

      {/* Assessment Jobs */}
      <SectionCard title="Assessment Jobs" count={user.jobs.length} icon={<ChevronRight size={15} />}>
        {user.jobs.length === 0
          ? <div style={{ padding: "20px", textAlign: "center", color: T.muted, fontSize: "13px" }}>No assessment jobs found</div>
          : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                <thead>
                  <tr style={{ background: "#fafafa" }}>
                    {["Job ID", "Claim", "Status", "Decision", "Cost Range", "Corrected", "Created"].map((h) => (
                      <th key={h} style={{ padding: "9px 14px", textAlign: "left", fontWeight: 700, fontSize: "10px", color: T.sub, letterSpacing: "0.06em", textTransform: "uppercase", whiteSpace: "nowrap" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {user.jobs.map((j, i) => (
                    <tr key={j.job_id}
                      onClick={() => onSelectJob(j.job_id)}
                      style={{ borderTop: i === 0 ? "none" : `1px solid ${T.border}`, cursor: "pointer" }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = "#fafafa")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
                      <td style={{ padding: "10px 14px" }}>
                        <code style={{ fontSize: "11px", color: "#888882", background: "#f5f5f0", padding: "2px 6px", borderRadius: "4px" }}>{j.job_id.slice(0, 12)}…</code>
                      </td>
                      <td style={{ padding: "10px 14px", color: "#2563eb", fontWeight: 600 }}>{j.claim_id ?? "—"}</td>
                      <td style={{ padding: "10px 14px" }}><JobStatusBadge status={j.status} /></td>
                      <td style={{ padding: "10px 14px" }}>
                        {j.approval_decision
                          ? <span style={{ padding: "2px 8px", borderRadius: "20px", fontSize: "11px", fontWeight: 700, background: j.approval_decision === "AUTO_APPROVED" ? "#d1fae5" : "#fef9c3", color: j.approval_decision === "AUTO_APPROVED" ? "#065f46" : "#854d0e" }}>
                              {j.approval_decision === "AUTO_APPROVED" ? "Auto-Approved" : "Escalated"}
                            </span>
                          : <span style={{ color: T.muted, fontSize: "11px" }}>—</span>}
                      </td>
                      <td style={{ padding: "10px 14px", color: T.text, whiteSpace: "nowrap" }}>
                        {j.total_min != null ? `${fmt(j.total_min)} – ${fmt(j.total_max)}` : "—"}
                      </td>
                      <td style={{ padding: "10px 14px" }}>
                        {j.corrected
                          ? <span style={{ color: "#10b981", fontSize: "11px", fontWeight: 700 }}>✓ Yes</span>
                          : <span style={{ color: T.muted, fontSize: "11px" }}>No</span>}
                      </td>
                      <td style={{ padding: "10px 14px", color: T.sub, whiteSpace: "nowrap" }}>{fmtRelative(j.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </SectionCard>
    </div>
  );
}

// ── User List View ────────────────────────────────────────────────────────────
export function AdminUsersPage({ adminName, onNavigate, onLogout, onSelectJob }: Props) {
  const [users,        setUsers]       = useState<UserSummary[]>([]);
  const [loading,      setLoading]     = useState(true);
  const [error,        setError]       = useState("");
  const [query,        setQuery]       = useState("");
  const [selectedUser, setSelectedUser] = useState<string | null>(null);

  useEffect(() => {
    listAdminUsers()
      .then((r) => setUsers(r.users))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  const filtered = users.filter((u) => {
    const q = query.toLowerCase();
    return !q || u.name.toLowerCase().includes(q) || u.phone.includes(q);
  });

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: T.bg }}>
      <AdminSidebar adminName={adminName} activePage="users" onNavigate={onNavigate} onLogout={onLogout} />

      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Top bar */}
        <div style={{ height: "60px", background: T.surface, borderBottom: `1px solid ${T.border}`, display: "flex", alignItems: "center", padding: "0 24px", gap: "14px", flexShrink: 0, boxShadow: "0 1px 3px rgba(0,0,0,0.04)" }}>
          {selectedUser ? (
            <>
              <button onClick={() => setSelectedUser(null)}
                style={{ display: "flex", alignItems: "center", gap: "6px", background: "#f5f5f0", border: `1px solid ${T.borderM}`, borderRadius: "8px", padding: "6px 12px", fontSize: "12px", fontWeight: 600, color: T.text, cursor: "pointer" }}>
                <ArrowLeft size={13} /> Users
              </button>
              <span style={{ fontSize: "15px", fontWeight: 700, color: T.text }}>User Detail</span>
            </>
          ) : (
            <>
              <Users size={18} color={T.sub} />
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: "16px", fontWeight: 700, color: T.text }}>User Management</div>
                <div style={{ fontSize: "11px", color: T.sub }}>{users.length} registered user{users.length !== 1 ? "s" : ""}</div>
              </div>
              <div style={{ position: "relative" }}>
                <Search size={14} style={{ position: "absolute", left: "10px", top: "50%", transform: "translateY(-50%)", color: T.muted }} />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or phone…"
                  style={{ paddingLeft: "32px", paddingRight: "12px", paddingTop: "8px", paddingBottom: "8px", border: `1px solid ${T.borderM}`, borderRadius: "8px", fontSize: "13px", color: T.text, background: "#f5f5f0", outline: "none", width: "240px", fontFamily: "inherit" }} />
              </div>
            </>
          )}
        </div>

        {/* Content */}
        {selectedUser ? (
          <UserDetailView userId={selectedUser} onBack={() => setSelectedUser(null)} onSelectJob={(id) => { onSelectJob(id); }} />
        ) : (
          <div style={{ flex: 1, overflowY: "auto", padding: "24px" }}>
            {error && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: "10px", padding: "12px 16px", marginBottom: "20px", color: "#991b1b", fontSize: "13px" }}>
                <AlertTriangle size={16} /> {error}
              </div>
            )}

            {loading && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "200px", color: T.muted, fontSize: "14px", gap: "10px" }}>
                <RefreshCw size={18} style={{ animation: "spin 1s linear infinite" }} /> Loading users…
              </div>
            )}

            {!loading && filtered.length === 0 && (
              <div style={{ textAlign: "center", padding: "60px 20px", color: T.muted }}>
                <Users size={36} style={{ marginBottom: "12px", opacity: 0.3 }} />
                <div style={{ fontSize: "14px" }}>{query ? "No users match your search" : "No users registered yet"}</div>
              </div>
            )}

            {!loading && filtered.length > 0 && (
              <div style={{ background: T.surface, borderRadius: "12px", border: `1px solid ${T.border}` }}>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                    <thead>
                      <tr style={{ background: "#fafafa" }}>
                        {["User", "Phone", "Joined", "Claims", "Vehicles", "Cost Exposure", "Actions"].map((h) => (
                          <th key={h} style={{ padding: "11px 16px", textAlign: "left", fontWeight: 700, fontSize: "10px", color: T.sub, letterSpacing: "0.06em", textTransform: "uppercase", whiteSpace: "nowrap" }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((u, i) => (
                        <tr key={u.id}
                          style={{ borderTop: i === 0 ? "none" : `1px solid ${T.border}`, cursor: "pointer", transition: "background 0.1s" }}
                          onMouseEnter={(e) => (e.currentTarget.style.background = "#fafafa")}
                          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                          onClick={() => setSelectedUser(u.id)}>
                          <td style={{ padding: "12px 16px" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                              <Avatar name={u.name} size={32} />
                              <span style={{ fontWeight: 600, color: T.text }}>{u.name}</span>
                            </div>
                          </td>
                          <td style={{ padding: "12px 16px", color: T.sub, fontFamily: "monospace" }}>{u.phone}</td>
                          <td style={{ padding: "12px 16px", color: T.sub }}>{fmtDate(u.created_at)}</td>
                          <td style={{ padding: "12px 16px" }}>
                            <span style={{ fontWeight: 700, color: T.text }}>{u.claim_count}</span>
                          </td>
                          <td style={{ padding: "12px 16px" }}>
                            <span style={{ fontWeight: 700, color: T.text }}>{u.vehicle_count}</span>
                          </td>
                          <td style={{ padding: "12px 16px", whiteSpace: "nowrap" }}>
                            {u.total_max > 0
                              ? <span style={{ color: T.text, fontWeight: 600 }}>{fmt(u.total_min)} – {fmt(u.total_max)}</span>
                              : <span style={{ color: T.muted }}>—</span>}
                          </td>
                          <td style={{ padding: "12px 16px" }}>
                            <button onClick={(e) => { e.stopPropagation(); setSelectedUser(u.id); }}
                              style={{ display: "flex", alignItems: "center", gap: "5px", padding: "5px 10px", background: "var(--accent)", color: "#0a0a0a", border: "none", borderRadius: "6px", fontSize: "11px", fontWeight: 700, cursor: "pointer" }}>
                              View Details <ChevronRight size={12} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div style={{ padding: "10px 16px", borderTop: `1px solid ${T.border}`, fontSize: "11px", color: T.muted }}>
                  Showing {filtered.length} of {users.length} users
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
