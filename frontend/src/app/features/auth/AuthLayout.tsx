import { Car, ArrowLeft } from "lucide-react";

interface AuthLayoutProps {
  children: React.ReactNode;
  onNavigate: (page: string) => void;
  navAction: { label: string; page: string; btnLabel: string };
  /** Which side the car-image visual sits on. Login = "left", signup = "right". */
  visualSide?: "left" | "right";
}

const INK = "#232323";
const SUB = "#685D54";
const LINE = "#E5DED2";

export function AuthLayout({ children, onNavigate, navAction, visualSide = "left" }: AuthLayoutProps) {
  const reversed = visualSide === "right";
  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: reversed ? "row-reverse" : "row", background: "#ffffff", color: INK, fontFamily: "'Inter', system-ui, -apple-system, sans-serif" }}>
      <style>{`
        /* Reserve the scrollbar gutter so the centred form does not shift sideways
           between the short login page (no scrollbar) and the taller signup page. */
        html { scrollbar-gutter: stable; overflow-y: scroll; }
        @media (max-width: 880px) {
          .auth-visual { display: none !important; }
          .auth-form { flex-basis: 100% !important; }
        }
        /* Mirrored entrances: form & visual slide in from opposite edges so login
           and signup feel like a deliberate left/right swap. */
        @keyframes authSlideFromRight { from { opacity: 0; transform: translateX(46px); } to { opacity: 1; transform: none; } }
        @keyframes authSlideFromLeft  { from { opacity: 0; transform: translateX(-46px); } to { opacity: 1; transform: none; } }
        @keyframes visualFromLeft  { from { opacity: 0; transform: translateX(-30px); } to { opacity: 1; transform: none; } }
        @keyframes visualFromRight { from { opacity: 0; transform: translateX(30px); } to { opacity: 1; transform: none; } }
      `}</style>

      {/* ── Visual panel (left for login, right for signup) ── */}
      <div className="auth-visual" style={{ position: "relative", flex: "1 1 48%", background: "#ffffff", overflow: "hidden", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "34px 42px", animation: `${reversed ? "visualFromRight" : "visualFromLeft"} 0.7s cubic-bezier(0.16,1,0.3,1) both`, ...(reversed ? { borderLeft: `1px solid ${LINE}` } : { borderRight: `1px solid ${LINE}` }) }}>
        {/* grid lines */}
        <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 0 }}>
          <div style={{ position: "absolute", top: 0, bottom: 0, left: "50%", width: "1px", background: "rgba(20,20,20,0.05)" }} />
          <div style={{ position: "absolute", left: 0, right: 0, top: "50%", height: "1px", background: "rgba(20,20,20,0.05)" }} />
        </div>

        {/* brand */}
        <button onClick={() => onNavigate("landing")} style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center", gap: "10px", background: "none", border: "none", cursor: "pointer", padding: 0, alignSelf: "flex-start" }}>
          <span style={{ width: "30px", height: "30px", background: "var(--accent, #232323)", borderRadius: "7px", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Car size={17} color="var(--accent-foreground, #ffffff)" />
          </span>
          <span style={{ fontSize: "15px", fontWeight: 700, letterSpacing: "-0.02em" }}>VehicleDamage&thinsp;AI</span>
        </button>

        {/* halo + car */}
        <div style={{ position: "absolute", left: "50%", top: "47%", transform: "translate(-50%,-50%)", width: "70%", height: "60%", zIndex: 0, background: "radial-gradient(closest-side, rgba(20,20,20,0.06), transparent 72%)" }} />
        <img src="/images/damaged-car2.png" alt="" style={{ position: "absolute", left: "50%", top: "47%", transform: "translate(-50%,-50%)", width: "94%", maxHeight: "60%", objectFit: "contain", zIndex: 1 }} />

        {/* ghost wordmark */}
        <div style={{ position: "absolute", zIndex: 1, left: "-1vw", bottom: "16%", fontSize: "clamp(70px, 14vw, 150px)", fontWeight: 800, letterSpacing: "-0.05em", lineHeight: 0.8, color: "rgba(20,20,20,0.05)", whiteSpace: "nowrap", pointerEvents: "none" }}>
          DAMAGE
        </div>

        {/* tagline */}
        <div style={{ position: "relative", zIndex: 2, maxWidth: "440px" }}>
          <div style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontStyle: "italic", fontSize: "clamp(22px, 2.5vw, 32px)", lineHeight: 1.15, letterSpacing: "-0.01em", marginBottom: "16px" }}>
            Be certain —<br />At the speed of a photograph.
          </div>
          <p style={{ fontSize: "11px", fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: SUB, lineHeight: 1.8, margin: 0 }}>
            AI vehicle-damage intelligence — detect, price and verify a claim from a single image.
          </p>
        </div>
      </div>

      {/* ── Form panel (right for login, left for signup) — landing paper tone ── */}
      <div className="auth-form" style={{ flex: "1 1 52%", position: "relative", display: "flex", alignItems: "center", justifyContent: "center", padding: "84px 24px 48px", background: "#FBF7F4" }}>
        {/* top bar */}
        <div style={{ position: "absolute", top: "26px", left: 0, right: 0, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 max(24px, 5%)" }}>
          <button onClick={() => onNavigate("landing")} style={{ display: "inline-flex", alignItems: "center", gap: "6px", background: "none", border: "none", cursor: "pointer", color: SUB, fontSize: "13px", fontWeight: 500 }}
            onMouseEnter={(e) => (e.currentTarget.style.color = INK)} onMouseLeave={(e) => (e.currentTarget.style.color = SUB)}>
            <ArrowLeft size={14} /> Home
          </button>
          <button onClick={() => onNavigate(navAction.page)} style={{ display: "inline-flex", alignItems: "center", gap: "7px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "999px", padding: "9px 17px", fontSize: "12.5px", fontWeight: 600, cursor: "pointer", transition: "opacity 0.15s ease" }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}>
            {navAction.btnLabel}
          </button>
        </div>

        <div style={{ width: "100%", maxWidth: "400px", animation: `${reversed ? "authSlideFromLeft" : "authSlideFromRight"} 0.7s cubic-bezier(0.16,1,0.3,1) both` }}>
          {children}
        </div>
      </div>
    </div>
  );
}
