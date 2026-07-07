import { useEffect, useState } from "react";
import { Shield, User, AlertTriangle, X } from "lucide-react";
import { adminSignup, listAdminUsers, UserSummary } from "./adminApi";
import { PASTEL, PASTEL_BADGE } from "./adminTheme";

/**
 * Add-Admin modal. Self-contained: fetches the user list for phone
 * autocomplete, creates the admin via adminSignup. Opened from the Overview
 * "Add Admin" button (previously an inline panel on the Users page).
 */
export function AddAdminModal({ onClose }: { onClose: () => void }) {
  const T = { text: "#232323", sub: "#685D54", muted: "#aaaaaa", border: "rgba(0,0,0,0.06)", borderM: "rgba(0,0,0,0.1)", surface: "#fff" };

  const [users, setUsers] = useState<UserSummary[]>([]);
  const [adminPhone, setAdminPhone] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminErr, setAdminErr] = useState("");
  const [adminSuccess, setAdminSuccess] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);

  useEffect(() => { listAdminUsers().then((r) => setUsers(r.users)).catch(() => {}); }, []);

  const matchedUser = users.find(
    (u) => u.phone && adminPhone.replace(/\s/g, "") === u.phone.replace(/\s/g, "")
  ) ?? null;

  const phoneSuggestions = adminPhone.replace(/\s/g, "").length >= 3
    ? users.filter((u) => u.phone && u.phone.replace(/\s/g, "").includes(adminPhone.replace(/\s/g, ""))).slice(0, 4)
    : [];

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "10px 12px", border: `1px solid ${T.borderM}`, borderRadius: "8px",
    fontSize: "13px", color: T.text, background: "#fff", outline: "none", boxSizing: "border-box",
    fontFamily: "'Inter', system-ui, sans-serif", transition: "border-color 0.15s",
  };

  async function handleAddAdmin(e: React.FormEvent) {
    e.preventDefault();
    setAdminErr(""); setAdminSuccess("");
    const phone = adminPhone.replace(/\s/g, "").trim();
    if (!phone) return setAdminErr("Phone number is required.");
    if (adminPassword.length < 4) return setAdminErr("Password must be at least 4 characters.");
    setAdminBusy(true);
    try {
      await adminSignup(adminPhone.trim(), adminPhone.trim(), adminPassword);
      setAdminSuccess(`Admin account created for +91${adminPhone.trim()}.`);
      setAdminPhone(""); setAdminPassword("");
    } catch (e: unknown) {
      setAdminErr(e instanceof Error ? e.message : "Failed to create admin account.");
    } finally {
      setAdminBusy(false);
    }
  }

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(35,35,35,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100, fontFamily: "'Inter', system-ui, sans-serif" }}
      onClick={() => { if (!adminBusy) onClose(); }}>
      <div onClick={(e) => e.stopPropagation()}
        style={{ background: T.surface, borderRadius: "16px", width: "400px", maxWidth: "92vw", padding: "24px", boxShadow: "0 16px 48px rgba(35,35,35,0.28)", display: "flex", flexDirection: "column", gap: "16px" }}>

        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", gap: "10px", paddingBottom: "14px", borderBottom: `1px solid ${T.border}` }}>
          <div style={{ width: "34px", height: "34px", background: "#232323", borderRadius: "9px", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
            <Shield size={16} color="#d4a843" />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: "14px", fontWeight: 700, color: T.text }}>Add Admin</div>
            <div style={{ fontSize: "10px", color: T.sub, marginTop: "1px" }}>Admin-only access</div>
          </div>
          <button onClick={onClose} title="Close"
            style={{ background: "transparent", border: "none", cursor: "pointer", color: T.muted, padding: "4px", display: "flex" }}>
            <X size={16} />
          </button>
        </div>

        {adminSuccess && (
          <div style={{ padding: "10px 12px", background: PASTEL_BADGE.green[0], border: `1px solid ${PASTEL.green}`, borderRadius: "8px", fontSize: "11px", color: PASTEL_BADGE.green[1], display: "flex", gap: "6px", alignItems: "flex-start" }}>
            <Shield size={13} style={{ flexShrink: 0, marginTop: "1px" }} /> {adminSuccess}
          </div>
        )}
        {adminErr && (
          <div style={{ padding: "10px 12px", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", fontSize: "11px", color: "#991b1b", display: "flex", gap: "6px", alignItems: "flex-start" }}>
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: "1px" }} /> {adminErr}
          </div>
        )}

        <form onSubmit={handleAddAdmin} style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          {/* Phone with autocomplete */}
          <div style={{ display: "flex", flexDirection: "column", gap: "5px", position: "relative" }}>
            <label style={{ fontSize: "10px", fontWeight: 700, color: T.sub, letterSpacing: "0.07em", textTransform: "uppercase" }}>Phone Number</label>
            <div style={{ display: "flex", gap: "6px" }}>
              <div style={{ padding: "10px", border: `1px solid ${T.borderM}`, borderRadius: "8px", fontSize: "12px", color: T.sub, background: "#f5f5f0", fontWeight: 700, flexShrink: 0 }}>+91</div>
              <input type="tel" placeholder="98765 43210" value={adminPhone} autoComplete="off"
                onChange={(e) => { setAdminPhone(e.target.value); setAdminErr(""); setAdminSuccess(""); setShowSuggestions(true); }}
                onFocus={() => setShowSuggestions(true)}
                onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                style={{ ...inputStyle, flex: 1, borderColor: matchedUser ? PASTEL.green : T.borderM }} />
            </div>

            {showSuggestions && phoneSuggestions.length > 0 && (
              <div style={{ position: "absolute", top: "100%", left: 0, right: 0, zIndex: 50, background: T.surface, border: `1px solid ${T.borderM}`, borderRadius: "8px", boxShadow: "0 4px 16px rgba(0,0,0,0.10)", marginTop: "2px", overflow: "hidden" }}>
                {phoneSuggestions.map((u) => (
                  <button key={u.id} type="button"
                    onMouseDown={() => { setAdminPhone(u.phone); setShowSuggestions(false); setAdminErr(""); setAdminSuccess(""); }}
                    style={{ width: "100%", textAlign: "left", padding: "9px 12px", background: "none", border: "none", cursor: "pointer", borderTop: `1px solid ${T.border}`, display: "flex", flexDirection: "column", gap: "2px" }}
                    onMouseEnter={(e) => (e.currentTarget.style.background = "#EFE8DC")}
                    onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
                    <span style={{ fontSize: "12px", fontWeight: 600, color: T.text, fontFamily: "monospace" }}>+91 {u.phone}</span>
                    <span style={{ fontSize: "10px", color: T.sub }}>User ID: {u.id.slice(0, 12)}…</span>
                  </button>
                ))}
              </div>
            )}

            {matchedUser && (
              <div style={{ display: "flex", alignItems: "center", gap: "6px", padding: "6px 10px", background: PASTEL_BADGE.green[0], border: `1px solid ${PASTEL.green}`, borderRadius: "7px", fontSize: "11px", color: PASTEL_BADGE.green[1] }}>
                <User size={12} /> Registered user found — <strong>ID: {matchedUser.id.slice(0, 10)}…</strong>
              </div>
            )}
          </div>

          {/* Password */}
          <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
            <label style={{ fontSize: "10px", fontWeight: 700, color: T.sub, letterSpacing: "0.07em", textTransform: "uppercase" }}>Password</label>
            <input type="password" placeholder="Min. 4 characters" value={adminPassword}
              onChange={(e) => { setAdminPassword(e.target.value); setAdminErr(""); setAdminSuccess(""); }}
              style={inputStyle}
              onFocus={(e) => (e.currentTarget.style.borderColor = T.text)}
              onBlur={(e) => (e.currentTarget.style.borderColor = T.borderM)} />
          </div>

          <button type="submit" disabled={adminBusy}
            style={{ width: "100%", padding: "11px", background: "var(--admin-accent, #232323)", color: "var(--admin-accent-fg, #ffffff)", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: adminBusy ? "wait" : "pointer", opacity: adminBusy ? 0.7 : 1, display: "flex", alignItems: "center", justifyContent: "center", gap: "7px", transition: "opacity 0.15s" }}>
            <Shield size={13} color="#d4a843" /> {adminBusy ? "Creating…" : "Create Admin"}
          </button>
        </form>

        <p style={{ fontSize: "10px", color: T.muted, lineHeight: 1.6, margin: 0 }}>
          The new admin can log in using their phone number and the password set above.
          Only existing admins can create new admin accounts.
        </p>
      </div>
    </div>
  );
}
