import { useState } from "react";
import { Car, Eye, EyeOff, AlertCircle, Shield } from "lucide-react";
import { adminLogin, AdminAuthOut } from "./adminApi";

interface Props {
  onAuth: (auth: AdminAuthOut) => void;
  onSignup: () => void;
}

export function AdminLoginPage({ onAuth, onSignup }: Props) {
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
    border: "1px solid #2a2a2a",
    borderRadius: "10px",
    fontSize: "14px",
    color: "#ffffff",
    background: "#111111",
    outline: "none",
    boxSizing: "border-box",
    transition: "border-color 0.15s",
    fontFamily: "'Inter', system-ui, sans-serif",
  };

  const labelStyle: React.CSSProperties = {
    fontSize: "11px",
    fontWeight: 700,
    color: "#888882",
    letterSpacing: "0.07em",
    marginBottom: "8px",
    display: "block",
  };

  return (
    <div style={{ minHeight: "100vh", background: "#0a0a0a", fontFamily: "'Inter', system-ui, -apple-system, sans-serif", display: "flex", flexDirection: "column" }}>

      {/* Nav */}
      <nav style={{ background: "rgba(10,10,10,0.88)", backdropFilter: "blur(16px)", borderBottom: "1px solid #1e1e1e", padding: "0 48px", height: "64px", display: "flex", alignItems: "center", justifyContent: "space-between", position: "sticky", top: 0, zIndex: 50 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div style={{ width: "36px", height: "36px", background: "var(--accent)", borderRadius: "9px", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Car size={18} color="#0a0a0a" />
          </div>
          <div>
            <span style={{ fontSize: "15px", fontWeight: 700, color: "#ffffff" }}>AutoReg <span style={{ color: "var(--accent)" }}>AI</span></span>
            <span style={{ marginLeft: "10px", fontSize: "10px", fontWeight: 700, color: "#444440", letterSpacing: "0.08em" }}>ADMIN PORTAL</span>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <span style={{ fontSize: "13px", color: "#888882" }}>New admin?</span>
          <button
            onClick={onSignup}
            style={{ background: "var(--accent)", color: "#0a0a0a", border: "none", borderRadius: "8px", padding: "9px 20px", fontSize: "13px", fontWeight: 700, cursor: "pointer" }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "#fde047")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "var(--accent)")}
          >
            Sign Up
          </button>
        </div>
      </nav>

      {/* Background grid */}
      <div style={{ position: "fixed", inset: 0, backgroundImage: `linear-gradient(rgba(245,197,24,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(245,197,24,0.03) 1px, transparent 1px)`, backgroundSize: "60px 60px", pointerEvents: "none", zIndex: 0 }} />
      {/* Radial glow */}
      <div style={{ position: "fixed", top: "30%", left: "50%", transform: "translate(-50%, -50%)", width: "600px", height: "600px", background: "radial-gradient(ellipse, rgba(245,197,24,0.06) 0%, transparent 70%)", pointerEvents: "none", zIndex: 0 }} />

      {/* Content */}
      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: "48px 24px", position: "relative", zIndex: 1 }}>
        <div style={{ background: "#111111", borderRadius: "20px", padding: "44px 48px", width: "100%", maxWidth: "460px", border: "1px solid #1e1e1e", boxShadow: "0 24px 64px rgba(0,0,0,0.6)" }}>

          {/* Header */}
          <div style={{ marginBottom: "32px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "16px" }}>
              <div style={{ width: "36px", height: "36px", background: "rgba(245,197,24,0.12)", border: "1px solid rgba(245,197,24,0.25)", borderRadius: "8px", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <Shield size={18} color="var(--accent)" />
              </div>
              <span style={{ fontSize: "11px", fontWeight: 700, color: "#444440", letterSpacing: "0.08em" }}>AUTHORISED PERSONNEL ONLY</span>
            </div>
            <h1 style={{ fontSize: "26px", fontWeight: 800, color: "#ffffff", marginBottom: "6px", letterSpacing: "-0.02em" }}>Welcome back!</h1>
            <p style={{ fontSize: "13px", color: "#666660" }}>Sign in to the admin console</p>
          </div>

          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
            {error && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "11px 14px", background: "rgba(239,68,68,0.12)", border: "1px solid rgba(239,68,68,0.4)", borderRadius: "10px" }}>
                <AlertCircle size={15} color="#f87171" />
                <span style={{ fontSize: "12px", color: "#fca5a5" }}>{error}</span>
              </div>
            )}

            {/* Phone */}
            <div>
              <label style={labelStyle}>PHONE NUMBER</label>
              <div style={{ display: "flex", gap: "8px" }}>
                <div style={{ padding: "13px 16px", border: "1px solid #2a2a2a", borderRadius: "10px", fontSize: "14px", color: "var(--accent)", background: "#1a1a1a", fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0, letterSpacing: "0.02em" }}>+91</div>
                <input
                  type="tel"
                  placeholder="98765 43210"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  required
                  style={{ ...inputStyle, flex: 1 }}
                  onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
                  onBlur={(e) => (e.currentTarget.style.borderColor = "#2a2a2a")}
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
                  onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
                  onBlur={(e) => (e.currentTarget.style.borderColor = "#2a2a2a")}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  style={{ position: "absolute", right: "14px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: "#666660", display: "flex", alignItems: "center" }}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {/* Submit */}
            <button
              type="submit"
              disabled={loading}
              style={{ width: "100%", padding: "14px", background: "var(--accent)", color: "#0a0a0a", border: "none", borderRadius: "10px", fontSize: "15px", fontWeight: 800, cursor: loading ? "wait" : "pointer", letterSpacing: "0.01em", opacity: loading ? 0.7 : 1, marginTop: "4px" }}
              onMouseEnter={(e) => !loading && (e.currentTarget.style.background = "#fde047")}
              onMouseLeave={(e) => !loading && (e.currentTarget.style.background = "var(--accent)")}
            >
              {loading ? "Signing in…" : "Login"}
            </button>

            {/* Sign up link */}
            <p style={{ textAlign: "center", fontSize: "13px", color: "#666660", marginTop: "4px" }}>
              Don't have an admin account?{" "}
              <button
                type="button"
                onClick={onSignup}
                style={{ background: "transparent", border: "none", color: "var(--accent)", fontWeight: 700, cursor: "pointer", fontSize: "13px" }}
              >
                Sign Up
              </button>
            </p>
          </form>
        </div>
      </div>
    </div>
  );
}
