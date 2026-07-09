import { useEffect, useMemo, useState } from "react";
import { GitCompare, Search, Car, Sparkles } from "lucide-react";
import { getClaims, subscribeClaims, type Claim, type ClaimFinding } from "../../lib/claimsStore";
import { getSimilarClaimsForClaim, type SimilarClaimResult, type SimilarClaimComponent } from "../../lib/dataApi";
import { formatCostRange } from "../../lib/api";

// ── Editorial palette (matches ReportsPage/ClaimsPage) ─────────────────────────
const INK = "#232323", SUB = "#685D54", FAINT = "#A39382", LINE = "#E5DED2", PAGE = "#FBF7F4", SOFT = "#EFE8DC";
const GREEN = "#16a34a", AMBER = "#ea8a16", RED = "#dc2626", BLUE = "#2563eb";

const SEV_COLOR: Record<string, string> = { minor: GREEN, moderate: AMBER, severe: RED };
const DECISION_STYLE: Record<string, { bg: string; fg: string }> = {
  replace: { bg: "#fde8e8", fg: "#b91c1c" },
  repair:  { bg: "#fef3c7", fg: "#92400e" },
};

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function prettify(s: string | null | undefined): string {
  return (s ?? "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
/** Highest severity present, for the stat-grid SEVERITY box. Real data — no guessing. */
function dominantSeverity(severities: (string | null | undefined)[]): string | null {
  const rank = ["severe", "moderate", "minor"];
  for (const s of rank) if (severities.some((x) => x?.toLowerCase() === s)) return s;
  return null;
}

// ── Stat grid (mirrors the "ESTIMATE / CONFIDENCE / SEVERITY / COMPONENTS" boxes) ──
function StatBox({ label, value, valueColor }: { label: string; value: string; valueColor?: string }) {
  return (
    <div style={{ background: PAGE, borderRadius: "10px", padding: "12px 14px" }}>
      <div style={{ fontSize: "9.5px", fontWeight: 700, color: FAINT, letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "5px" }}>{label}</div>
      <div style={{ fontSize: "18px", fontWeight: 800, color: valueColor ?? INK }}>{value}</div>
    </div>
  );
}

function ComponentRow({ part, decision }: { part: string; decision: string | null | undefined }) {
  const style = decision ? DECISION_STYLE[decision.toLowerCase()] : null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 12px", background: PAGE, borderRadius: "8px" }}>
      <span style={{ fontSize: "12px", color: INK, fontWeight: 600 }}>{part}</span>
      {style ? (
        <span style={{ fontSize: "10.5px", fontWeight: 700, background: style.bg, color: style.fg, padding: "3px 10px", borderRadius: "20px" }}>
          {prettify(decision)}
        </span>
      ) : (
        <span style={{ fontSize: "10.5px", color: FAINT }}>—</span>
      )}
    </div>
  );
}

export function ComparativeAnalysisPage() {
  const [claims, setClaims] = useState<Claim[]>(getClaims());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [similar, setSimilar] = useState<SimilarClaimResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setClaims(getClaims());
    return subscribeClaims(() => setClaims(getClaims()));
  }, []);

  const sorted = useMemo(
    () => [...claims].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [claims],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? sorted.filter((c) => c.id.toLowerCase().includes(q) || c.vehicle.toLowerCase().includes(q)) : sorted;
  }, [sorted, query]);

  const selected = useMemo(() => sorted.find((c) => c.id === selectedId) ?? sorted[0] ?? null, [sorted, selectedId]);

  useEffect(() => {
    if (!selected) { setSimilar([]); return; }
    setLoading(true);
    setError(null);
    getSimilarClaimsForClaim(selected.id)
      .then(setSimilar)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [selected?.id]);

  const currentAvgConfidence = useMemo(() => {
    if (!selected) return null;
    const scored = selected.findings.filter((f: ClaimFinding) => f.confidence > 0);
    if (!scored.length) return null;
    return Math.round(scored.reduce((s, f) => s + f.confidence, 0) / scored.length);
  }, [selected]);
  const currentSeverity = useMemo(
    () => (selected ? dominantSeverity(selected.findings.map((f) => f.severity)) : null),
    [selected],
  );

  return (
    <div style={{ display: "flex", height: "100%", background: PAGE, fontFamily: "'Inter', system-ui, sans-serif" }}>
      {/* ── Claim picker rail ────────────────────────────────────────────── */}
      <div style={{ width: "280px", minWidth: "280px", borderRight: `1px solid ${LINE}`, display: "flex", flexDirection: "column", background: "#ffffff" }}>
        <div style={{ padding: "18px 18px 12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
            <GitCompare size={16} color={INK} />
            <span style={{ fontSize: "14px", fontWeight: 700, color: INK }}>Comparative Analysis</span>
          </div>
          <div style={{ fontSize: "11.5px", color: FAINT, lineHeight: 1.4 }}>
            See how this claim compares to your other assessed claims.
          </div>
        </div>
        <div style={{ padding: "0 14px 12px" }}>
          <div style={{ position: "relative" }}>
            <Search size={13} color={FAINT} style={{ position: "absolute", left: "10px", top: "50%", transform: "translateY(-50%)" }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search your claims…"
              style={{ width: "100%", padding: "8px 10px 8px 30px", borderRadius: "8px", border: `1px solid ${LINE}`, fontSize: "12.5px", background: PAGE, color: INK, boxSizing: "border-box" }}
            />
          </div>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "0 10px 12px" }}>
          {filtered.length === 0 && (
            <div style={{ textAlign: "center", padding: "30px 12px", color: FAINT, fontSize: "12px" }}>
              No claims yet. Complete an inspection to see it here.
            </div>
          )}
          {filtered.map((c) => {
            const active = selected?.id === c.id;
            return (
              <button
                key={c.id}
                onClick={() => setSelectedId(c.id)}
                style={{ width: "100%", textAlign: "left", display: "flex", flexDirection: "column", gap: "3px", padding: "10px 12px", borderRadius: "10px", border: "none", background: active ? SOFT : "transparent", cursor: "pointer", marginBottom: "2px" }}
                onMouseEnter={(e) => { if (!active) (e.currentTarget as HTMLElement).style.background = PAGE; }}
                onMouseLeave={(e) => { if (!active) (e.currentTarget as HTMLElement).style.background = "transparent"; }}
              >
                <span style={{ fontSize: "12.5px", fontWeight: 700, color: INK }}>{c.id}</span>
                <span style={{ fontSize: "11px", color: SUB }}>{c.vehicle}</span>
                <span style={{ fontSize: "10px", color: FAINT }}>{fmtDate(c.createdAt)} · {formatCostRange(c.totalMin, c.totalMax)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ── Comparison body ──────────────────────────────────────────────── */}
      <div style={{ flex: 1, overflowY: "auto", padding: "24px 28px" }}>
        {!selected ? (
          <div style={{ textAlign: "center", padding: "60px 0", color: FAINT }}>
            <GitCompare size={32} style={{ opacity: 0.3, marginBottom: "10px" }} />
            <p style={{ fontSize: "13px" }}>Select a claim to compare it against your past claims.</p>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "minmax(300px, 340px) 1fr", gap: "24px", alignItems: "start" }}>
            {/* Current claim */}
            <div style={{ background: "#ffffff", border: `1px solid ${LINE}`, borderRadius: "14px", padding: "20px", position: "sticky", top: 0 }}>
              <div style={{ fontSize: "10px", fontWeight: 700, color: BLUE, letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: "10px" }}>
                Current Claim: {selected.id}
              </div>
              <div style={{ fontSize: "16px", fontWeight: 800, color: INK, marginBottom: "2px" }}>{selected.vehicle}</div>
              <div style={{ fontSize: "12.5px", color: SUB, marginBottom: "16px", display: "flex", alignItems: "center", gap: "6px" }}>
                <Car size={13} /> {selected.findings.length} component{selected.findings.length === 1 ? "" : "s"}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginBottom: "16px" }}>
                <StatBox label="Estimate" value={formatCostRange(selected.totalMin, selected.totalMax)} valueColor={BLUE} />
                <StatBox label="Confidence" value={currentAvgConfidence != null ? `${currentAvgConfidence}%` : "—"} valueColor={BLUE} />
                <StatBox label="Severity" value={currentSeverity ? prettify(currentSeverity) : "—"} valueColor={currentSeverity ? SEV_COLOR[currentSeverity] : INK} />
                <StatBox label="Components" value={String(selected.findings.length)} />
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {selected.findings.map((f, i) => (
                  <ComponentRow key={i} part={f.area} decision={f.decision} />
                ))}
              </div>

              <div style={{ fontSize: "10px", color: FAINT, marginTop: "14px" }}>Submitted {fmtDate(selected.createdAt)}</div>
            </div>

            {/* Similar past claims — multiple, stacked */}
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px" }}>
                <Sparkles size={15} color={INK} />
                <span style={{ fontSize: "13px", fontWeight: 700, color: INK }}>Similar Past Claims</span>
                {!loading && <span style={{ fontSize: "11px", color: FAINT }}>({similar.length})</span>}
              </div>

              {loading && (
                <div style={{ padding: "24px 0", textAlign: "center", color: FAINT, fontSize: "12px" }}>Searching your claim history…</div>
              )}
              {!loading && error && (
                <div style={{ padding: "24px 0", textAlign: "center", color: RED, fontSize: "12px" }}>{error}</div>
              )}
              {!loading && !error && similar.length === 0 && (
                <div style={{ background: "#ffffff", border: `1px dashed ${LINE}`, borderRadius: "14px", padding: "30px 20px", textAlign: "center", color: FAINT }}>
                  <p style={{ fontSize: "12.5px" }}>No comparable claims found yet in your history.</p>
                </div>
              )}

              <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                {similar.map((s) => {
                  const sevList = s.components.map((c: SimilarClaimComponent) => c.severity);
                  const sev = dominantSeverity(sevList);
                  return (
                    <div key={s.job_id} style={{ background: "#ffffff", border: `1px solid ${LINE}`, borderRadius: "14px", padding: "20px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "6px" }}>
                        <div style={{ fontSize: "10px", fontWeight: 700, color: BLUE, letterSpacing: "0.08em", textTransform: "uppercase" }}>
                          Similar Past Claim: {s.claim_id ?? s.job_id.slice(0, 8)}
                        </div>
                        <span style={{ fontSize: "11px", fontWeight: 700, background: SOFT, color: SUB, padding: "3px 10px", borderRadius: "20px", flexShrink: 0 }}>
                          {Math.round(s.similarity * 100)}% match
                        </span>
                      </div>

                      <div style={{ fontSize: "16px", fontWeight: 800, color: INK, marginBottom: "2px" }}>
                        {[s.vehicle_make, s.vehicle_model].filter(Boolean).join(" ") || "Unknown vehicle"}
                      </div>
                      <div style={{ fontSize: "12px", color: FAINT, marginBottom: "16px" }}>
                        {s.components.length} component{s.components.length === 1 ? "" : "s"} · {fmtDate(s.created_at)}
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginBottom: "16px" }}>
                        <StatBox label="Estimate" value={s.total_min != null && s.total_max != null ? formatCostRange(s.total_min, s.total_max) : "—"} valueColor={BLUE} />
                        <StatBox label="Confidence" value={s.avg_confidence != null ? `${Math.round(s.avg_confidence * 100)}%` : "—"} valueColor={BLUE} />
                        <StatBox label="Severity" value={sev ? prettify(sev) : "—"} valueColor={sev ? SEV_COLOR[sev] : INK} />
                        <StatBox label="Components" value={String(s.components.length)} />
                      </div>

                      {s.components.length > 0 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                          {s.components.map((c: SimilarClaimComponent, i: number) => (
                            <ComponentRow key={i} part={prettify(c.part)} decision={c.decision} />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
