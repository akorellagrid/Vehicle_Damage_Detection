import { useState } from "react";
import { ArrowLeft, CheckCircle, Phone, AlertCircle } from "lucide-react";
import { AuthLayout } from "./AuthLayout";
import { forgotPassword } from "../../lib/authStore";

interface ForgotPasswordPageProps {
  onNavigate: (page: string) => void;
}

const INK   = "#232323";
const SUB   = "#685D54";
const FIELD = "#d9d6cf";

export function ForgotPasswordPage({ onNavigate }: ForgotPasswordPageProps) {
  const [phone, setPhone] = useState("");
  const [sent,  setSent]  = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy,  setBusy]  = useState(false);

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "13px 15px", border: `1px solid ${FIELD}`, borderRadius: "10px",
    fontSize: "14px", color: INK, background: "#ffffff", outline: "none",
    boxSizing: "border-box", transition: "border-color 0.15s",
  };
  const primaryBtn: React.CSSProperties = {
    width: "100%", padding: "14px", background: "var(--accent, #232323)",
    color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "10px",
    fontSize: "14px", fontWeight: 700, cursor: busy ? "wait" : "pointer",
    letterSpacing: "0.01em", transition: "opacity 0.15s ease", opacity: busy ? 0.7 : 1,
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = phone.replace(/\s/g, "");
    if (!trimmed || trimmed.length < 10) {
      setError("Please enter a valid 10-digit phone number.");
      return;
    }
    setError(null);
    setBusy(true);
    const res = await forgotPassword(trimmed);
    setBusy(false);
    if (res.ok) {
      setSent(true);
    } else {
      setError(res.error ?? "Something went wrong. Please try again.");
    }
  }

  return (
    <AuthLayout onNavigate={onNavigate} navAction={{ label: "Home", page: "signup", btnLabel: "Sign up" }}>
      {sent ? (
        <div style={{ textAlign: "center" }}>
          <div style={{ width: "60px", height: "60px", background: "var(--accent, #232323)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 22px" }}>
            <CheckCircle size={28} color="var(--accent-foreground, #ffffff)" />
          </div>
          <h1 style={{ fontSize: "clamp(26px, 3vw, 32px)", fontWeight: 600, color: INK, marginBottom: "10px", letterSpacing: "-0.03em" }}>
            Check your inbox.
          </h1>
          <p style={{ fontSize: "13.5px", color: SUB, marginBottom: "10px", lineHeight: 1.7 }}>
            If an account with that phone number has an email address on file, we've sent a
            password reset link. It expires in <strong style={{ color: INK }}>10 minutes</strong>.
          </p>
          <p style={{ fontSize: "12px", color: SUB, marginBottom: "30px" }}>
            Didn't receive it? Check your spam folder or{" "}
            <button
              type="button"
              onClick={() => setSent(false)}
              style={{ background: "transparent", border: "none", color: INK, fontWeight: 600, cursor: "pointer", fontSize: "12px", textDecoration: "underline", padding: 0 }}
            >
              try again
            </button>.
          </p>
          <button
            onClick={() => onNavigate("login")}
            style={primaryBtn}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")}
            onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}
          >
            Back to login
          </button>
        </div>
      ) : (
        <>
          <div style={{ marginBottom: "30px" }}>
            <div style={{ width: "48px", height: "48px", background: "#f5f3f0", borderRadius: "12px", display: "flex", alignItems: "center", justifyContent: "center", marginBottom: "18px" }}>
              <Phone size={22} color={SUB} />
            </div>
            <h1 style={{ fontSize: "clamp(28px, 3vw, 36px)", fontWeight: 600, color: INK, letterSpacing: "-0.03em", margin: "0 0 8px" }}>
              Forgot your password?
            </h1>
            <p style={{ fontSize: "13.5px", color: SUB, margin: 0 }}>
              Enter your registered phone number and we'll send a reset link to your email address.
            </p>
          </div>

          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
            {error && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "11px 14px", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "10px" }}>
                <AlertCircle size={15} color="#b91c1c" />
                <span style={{ fontSize: "12px", color: "#991b1b" }}>{error}</span>
              </div>
            )}

            <div>
              <label style={{ fontSize: "10px", fontWeight: 700, color: SUB, letterSpacing: "0.09em", marginBottom: "8px", display: "block", textTransform: "uppercase" }}>
                Phone number
              </label>
              <div style={{ display: "flex", gap: "8px" }}>
                <div style={{ padding: "13px 16px", border: `1px solid ${FIELD}`, borderRadius: "10px", fontSize: "14px", color: SUB, background: "#faf9f7", fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0 }}>
                  +91
                </div>
                <input
                  type="tel"
                  placeholder="98765 43210"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  required
                  autoFocus
                  maxLength={11}
                  style={{ ...inputStyle, flex: 1 }}
                  onFocus={(e) => (e.currentTarget.style.borderColor = INK)}
                  onBlur={(e) => (e.currentTarget.style.borderColor = FIELD)}
                />
              </div>
              <p style={{ fontSize: "11px", color: SUB, marginTop: "6px" }}>
                The reset link will be sent to the email address linked to this number.
              </p>
            </div>

            <button
              type="submit"
              disabled={busy}
              style={primaryBtn}
              onMouseEnter={(e) => { if (!busy) e.currentTarget.style.opacity = "0.85"; }}
              onMouseLeave={(e) => (e.currentTarget.style.opacity = busy ? "0.7" : "1")}
            >
              {busy ? "Sending…" : "Send reset link"}
            </button>

            <div style={{ textAlign: "center" }}>
              <button
                type="button"
                onClick={() => onNavigate("login")}
                style={{ background: "transparent", border: "none", color: INK, fontWeight: 600, cursor: "pointer", fontSize: "13px", display: "inline-flex", alignItems: "center", gap: "5px" }}
              >
                <ArrowLeft size={13} /> Back to login
              </button>
            </div>
          </form>
        </>
      )}
    </AuthLayout>
  );
}
