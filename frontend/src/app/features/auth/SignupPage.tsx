import { useState } from "react";
import { Eye, EyeOff, AlertCircle } from "lucide-react";
import { AuthLayout } from "./AuthLayout";
import { signup, type AuthUser } from "../../lib/authStore";

interface SignupPageProps {
  onNavigate: (page: string) => void;
  onAuth: (user: AuthUser) => void;
}

const INK = "#232323";
const SUB = "#685D54";
const FIELD = "#d9d6cf";

export function SignupPage({ onNavigate, onAuth }: SignupPageProps) {
  const [form, setForm] = useState({ fullName: "", phone: "", email: "", password: "", confirmPassword: "" });
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function setField(key: keyof typeof form, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (form.password !== form.confirmPassword) { setError("Passwords do not match."); return; }
    if (!agreed) { setError("Please accept the terms to continue."); return; }
    setError(null);
    setBusy(true);
    const res = await signup(form.fullName, form.phone, form.password, form.email || undefined);
    setBusy(false);
    if (res.ok && res.user) onAuth(res.user);
    else setError(res.error ?? "Sign up failed.");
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
    <AuthLayout onNavigate={onNavigate} navAction={{ label: "Home", page: "login", btnLabel: "Log in" }} visualSide="right">
      <div style={{ marginBottom: "26px" }}>
        <h1 style={{ fontSize: "clamp(28px, 3vw, 36px)", fontWeight: 600, color: INK, letterSpacing: "-0.03em", margin: "0 0 8px" }}>
          Create your account.
        </h1>
        <p style={{ fontSize: "13.5px", color: SUB, margin: 0 }}>Start assessing damage from a single photo.</p>
      </div>

      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        {error && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "11px 14px", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "10px" }}>
            <AlertCircle size={15} color="#b91c1c" />
            <span style={{ fontSize: "12px", color: "#991b1b" }}>{error}</span>
          </div>
        )}

        <div>
          <label style={labelStyle}>Full name</label>
          <input type="text" placeholder="Enter your full name" value={form.fullName} onChange={(e) => setField("fullName", e.target.value)} style={inputStyle} onFocus={focus} onBlur={blur} />
        </div>

        <div>
          <label style={labelStyle}>
            Email address{" "}
            <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0, fontSize: "10px", color: "#aaa9a0" }}>
              — for password reset &amp; notifications
            </span>
          </label>
          <input
            type="email"
            placeholder="you@example.com"
            value={form.email}
            onChange={(e) => setField("email", e.target.value)}
            style={inputStyle}
            onFocus={focus}
            onBlur={blur}
          />
        </div>

        <div>
          <label style={labelStyle}>Phone number</label>
          <div style={{ display: "flex", gap: "8px" }}>
            <div style={{ padding: "13px 15px", border: `1px solid ${FIELD}`, borderRadius: "10px", fontSize: "14px", color: INK, background: "#ffffff", fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0 }}>+91</div>
            <input type="tel" placeholder="98765 43210" value={form.phone} onChange={(e) => setField("phone", e.target.value)} style={{ ...inputStyle, flex: 1 }} onFocus={focus} onBlur={blur} />
          </div>
        </div>

        <div>
          <label style={labelStyle}>Password</label>
          <div style={{ position: "relative" }}>
            <input type={showPassword ? "text" : "password"} placeholder="Create a password" value={form.password} onChange={(e) => setField("password", e.target.value)} style={{ ...inputStyle, paddingRight: "44px" }} onFocus={focus} onBlur={blur} />
            <button type="button" onClick={() => setShowPassword(!showPassword)} style={{ position: "absolute", right: "13px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: SUB, display: "flex", alignItems: "center" }} tabIndex={-1}>
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        <div>
          <label style={labelStyle}>Confirm password</label>
          <div style={{ position: "relative" }}>
            <input type={showConfirm ? "text" : "password"} placeholder="Confirm your password" value={form.confirmPassword} onChange={(e) => setField("confirmPassword", e.target.value)} style={{ ...inputStyle, paddingRight: "44px" }} onFocus={focus} onBlur={blur} />
            <button type="button" onClick={() => setShowConfirm(!showConfirm)} style={{ position: "absolute", right: "13px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: SUB, display: "flex", alignItems: "center" }} tabIndex={-1}>
              {showConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        <label style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer", marginTop: "2px" }}>
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} style={{ width: "16px", height: "16px", accentColor: INK, cursor: "pointer", flexShrink: 0 }} />
          <span style={{ fontSize: "12px", color: SUB }}>
            I agree to the <button type="button" style={{ background: "transparent", border: "none", color: INK, fontWeight: 600, cursor: "pointer", fontSize: "12px", padding: 0, textDecoration: "underline" }}>Terms &amp; Conditions</button>
          </span>
        </label>

        <button type="submit" disabled={busy} style={{
          width: "100%", padding: "14px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "10px",
          fontSize: "14px", fontWeight: 700, cursor: busy ? "wait" : "pointer", letterSpacing: "0.01em", opacity: busy ? 0.7 : 1,
          transition: "opacity 0.15s ease", marginTop: "4px",
        }}
          onMouseEnter={(e) => { if (!busy) e.currentTarget.style.opacity = "0.85"; }}
          onMouseLeave={(e) => (e.currentTarget.style.opacity = busy ? "0.7" : "1")}>
          {busy ? "Creating account…" : "Create account"}
        </button>

        <p style={{ textAlign: "center", fontSize: "13px", color: SUB, marginTop: "4px" }}>
          Already have an account?{" "}
          <button type="button" onClick={() => onNavigate("login")} style={{ background: "transparent", border: "none", color: INK, fontWeight: 700, cursor: "pointer", fontSize: "13px" }}>
            Log in
          </button>
        </p>
      </form>
    </AuthLayout>
  );
}
