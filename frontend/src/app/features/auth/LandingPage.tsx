import { useEffect, useRef, useState } from "react";
import { Car, Plus, ArrowUpRight, Star } from "lucide-react";

interface LandingPageProps {
  onNavigate: (page: string) => void;
}

const showcase = [
  { tag: "For Insurers", title: "Days of review,\ndone in seconds.", desc: "A single photograph becomes a costed, audit-ready assessment — consistent every time, with a decision your adjusters can trust." },
  { tag: "For Fleets", title: "Every vehicle,\nalways in view.", desc: "Keep a real-time read on the condition of an entire portfolio — damage, cost and risk, surfaced the moment a photo lands." },
];

const sections = [
  { no: ".01", title: "Damage Detection", desc: "Neural surface analysis maps every dent, scratch and structural deformation from one image, in under thirty seconds — with a consistency the human eye can't sustain." },
  { no: ".02", title: "Fraud Prevention", desc: "Every claim carries a tamper-evident trail. The system cross-checks the claimant's words against what the image actually shows, and flags the discrepancy before it costs you." },
  { no: ".03", title: "Claims Analytics", desc: "Each assessment becomes signal. Dashboards surface bottlenecks, cost drivers and approval rates across the whole portfolio — clarity, at a glance." },
];

const stats = [
  { num: 80, suffix: "%", label: "Detection accuracy" },
  { prefix: "< ", num: 6, suffix: " min", label: "Per-vehicle assessment" },
  { num: 12, suffix: "×", label: "Faster than manual" },
  { prefix: "$", num: 2.1, decimals: 1, suffix: "M", label: "Fraud prevented / year" },
];

const testimonials = [
  { name: "Priya Sharma", role: "Head of Claims, Axis Insurance", text: "It cut our average claim cycle from eleven days to under eighteen hours. The accuracy is genuinely remarkable." },
  { name: "Marcus Chen", role: "Fleet Operations, LogiCorp", text: "We manage 4,200 vehicles. Nothing else gives us a real-time view of every vehicle's condition like this." },
  { name: "Sandra Okafor", role: "Risk Manager, PrimeAuto", text: "The fraud detection alone paid for the platform in the first quarter. Quietly indispensable." },
];

const INK = "#232323";
const SUB = "#685D54";
const LINE = "#E5DED2";
const PAPER = "#FBF7F4";

// rAF-throttled scroll position
function useScrollY() {
  const [y, setY] = useState(0);
  useEffect(() => {
    let raf = 0;
    const onScroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setY(window.scrollY)); };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); };
  }, []);
  return y;
}

// Reveal-on-scroll: slow, elegant fade + rise + slight blur (Longbow feel)
const EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
function Reveal({ children, delay = 0, y = 40, style }: { children: React.ReactNode; delay?: number; y?: number; style?: React.CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => { if (e.isIntersecting) { setShown(true); io.disconnect(); } }),
      { threshold: 0.12, rootMargin: "0px 0px -10% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} style={{
      ...style,
      opacity: shown ? 1 : 0,
      transform: shown ? "none" : `translateY(${y}px)`,
      filter: shown ? "blur(0px)" : "blur(9px)",
      transition: `opacity 1.05s ${EASE} ${delay}ms, transform 1.05s ${EASE} ${delay}ms, filter 1.05s ${EASE} ${delay}ms`,
      willChange: "opacity, transform, filter",
    }}>
      {children}
    </div>
  );
}

// Count-up number that animates once it scrolls into view
function CountStat({ num, prefix = "", suffix = "", decimals = 0 }: { num: number; prefix?: string; suffix?: string; decimals?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setN(num); return; }
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        io.disconnect();
        const start = performance.now(), dur = 1400;
        const tick = (t: number) => {
          const p = Math.min(1, (t - start) / dur);
          setN(num * (1 - Math.pow(1 - p, 3)));
          if (p < 1) requestAnimationFrame(tick); else setN(num);
        };
        requestAnimationFrame(tick);
      }
    }, { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, [num]);
  return <span ref={ref}>{prefix}{decimals ? n.toFixed(decimals) : Math.round(n)}{suffix}</span>;
}

export function LandingPage({ onNavigate }: LandingPageProps) {
  const scrollY = useScrollY();
  const maxW = "1200px";

  // Hero choreography
  const heroFade = Math.max(0, 1 - scrollY / 560);          // text fades as you leave
  const heroRise = -Math.min(scrollY * 0.16, 90);            // text drifts up
  const carVis = Math.max(0, Math.min(1, 1 - scrollY / 460)); // car hides on scroll (reversible)

  return (
    <div style={{ minHeight: "100vh", background: PAPER, color: INK, fontFamily: "'Inter', system-ui, -apple-system, sans-serif", overflowX: "hidden" }}>
      <style>{`
        @keyframes lpIn { from { opacity: 0; transform: translateY(28px); filter: blur(9px); } to { opacity: 1; transform: none; filter: blur(0); } }
        @keyframes lpCue { 0%,100% { transform: translateY(0); opacity: 0.7; } 50% { transform: translateY(6px); opacity: 1; } }
        @keyframes carIn { from { opacity: 0; transform: translateY(44px) scale(0.95); filter: blur(12px); } to { opacity: 1; transform: none; filter: blur(0); } }
      `}</style>

      {/* ── Nav: centered floating pill (Longbow-style) ── */}
      <nav style={{ position: "fixed", top: "18px", left: 0, right: 0, zIndex: 50, display: "flex", justifyContent: "center", padding: "0 16px", pointerEvents: "none" }}>
        <div style={{
          pointerEvents: "auto", display: "flex", alignItems: "center", gap: "20px",
          padding: "9px 9px 9px 18px", borderRadius: "999px",
          background: "rgba(255,255,255,0.72)", backdropFilter: "blur(16px) saturate(1.2)",
          border: "1px solid rgba(20,20,20,0.08)", boxShadow: "0 8px 28px rgba(20,20,20,0.1)",
          maxWidth: "calc(100vw - 32px)",
        }}>
          {/* brand */}
          <button onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} style={{ display: "flex", alignItems: "center", gap: "9px", background: "none", border: "none", cursor: "pointer", padding: 0 }}>
            <span style={{ width: "26px", height: "26px", background: "var(--accent, #232323)", borderRadius: "7px", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Car size={15} color="#ffffff" />
            </span>
            <span style={{ fontSize: "14px", fontWeight: 700, letterSpacing: "-0.02em", color: INK, whiteSpace: "nowrap" }}>VehicleDamage&thinsp;AI</span>
          </button>

          <span style={{ width: "1px", height: "20px", background: "rgba(20,20,20,0.1)" }} />

          {/* Login */}
          <button onClick={() => onNavigate("login")} style={navLink}
            onMouseEnter={(e) => (e.currentTarget.style.color = INK)} onMouseLeave={(e) => (e.currentTarget.style.color = SUB)}>Login</button>

          {/* Get started (primary) */}
          <button onClick={() => onNavigate("signup")} style={blackPill}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}>
            Get started <Plus size={14} />
          </button>
        </div>
      </nav>

      {/* ── Hero: white studio, car to the side, giant wordmark (Longbow) ── */}
      <section style={{ position: "relative", height: "100vh", minHeight: "660px", overflow: "hidden", background: "#ffffff" }}>
        {/* faint grid lines */}
        <div style={{ position: "absolute", inset: 0, zIndex: 0, pointerEvents: "none" }}>
          {["50%"].map((l) => <div key={l} style={{ position: "absolute", top: 0, bottom: 0, left: l, width: "1px", background: "rgba(20,20,20,0.05)" }} />)}
          <div style={{ position: "absolute", left: 0, right: 0, top: "50%", height: "1px", background: "rgba(20,20,20,0.05)" }} />
        </div>

        {/* soft halo so the car lifts off the white (fades out with the car) */}
        <div style={{ position: "absolute", right: "-4%", top: "50%", transform: "translateY(-50%)", width: "60vw", height: "78vh", zIndex: 0, pointerEvents: "none", background: "radial-gradient(closest-side, rgba(20,20,20,0.07), rgba(20,20,20,0) 72%)", opacity: carVis }} />

        {/* car to the right — entrance on load, hides as you scroll (reversible, live) */}
        <div style={{ position: "absolute", right: "2%", top: "50%", transform: "translateY(-50%)", zIndex: 1, width: "min(960px, 67vw)", maxWidth: "960px", pointerEvents: "none" }}>
          <div style={{ animation: `carIn 1.2s ${EASE} both`, animationDelay: "0.12s" }}>
            <img
              src="/images/damaged-car2.png"
              alt="Real vehicle with AI-detected damage"
              style={{
                width: "100%", height: "auto", maxHeight: "86vh", objectFit: "contain", display: "block",
                opacity: carVis,
                transform: `translateY(${-(1 - carVis) * 48}px) scale(${0.9 + carVis * 0.1})`,
                willChange: "opacity, transform",
              }}
            />
          </div>
        </div>

        {/* giant ghost wordmark, bleeding off the bottom-left */}
        <div style={{ position: "absolute", zIndex: 1, left: "-1.6vw", bottom: "4vh", fontSize: "clamp(110px, 20vw, 290px)", fontWeight: 800, letterSpacing: "-0.05em", lineHeight: 0.8, color: "rgba(20,20,20,0.05)", whiteSpace: "nowrap", pointerEvents: "none", opacity: heroFade }}>
          DAMAGE
        </div>

        {/* left content column */}
        <div style={{
          position: "absolute", zIndex: 2, left: "max(24px, 5vw)", top: "50%", transform: `translateY(calc(-50% + ${heroRise}px))`,
          maxWidth: "min(86vw, 430px)", textAlign: "left", opacity: heroFade,
        }}>
          <div style={{ display: "inline-flex", alignItems: "center", gap: "7px", padding: "5px 12px", border: "1px solid rgba(20,20,20,0.22)", borderRadius: "999px", fontSize: "10.5px", fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", marginBottom: "24px", animation: `lpIn 0.9s ${EASE} both` }}>
            <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: "var(--accent, #232323)" }} /> VehicleDamage · AI
          </div>
          <h1 style={{
            fontFamily: "Georgia, 'Times New Roman', serif", fontStyle: "italic", fontWeight: 500,
            fontSize: "clamp(32px, 4vw, 56px)", lineHeight: 1.08, letterSpacing: "-0.01em", margin: 0, color: INK,
            animation: `lpIn 1s ${EASE} both`, animationDelay: "0.1s",
          }}>
            Be certain —<br />At The Speed Of<br />A Photograph
          </h1>
          <p style={{ fontSize: "11.5px", fontWeight: 600, lineHeight: 1.85, letterSpacing: "0.06em", textTransform: "uppercase", color: "#3a3a36", margin: "24px 0 0", animation: `lpIn 1s ${EASE} both`, animationDelay: "0.2s" }}>
            AI vehicle-damage intelligence that turns one photograph into a costed, audit-ready claim — detecting damage, pricing repair and flagging fraud in seconds.
          </p>
          <div style={{ display: "flex", gap: "10px", marginTop: "28px", animation: `lpIn 1s ${EASE} both`, animationDelay: "0.3s" }}>
            <button onClick={() => onNavigate("signup")} style={{ ...blackPill, padding: "13px 22px" }}
              onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}>
              Start free <Plus size={14} />
            </button>
            <button onClick={() => onNavigate("login")} style={{ ...ghostPill, padding: "13px 22px", fontSize: "13px" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = INK; e.currentTarget.style.color = "#fff"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = INK; }}>
              Sign in
            </button>
          </div>
        </div>

        {/* scroll cue */}
        <div style={{ position: "absolute", zIndex: 2, bottom: "24px", left: "50%", transform: "translateX(-50%)", display: "flex", flexDirection: "column", alignItems: "center", gap: "6px", color: "#3a3a34", opacity: heroFade }}>
          <span style={{ fontSize: "10px", letterSpacing: "0.22em", textTransform: "uppercase" }}>Scroll</span>
          <span style={{ width: "1px", height: "26px", background: `linear-gradient(${INK}, transparent)`, animation: "lpCue 1.8s ease-in-out infinite" }} />
        </div>
      </section>

      {/* ── Black vision block (dramatic editorial) ── */}
      <section style={{ background: "#0c0c0c", color: "#ffffff", position: "relative", zIndex: 3, overflow: "hidden" }}>
        <div style={{ maxWidth: "1320px", margin: "0 auto", padding: "max(110px, 18vh) max(24px, 4vw)", textAlign: "center" }}>
          <Reveal>
            <div style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontStyle: "italic", fontSize: "clamp(15px, 1.6vw, 20px)", color: "rgba(255,255,255,0.6)", marginBottom: "30px" }}>
              — our conviction —
            </div>
            <h2 style={{ fontSize: "clamp(44px, 9.5vw, 150px)", fontWeight: 800, lineHeight: 0.92, letterSpacing: "-0.035em", margin: 0, textTransform: "uppercase" }}>
              See clearly.<br />Settle fairly.
            </h2>
            <p style={{ fontSize: "13px", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "rgba(255,255,255,0.55)", maxWidth: "60ch", margin: "36px auto 0", lineHeight: 1.8 }}>
              Built so no honest claim waits on a queue, and no fabricated one slips through — the camera sees, the model reasons, the decision holds.
            </p>
          </Reveal>
        </div>
      </section>

      {/* ── Two showcase cards ── */}
      <section style={{ maxWidth: maxW, margin: "0 auto", padding: "max(72px, 10vh) max(24px, 4vw) 0", position: "relative", zIndex: 3 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "1px", background: LINE, border: `1px solid ${LINE}`, borderRadius: "20px", overflow: "hidden" }}>
          {showcase.map((c, i) => (
            <Reveal key={c.tag} delay={i * 100} style={{ background: "#ffffff" }}>
              <div style={{ padding: "max(36px, 4vw)", display: "flex", flexDirection: "column", minHeight: "300px" }}>
                <div style={{ fontSize: "12px", fontWeight: 600, letterSpacing: "0.14em", color: SUB, textTransform: "uppercase" }}>{c.tag}</div>
                <h3 style={{ fontSize: "clamp(26px, 3vw, 38px)", fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.05, margin: "20px 0 0", whiteSpace: "pre-line" }}>{c.title}</h3>
                <p style={{ fontSize: "15px", lineHeight: 1.65, color: SUB, margin: "16px 0 0", maxWidth: "42ch" }}>{c.desc}</p>
                <button onClick={() => onNavigate("signup")} style={{ ...textLink, marginTop: "auto", paddingTop: "28px" }}
                  onMouseEnter={(e) => (e.currentTarget.style.gap = "11px")} onMouseLeave={(e) => (e.currentTarget.style.gap = "7px")}>
                  Explore <Plus size={15} />
                </button>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ── Numbered philosophy ── */}
      <section style={{ maxWidth: maxW, margin: "0 auto", padding: "max(72px, 10vh) max(24px, 4vw)", position: "relative", zIndex: 3 }}>
        <Reveal>
          <h2 style={{ fontSize: "clamp(26px, 3.6vw, 42px)", fontWeight: 600, letterSpacing: "-0.03em", maxWidth: "18ch", margin: "0 0 36px", lineHeight: 1.08 }}>
            Three capabilities, one continuous pipeline.
          </h2>
        </Reveal>
        {sections.map((s, i) => (
          <Reveal key={s.no} delay={i * 80}>
            <div style={{ display: "grid", gridTemplateColumns: "90px 1fr", gap: "max(24px, 4vw)", padding: "40px 0", borderTop: `1px solid ${LINE}`, alignItems: "start" }}>
              <div style={{ fontSize: "15px", fontWeight: 600, color: SUB, paddingTop: "6px" }}>{s.no}</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1.1fr", gap: "max(20px, 3vw)", alignItems: "start" }}>
                <h3 style={{ fontSize: "clamp(22px, 2.6vw, 32px)", fontWeight: 600, letterSpacing: "-0.02em", margin: 0, lineHeight: 1.08 }}>{s.title}</h3>
                <div>
                  <p style={{ fontSize: "16px", lineHeight: 1.7, color: SUB, margin: 0 }}>{s.desc}</p>
                  <button onClick={() => onNavigate("signup")} style={{ ...textLink, marginTop: "16px" }}
                    onMouseEnter={(e) => (e.currentTarget.style.gap = "11px")} onMouseLeave={(e) => (e.currentTarget.style.gap = "6px")}>
                    Learn more <ArrowUpRight size={15} />
                  </button>
                </div>
              </div>
            </div>
          </Reveal>
        ))}
      </section>

      {/* ── Stats band ── */}
      <section style={{ borderTop: `1px solid ${LINE}`, borderBottom: `1px solid ${LINE}`, background: "#ffffff", position: "relative", zIndex: 3 }}>
        <div style={{ maxWidth: maxW, margin: "0 auto", padding: "0 max(24px, 4vw)", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
          {stats.map((s, i) => (
            <Reveal key={s.label} delay={i * 90}>
              <div style={{ padding: "48px 8px", borderLeft: i === 0 ? "none" : `1px solid ${LINE}` }}>
                <div style={{ fontSize: "clamp(32px, 4vw, 48px)", fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1 }}>
                  <CountStat num={s.num} prefix={s.prefix} suffix={s.suffix} decimals={s.decimals} />
                </div>
                <div style={{ fontSize: "13px", color: SUB, marginTop: "10px" }}>{s.label}</div>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ── Testimonials ── */}
      <section style={{ maxWidth: maxW, margin: "0 auto", padding: "max(64px, 8vh) max(24px, 4vw)", position: "relative", zIndex: 3 }}>
        <Reveal>
          <div style={{ fontSize: "12px", fontWeight: 600, letterSpacing: "0.18em", color: SUB, textTransform: "uppercase", marginBottom: "40px" }}>Trusted by claims teams</div>
        </Reveal>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
          {testimonials.map((t, i) => (
            <Reveal key={t.name} delay={i * 100}>
              <div style={{ padding: i === 0 ? "0 28px 0 0" : "0 28px", borderLeft: i === 0 ? "none" : `1px solid ${LINE}` }}>
                <div style={{ display: "flex", gap: "3px", marginBottom: "16px" }}>
                  {Array.from({ length: 5 }).map((_, k) => <Star key={k} size={13} color={INK} fill={INK} />)}
                </div>
                <p style={{ fontSize: "17px", lineHeight: 1.6, letterSpacing: "-0.01em", margin: "0 0 20px" }}>“{t.text}”</p>
                <div style={{ fontSize: "13px", fontWeight: 600 }}>{t.name}</div>
                <div style={{ fontSize: "12px", color: SUB }}>{t.role}</div>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ── Closing CTA ── */}
      <section style={{ maxWidth: maxW, margin: "0 auto", padding: "max(72px, 10vh) max(24px, 4vw)", textAlign: "center", position: "relative", zIndex: 3 }}>
        <Reveal>
          <h2 style={{ fontSize: "clamp(34px, 6vw, 68px)", fontWeight: 600, letterSpacing: "-0.04em", lineHeight: 1.02, margin: "0 0 28px" }}>
            Ready to transform<br />your claims workflow?
          </h2>
          <button onClick={() => onNavigate("signup")} style={{ ...blackPill, padding: "16px 30px", fontSize: "15px" }}
            onMouseEnter={(e) => (e.currentTarget.style.opacity = "0.85")} onMouseLeave={(e) => (e.currentTarget.style.opacity = "1")}>
            Get started free <Plus size={16} />
          </button>
          <div style={{ marginTop: "18px", fontSize: "12px", color: SUB }}>No credit card required · 14-day free trial</div>
        </Reveal>
      </section>

      {/* ── Footer ── */}
      <footer style={{ borderTop: `1px solid ${LINE}`, background: "#ffffff", position: "relative", zIndex: 3 }}>
        <div style={{ maxWidth: maxW, margin: "0 auto", padding: "40px max(24px, 4vw)", display: "flex", flexWrap: "wrap", gap: "20px", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div style={{ width: "26px", height: "26px", background: "var(--accent, #232323)", borderRadius: "6px", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <Car size={15} color="#ffffff" />
            </div>
            <span style={{ fontSize: "13px", fontWeight: 600 }}>VehicleDamage AI</span>
          </div>
          <div style={{ display: "flex", gap: "26px" }}>
            {["Privacy", "Terms", "Security", "Contact"].map((l) => (
              <button key={l} style={{ ...navLink, fontSize: "12px" }} onMouseEnter={(e) => (e.currentTarget.style.color = INK)} onMouseLeave={(e) => (e.currentTarget.style.color = SUB)}>{l}</button>
            ))}
          </div>
          <span style={{ fontSize: "12px", color: SUB }}>© {new Date().getFullYear()} VehicleDamage AI</span>
        </div>
      </footer>
    </div>
  );
}

// ── Shared styles ────────────────────────────────────────────────────────────
const navLink: React.CSSProperties = {
  background: "none", border: "none", cursor: "pointer", color: SUB,
  fontSize: "13px", fontWeight: 500, fontFamily: "inherit", letterSpacing: "-0.01em",
  transition: "color 0.15s ease",
};
const blackPill: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: "7px",
  background: "var(--accent, #232323)", color: "#ffffff", border: "none", borderRadius: "999px",
  padding: "10px 18px", fontSize: "13px", fontWeight: 600, cursor: "pointer",
  fontFamily: "inherit", letterSpacing: "-0.01em", transition: "opacity 0.15s ease",
};
const ghostPill: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: "7px",
  background: "transparent", color: INK, border: `1px solid ${INK}`, borderRadius: "999px",
  padding: "15px 28px", fontSize: "14px", fontWeight: 600, cursor: "pointer",
  fontFamily: "inherit", letterSpacing: "-0.01em", transition: "all 0.15s ease",
};
const textLink: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: "7px",
  background: "none", border: "none", cursor: "pointer", color: INK,
  fontSize: "13px", fontWeight: 600, fontFamily: "inherit", padding: 0,
  transition: "gap 0.15s ease",
};
