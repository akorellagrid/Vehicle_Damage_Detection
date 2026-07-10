import { Fragment as Frag, useEffect, useRef, useState } from "react";
import { Car, Plus, ArrowRight, Trash2, Check, FileDown, Camera } from "lucide-react";
import type { VehicleRegistration, VehicleStatus } from "../../types/vehicle";
import { formatCostRange } from "../../lib/api";
import { getClaims, subscribeClaims, relativeTime, type Claim } from "../../lib/claimsStore";
import { resetInspection } from "../../lib/inspectionStore";
import { deleteVehicle, getVehicles, subscribeVehicles } from "../../lib/vehiclesStore";
import { exportReportPdf } from "../../lib/reportExport";
import { AnnotatedImage } from "../inspections/AnnotatedImage";
import { toast } from "../../lib/toast";

const INK = "#232323";
const SUB = "#685D54";
const FAINT = "#A39382";
const LINE = "#E5DED2";
const SOFT = "#EFE8DC";
const GREEN = "#16a34a", AMBER = "#ea8a16", RED = "#dc2626";

const statusDot: Record<VehicleStatus, string> = {
  active: GREEN, inactive: "#A39382", maintenance: AMBER, pending: AMBER,
};

const SEVMAP: Record<string, { r: number; c: string; label: string; frac: number }> = {
  Minor: { r: 1, c: GREEN, label: "Minor", frac: 0.34 },
  Moderate: { r: 2, c: AMBER, label: "Moderate", frac: 0.66 },
  Severe: { r: 3, c: RED, label: "Severe", frac: 1 },
};

interface DashboardPageProps {
  onNavigate: (page: string) => void;
  activeVehicle: VehicleRegistration | null;
  onSelectVehicle?: (v: VehicleRegistration) => void;
}

export function DashboardPage({ onNavigate, activeVehicle, onSelectVehicle }: DashboardPageProps) {
  const [confirming, setConfirming] = useState(false);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [vehicles, setVehicles] = useState<VehicleRegistration[]>(getVehicles());
  const [revealRef, revealed] = useInView<HTMLDivElement>();
  useEffect(() => {
    const load = () => setClaims(getClaims());
    load();
    return subscribeClaims(load);
  }, []);
  useEffect(() => {
    const load = () => setVehicles(getVehicles());
    load();
    return subscribeVehicles(load);
  }, []);

  if (!activeVehicle) {
    return (
      <div style={{ padding: "24px", display: "flex", alignItems: "center", justifyContent: "center", minHeight: "70vh" }}>
        <div style={{ textAlign: "center", maxWidth: "420px" }}>
          <div style={{ width: "60px", height: "60px", background: SOFT, borderRadius: "16px", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 18px" }}>
            <Car size={26} color={SUB} />
          </div>
          <h2 style={{ fontSize: "clamp(22px, 3vw, 30px)", fontWeight: 600, color: INK, letterSpacing: "-0.03em", marginBottom: "8px" }}>No vehicle selected.</h2>
          <p style={{ fontSize: "13.5px", color: SUB, marginBottom: "22px", lineHeight: 1.6 }}>
            Choose a vehicle from the selector at the bottom-left of the sidebar, or register a new one to begin.
          </p>
          <button onClick={() => onNavigate("register")} style={blackBtn} onMouseEnter={lift} onMouseLeave={drop}>
            Register a vehicle <Plus size={15} />
          </button>
        </div>
      </div>
    );
  }

  const v = activeVehicle;
  const make = titleCase(v.make);
  const model = titleCase(v.model);
  const now = new Date();
  const today = now.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const hr = now.getHours();
  const greeting = hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening";
  const startInspection = () => { resetInspection(v); onNavigate("inspections"); };

  const claimsByVehicle = (id: string) => claims.filter((c) => c.vehicleId === id).length;

  // ── Latest assessment (for the interactive showcase) ──
  const vClaims = claims.filter((c) => c.vehicleId === v.id);
  const latest = vClaims[0] ?? null;
  const sev = latest
    ? latest.findings.reduce((m, f) => { const s = SEVMAP[f.severity]; return s && s.r > m.r ? s : m; }, { r: 0, c: "#A39382", label: "Healthy", frac: 0.08 })
    : null;
  const parts = latest ? Array.from(new Set(latest.findings.map((f) => f.area))) : [];
  const effort = sev ? (sev.r >= 3 ? "Heavy" : sev.r === 2 ? "Moderate" : sev.r === 1 ? "Light" : "None") : "None";
  const aiConf = latest
    ? (() => { const s = latest.findings.filter((f) => f.confidence > 0); return s.length ? Math.round(s.reduce((a, f) => a + f.confidence, 0) / s.length) : 0; })()
    : 0;
  const beforeImg = latest?.thumbnail ?? "";
  const afterImg = latest ? (latest.mergedThumbnail || latest.maskThumbnail || "") : "";

  // Repair journey steps (reflect the claim's real status)
  const decided = latest ? latest.status !== "pending-review" : false;
  const journey = latest
    ? ["Uploaded", "AI detected", "Cost estimated", decided ? (latest.status === "auto-approved" ? "Approved" : "Cleared") : "In review"]
    : [];
  const lastDone = decided ? 3 : 2; // "In review" is the current (not-yet-done) step

  const details: { label: string; value: string }[] = [
    { label: "License plate", value: v.licenseplate || "—" },
    { label: "Registration no.", value: v.registrationNumber || "—" },
    { label: "VIN", value: v.vin || "—" },
    { label: "Colour", value: v.color || "—" },
    { label: "Mileage", value: v.mileage ? `${v.mileage.toLocaleString()} mi` : "—" },
    { label: "Owner", value: v.ownerName || "—" },
    { label: "Insurer", value: v.insuranceProvider || "—" },
    { label: "Policy no.", value: v.insurancePolicyNumber || "—" },
  ];

  return (
    <div style={{ padding: "max(32px, 3.4vw)", maxWidth: "1180px" }}>
      <style>{`
        @keyframes dIn { from { opacity: 0; transform: translateY(18px); } to { opacity: 1; transform: none; } }
        @keyframes dBlurIn { from { opacity: 0; transform: translateY(22px); filter: blur(6px); } to { opacity: 1; transform: none; filter: blur(0); } }
        @keyframes dImgIn { from { opacity: 0; transform: scale(1.08); } to { opacity: 1; transform: scale(1); } }
        @keyframes dLine { from { transform: scaleX(0); } to { transform: scaleX(1); } }
        @keyframes dRow { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
        .dash-imgwrap { overflow: hidden; border-radius: 22px; }
        .dash-imgwrap img { transition: transform 0.8s cubic-bezier(0.16,1,0.3,1); }
        .dash-imgwrap:hover img { transform: scale(1.05); }
        .dash-rule { transform-origin: left; animation: dLine 0.8s cubic-bezier(0.16,1,0.3,1) 0.3s both; }
        .dash-row { animation: dRow 0.5s cubic-bezier(0.16,1,0.3,1) both; }
        @keyframes liveDot { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(0.7); } }
        .dash-shot { transition: box-shadow 0.32s cubic-bezier(0.16,1,0.3,1), transform 0.32s cubic-bezier(0.16,1,0.3,1); }
        .dash-shot:hover { box-shadow: 0 16px 38px rgba(20,20,20,0.16); transform: translateY(-3px); }
        .dash-shot img { transition: transform 0.6s cubic-bezier(0.16,1,0.3,1); }
        .dash-shot:hover img { transform: scale(1.04); }
        @media (max-width: 880px) { .dash-show { grid-template-columns: 1fr !important; } }
        @media (max-width: 520px) { .dash-compare { grid-template-columns: 1fr !important; } }
      `}</style>

      {/* Masthead */}
      <div style={{ animation: "dBlurIn 0.8s cubic-bezier(0.16,1,0.3,1) both", marginBottom: "44px" }}>
        <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.18em", textTransform: "uppercase", color: FAINT, marginBottom: "16px" }}>Dashboard</div>
        <h1 style={{ fontSize: "clamp(40px, 6.4vw, 84px)", fontWeight: 600, letterSpacing: "-0.05em", color: INK, margin: 0, lineHeight: 0.92 }}>
          {greeting}<span style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontWeight: 500 }}>.</span>
        </h1>
        <p style={{ fontSize: "16px", color: SUB, margin: "20px 0 0", maxWidth: "540px", lineHeight: 1.6 }}>
          Track condition, claims and repair costs across your fleet — assessed by AI from a single <span style={{ fontFamily: "Georgia, serif", fontStyle: "italic", color: INK }}>photograph</span>.
        </p>
      </div>

      {/* Eyebrow + compact vehicle switcher */}
      <div style={{ animation: "dIn 0.5s cubic-bezier(0.16,1,0.3,1) 0.08s both", display: "flex", alignItems: "center", gap: "12px", marginBottom: "32px" }}>
        <span style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.18em", textTransform: "uppercase", color: SUB }}>Your Vehicle</span>
        <span className="dash-rule" style={{ flex: 1, height: "1px", background: LINE }} />
        {vehicles.length > 1 ? (
          <div style={{ position: "relative" }}>
            <select value={v.id} aria-label="Switch vehicle"
              onChange={(e) => { const veh = vehicles.find((x) => x.id === e.target.value); if (veh) onSelectVehicle?.(veh); }}
              style={{ appearance: "none", WebkitAppearance: "none", background: "#fff", border: `1px solid ${LINE}`, borderRadius: "999px", padding: "7px 30px 7px 14px", fontSize: "12px", fontWeight: 600, color: INK, cursor: "pointer", outline: "none" }}>
              {vehicles.map((veh) => <option key={veh.id} value={veh.id}>{titleCase(veh.make)} {titleCase(veh.model)} · {claimsByVehicle(veh.id)} claims</option>)}
            </select>
            <ArrowRight size={12} color={SUB} style={{ position: "absolute", right: "12px", top: "50%", transform: "translateY(-50%) rotate(90deg)", pointerEvents: "none" }} />
          </div>
        ) : (
          <span style={{ fontSize: "11px", fontWeight: 600, letterSpacing: "0.04em", color: FAINT }}>{today}</span>
        )}
      </div>

      {/* Showcase: car image + details */}
      <div className="dash-show" style={{ display: "grid", gridTemplateColumns: "1.05fr 1fr", gap: "clamp(28px, 4vw, 64px)", alignItems: "center", animation: "dIn 0.6s cubic-bezier(0.16,1,0.3,1) 0.05s both" }}>
        {/* Car image */}
        {v.carImage ? (
          <div className="dash-imgwrap" style={{ border: `1px solid ${LINE}`, animation: "dImgIn 0.9s cubic-bezier(0.16,1,0.3,1) 0.1s both" }}>
            <img src={v.carImage} alt={`${v.make} ${v.model}`}
              style={{ width: "100%", aspectRatio: "16 / 11", objectFit: "cover", display: "block" }} />
          </div>
        ) : (
          <div style={{ width: "100%", aspectRatio: "16 / 11", borderRadius: "22px", background: SOFT, border: `1px solid ${LINE}`, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "12px", color: FAINT }}>
            <Car size={56} strokeWidth={1} />
            <span style={{ fontSize: "12px", fontWeight: 600 }}>No photo on file</span>
            <button onClick={() => onNavigate("register")} style={{ ...ghostBtn, padding: "9px 16px", fontSize: "12px" }}>Add a vehicle photo</button>
          </div>
        )}

        {/* Details */}
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px" }}>
            <span style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.14em", textTransform: "uppercase", color: SUB }}>Registered vehicle</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "11px", fontWeight: 700, color: SUB, textTransform: "capitalize" }}>
              <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: statusDot[v.status] }} /> {v.status}
            </span>
          </div>

          <h1 style={{ fontSize: "clamp(30px, 4vw, 48px)", fontWeight: 600, letterSpacing: "-0.04em", color: INK, margin: 0, lineHeight: 0.98 }}>
            {make} <span style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontWeight: 500 }}>{model}</span>
          </h1>
          <div style={{ fontSize: "15px", color: SUB, marginTop: "8px" }}>{v.year}</div>

          {/* Details grid (hairline separated, no cards) */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0", marginTop: "28px", borderTop: `1px solid ${LINE}` }}>
            {details.map((d, i) => (
              <div key={d.label} className="dash-row" style={{ padding: "14px 0", borderBottom: `1px solid ${LINE}`, borderLeft: i % 2 === 1 ? `1px solid ${LINE}` : "none", paddingLeft: i % 2 === 1 ? "20px" : "0", animationDelay: `${0.3 + i * 0.06}s` }}>
                <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: SUB }}>{d.label}</div>
                <div style={{ fontSize: "14px", color: INK, fontWeight: 500, marginTop: "4px", wordBreak: "break-word" }}>{d.value}</div>
              </div>
            ))}
          </div>

          <div style={{ marginTop: "28px", display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "center" }}>
            <button onClick={startInspection} style={blackBtn} onMouseEnter={lift} onMouseLeave={drop}>
              Start inspection <Plus size={15} />
            </button>
            <button onClick={() => onNavigate("claims")} style={ghostBtn} onMouseEnter={(e) => (e.currentTarget.style.background = SOFT)} onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
              View claims <ArrowRight size={15} />
            </button>
            {!confirming ? (
              <button onClick={() => setConfirming(true)}
                style={{ display: "inline-flex", alignItems: "center", gap: "7px", background: "transparent", color: SUB, border: "none", borderRadius: "999px", padding: "13px 14px", fontSize: "13px", fontWeight: 600, cursor: "pointer", transition: "color 0.15s ease" }}
                onMouseEnter={(e) => (e.currentTarget.style.color = "#dc2626")} onMouseLeave={(e) => (e.currentTarget.style.color = SUB)}>
                <Trash2 size={15} /> Remove vehicle
              </button>
            ) : (
              <span style={{ display: "inline-flex", alignItems: "center", gap: "10px", fontSize: "13px", color: INK }}>
                <span style={{ color: SUB }}>Remove this vehicle?</span>
                <button onClick={() => { const name = `${make} ${model}`; deleteVehicle(v.id); setConfirming(false); toast(`${name} removed`); }}
                  style={{ background: "#dc2626", color: "#ffffff", border: "none", borderRadius: "999px", padding: "9px 16px", fontSize: "12.5px", fontWeight: 600, cursor: "pointer" }}>
                  Yes, remove
                </button>
                <button onClick={() => setConfirming(false)}
                  style={{ background: "transparent", color: SUB, border: "none", padding: "9px 6px", fontSize: "12.5px", fontWeight: 600, cursor: "pointer" }}>
                  Cancel
                </button>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* ── Latest assessment: before/after + AI compass ── */}
      {latest && sev && (
        <section ref={revealRef} style={{ marginTop: "64px", opacity: revealed ? 1 : 0, transform: revealed ? "none" : "translateY(28px)", transition: "opacity 0.7s cubic-bezier(0.16,1,0.3,1), transform 0.7s cubic-bezier(0.16,1,0.3,1)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "26px" }}>
            <span style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.18em", textTransform: "uppercase", color: SUB }}>Latest Assessment</span>
            <span style={{ flex: 1, height: "1px", background: LINE, transformOrigin: "left", transform: revealed ? "scaleX(1)" : "scaleX(0)", transition: "transform 0.8s cubic-bezier(0.16,1,0.3,1) 0.15s" }} />
            <span style={{ fontSize: "11px", fontWeight: 600, color: FAINT }}>{relativeTime(latest.createdAt)}</span>
          </div>

          <div className="dash-show" style={{ display: "grid", gridTemplateColumns: "1.55fr 1fr", gap: "clamp(28px, 4vw, 56px)", alignItems: "center" }}>
            {/* Original vs AI-detected — two images side by side */}
            <div className="dash-compare" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              {[
                { label: "ORIGINAL", dark: false, cap: "Uploaded photo", dets: [] as typeof latest.detections },
                { label: "AI DETECTED", dark: true, cap: `${latest.detections.length} ${latest.detections.length === 1 ? "region" : "regions"} marked`, dets: latest.detections },
              ].map((im, i) => (
                <figure key={im.label} style={{ margin: 0, opacity: revealed ? 1 : 0, transform: revealed ? "none" : "translateY(18px) scale(0.97)", transition: `opacity 0.6s cubic-bezier(0.16,1,0.3,1) ${0.15 + i * 0.13}s, transform 0.6s cubic-bezier(0.16,1,0.3,1) ${0.15 + i * 0.13}s` }}>
                  <div className="dash-shot" style={{ position: "relative", borderRadius: "16px", overflow: "hidden", border: `1px solid ${LINE}`, background: "#0a0f14" }}>
                    <AnnotatedImage src={beforeImg} detections={im.dets} naturalSize={latest.imgW && latest.imgH ? { w: latest.imgW, h: latest.imgH } : undefined} hideLabels />
                    <span style={{ position: "absolute", top: "10px", left: "10px", zIndex: 2, background: im.dark ? "rgba(20,20,20,0.82)" : "rgba(255,255,255,0.92)", color: im.dark ? "#fff" : "#232323", fontSize: "9px", fontWeight: 700, letterSpacing: "0.05em", padding: "4px 9px", borderRadius: "999px" }}>{im.label}</span>
                  </div>
                  <figcaption style={{ fontSize: "11px", color: SUB, marginTop: "8px", textAlign: "center" }}>{im.cap}</figcaption>
                </figure>
              ))}
            </div>

            {/* AI Damage Compass + story */}
            <div style={{ opacity: revealed ? 1 : 0, transform: revealed ? "none" : "translateY(18px)", transition: "opacity 0.7s cubic-bezier(0.16,1,0.3,1) 0.32s, transform 0.7s cubic-bezier(0.16,1,0.3,1) 0.32s" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "22px", marginBottom: "22px" }}>
                <Compass color={sev.c} frac={sev.frac} label={sev.label} active={revealed} />
                <div>
                  <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.14em", textTransform: "uppercase", color: SUB, marginBottom: "6px" }}>Vehicle status</div>
                  <div style={{ fontSize: "26px", fontWeight: 600, letterSpacing: "-0.03em", color: INK, lineHeight: 1 }}>{sev.label}</div>
                  <div style={{ fontSize: "13px", color: SUB, marginTop: "8px" }}>
                    {parts.length} {parts.length === 1 ? "part" : "parts"} · {formatCostRange(latest.totalMin, latest.totalMax)}{parts.length ? ` · ${effort} effort` : ""}
                  </div>
                  {aiConf > 0 && (
                    <div style={{ display: "inline-flex", alignItems: "center", gap: "7px", marginTop: "12px", background: SOFT, borderRadius: "999px", padding: "5px 12px" }}>
                      <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: GREEN, animation: "liveDot 1.6s ease-in-out infinite" }} />
                      <span style={{ fontSize: "11px", fontWeight: 600, color: INK }}>AI confidence <CountUp value={aiConf} active={revealed} />%</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Vehicle story */}
              <p style={{ fontSize: "15px", color: SUB, lineHeight: 1.7, margin: "0 0 18px", maxWidth: "440px" }}>
                Your <span style={{ color: INK, fontWeight: 600 }}>{make} {model}</span> has{" "}
                <span style={{ color: INK, fontWeight: 600 }}>{parts.length || "no"}</span> detected damage{parts.length === 1 ? "" : "s"}, estimated at{" "}
                <span style={{ color: INK, fontWeight: 600 }}>{formatCostRange(latest.totalMin, latest.totalMax)}</span>
                {parts.length ? <> requiring <span style={{ color: INK, fontWeight: 600 }}>{effort.toLowerCase()}</span> repair effort</> : null}.{" "}
                {latest.status === "pending-review" ? "Flagged for human review." : "No structural damage detected."}
              </p>

              {/* Damaged part chips */}
              {parts.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "22px" }}>
                  {parts.slice(0, 6).map((p) => (
                    <button key={p} onClick={() => onNavigate("claims")} title={`View ${p} in claims`}
                      style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", fontWeight: 500, color: INK, background: "transparent", border: `1px solid ${LINE}`, borderRadius: "999px", padding: "6px 12px", cursor: "pointer", transition: "background 0.14s ease, border-color 0.14s ease" }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = SOFT; e.currentTarget.style.borderColor = INK; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.borderColor = LINE; }}>
                      <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: sev.c }} /> {p}
                    </button>
                  ))}
                </div>
              )}

              {/* Repair journey */}
              <div style={{ marginBottom: "26px" }}>
                <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: SUB, marginBottom: "16px" }}>Repair journey</div>
                <div style={{ position: "relative", display: "flex", alignItems: "center", maxWidth: "480px", paddingBottom: "20px" }}>
                  {journey.map((label, i) => {
                    const done = i <= lastDone;
                    const current = !decided && i === lastDone + 1;
                    return (
                      <Frag key={label}>
                        <div style={{ position: "relative", flexShrink: 0 }}>
                          <span style={{
                            width: "16px", height: "16px", borderRadius: "50%",
                            background: done ? INK : "#fff",
                            border: current ? `3px solid ${AMBER}` : done ? "none" : `2px solid ${LINE}`,
                            boxShadow: "0 0 0 3px #FBF7F4",
                            display: "flex", alignItems: "center", justifyContent: "center",
                          }}>
                            {done && <Check size={9} color="var(--accent-foreground, #ffffff)" strokeWidth={3} />}
                          </span>
                          <span style={{ position: "absolute", top: "24px", left: "50%", transform: "translateX(-50%)", whiteSpace: "nowrap", fontSize: "10px", fontWeight: 600, color: done || current ? INK : FAINT }}>{label}</span>
                        </div>
                        {i < journey.length - 1 && (
                          <div style={{ flex: 1, height: "2px", margin: "0 5px", background: i + 1 <= lastDone ? INK : LINE, transformOrigin: "left", transform: revealed ? "scaleX(1)" : "scaleX(0)", transition: `transform 0.5s cubic-bezier(0.16,1,0.3,1) ${0.5 + i * 0.12}s` }} />
                        )}
                      </Frag>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                <button onClick={() => onNavigate("reports")} style={ghostBtn} onMouseEnter={(e) => (e.currentTarget.style.background = SOFT)} onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
                  View full report <ArrowRight size={15} />
                </button>
                <button onClick={async () => { await exportReportPdf(latest); toast(`Report ${latest.id} exported`); }} style={blackBtn} onMouseEnter={lift} onMouseLeave={drop}>
                  <FileDown size={15} /> Export PDF
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ── Empty state: no assessments yet for this vehicle ── */}
      {!latest && (
        <section style={{ marginTop: "56px", animation: "dIn 0.6s cubic-bezier(0.16,1,0.3,1) 0.18s both" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "22px" }}>
            <span style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.18em", textTransform: "uppercase", color: SUB }}>Latest Assessment</span>
            <span style={{ flex: 1, height: "1px", background: LINE }} />
          </div>
          <div style={{ border: `1px dashed ${LINE}`, borderRadius: "22px", background: "#fff", padding: "clamp(30px, 5vw, 52px)", display: "flex", alignItems: "center", gap: "clamp(20px, 4vw, 40px)", flexWrap: "wrap" }}>
            <div style={{ width: "76px", height: "76px", borderRadius: "20px", background: SOFT, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Camera size={32} color={INK} strokeWidth={1.5} />
            </div>
            <div style={{ flex: 1, minWidth: "240px" }}>
              <h3 style={{ fontSize: "clamp(20px, 2.4vw, 28px)", fontWeight: 600, letterSpacing: "-0.03em", color: INK, margin: 0 }}>
                No assessments <span style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontWeight: 500 }}>yet.</span>
              </h3>
              <p style={{ fontSize: "14px", color: SUB, lineHeight: 1.6, margin: "10px 0 0", maxWidth: "460px" }}>
                Run your first inspection to see the AI damage map, cost estimate and repair journey for your {make} {model} appear right here.
              </p>
            </div>
            <button onClick={startInspection} style={blackBtn} onMouseEnter={lift} onMouseLeave={drop}>
              Start inspection <Plus size={15} />
            </button>
          </div>
        </section>
      )}

    </div>
  );
}

// ── Scroll-into-view reveal ───────────────────────────────────────────────────
function useInView<T extends HTMLElement>(): [React.RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setInView(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setInView(true); io.disconnect(); } }, { threshold: 0, rootMargin: "0px 0px -8% 0px" });
    io.observe(el);
    // Safety net: never leave content stuck hidden if the observer doesn't fire.
    const t = setTimeout(() => setInView(true), 1200);
    return () => { io.disconnect(); clearTimeout(t); };
  }, []);
  return [ref, inView];
}

function titleCase(s: string): string {
  return s.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

// ── Count-up number (animates 0 → value once `active`) ────────────────────────
function CountUp({ value, active }: { value: number; active: boolean }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const start = performance.now(), dur = 900;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / dur);
      setN(Math.round(value * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick); else setN(value);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, value]);
  return <>{n}</>;
}

// ── AI Damage Compass (severity ring) ────────────────────────────────────────
function Compass({ color, frac, label, active }: { color: string; frac: number; label: string; active: boolean }) {
  const r = 50, C = 2 * Math.PI * r;
  const off = active ? C * (1 - frac) : C;
  return (
    <div style={{ position: "relative", width: "128px", height: "128px", flexShrink: 0 }}>
      <svg viewBox="0 0 128 128" width="128" height="128">
        <circle cx="64" cy="64" r={r} fill="none" stroke="#E5DED2" strokeWidth="11" />
        <circle cx="64" cy="64" r={r} fill="none" stroke={color} strokeWidth="11" strokeLinecap="round"
          strokeDasharray={C} strokeDashoffset={off} transform="rotate(-90 64 64)"
          style={{ transition: "stroke-dashoffset 1.1s cubic-bezier(0.16,1,0.3,1)" }} />
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
        <span style={{ width: "13px", height: "13px", borderRadius: "50%", background: color, marginBottom: "6px" }} />
        <span style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#232323" }}>{label}</span>
      </div>
    </div>
  );
}

const blackBtn: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: "8px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)",
  border: "none", borderRadius: "999px", padding: "13px 22px", fontSize: "13px", fontWeight: 600,
  cursor: "pointer", letterSpacing: "0.01em", boxShadow: "0 8px 22px rgba(17,33,45,0.18)",
  transition: "transform 0.2s cubic-bezier(0.16,1,0.3,1), box-shadow 0.2s ease",
};
const ghostBtn: React.CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: "8px", background: "transparent", color: INK,
  border: `1px solid ${LINE}`, borderRadius: "999px", padding: "13px 22px", fontSize: "13px", fontWeight: 600,
  cursor: "pointer", transition: "background 0.18s ease",
};
const lift = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.transform = "translateY(-2px)"; e.currentTarget.style.boxShadow = "0 12px 30px rgba(17,33,45,0.26)"; };
const drop = (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.transform = "none"; e.currentTarget.style.boxShadow = "0 8px 22px rgba(17,33,45,0.18)"; };
