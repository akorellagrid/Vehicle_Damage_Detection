/**
 * ResetPasswordPage
 *
 * Accessible only via the one-time link in the password-reset email:
 *   http://localhost:5173/reset-password?token=<token>
 *
 * Reads the token from the URL query string, presents a new-password form,
 * and calls POST /auth/reset-password. On success the user is redirected
 * to the login page.
 */
import { useEffect, useState } from "react";
import { Eye, EyeOff, CheckCircle, AlertCircle, KeyRound, ShieldAlert } from "lucide-react";
import { AuthLayout } from "./AuthLayout";
import { resetPassword } from "../../lib/authStore";

interface ResetPasswordPageProps {
  onNavigate: (page: string) => void;
}

const INK   = "#232323";
const SUB   = "#685D54";
const FIELD = "#d9d6cf";

export function ResetPasswordPage({ onNavigate }: ResetPasswordPageProps) {
  const [token, setToken]           = useState<string>("");
  const [tokenError, setTokenError] = useState(false);
  const [password, setPassword]     = useState("");
  const [confirm, setConfirm]       = useState("");
  const [showPwd, setShowPwd]       = useState(false);
  const [showCfm, setShowCfm]       = useState(false);
  const [error, setError]           = useState<string | null>(null);
  const [busy, setBusy]             = useState(false);
  const [done, setDone]             = useState(false);

  // Extract ?token= from the URL on mount
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get("token") ?? "";
    if (t) {
      setToken(t);
    } else {
      setTokenError(true);
    }
  }, []);

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "13px 15px", border: `1px solid ${FIELD}`, borderRadius: "10px",
    fontSize: "14px", color: INK, background: "#ffffff", outline: "none",
    boxSizing: "border-box", transition: "border-color 0.15s",
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 4) { setError("Password must be at least 4 characters."); return; }
    if (password !== confirm)  { setError("Passwords do not match."); return; }
    setError(null);
    setBusy(true);
    const res = await resetPassword(token, password);
    setBusy(false);
    if (res.ok) {
      setDone(true);
    } else {
      setError(res.error ?? "Password reset failed. The link may have expired.");
    }
  }

  // ── Invalid / missing token ───────────────────────────────────────────────

  if (tokenError) {
    return (
      <AuthLayout onNavigate={onNavigate} navAction={{ label: "Home", page: "login", btnLabel: "Log in" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ width: "60px", height: "60px", background: "#fef2f2", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 22px" }}>
            <ShieldAlert size={28} color="#b91c1c" />
          </div>
          <h1 style={{ fontSize: "clamp(24px, 3vw, 32px)", fontWeight: 600, color: INK, marginBottom: "10px", letterSpacing: "-0.02em" }}>
            Invalid reset link.
          </h1>
          <p style={{ fontSize: "13.5px", color: SUB, marginBottom: "30px", lineHeight: 1.7 }}>
            This link is missing a reset token. Please request a new password reset from the login page.
          </p>
          <button
            onClick={() => onNavigate("forgot-password")}
            style={{ width: "100%", padding: "14px", background: "var(--accent, #232323)", color: "#fff", border: "none", borderRadius: "10px", fontSize: "14px", fontWeight: 700, cursor: "pointer" }}
          >
            Request a new link
          </button>
        </div>
      </AuthLayout>
    );
  }

  // ── Success state ─────────────────────────────────────────────────────────

  if (done) {
    return (
      <AuthLayout onNavigate={onNavigate} navAction={{ label: "Home", page: "login", btnLabel: "Log in" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ width: "60px", height: "60px", background: "var(--accent, #232323)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 22px" }}>
            <CheckCircle size={28} color="var(--accent-foreground, #ffffff)" />
          </div>
          <h1 style={{ fontSize: "clamp(26px, 3vw, 32px)", fontWeight: 600, color: INK, marginBottom: "10px", letterSpacing: "-0.03em" }}>
            Password updated!
          </h1>
          <p style={{ fontSize: "13.5px", color: SUB, marginBottom: "30px", lineHeight: 1.7 }}>
            Your password has been reset successfully. You can now log in with your new password.
          </p>
          <button
            onClick={() => onNavigate("login")}
            style={{ width: "100%", padding: "14px", background: "var(--accent, #232323)", color: "#fff", border: "none", borderRadius: "10px", fontSize: "14px", fontWeight: 700, cursor: "pointer" }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
          >
            Go to login
          </button>
        </div>
      </AuthLayout>
    );
  }

  // ── Reset form ────────────────────────────────────────────────────────────

  return (
    <AuthLayout onNavigate={onNavigate} navAction={{ label: "Home", page: "login", btnLabel: "Log in" }}>
      <div style={{ marginBottom: "26px" }}>
        <div style={{ width: "48px", height: "48px", background: "#f5f3f0", borderRadius: "12px", display: "flex", alignItems: "center", justifyContent: "center", marginBottom: "18px" }}>
          <KeyRound size={22} color={SUB} />
        </div>
        <h1 style={{ fontSize: "clamp(28px, 3vw, 36px)", fontWeight: 600, color: INK, letterSpacing: "-0.03em", margin: "0 0 8px" }}>
          Set a new password.
        </h1>
        <p style={{ fontSize: "13.5px", color: SUB, margin: 0 }}>
          Choose a strong password you haven't used before.
        </p>
      </div>

      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
        {error && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "11px 14px", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "10px" }}>
            <AlertCircle size={15} color="#b91c1c" />
            <span style={{ fontSize: "12px", color: "#991b1b" }}>{error}</span>
          </div>
        )}

        <div>
          <label style={{ fontSize: "10px", fontWeight: 700, color: SUB, letterSpacing: "0.09em", marginBottom: "8px", display: "block", textTransform: "uppercase" }}>
            New password
          </label>
          <div style={{ position: "relative" }}>
            <input
              type={showPwd ? "text" : "password"}
              placeholder="At least 4 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{ ...inputStyle, paddingRight: "44px" }}
              onFocus={(e) => (e.currentTarget.style.borderColor = INK)}
              onBlur={(e) => (e.currentTarget.style.borderColor = FIELD)}
              autoFocus
            />
            <button
              type="button"
              onClick={() => setShowPwd(!showPwd)}
              style={{ position: "absolute", right: "13px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: SUB, display: "flex", alignItems: "center" }}
              tabIndex={-1}
            >
              {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        <div>
          <label style={{ fontSize: "10px", fontWeight: 700, color: SUB, letterSpacing: "0.09em", marginBottom: "8px", display: "block", textTransform: "uppercase" }}>
            Confirm new password
          </label>
          <div style={{ position: "relative" }}>
            <input
              type={showCfm ? "text" : "password"}
              placeholder="Repeat your new password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              style={{ ...inputStyle, paddingRight: "44px" }}
              onFocus={(e) => (e.currentTarget.style.borderColor = INK)}
              onBlur={(e) => (e.currentTarget.style.borderColor = FIELD)}
            />
            <button
              type="button"
              onClick={() => setShowCfm(!showCfm)}
              style={{ position: "absolute", right: "13px", top: "50%", transform: "translateY(-50%)", background: "transparent", border: "none", cursor: "pointer", color: SUB, display: "flex", alignItems: "center" }}
              tabIndex={-1}
            >
              {showCfm ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        {/* Strength hint */}
        {password.length > 0 && (
          <div style={{ display: "flex", gap: "6px", marginTop: "-8px" }}>
            {[...Array(4)].map((_, i) => (
              <div
                key={i}
                style={{
                  flex: 1, height: "3px", borderRadius: "2px",
                  background: password.length > i * 3
                    ? (password.length < 6 ? "#fcd34d" : password.length < 10 ? "#86efac" : "#22c55e")
                    : "#e8e8e3",
                  transition: "background 0.2s",
                }}
              />
            ))}
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          style={{
            width: "100%", padding: "14px", background: "var(--accent, #232323)",
            color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "10px",
            fontSize: "14px", fontWeight: 700, cursor: busy ? "wait" : "pointer",
            letterSpacing: "0.01em", opacity: busy ? 0.7 : 1, transition: "opacity 0.15s ease",
          }}
          onMouseEnter={(e) => { if (!busy) e.currentTarget.style.opacity = "0.85"; }}
          onMouseLeave={(e) => (e.currentTarget.style.opacity = busy ? "0.7" : "1")}
        >
          {busy ? "Updating password…" : "Reset password"}
        </button>
      </form>
    </AuthLayout>
  );
}
