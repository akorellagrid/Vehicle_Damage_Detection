import { useState } from "react";
import { Eye, EyeOff, AlertCircle, Shield, User } from "lucide-react";
import { AuthLayout } from "./AuthLayout";
import { login, type AuthUser } from "../../lib/authStore";
import { adminLogin } from "../admin/adminApi";

interface LoginPageProps {
  onNavigate: (page: string) => void;
  onAuth: (user: AuthUser) => void;
}

const INK   = "#232323";
const SUB   = "#685D54";
const FIELD = "#d9d6cf";
const ACCENT = "var(--accent, #232323)";

export function LoginPage({ onNavigate, onAuth }: LoginPageProps) {
  // Toggle: "user" | "admin"
  const [mode, setMode] = useState<"user" | "admin">("user");

  const [phone, setPhone]               = useState("");
  const [password, setPassword]         = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError]               = useState<string | null>(null);
  const [busy, setBusy]                 = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);

    if (mode === "admin") {
      // ── Admin login path ─────────────────────────────────────────────────
      try {
        const auth = await adminLogin(phone.trim(), password);
        localStorage.setItem("admin_token", auth.token);
        localStorage.setItem("admin_name", auth.name);
        // Hard redirect so AdminApp mounts (main.tsx checks pathname)
        window.location.href = "/admin";
      } catch (err: unknown) {
        setBusy(false);
        setError(err instanceof Error ? err.message : "Admin login failed.");
      }
    } else {
      // ── User login path ──────────────────────────────────────────────────
      const res = await login(phone, password);
      setBusy(false);
      if (res.ok && res.user) onAuth(res.user);
      else setError(res.error ?? "Login failed.");
    }
  }

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "13px 15px",
    border: `1px solid ${FIELD}`, borderRadius: "10px",
    fontSize: "14px", color: INK, background: "#ffffff",
    outline: "none", boxSizing: "border-box", transition: "border-color 0.15s",
  };
  const labelStyle: React.CSSProperties = {
    fontSize: "10px", fontWeight: 700, color: SUB,
    letterSpacing: "0.09em", marginBottom: "8px",
    display: "block", textTransform: "uppercase",
  };
  const focus = (e: React.FocusEvent<HTMLInputElement>) => (e.currentTarget.style.borderColor = INK);
  const blur  = (e: React.FocusEvent<HTMLInputElement>) => (e.currentTarget.style.borderColor = FIELD);

  const isAdmin = mode === "admin";

  return (
    <AuthLayout onNavigate={onNavigate} navAction={{ label: "Home", page: "signup", btnLabel: "Sign up" }}>
      <div style={{ marginBottom: "28px" }}>
        <h1 style={{ fontSize: "clamp(28px, 3vw, 36px)", fontWeight: 600, color: INK, letterSpacing: "-0.03em", margin: "0 0 8px" }}>
          Welcome back.
        </h1>
        <p style={{ fontSize: "13.5px", color: SUB, margin: 0 }}>
          Log in to your account to continue.
        </p>
      </div>

      {/* ── Mode toggle pill ────────────────────────────────────────────── */}
      <div style={{
        display: "flex", alignItems: "center", gap: "0",
        background: "#EDEDE8", borderRadius: "999px",
        padding: "4px", marginBottom: "26px",
        position: "relative",
      }}>
        {/* sliding pill background */}
        <div style={{
          position: "absolute",
          top: "4px", bottom: "4px",
          left: isAdmin ? "50%" : "4px",
          width: "calc(50% - 4px)",
          background: isAdmin ? INK : "#ffffff",
          borderRadius: "999px",
          boxShadow: "0 1px 4px rgba(0,0,0,0.12)",
          transition: "left 0.22s cubic-bezier(0.34,1.2,0.64,1), background 0.22s",
          pointerEvents: "none",
        }} />

        {/* User button */}
        <button
          type="button"
          onClick={() => { setMode("user"); setError(null); }}
          style={{
            flex: 1, position: "relative", zIndex: 1,
            display: "flex", alignItems: "center", justifyContent: "center", gap: "6px",
            padding: "9px 16px", border: "none", borderRadius: "999px",
            background: "transparent", cursor: "pointer",
            fontSize: "13px", fontWeight: 600,
            color: isAdmin ? SUB : INK,
            transition: "color 0.2s",
          }}
        >
          <User size={14} />
          User Login
        </button>

        {/* Admin button */}
        <button
          type="button"
          onClick={() => { setMode("admin"); setError(null); }}
          style={{
            flex: 1, position: "relative", zIndex: 1,
            display: "flex", alignItems: "center", justifyContent: "center", gap: "6px",
            padding: "9px 16px", border: "none", borderRadius: "999px",
            background: "transparent", cursor: "pointer",
            fontSize: "13px", fontWeight: 600,
            color: isAdmin ? "#ffffff" : SUB,
            transition: "color 0.2s",
          }}
        >
          <Shield size={14} />
          Admin Login
        </button>
      </div>

      {/* Admin mode label */}
      {isAdmin && (
        <div style={{
          display: "flex", alignItems: "center", gap: "8px",
          padding: "10px 14px", background: "#f5f3f0",
          border: `1px solid ${FIELD}`, borderRadius: "10px",
          marginBottom: "18px",
        }}>
          <Shield size={13} color={SUB} />
          <span style={{ fontSize: "12px", color: SUB }}>
            Signing in as <strong style={{ color: INK }}>Administrator</strong>. Admin credentials required.
          </span>
        </div>
      )}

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
            <div style={{ padding: "13px 15px", border: `1px solid ${FIELD}`, borderRadius: "10px", fontSize: "14px", color: INK, background: "#ffffff", fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0 }}>
              +91
            </div>
            <input
              type="tel"
              placeholder="98765 43210"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              style={{ ...inputStyle, flex: 1 }}
              onFocus={focus}
              onBlur={blur}
            />
          </div>
        </div>

        <div>
          <label style={labelStyle}>Password</label>
          <div style={{ position: "relative" }}>
            <input
              type={showPassword ? "text" : "password"}
              placeholder="Enter password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{ ...inputStyle, paddingRight: "44px" }}
              onFocus={focus}
              onBlur={blur}
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              style={{ position: "absolute", right: "13px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: SUB, display: "flex", alignItems: "center" }}
              tabIndex={-1}
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        {!isAdmin && (
          <div style={{ textAlign: "right", marginTop: "-6px" }}>
            <button
              type="button"
              onClick={() => onNavigate("forgot-password")}
              style={{ background: "transparent", border: "none", fontSize: "12px", color: INK, cursor: "pointer", fontWeight: 600 }}
            >
              Forgot password?
            </button>
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          style={{
            width: "100%", padding: "14px",
            background: ACCENT,
            color: "var(--accent-foreground, #ffffff)",
            border: "none", borderRadius: "10px",
            fontSize: "14px", fontWeight: 700,
            cursor: busy ? "wait" : "pointer",
            letterSpacing: "0.01em",
            opacity: busy ? 0.7 : 1,
            transition: "opacity 0.15s ease",
            marginTop: "2px",
            display: "flex", alignItems: "center", justifyContent: "center", gap: "8px",
          }}
          onMouseEnter={(e) => { if (!busy) e.currentTarget.style.opacity = "0.85"; }}
          onMouseLeave={(e) => (e.currentTarget.style.opacity = busy ? "0.7" : "1")}
        >
          {busy
            ? "Signing in…"
            : isAdmin
              ? <><Shield size={15} /> Sign in as Admin</>
              : "Log in"
          }
        </button>

        {!isAdmin && (
          <p style={{ textAlign: "center", fontSize: "13px", color: SUB, marginTop: "6px" }}>
            Don't have an account?{" "}
            <button
              type="button"
              onClick={() => onNavigate("signup")}
              style={{ background: "transparent", border: "none", color: INK, fontWeight: 700, cursor: "pointer", fontSize: "13px" }}
            >
              Sign up
            </button>
          </p>
        )}
      </form>

      <style>{`
        @keyframes toggleSlide {
          from { opacity: 0; transform: translateY(-6px); }
          to   { opacity: 1; transform: none; }
        }
      `}</style>
    </AuthLayout>
  );
}
