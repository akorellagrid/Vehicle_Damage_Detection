import { useState } from "react";
import { Car, Eye, EyeOff, AlertCircle, Shield } from "lucide-react";
import { adminLogin, AdminAuthOut } from "./adminApi";
import { ADMIN_BG, ADMIN_ACCENT, ADMIN_ACCENT_DEEP } from "./adminTheme";

interface Props {
  onAuth: (auth: AdminAuthOut) => void;
}

// Light pastel palette (matches the admin dashboard)
const SLATE = "#232323", SUB = "#6E6459", MUTED = "#9A917F", BORDER = "#EAE0D2", INPUT_BG = "#FBF7F4";

export function AdminLoginPage({ onAuth }: Props) {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const auth = await adminLogin(phone.trim(), password);
      localStorage.setItem("admin_token", auth.token);
      localStorage.setItem("admin_name", auth.name);
      onAuth(auth);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  }

  const inputStyle: React.CSSProperties = {
    width: "100%",
    padding: "13px 16px",
    border: `1px solid ${BORDER}`,
    borderRadius: "10px",
    fontSize: "14px",
    color: SLATE,
    background: INPUT_BG,
    outline: "none",
    boxSizing: "border-box",
    transition: "border-color 0.15s, box-shadow 0.15s",
    fontFamily: "'Inter', system-ui, sans-serif",
  };

  const labelStyle: React.CSSProperties = {
    fontSize: "11px",
    fontWeight: 700,
    color: SUB,
    letterSpacing: "0.07em",
    marginBottom: "8px",
    display: "block",
  };

  const onFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    e.currentTarget.style.borderColor = ADMIN_ACCENT_DEEP;
    e.currentTarget.style.boxShadow = `0 0 0 3px ${ADMIN_ACCENT}55`;
  };
  const onBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    e.currentTarget.style.borderColor = BORDER;
    e.currentTarget.style.boxShadow = "none";
  };

  return (
    <div style={{ minHeight: "100vh", background: `linear-gradient(160deg, #F7F1E9 0%, ${ADMIN_BG} 55%, #ECE7DE 100%)`, fontFamily: "'Inter', system-ui, -apple-system, sans-serif", display: "flex", flexDirection: "column" }}>

      {/* Nav */}
      <nav style={{ background: "rgba(255,255,255,0.7)", backdropFilter: "blur(16px)", borderBottom: `1px solid ${BORDER}`, padding: "0 48px", height: "64px", display: "flex", alignItems: "center", position: "sticky", top: 0, zIndex: 50 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div style={{ width: "36px", height: "36px", background: SLATE, borderRadius: "9px", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Car size={18} color="#ffffff" />
          </div>
          <div>
            <span style={{ fontSize: "15px", fontWeight: 700, color: SLATE }}>AutoReg <span style={{ color: ADMIN_ACCENT_DEEP }}>AI</span></span>
            <span style={{ marginLeft: "10px", fontSize: "10px", fontWeight: 700, color: MUTED, letterSpacing: "0.08em" }}>ADMIN PORTAL</span>
          </div>
        </div>
      </nav>

      {/* Soft dusty-blue glow */}
      <div style={{ position: "fixed", top: "32%", left: "50%", transform: "translate(-50%, -50%)", width: "680px", height: "680px", background: `radial-gradient(ellipse, ${ADMIN_ACCENT}55 0%, transparent 70%)`, pointerEvents: "none", zIndex: 0 }} />

      {/* Content */}
      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: "48px 24px", position: "relative", zIndex: 1 }}>
        <div style={{ background: "#ffffff", borderRadius: "20px", padding: "44px 48px", width: "100%", maxWidth: "440px", border: `1px solid ${BORDER}`, boxShadow: "0 24px 60px rgba(130,110,88,0.16)" }}>

          {/* Header */}
          <div style={{ marginBottom: "30px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "18px" }}>
              <div style={{ width: "36px", height: "36px", background: `${ADMIN_ACCENT}44`, border: `1px solid ${ADMIN_ACCENT}`, borderRadius: "9px", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <Shield size={18} color={ADMIN_ACCENT_DEEP} />
              </div>
              <span style={{ fontSize: "11px", fontWeight: 700, color: MUTED, letterSpacing: "0.08em" }}>AUTHORISED PERSONNEL ONLY</span>
            </div>
            <h1 style={{ fontSize: "26px", fontWeight: 800, color: SLATE, marginBottom: "6px", letterSpacing: "-0.02em" }}>Welcome back!</h1>
            <p style={{ fontSize: "13px", color: SUB }}>Sign in to the admin console</p>
          </div>

          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
            {error && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "11px 14px", background: "#FDECEC", border: "1px solid #F5B5B5", borderRadius: "10px" }}>
                <AlertCircle size={15} color="#b91c1c" />
                <span style={{ fontSize: "12px", color: "#b91c1c" }}>{error}</span>
              </div>
            )}

            {/* Phone */}
            <div>
              <label style={labelStyle}>PHONE NUMBER</label>
              <div style={{ display: "flex", gap: "8px" }}>
                <div style={{ padding: "13px 16px", border: `1px solid ${BORDER}`, borderRadius: "10px", fontSize: "14px", color: SUB, background: INPUT_BG, fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0, letterSpacing: "0.02em" }}>+91</div>
                <input
                  type="tel"
                  placeholder="98765 43210"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  required
                  style={{ ...inputStyle, flex: 1 }}
                  onFocus={onFocus}
                  onBlur={onBlur}
                />
              </div>
            </div>

            {/* Password */}
            <div>
              <label style={labelStyle}>PASSWORD</label>
              <div style={{ position: "relative" }}>
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Enter password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  style={{ ...inputStyle, paddingRight: "44px" }}
                  onFocus={onFocus}
                  onBlur={onBlur}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  style={{ position: "absolute", right: "14px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: SUB, display: "flex", alignItems: "center" }}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {/* Submit */}
            <button
              type="submit"
              disabled={loading}
              style={{ width: "100%", padding: "14px", background: "var(--admin-accent, #5FA8E3)", color: "var(--admin-accent-fg, #ffffff)", border: "none", borderRadius: "10px", fontSize: "15px", fontWeight: 800, cursor: loading ? "wait" : "pointer", letterSpacing: "0.01em", opacity: loading ? 0.7 : 1, marginTop: "4px", transition: "background 0.15s" }}
              onMouseEnter={(e) => !loading && (e.currentTarget.style.background = SLATE)}
              onMouseLeave={(e) => !loading && (e.currentTarget.style.background = ADMIN_ACCENT_DEEP)}
            >
              {loading ? "Signing in…" : "Login"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
