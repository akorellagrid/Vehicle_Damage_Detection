import { useEffect, useState } from "react";
import {
  AlertTriangle, ArrowLeft, Car, ChevronRight, RefreshCw,
  Search, Shield, User, Users, X,
} from "lucide-react";
import { AdminSidebar } from "./AdminSidebar";
import { adminSignup, listAdminUsers, getAdminUser, UserSummary, UserDetail } from "./adminApi";
import { PASTEL, PASTEL_TINT, PASTEL_BADGE, ADMIN_BG } from "./adminTheme";


interface Props {
  adminName: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
  onSelectJob: (jobId: string) => void;
}

const T = {
  bg:      "#EFE8DC",
  surface: "#ffffff",
  border:  "rgba(0,0,0,0.06)",
  borderM: "rgba(0,0,0,0.1)",
  text:    "#232323",
  sub:     "#685D54",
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
    "auto-approved":  { bg: PASTEL_BADGE.green[0], text: PASTEL_BADGE.green[1], label: "Auto-Approved" },
    "pending-review": { bg: PASTEL_BADGE.gold[0],  text: PASTEL_BADGE.gold[1],  label: "Pending Review" },
    "no-damage":      { bg: PASTEL_BADGE.neutral[0], text: PASTEL_BADGE.neutral[1], label: "No Damage" },
  };
  const s = MAP[status] ?? { bg: PASTEL_BADGE.neutral[0], text: PASTEL_BADGE.neutral[1], label: status };
  return <span style={{ padding: "2px 8px", borderRadius: "20px", fontSize: "11px", fontWeight: 700, background: s.bg, color: s.text }}>{s.label}</span>;
}

function JobStatusBadge({ status }: { status: string }) {
  const MAP: Record<string, { bg: string; text: string }> = {
    complete:       { bg: PASTEL_BADGE.green[0], text: PASTEL_BADGE.green[1] },
    processing:     { bg: PASTEL_BADGE.blue[0],  text: PASTEL_BADGE.blue[1] },
    pending_review: { bg: PASTEL_BADGE.gold[0],  text: PASTEL_BADGE.gold[1] },
    review_expired: { bg: PASTEL_BADGE.pink[0],  text: PASTEL_BADGE.pink[1] },
    failed:         { bg: PASTEL_BADGE.pink[0],  text: PASTEL_BADGE.pink[1] },
  };
  const s = MAP[status] ?? { bg: PASTEL_BADGE.neutral[0], text: PASTEL_BADGE.neutral[1] };
  return <span style={{ padding: "2px 8px", borderRadius: "20px", fontSize: "11px", fontWeight: 700, background: s.bg, color: s.text }}>{status}</span>;
}

// ── User avatar ───────────────────────────────────────────────────────────────
// Uses first chars of user ID (no PII)
function Avatar({ id, size = 36 }: { id: string; size?: number }) {
  const initials = (id ?? "?").slice(0, 2).toUpperCase();
  return (
    <div style={{ width: `${size}px`, height: `${size}px`, borderRadius: "50%", background: "#232323", display: "flex", alignItems: "center", justifyContent: "center", color: "#ffffff", fontSize: `${Math.round(size * 0.33)}px`, fontWeight: 800, flexShrink: 0 }}>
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
        <span style={{ marginLeft: "auto", fontSize: "11px", fontWeight: 700, background: "#EFE8DC", color: T.sub, padding: "2px 8px", borderRadius: "20px" }}>{count}</span>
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
          style={{ display: "flex", alignItems: "center", gap: "6px", background: "#EFE8DC", border: `1px solid ${T.borderM}`, borderRadius: "8px", padding: "7px 12px", fontSize: "12px", fontWeight: 600, color: T.text, cursor: "pointer" }}
          onMouseEnter={(e) => (e.currentTarget.style.borderColor = "#232323")}
          onMouseLeave={(e) => (e.currentTarget.style.borderColor = T.borderM)}>
          <ArrowLeft size={13} /> All Users
        </button>
      </div>

      {/* User profile card — name and phone hidden for privacy */}
      <div style={{ background: T.surface, borderRadius: "12px", border: `1px solid ${T.border}`, padding: "20px 24px", display: "flex", alignItems: "center", gap: "18px" }}>
        <Avatar id={user.id} size={52} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: "11px", fontWeight: 700, color: T.sub, letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "4px" }}>User ID</div>
          <div style={{ fontSize: "15px", fontWeight: 800, color: T.text, fontFamily: "monospace" }}>{user.id}</div>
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
          <div style={{ background: PASTEL_TINT.gold, border: `1px solid ${PASTEL.gold}`, borderRadius: "10px", padding: "10px 16px", textAlign: "right" }}>
            <div style={{ fontSize: "10px", fontWeight: 700, color: PASTEL_BADGE.gold[1], letterSpacing: "0.05em" }}>TOTAL EXPOSURE</div>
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
                  <tr style={{ background: "#EFE8DC" }}>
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
                  <tr style={{ background: "#EFE8DC" }}>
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
                  <tr style={{ background: "#EFE8DC" }}>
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
                      onMouseEnter={(e) => (e.currentTarget.style.background = "#EFE8DC")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
                      <td style={{ padding: "10px 14px" }}>
                        <code style={{ fontSize: "11px", color: "#685D54", background: "#EFE8DC", padding: "2px 6px", borderRadius: "4px" }}>{j.job_id.slice(0, 12)}…</code>
                      </td>
                      <td style={{ padding: "10px 14px", color: "#2563eb", fontWeight: 600 }}>{j.claim_id ?? "—"}</td>
                      <td style={{ padding: "10px 14px" }}><JobStatusBadge status={j.status} /></td>
                      <td style={{ padding: "10px 14px" }}>
                        {j.approval_decision
                          ? <span style={{ padding: "2px 8px", borderRadius: "20px", fontSize: "11px", fontWeight: 700, background: j.approval_decision === "AUTO_APPROVED" ? PASTEL_BADGE.green[0] : PASTEL_BADGE.gold[0], color: j.approval_decision === "AUTO_APPROVED" ? PASTEL_BADGE.green[1] : PASTEL_BADGE.gold[1] }}>
                              {j.approval_decision === "AUTO_APPROVED" ? "Auto-Approved" : "Escalated"}
                            </span>
                          : <span style={{ color: T.muted, fontSize: "11px" }}>—</span>}
                      </td>
                      <td style={{ padding: "10px 14px", color: T.text, whiteSpace: "nowrap" }}>
                        {j.total_min != null ? `${fmt(j.total_min)} – ${fmt(j.total_max)}` : "—"}
                      </td>
                      <td style={{ padding: "10px 14px" }}>
                        {j.corrected
                          ? <span style={{ color: PASTEL_BADGE.green[1], fontSize: "11px", fontWeight: 700 }}>✓ Yes</span>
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

// (AddAdminModal removed — now an inline panel in the page)

// ── User List View ────────────────────────────────────────────────────────────
export function AdminUsersPage({ adminName, onNavigate, onLogout, onSelectJob }: Props) {
  const [users,        setUsers]        = useState<UserSummary[]>([]);
  const [loading,      setLoading]      = useState(true);
  const [error,        setError]        = useState("");
  const [query,        setQuery]        = useState("");
  const [selectedUser, setSelectedUser] = useState<string | null>(null);

  // Add Admin inline panel state
  const [adminPhone,    setAdminPhone]    = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [adminBusy,     setAdminBusy]     = useState(false);
  const [adminErr,      setAdminErr]      = useState("");
  const [adminSuccess,  setAdminSuccess]  = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);

  // Match typed phone against already-registered users
  const matchedUser = users.find(
    (u) => u.phone && adminPhone.replace(/\s/g, "") === u.phone.replace(/\s/g, "")
  ) ?? null;

  // Partial suggestions while typing (top 4)
  const phoneSuggestions = adminPhone.replace(/\s/g, "").length >= 3
    ? users.filter((u) => u.phone && u.phone.replace(/\s/g, "").includes(adminPhone.replace(/\s/g, ""))).slice(0, 4)
    : [];

  useEffect(() => {
    listAdminUsers()
      .then((r) => setUsers(r.users))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  // Search by user ID only (no name/phone exposed)
  const filtered = users.filter((u) => {
    const q = query.toLowerCase();
    return !q || u.id.toLowerCase().includes(q);
  });

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "10px 12px",
    border: `1px solid ${T.borderM}`, borderRadius: "8px",
    fontSize: "13px", color: T.text, background: "#fff",
    outline: "none", boxSizing: "border-box",
    fontFamily: "'Inter', system-ui, sans-serif",
    transition: "border-color 0.15s",
  };

  async function handleAddAdmin(e: React.FormEvent) {
    e.preventDefault();
    setAdminErr("");
    setAdminSuccess("");
    const phone = adminPhone.replace(/\s/g, "").trim();
    if (!phone) return setAdminErr("Phone number is required.");
    if (adminPassword.length < 4) return setAdminErr("Password must be at least 4 characters.");
    setAdminBusy(true);
    try {
      await adminSignup(adminPhone.trim(), adminPhone.trim(), adminPassword);
      setAdminSuccess(`Admin account created for +91${adminPhone.trim()}.`);
      setAdminPhone("");
      setAdminPassword("");
    } catch (e: unknown) {
      setAdminErr(e instanceof Error ? e.message : "Failed to create admin account.");
    } finally {
      setAdminBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: ADMIN_BG }}>
      <AdminSidebar adminName={adminName} activePage="users" onNavigate={onNavigate} onLogout={onLogout} />

      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>

        {/* Top bar */}
        <div style={{ height: "60px", background: T.surface, borderBottom: `1px solid ${T.border}`, display: "flex", alignItems: "center", padding: "0 24px", gap: "14px", flexShrink: 0, boxShadow: "0 1px 3px rgba(0,0,0,0.04)" }}>
          {selectedUser ? (
            <>
              <button onClick={() => setSelectedUser(null)}
                style={{ display: "flex", alignItems: "center", gap: "6px", background: "#EFE8DC", border: `1px solid ${T.borderM}`, borderRadius: "8px", padding: "6px 12px", fontSize: "12px", fontWeight: 600, color: T.text, cursor: "pointer" }}>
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
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by user ID…"
                  style={{ paddingLeft: "32px", paddingRight: "12px", paddingTop: "8px", paddingBottom: "8px", border: `1px solid ${T.borderM}`, borderRadius: "8px", fontSize: "13px", color: T.text, background: "#EFE8DC", outline: "none", width: "240px", fontFamily: "inherit" }} />
              </div>
            </>
          )}
        </div>

        {/* Main content — two columns when on the list view */}
        {selectedUser ? (
          <UserDetailView userId={selectedUser} onBack={() => setSelectedUser(null)} onSelectJob={(id) => { onSelectJob(id); }} />
        ) : (
          <div style={{ flex: 1, display: "flex", gap: "0", overflow: "hidden" }}>

            {/* ── Left: user table ── */}
            <div style={{ flex: 1, overflowY: "auto", padding: "24px", borderRight: `1px solid ${T.border}` }}>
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
                        <tr style={{ background: "#EFE8DC" }}>
                          {["User ID", "Joined", "Claims", "Vehicles", "Cost Exposure", "Actions"].map((h) => (
                            <th key={h} style={{ padding: "11px 16px", textAlign: "left", fontWeight: 700, fontSize: "10px", color: T.sub, letterSpacing: "0.06em", textTransform: "uppercase", whiteSpace: "nowrap" }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {filtered.map((u, i) => (
                          <tr key={u.id}
                            style={{ borderTop: i === 0 ? "none" : `1px solid ${T.border}`, cursor: "pointer", transition: "background 0.1s" }}
                            onMouseEnter={(e) => (e.currentTarget.style.background = "#EFE8DC")}
                            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                            onClick={() => setSelectedUser(u.id)}>
                            <td style={{ padding: "12px 16px" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                                <Avatar id={u.id} size={32} />
                                <code style={{ fontSize: "11px", color: "#2563eb", background: "#eff6ff", padding: "3px 8px", borderRadius: "5px", fontWeight: 600 }}>{u.id}</code>
                              </div>
                            </td>
                            <td style={{ padding: "12px 16px", color: T.sub }}>{fmtDate(u.created_at)}</td>
                            <td style={{ padding: "12px 16px" }}><span style={{ fontWeight: 700, color: T.text }}>{u.claim_count}</span></td>
                            <td style={{ padding: "12px 16px" }}><span style={{ fontWeight: 700, color: T.text }}>{u.vehicle_count}</span></td>
                            <td style={{ padding: "12px 16px", whiteSpace: "nowrap" }}>
                              {u.total_max > 0
                                ? <span style={{ color: T.text, fontWeight: 600 }}>{fmt(u.total_min)} – {fmt(u.total_max)}</span>
                                : <span style={{ color: T.muted }}>—</span>}
                            </td>
                            <td style={{ padding: "12px 16px" }}>
                              <button onClick={(e) => { e.stopPropagation(); setSelectedUser(u.id); }}
                                style={{ display: "flex", alignItems: "center", gap: "5px", padding: "5px 10px", background: "#232323", color: "#ffffff", border: "none", borderRadius: "6px", fontSize: "11px", fontWeight: 700, cursor: "pointer" }}>
                                View <ChevronRight size={12} />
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

            {/* ── Right: Add Admin panel ── */}
            <div style={{
              width: "280px", flexShrink: 0, overflowY: "auto",
              background: T.surface, padding: "24px",
              display: "flex", flexDirection: "column", gap: "16px",
            }}>
              {/* Panel header */}
              <div style={{ display: "flex", alignItems: "center", gap: "10px", paddingBottom: "14px", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ width: "32px", height: "32px", background: "#232323", borderRadius: "9px", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  <Shield size={15} color="#d4a843" />
                </div>
                <div>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: T.text }}>Add Admin</div>
                  <div style={{ fontSize: "10px", color: T.sub, marginTop: "1px" }}>Admin-only access</div>
                </div>
              </div>

              {/* Success */}
              {adminSuccess && (
                <div style={{ padding: "10px 12px", background: PASTEL_BADGE.green[0], border: `1px solid ${PASTEL.green}`, borderRadius: "8px", fontSize: "11px", color: PASTEL_BADGE.green[1], display: "flex", gap: "6px", alignItems: "flex-start" }}>
                  <Shield size={13} style={{ flexShrink: 0, marginTop: "1px" }} />
                  {adminSuccess}
                </div>
              )}

              {/* Error */}
              {adminErr && (
                <div style={{ padding: "10px 12px", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", fontSize: "11px", color: "#991b1b", display: "flex", gap: "6px", alignItems: "flex-start" }}>
                  <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: "1px" }} />
                  {adminErr}
                </div>
              )}

              <form onSubmit={handleAddAdmin} style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                {/* Phone with user-lookup autocomplete */}
                <div style={{ display: "flex", flexDirection: "column", gap: "5px", position: "relative" }}>
                  <label style={{ fontSize: "10px", fontWeight: 700, color: T.sub, letterSpacing: "0.07em", textTransform: "uppercase" }}>Phone Number</label>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <div style={{ padding: "10px", border: `1px solid ${T.borderM}`, borderRadius: "8px", fontSize: "12px", color: T.sub, background: "#f5f5f0", fontWeight: 700, flexShrink: 0 }}>+91</div>
                    <input
                      type="tel"
                      placeholder="98765 43210"
                      value={adminPhone}
                      autoComplete="off"
                      onChange={(e) => { setAdminPhone(e.target.value); setAdminErr(""); setAdminSuccess(""); setShowSuggestions(true); }}
                      onFocus={() => setShowSuggestions(true)}
                      onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                      style={{ ...inputStyle, flex: 1, borderColor: matchedUser ? PASTEL.green : T.borderM }}
                    />
                  </div>

                  {/* Dropdown suggestions */}
                  {showSuggestions && phoneSuggestions.length > 0 && (
                    <div style={{
                      position: "absolute", top: "100%", left: 0, right: 0, zIndex: 50,
                      background: T.surface, border: `1px solid ${T.borderM}`, borderRadius: "8px",
                      boxShadow: "0 4px 16px rgba(0,0,0,0.10)", marginTop: "2px", overflow: "hidden",
                    }}>
                      {phoneSuggestions.map((u) => (
                        <button
                          key={u.id}
                          type="button"
                          onMouseDown={() => {
                            setAdminPhone(u.phone);
                            setShowSuggestions(false);
                            setAdminErr("");
                            setAdminSuccess("");
                          }}
                          style={{
                            width: "100%", textAlign: "left", padding: "9px 12px",
                            background: "none", border: "none", cursor: "pointer",
                            borderTop: `1px solid ${T.border}`, display: "flex", flexDirection: "column", gap: "2px",
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.background = "#EFE8DC")}
                          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                        >
                          <span style={{ fontSize: "12px", fontWeight: 600, color: T.text, fontFamily: "monospace" }}>
                            +91 {u.phone}
                          </span>
                          <span style={{ fontSize: "10px", color: T.sub }}>User ID: {u.id.slice(0, 12)}…</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Exact match confirmation pill */}
                  {matchedUser && (
                    <div style={{
                      display: "flex", alignItems: "center", gap: "6px",
                      padding: "6px 10px", background: PASTEL_BADGE.green[0], border: `1px solid ${PASTEL.green}`,
                      borderRadius: "7px", fontSize: "11px", color: PASTEL_BADGE.green[1],
                    }}>
                      <User size={12} />
                      Registered user found — <strong>ID: {matchedUser.id.slice(0, 10)}…</strong>
                    </div>
                  )}
                </div>

                {/* Password */}
                <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                  <label style={{ fontSize: "10px", fontWeight: 700, color: T.sub, letterSpacing: "0.07em", textTransform: "uppercase" }}>Password</label>
                  <input
                    type="password"
                    placeholder="Min. 4 characters"
                    value={adminPassword}
                    onChange={(e) => { setAdminPassword(e.target.value); setAdminErr(""); setAdminSuccess(""); }}
                    style={inputStyle}
                    onFocus={(e) => (e.currentTarget.style.borderColor = T.text)}
                    onBlur={(e) => (e.currentTarget.style.borderColor = T.borderM)}
                  />
                </div>

                <button
                  type="submit"
                  disabled={adminBusy}
                  style={{
                    width: "100%", padding: "11px",
                    background: "#232323", color: "#ffffff",
                    border: "none", borderRadius: "8px",
                    fontSize: "12px", fontWeight: 700,
                    cursor: adminBusy ? "wait" : "pointer",
                    opacity: adminBusy ? 0.7 : 1,
                    display: "flex", alignItems: "center", justifyContent: "center", gap: "7px",
                    transition: "opacity 0.15s",
                  }}
                >
                  <Shield size={13} color="#d4a843" />
                  {adminBusy ? "Creating…" : "Create Admin"}
                </button>
              </form>

              <p style={{ fontSize: "10px", color: T.muted, lineHeight: 1.6, margin: 0 }}>
                The new admin can log in using their phone number and the password set above.
                Only existing admins can create new admin accounts.
              </p>
            </div>

          </div>
        )}
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
