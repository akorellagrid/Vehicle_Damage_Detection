import { useState } from "react";
import { AlertCircle, Eye, EyeOff, Shield } from "lucide-react";
import { adminSignup, AdminAuthOut } from "./adminApi";

interface Props {
  onAuth: (auth: AdminAuthOut) => void;
  onBackToLogin: () => void;
}

export function AdminSignupPage({ onAuth, onBackToLogin }: Props) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!name.trim()) { setError("Name is required."); return; }
    if (!phone.trim()) { setError("Phone number is required."); return; }
    if (password.length < 4) { setError("Password must be at least 4 characters."); return; }
    if (password !== confirmPassword) { setError("Passwords do not match."); return; }
    setLoading(true);
    try {
      const auth = await adminSignup(name.trim(), phone.trim(), password);
      localStorage.setItem("admin_token", auth.token);
      localStorage.setItem("admin_name", auth.name);
      onAuth(auth);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Signup failed");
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
    display: "block",
    fontSize: "11px",
    fontWeight: 700,
    color: "#685D54",
    letterSpacing: "0.07em",
    marginBottom: "8px",
  };

  return (
    <div style={{ minHeight: "100vh", background: "#232323", fontFamily: "'Inter', system-ui, -apple-system, sans-serif", display: "flex", flexDirection: "column" }}>

      {/* Nav */}
      <nav style={{ background: "rgba(10,10,10,0.88)", backdropFilter: "blur(16px)", borderBottom: "1px solid #1e1e1e", padding: "0 48px", height: "64px", display: "flex", alignItems: "center", justifyContent: "space-between", position: "sticky", top: 0, zIndex: 50 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div style={{ width: "44px", height: "44px", background: "#ffffff", borderRadius: "10px", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
            <img src="/logo.png" alt="CrashLens" style={{ width: "88%", height: "88%", objectFit: "contain" }} />
          </div>
          <div>
            <span style={{ fontSize: "15px", fontWeight: 700, color: "#ffffff" }}>Crash<span style={{ color: "#5FA8E3" }}>Lens</span></span>
            <span style={{ marginLeft: "10px", fontSize: "10px", fontWeight: 700, color: "#8a7f70", letterSpacing: "0.08em" }}>ADMIN PORTAL</span>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <span style={{ fontSize: "13px", color: "#685D54" }}>Already an admin?</span>
          <button
            onClick={onBackToLogin}
            style={{ background: "var(--admin-accent, #232323)", color: "var(--admin-accent-fg, #ffffff)", border: "none", borderRadius: "8px", padding: "9px 20px", fontSize: "13px", fontWeight: 700, cursor: "pointer" }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "#000000")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "#232323")}
          >
            Login
          </button>
        </div>
      </nav>

      {/* Background grid */}
      <div style={{ position: "fixed", inset: 0, backgroundImage: `linear-gradient(rgba(20,20,20,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(20,20,20,0.03) 1px, transparent 1px)`, backgroundSize: "60px 60px", pointerEvents: "none", zIndex: 0 }} />
      {/* Radial glow */}
      <div style={{ position: "fixed", top: "30%", left: "50%", transform: "translate(-50%, -50%)", width: "600px", height: "600px", background: "radial-gradient(ellipse, rgba(20,20,20,0.06) 0%, transparent 70%)", pointerEvents: "none", zIndex: 0 }} />

      {/* Content */}
      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: "48px 24px", position: "relative", zIndex: 1 }}>
        <div style={{ background: "#111111", borderRadius: "20px", padding: "44px 48px", width: "100%", maxWidth: "460px", border: "1px solid #1e1e1e", boxShadow: "0 24px 64px rgba(0,0,0,0.6)" }}>

          {/* Header */}
          <div style={{ marginBottom: "32px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "16px" }}>
              <div style={{ width: "36px", height: "36px", background: "rgba(20,20,20,0.12)", border: "1px solid rgba(20,20,20,0.25)", borderRadius: "8px", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <Shield size={18} color="#232323" />
              </div>
              <span style={{ fontSize: "11px", fontWeight: 700, color: "#463d34", letterSpacing: "0.08em" }}>AUTHORISED PERSONNEL ONLY</span>
            </div>
            <h1 style={{ fontSize: "26px", fontWeight: 800, color: "#ffffff", marginBottom: "6px", letterSpacing: "-0.02em" }}>Create Admin Account</h1>
            <p style={{ fontSize: "13px", color: "#685D54" }}>Set up your admin console access</p>
          </div>

          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
            {error && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "11px 14px", background: "rgba(239,68,68,0.12)", border: "1px solid rgba(239,68,68,0.4)", borderRadius: "10px" }}>
                <AlertCircle size={15} color="#f87171" />
                <span style={{ fontSize: "12px", color: "#fca5a5" }}>{error}</span>
              </div>
            )}

            {/* Full name */}
            <div>
              <label style={labelStyle}>FULL NAME</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Admin Name"
                required
                style={inputStyle}
                onFocus={(e) => (e.currentTarget.style.borderColor = "#232323")}
                onBlur={(e) => (e.currentTarget.style.borderColor = "#2a2a2a")}
              />
            </div>

            {/* Phone */}
            <div>
              <label style={labelStyle}>PHONE NUMBER</label>
              <div style={{ display: "flex", gap: "8px" }}>
                <div style={{ padding: "13px 16px", border: "1px solid #2a2a2a", borderRadius: "10px", fontSize: "14px", color: "#232323", background: "#1a1a1a", fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0, letterSpacing: "0.02em" }}>+91</div>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="98765 43210"
                  required
                  style={{ ...inputStyle, flex: 1 }}
                  onFocus={(e) => (e.currentTarget.style.borderColor = "#232323")}
                  onBlur={(e) => (e.currentTarget.style.borderColor = "#2a2a2a")}
                />
              </div>
            </div>

            {/* Password */}
            <div>
              <label style={labelStyle}>PASSWORD</label>
              <div style={{ position: "relative" }}>
                <input
                  type={showPass ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min. 4 characters"
                  required
                  style={{ ...inputStyle, paddingRight: "44px" }}
                  onFocus={(e) => (e.currentTarget.style.borderColor = "#232323")}
                  onBlur={(e) => (e.currentTarget.style.borderColor = "#2a2a2a")}
                />
                <button
                  type="button"
                  onClick={() => setShowPass(!showPass)}
                  style={{ position: "absolute", right: "14px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: "#685D54", display: "flex", alignItems: "center" }}
                >
                  {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {/* Confirm password */}
            <div>
              <label style={labelStyle}>CONFIRM PASSWORD</label>
              <div style={{ position: "relative" }}>
                <input
                  type={showConfirm ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  required
                  style={{ ...inputStyle, paddingRight: "44px" }}
                  onFocus={(e) => (e.currentTarget.style.borderColor = "#232323")}
                  onBlur={(e) => (e.currentTarget.style.borderColor = "#2a2a2a")}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm(!showConfirm)}
                  style={{ position: "absolute", right: "14px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: "#685D54", display: "flex", alignItems: "center" }}
                >
                  {showConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {/* Submit */}
            <button
              type="submit"
              disabled={loading}
              style={{ width: "100%", padding: "14px", background: "var(--admin-accent, #232323)", color: "var(--admin-accent-fg, #ffffff)", border: "none", borderRadius: "10px", fontSize: "15px", fontWeight: 800, cursor: loading ? "wait" : "pointer", letterSpacing: "0.01em", opacity: loading ? 0.7 : 1, marginTop: "4px" }}
              onMouseEnter={(e) => !loading && (e.currentTarget.style.background = "#000000")}
              onMouseLeave={(e) => !loading && (e.currentTarget.style.background = "#232323")}
            >
              {loading ? "Creating account…" : "Create Account"}
            </button>

            {/* Login link */}
            <p style={{ textAlign: "center", fontSize: "13px", color: "#685D54", marginTop: "4px" }}>
              Already have an account?{" "}
              <button
                type="button"
                onClick={onBackToLogin}
                style={{ background: "transparent", border: "none", color: "#232323", fontWeight: 700, cursor: "pointer", fontSize: "13px" }}
              >
                Login
              </button>
            </p>
          </form>
        </div>
      </div>
    </div>
  );
}
