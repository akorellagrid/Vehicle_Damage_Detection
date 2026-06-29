import { useState } from "react";
import { ArrowLeft, CheckCircle } from "lucide-react";
import { AuthLayout } from "./AuthLayout";

interface ForgotPasswordPageProps {
  onNavigate: (page: string) => void;
}

const INK = "#232323";
const SUB = "#685D54";
const FIELD = "#d9d6cf";

export function ForgotPasswordPage({ onNavigate }: ForgotPasswordPageProps) {
  const [phone, setPhone] = useState("");
  const [sent, setSent] = useState(false);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSent(true);
  }

  const inputStyle: React.CSSProperties = {
    flex: 1, padding: "13px 15px", border: `1px solid ${FIELD}`, borderRadius: "10px",
    fontSize: "14px", color: INK, background: "#ffffff", outline: "none", boxSizing: "border-box", transition: "border-color 0.15s",
  };
  const primaryBtn: React.CSSProperties = {
    width: "100%", padding: "14px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "10px",
    fontSize: "14px", fontWeight: 700, cursor: "pointer", letterSpacing: "0.01em", transition: "opacity 0.15s ease",
  };

  return (
    <AuthLayout onNavigate={onNavigate} navAction={{ label: "Home", page: "signup", btnLabel: "Sign up" }}>
      {sent ? (
        <div style={{ textAlign: "center" }}>
          <div style={{ width: "56px", height: "56px", background: "var(--accent, #232323)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 22px" }}>
            <CheckCircle size={26} color="var(--accent-foreground, #ffffff)" />
          </div>
          <h1 style={{ fontSize: "clamp(26px, 3vw, 32px)", fontWeight: 600, color: INK, marginBottom: "10px", letterSpacing: "-0.03em" }}>
            Reset link sent.
          </h1>
          <p style={{ fontSize: "13.5px", color: SUB, marginBottom: "30px", lineHeight: 1.7 }}>
            We've sent a password reset link to the number ending in{" "}
            <strong style={{ color: INK }}>****{phone.slice(-4) || "0000"}</strong>. Check your messages and follow the instructions.
          </p>
          <button onClick={() => onNavigate("login")} style={primaryBtn}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}>
            Back to login
          </button>
        </div>
      ) : (
        <>
          <div style={{ marginBottom: "30px" }}>
            <h1 style={{ fontSize: "clamp(28px, 3vw, 36px)", fontWeight: 600, color: INK, letterSpacing: "-0.03em", margin: "0 0 8px" }}>
              Reset your password.
            </h1>
            <p style={{ fontSize: "13.5px", color: SUB, margin: 0 }}>Enter your phone number and we'll send you a reset link.</p>
          </div>

          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
            <div>
              <label style={{ fontSize: "10px", fontWeight: 700, color: SUB, letterSpacing: "0.09em", marginBottom: "8px", display: "block", textTransform: "uppercase" }}>
                Phone number
              </label>
              <div style={{ display: "flex", gap: "8px" }}>
                <div style={{ padding: "13px 15px", border: `1px solid ${FIELD}`, borderRadius: "10px", fontSize: "14px", color: INK, background: "#EFE8DC", fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0 }}>+91</div>
                <input type="tel" placeholder="98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} required style={inputStyle}
                  onFocus={(e) => (e.currentTarget.style.borderColor = INK)} onBlur={(e) => (e.currentTarget.style.borderColor = FIELD)} />
              </div>
            </div>

            <button type="submit" style={primaryBtn}
              onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}>
              Send reset link
            </button>

            <div style={{ textAlign: "center" }}>
              <button type="button" onClick={() => onNavigate("login")} style={{ background: "transparent", border: "none", color: INK, fontWeight: 600, cursor: "pointer", fontSize: "13px", display: "inline-flex", alignItems: "center", gap: "5px" }}>
                <ArrowLeft size={13} /> Back to login
              </button>
            </div>
          </form>
        </>
      )}
    </AuthLayout>
  );
}
