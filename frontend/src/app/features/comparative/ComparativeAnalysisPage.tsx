import { useEffect, useMemo, useRef, useState } from "react";
import { GitCompare, ChevronDown, Check } from "lucide-react";
import { getClaims, subscribeClaims, type Claim, type ClaimFinding } from "../../lib/claimsStore";
import { formatCostRange } from "../../lib/api";
import { ComparisonSlider } from "../../components/ComparisonSlider";
import type { VehicleRegistration } from "../../types/vehicle";

// ── Warm dashboard palette ─────────────────────────────────────────────────────
const INK = "#232323", SUB = "#685D54", FAINT = "#A39382", LINE = "#E5DED2", PAGE = "#FBF7F4";
const SAGE = "#5c9e70", AMBER = "#c2410c", RED = "#b91c1c";

const SEV_COLOR: Record<string, string> = { minor: SAGE, moderate: AMBER, severe: RED };
const DECISION_STYLE: Record<string, { bg: string; fg: string }> = {
  replace: { bg: "#fdecec", fg: "#b91c1c" },
  repair:  { bg: "#faf1d9", fg: "#8a6d1e" },
};

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function prettify(s: string | null | undefined): string {
  return (s ?? "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
function money(n: number): string {
  return `₹${Math.round(Math.abs(n)).toLocaleString("en-IN")}`;
}
function dominantSeverity(severities: (string | null | undefined)[]): string | null {
  const rank = ["severe", "moderate", "minor"];
  for (const s of rank) if (severities.some((x) => x?.toLowerCase() === s)) return s;
  return null;
}
const mid = (c: Claim) => (c.totalMin + c.totalMax) / 2;
function avgConf(c: Claim): number | null {
  const scored = c.findings.filter((f: ClaimFinding) => f.confidence > 0);
  return scored.length ? Math.round(scored.reduce((s, f) => s + f.confidence, 0) / scored.length) : null;
}

/** Client-side similarity (0–1) between two claims: shared parts + damage + cost + vehicle. */
function similarity(a: Claim, b: Claim): number {
  const set = (arr: string[]) => new Set(arr.map((x) => x.toLowerCase()));
  const jac = (x: Set<string>, y: Set<string>) => {
    const shared = [...x].filter((p) => y.has(p)).length;
    const union = new Set([...x, ...y]).size || 1;
    return shared / union;
  };
  const partSim = jac(set(a.findings.map((f) => f.area)), set(b.findings.map((f) => f.area)));
  const dmgSim = jac(set(a.findings.map((f) => f.damage)), set(b.findings.map((f) => f.damage)));
  const ma = mid(a), mb = mid(b);
  const costSim = 1 - Math.min(1, Math.abs(ma - mb) / Math.max(ma, mb, 1));
  const vehSim = a.vehicle === b.vehicle ? 1 : 0;
  return 0.4 * partSim + 0.25 * dmgSim + 0.2 * costSim + 0.15 * vehSim;
}

function StatBox({ label, value, valueColor }: { label: string; value: string; valueColor?: string }) {
  return (
    <div style={{ background: "#EFE8DC", borderRadius: "10px", padding: "12px 14px", border: "1px solid #E3DACB" }}>
      <div style={{ fontSize: "9.5px", fontWeight: 700, color: FAINT, letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "5px" }}>{label}</div>
      <div style={{ fontSize: "19px", fontWeight: 800, color: valueColor ?? INK, letterSpacing: "-0.01em" }}>{value}</div>
    </div>
  );
}

function ComponentRow({ part, decision }: { part: string; decision: string | null | undefined }) {
  const style = decision ? DECISION_STYLE[decision.toLowerCase()] : null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 12px", background: PAGE, borderRadius: "9px", border: `1px solid ${LINE}` }}>
      <span style={{ fontSize: "12.5px", color: INK, fontWeight: 600 }}>{part}</span>
      {style ? (
        <span style={{ fontSize: "10px", fontWeight: 700, background: style.bg, color: style.fg, padding: "3px 11px", borderRadius: "20px", flexShrink: 0 }}>{prettify(decision)}</span>
      ) : (
        <span style={{ fontSize: "10.5px", color: FAINT }}>—</span>
      )}
    </div>
  );
}

const panelCard: React.CSSProperties = { background: "#ffffff", border: `1px solid ${LINE}`, borderRadius: "16px", padding: "22px" };
const eyebrow: React.CSSProperties = { fontSize: "10px", fontWeight: 800, color: SUB, letterSpacing: "0.09em", textTransform: "uppercase", marginBottom: "10px" };
const vehicleTitle: React.CSSProperties = { fontSize: "17px", fontWeight: 800, color: INK, marginBottom: "3px", letterSpacing: "-0.01em" };
const subtitle: React.CSSProperties = { fontSize: "12.5px", color: SUB, marginBottom: "16px", display: "flex", alignItems: "center", gap: "6px" };
const statGrid: React.CSSProperties = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginBottom: "16px" };

function damageLabel(c: Claim): string {
  const d = c.findings[0]?.damage;
  return d ? prettify(d.split(" ").slice(-1)[0]) + " damage" : "Damage assessment";
}

// ── One claim panel (used for both current & match) ─────────────────────────────
function ClaimPanel({ claim, kind, matchPct, deviation }: { claim: Claim; kind: "current" | "match"; matchPct?: number; deviation?: number | null }) {
  const sev = dominantSeverity(claim.findings.map((f) => f.severity));
  const conf = avgConf(claim);
  const devColor = deviation == null ? INK : deviation > 0 ? RED : deviation < 0 ? SAGE : INK;
  const devText = deviation == null ? "—" : `${deviation > 0 ? "+" : deviation < 0 ? "−" : ""}${money(deviation)}`;
  const note = kind === "match" && deviation != null
    ? `${claim.id} (${claim.vehicle}) was estimated around ${money(mid(claim))}. Your current estimate is ${deviation > 0 ? "higher" : deviation < 0 ? "lower" : "the same"}${deviation !== 0 ? ` by ${money(deviation)}` : ""}.`
    : null;

  return (
    <div style={panelCard}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", marginBottom: "10px" }}>
        <div style={eyebrow}>{kind === "current" ? "Current Claim" : "Similar Past Claim"}: {claim.id}</div>
        {kind === "match" && matchPct != null && (
          <span style={{ fontSize: "11px", fontWeight: 800, background: "#EFE8DC", color: "#7a6a54", padding: "4px 12px", borderRadius: "20px", flexShrink: 0 }}>{matchPct}% match</span>
        )}
      </div>
      <div style={vehicleTitle}>{claim.vehicle}</div>
      <div style={subtitle}>{damageLabel(claim)} · {claim.findings.length} component{claim.findings.length === 1 ? "" : "s"}</div>

      <div style={statGrid}>
        <StatBox label={kind === "current" ? "Estimate" : "Past Estimate"} value={formatCostRange(claim.totalMin, claim.totalMax)} />
        {kind === "current"
          ? <StatBox label="Confidence" value={conf != null ? `${conf}%` : "—"} />
          : <StatBox label="Deviation" value={devText} valueColor={devColor} />}
        <StatBox label="Severity" value={sev ? prettify(sev) : "—"} valueColor={sev ? SEV_COLOR[sev] : INK} />
        <StatBox label="Components" value={String(claim.findings.length)} />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "7px", marginBottom: note ? "14px" : 0 }}>
        {claim.findings.map((f, i) => <ComponentRow key={i} part={f.area} decision={f.decision} />)}
      </div>

      {note && (
        <div style={{ background: "#EFE8DC", border: "1px solid #E3DACB", borderRadius: "10px", padding: "12px 14px", fontSize: "12px", color: SUB, lineHeight: 1.55 }}>
          <span style={{ fontWeight: 800, color: INK }}>Note: </span>{note}
        </div>
      )}
      {kind === "current" && <div style={{ fontSize: "10px", color: FAINT, marginTop: "14px" }}>Submitted {fmtDate(claim.createdAt)}</div>}
    </div>
  );
}

// Claim picker dropdown (replaces the old sidebar rail) — styled like the
// vehicle switcher: a clean trigger + a dark rounded menu with a check on the
// selected item.
function ClaimDropdown({ claims, selected, onSelect }: { claims: Claim[]; selected: Claim | null; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  return (
    <div ref={ref} style={{ position: "relative", flexShrink: 0 }}>
      <button onClick={() => setOpen((o) => !o)}
        style={{ display: "flex", alignItems: "center", gap: "10px", background: "#ffffff", border: `1px solid ${LINE}`, borderRadius: "12px", padding: "9px 14px", cursor: "pointer", minWidth: "220px" }}>
        <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
          <div style={{ fontSize: "9px", fontWeight: 700, color: FAINT, letterSpacing: "0.08em", textTransform: "uppercase" }}>Comparing</div>
          <div style={{ fontSize: "13.5px", fontWeight: 800, color: INK }}>{selected ? selected.id : "Select a claim"}</div>
        </div>
        <ChevronDown size={16} color={SUB} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }} />
      </button>

      {open && (
        <div style={{ position: "absolute", top: "calc(100% + 8px)", right: 0, zIndex: 60, width: "300px", maxHeight: "380px", overflowY: "auto", background: "#2f2f2f", borderRadius: "14px", padding: "6px", boxShadow: "0 16px 44px rgba(0,0,0,0.32)" }}>
          {claims.length === 0 && <div style={{ padding: "16px", fontSize: "12px", color: "#b8b2a8", textAlign: "center" }}>No claims for this vehicle.</div>}
          {claims.map((c) => {
            const on = selected?.id === c.id;
            return (
              <button key={c.id} onClick={() => { onSelect(c.id); setOpen(false); }}
                style={{ width: "100%", display: "flex", alignItems: "center", gap: "10px", padding: "10px 12px", borderRadius: "9px", border: "none", background: on ? "rgba(255,255,255,0.10)" : "transparent", cursor: "pointer", textAlign: "left", transition: "background 0.12s" }}
                onMouseEnter={(e) => { if (!on) e.currentTarget.style.background = "rgba(255,255,255,0.06)"; }}
                onMouseLeave={(e) => { if (!on) e.currentTarget.style.background = "transparent"; }}>
                <Check size={14} color="#ffffff" style={{ opacity: on ? 1 : 0, flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#ffffff" }}>{c.id}</div>
                  <div style={{ fontSize: "10.5px", color: "#b8b2a8" }}>{fmtDate(c.createdAt)} · {formatCostRange(c.totalMin, c.totalMax)}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface ComparativeAnalysisPageProps {
  activeVehicle?: VehicleRegistration | null;
}

export function ComparativeAnalysisPage({ activeVehicle }: ComparativeAnalysisPageProps) {
  const [claims, setClaims] = useState<Claim[]>(getClaims());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);

  useEffect(() => {
    setClaims(getClaims());
    return subscribeClaims(() => setClaims(getClaims()));
  }, []);

  const vehicleClaims = useMemo(() => {
    const list = activeVehicle ? claims.filter((c) => c.vehicleId === activeVehicle.id) : claims;
    return [...list].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [claims, activeVehicle?.id]);

  useEffect(() => { setSelectedId(vehicleClaims[0]?.id ?? null); }, [activeVehicle?.id, vehicleClaims.length]);

  const selected = useMemo(
    () => vehicleClaims.find((c) => c.id === selectedId) ?? vehicleClaims[0] ?? null,
    [vehicleClaims, selectedId],
  );

  // Closest matches — only from THIS vehicle's own claim history (so a Toyota is
  // never compared against a Ferrari), computed locally.
  const ranked = useMemo(() => {
    if (!selected) return [] as { claim: Claim; score: number }[];
    return vehicleClaims
      .filter((c) => c.id !== selected.id && c.findings.length > 0)
      .map((c) => ({ claim: c, score: similarity(selected, c) }))
      .sort((a, b) => b.score - a.score);
  }, [vehicleClaims, selected]);

  useEffect(() => { setPinnedId(null); }, [selected?.id]);

  const top = ranked.find((r) => r.claim.id === pinnedId) ?? ranked[0] ?? null;
  const rest = ranked.filter((r) => r.claim.id !== top?.claim.id).slice(0, 6);
  const deviation = selected && top ? Math.round(mid(selected) - mid(top.claim)) : null;

  return (
    <div style={{ height: "100%", overflowY: "auto", background: PAGE, fontFamily: "'Inter', system-ui, sans-serif", padding: "24px 28px 44px" }}>
      {/* Header + claim dropdown (replaces the old sidebar rail) */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "16px", flexWrap: "wrap", marginBottom: "22px" }}>
        <div>
          <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.16em", textTransform: "uppercase", color: FAINT, marginBottom: "10px" }}>Insights</div>
          <h1 style={{ fontSize: "clamp(28px, 3.4vw, 36px)", fontWeight: 600, color: INK, letterSpacing: "-0.035em", lineHeight: 1.02, margin: "0 0 10px" }}>
            Comparative <span style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontStyle: "italic", fontWeight: 500 }}>analysis.</span>
          </h1>
          <div style={{ fontSize: "13.5px", color: SUB }}>
            {activeVehicle ? `Claims for ${activeVehicle.year} ${activeVehicle.make} ${activeVehicle.model}, matched against your history.` : "Compare a claim against your assessment history."}
          </div>
        </div>
        <ClaimDropdown claims={vehicleClaims} selected={selected} onSelect={setSelectedId} />
      </div>

      <div>
        {!selected ? (
          <div style={{ textAlign: "center", padding: "60px 0", color: FAINT }}>
            <GitCompare size={32} style={{ opacity: 0.3, marginBottom: "10px" }} />
            <p style={{ fontSize: "13px" }}>{activeVehicle ? "This vehicle has no claims to compare yet." : "Select a claim to compare."}</p>
          </div>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "baseline", gap: "10px", marginBottom: "16px", flexWrap: "wrap" }}>
              <span style={{ fontSize: "15px", fontWeight: 800, color: INK, letterSpacing: "-0.01em" }}>{selected.id} vs. Closest Match</span>
              {top && <span style={{ fontSize: "11px", color: FAINT }}>drag the divider to compare</span>}
            </div>

            {!top ? (
              <div style={{ ...panelCard, borderStyle: "dashed", textAlign: "center", color: FAINT }}>
                <p style={{ fontSize: "12.5px" }}>No other claims to compare against yet — assess another vehicle to see matches here.</p>
              </div>
            ) : (
              <ComparisonSlider mode="split" minPct={30} initial={50}
                left={<ClaimPanel claim={selected} kind="current" />}
                right={<ClaimPanel claim={top.claim} kind="match" matchPct={Math.round(top.score * 100)} deviation={deviation} />}
              />
            )}

            {rest.length > 0 && (
              <div style={{ marginTop: "24px" }}>
                <div style={{ fontSize: "11px", fontWeight: 700, color: SUB, textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "12px" }}>
                  Other Matches ({rest.length})
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: "14px" }}>
                  {rest.map(({ claim: s, score }) => (
                    <button key={s.id} onClick={() => setPinnedId(s.id)} title="Compare against this claim"
                      style={{ textAlign: "left", background: "#ffffff", border: `1px solid ${LINE}`, borderRadius: "12px", padding: "16px", cursor: "pointer", transition: "border-color 0.14s, box-shadow 0.14s" }}
                      onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent, #232323)"; e.currentTarget.style.boxShadow = "0 3px 10px rgba(80,60,40,0.08)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.borderColor = LINE; e.currentTarget.style.boxShadow = "none"; }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                        <span style={{ fontSize: "9.5px", fontWeight: 800, color: SUB, letterSpacing: "0.08em", textTransform: "uppercase" }}>{s.id}</span>
                        <span style={{ fontSize: "10px", fontWeight: 800, background: "#EFE8DC", color: "#7a6a54", padding: "2px 9px", borderRadius: "20px" }}>{Math.round(score * 100)}%</span>
                      </div>
                      <div style={{ fontSize: "13px", fontWeight: 700, color: INK, marginBottom: "2px" }}>{s.vehicle}</div>
                      <div style={{ fontSize: "11px", color: SUB }}>
                        {formatCostRange(s.totalMin, s.totalMax)} · {s.findings.length} comp.
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
