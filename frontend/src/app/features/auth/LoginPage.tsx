import { useState } from "react";
import { Eye, EyeOff, AlertCircle } from "lucide-react";
import { AuthLayout } from "./AuthLayout";
import { login, type AuthUser } from "../../lib/authStore";

interface LoginPageProps {
  onNavigate: (page: string) => void;
  onAuth: (user: AuthUser) => void;
}

const INK = "#232323";
const SUB = "#685D54";
const FIELD = "#d9d6cf";

export function LoginPage({ onNavigate, onAuth }: LoginPageProps) {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await login(phone, password);
    setBusy(false);
    if (res.ok && res.user) onAuth(res.user);
    else setError(res.error ?? "Login failed.");
  }

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "13px 15px", border: `1px solid ${FIELD}`, borderRadius: "10px",
    fontSize: "14px", color: INK, background: "#ffffff", outline: "none", boxSizing: "border-box",
    transition: "border-color 0.15s",
  };
  const labelStyle: React.CSSProperties = {
    fontSize: "10px", fontWeight: 700, color: SUB, letterSpacing: "0.09em", marginBottom: "8px", display: "block", textTransform: "uppercase",
  };
  const focus = (e: React.FocusEvent<HTMLInputElement>) => (e.currentTarget.style.borderColor = INK);
  const blur = (e: React.FocusEvent<HTMLInputElement>) => (e.currentTarget.style.borderColor = FIELD);

  return (
    <AuthLayout onNavigate={onNavigate} navAction={{ label: "Home", page: "signup", btnLabel: "Sign up" }}>
      <div style={{ marginBottom: "30px" }}>
        <h1 style={{ fontSize: "clamp(28px, 3vw, 36px)", fontWeight: 600, color: INK, letterSpacing: "-0.03em", margin: "0 0 8px" }}>
          Welcome back.
        </h1>
        <p style={{ fontSize: "13.5px", color: SUB, margin: 0 }}>Log in to your account to continue.</p>
      </div>

      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
        {error && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "11px 14px", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "10px" }}>
            <AlertCircle size={15} color="#b91c1c" />
            <span style={{ fontSize: "12px", color: "#991b1b" }}>{error}</span>
          </div>
        )}

        <div>
          <label style={labelStyle}>Phone number</label>
          <div style={{ display: "flex", gap: "8px" }}>
            <div style={{ padding: "13px 15px", border: `1px solid ${FIELD}`, borderRadius: "10px", fontSize: "14px", color: INK, background: "#EFE8DC", fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0 }}>+91</div>
            <input type="tel" placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} style={{ ...inputStyle, flex: 1 }} onFocus={focus} onBlur={blur} />
          </div>
        </div>

        <div>
          <label style={labelStyle}>Password</label>
          <div style={{ position: "relative" }}>
            <input type={showPassword ? "text" : "password"} placeholder="Enter password" value={password} onChange={(e) => setPassword(e.target.value)} style={{ ...inputStyle, paddingRight: "44px" }} onFocus={focus} onBlur={blur} />
            <button type="button" onClick={() => setShowPassword(!showPassword)} style={{ position: "absolute", right: "13px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: SUB, display: "flex", alignItems: "center" }} tabIndex={-1}>
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        <div style={{ textAlign: "right", marginTop: "-6px" }}>
          <button type="button" onClick={() => onNavigate("forgot-password")} style={{ background: "transparent", border: "none", fontSize: "12px", color: INK, cursor: "pointer", fontWeight: 600 }}>
            Forgot password?
          </button>
        </div>

        <button type="submit" disabled={busy} style={{
          width: "100%", padding: "14px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "10px",
          fontSize: "14px", fontWeight: 700, cursor: busy ? "wait" : "pointer", letterSpacing: "0.01em", opacity: busy ? 0.7 : 1,
          transition: "opacity 0.15s ease", marginTop: "2px",
        }}
          onMouseEnter={(e) => { if (!busy) e.currentTarget.style.opacity = "0.85"; }}
          onMouseLeave={(e) => (e.currentTarget.style.opacity = busy ? "0.7" : "1")}>
          {busy ? "Signing in…" : "Log in"}
        </button>

        <p style={{ textAlign: "center", fontSize: "13px", color: SUB, marginTop: "6px" }}>
          Don't have an account?{" "}
          <button type="button" onClick={() => onNavigate("signup")} style={{ background: "transparent", border: "none", color: INK, fontWeight: 700, cursor: "pointer", fontSize: "13px" }}>
            Sign up
          </button>
        </p>
      </form>
    </AuthLayout>
  );
}
