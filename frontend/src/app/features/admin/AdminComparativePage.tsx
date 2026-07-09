import { useEffect, useMemo, useState } from "react";
import { GitCompare, Search, Sparkles, ExternalLink } from "lucide-react";
import { AdminSidebar } from "./AdminSidebar";
import { listJobs, getJobDetail, getSimilarClaims, type JobSummary, type JobDetail, type SimilarClaim, type SimilarClaimComponent } from "./adminApi";
import { ADMIN_BG } from "./adminTheme";

interface Props {
  adminName: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
  onSelectJob: (jobId: string) => void;
}

const INK = "#232323", SUB = "#685D54", FAINT = "#A99F92", LINE = "#EAE0D2", BLUE = "#2563eb";
const GREEN = "#16a34a", AMBER = "#ea8a16", RED = "#dc2626";
const SEV_COLOR: Record<string, string> = { minor: GREEN, moderate: AMBER, severe: RED };
const DECISION_STYLE: Record<string, { bg: string; fg: string }> = {
  replace: { bg: "#fde8e8", fg: "#b91c1c" },
  repair:  { bg: "#fef3c7", fg: "#92400e" },
};

function fmtDate(iso?: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function fmtCost(min?: number | null, max?: number | null): string {
  if (min == null || max == null) return "—";
  return `₹${min.toLocaleString("en-IN")} – ₹${max.toLocaleString("en-IN")}`;
}
function prettify(s: string | null | undefined): string {
  return (s ?? "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
function dominantSeverity(severities: (string | null | undefined)[]): string | null {
  const rank = ["severe", "moderate", "minor"];
  for (const s of rank) if (severities.some((x) => x?.toLowerCase() === s)) return s;
  return null;
}

function StatBox({ label, value, valueColor }: { label: string; value: string; valueColor?: string }) {
  return (
    <div style={{ background: ADMIN_BG, borderRadius: "10px", padding: "12px 14px" }}>
      <div style={{ fontSize: "9.5px", fontWeight: 700, color: FAINT, letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "5px" }}>{label}</div>
      <div style={{ fontSize: "18px", fontWeight: 800, color: valueColor ?? INK }}>{value}</div>
    </div>
  );
}

function ComponentRow({ part, decision }: { part: string; decision: string | null | undefined }) {
  const style = decision ? DECISION_STYLE[decision.toLowerCase()] : null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "9px 12px", background: ADMIN_BG, borderRadius: "8px" }}>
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

export function AdminComparativePage({ adminName, onNavigate, onLogout, onSelectJob }: Props) {
  const [jobs,        setJobs]        = useState<JobSummary[]>([]);
  const [query,       setQuery]       = useState("");
  const [selectedId,  setSelectedId]  = useState<string | null>(null);
  const [jobDetail,   setJobDetail]   = useState<JobDetail | null>(null);
  const [similar,     setSimilar]     = useState<SimilarClaim[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [loadingCmp,  setLoadingCmp]  = useState(false);
  const [error,       setError]       = useState("");

  useEffect(() => {
    listJobs()
      .then(({ jobs: js }) => {
        setJobs(js);
        if (js.length) setSelectedId(js[0].job_id);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load jobs"))
      .finally(() => setLoadingJobs(false));
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return jobs;
    return jobs.filter((j) => j.job_id.toLowerCase().includes(q) || (j.claim_id ?? "").toLowerCase().includes(q));
  }, [jobs, query]);

  useEffect(() => {
    if (!selectedId) { setJobDetail(null); setSimilar([]); return; }
    setLoadingCmp(true);
    setError("");
    Promise.all([getJobDetail(selectedId), getSimilarClaims(selectedId)])
      .then(([jd, sim]) => { setJobDetail(jd); setSimilar(sim); })
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load comparison"))
      .finally(() => setLoadingCmp(false));
  }, [selectedId]);

  const damageMap = jobDetail?.report?.damage_part_map ?? jobDetail?.report?.unified_damage_map ?? [];
  const currentSeverity = useMemo(() => dominantSeverity(damageMap.map((d) => d.severity)), [damageMap]);
  const currentAvgConfidence = useMemo(() => {
    const scores = damageMap.map((d) => d.confidence).filter((c): c is number => typeof c === "number");
    if (!scores.length) return null;
    return Math.round((scores.reduce((s, c) => s + c, 0) / scores.length) * 100);
  }, [damageMap]);

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: ADMIN_BG, overflow: "hidden" }}>
      <AdminSidebar adminName={adminName} activePage="comparative" onNavigate={onNavigate} onLogout={onLogout} />

      <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>
        {/* ── Job picker rail ─────────────────────────────────────────────── */}
        <div style={{ width: "300px", minWidth: "300px", borderRight: `1px solid ${LINE}`, display: "flex", flexDirection: "column", background: "#ffffff" }}>
          <div style={{ padding: "20px 20px 12px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
              <GitCompare size={16} color={INK} />
              <span style={{ fontSize: "14px", fontWeight: 700, color: INK }}>Comparative Analysis</span>
            </div>
            <div style={{ fontSize: "11.5px", color: FAINT, lineHeight: 1.4 }}>
              Compare any job against the closest matching claims across all users.
            </div>
          </div>
          <div style={{ padding: "0 16px 12px" }}>
            <div style={{ position: "relative" }}>
              <Search size={13} color={FAINT} style={{ position: "absolute", left: "10px", top: "50%", transform: "translateY(-50%)" }} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search job or claim ID…"
                style={{ width: "100%", padding: "8px 10px 8px 30px", borderRadius: "8px", border: `1px solid ${LINE}`, fontSize: "12.5px", background: ADMIN_BG, color: INK, boxSizing: "border-box" }}
              />
            </div>
          </div>
          <div style={{ flex: 1, overflowY: "auto", padding: "0 10px 12px" }}>
            {loadingJobs && <div style={{ textAlign: "center", padding: "24px 0", color: FAINT, fontSize: "12px" }}>Loading jobs…</div>}
            {!loadingJobs && filtered.length === 0 && (
              <div style={{ textAlign: "center", padding: "24px 12px", color: FAINT, fontSize: "12px" }}>No jobs found.</div>
            )}
            {filtered.map((j) => {
              const active = selectedId === j.job_id;
              return (
                <button
                  key={j.job_id}
                  onClick={() => setSelectedId(j.job_id)}
                  style={{ width: "100%", textAlign: "left", display: "flex", flexDirection: "column", gap: "3px", padding: "10px 12px", borderRadius: "10px", border: "none", background: active ? "#EFE8DC" : "transparent", cursor: "pointer", marginBottom: "2px" }}
                  onMouseEnter={(e) => { if (!active) (e.currentTarget as HTMLElement).style.background = ADMIN_BG; }}
                  onMouseLeave={(e) => { if (!active) (e.currentTarget as HTMLElement).style.background = "transparent"; }}
                >
                  <span style={{ fontSize: "12.5px", fontWeight: 700, color: INK }}>{j.claim_id ?? j.job_id.slice(0, 10)}</span>
                  <span style={{ fontSize: "10.5px", color: SUB, fontFamily: "monospace" }}>{j.job_id.slice(0, 14)}…</span>
                  <span style={{ fontSize: "10px", color: FAINT }}>{fmtDate(j.completed_at)} · {fmtCost(j.total_min, j.total_max)}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* ── Comparison body ─────────────────────────────────────────────── */}
        <div style={{ flex: 1, overflowY: "auto", padding: "24px 28px" }}>
          {error && (
            <div style={{ background: "#fdecec", border: "1px solid #f5b5b5", borderRadius: "12px", padding: "12px 16px", fontSize: "13px", color: "#b91c1c", marginBottom: "16px" }}>
              {error}
            </div>
          )}

          {!selectedId ? (
            <div style={{ textAlign: "center", padding: "60px 0", color: FAINT }}>
              <GitCompare size={32} style={{ opacity: 0.3, marginBottom: "10px" }} />
              <p style={{ fontSize: "13px" }}>Select a job to compare it against similar claims.</p>
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "minmax(300px, 340px) 1fr", gap: "24px", alignItems: "start" }}>
              {/* Current job */}
              <div style={{ background: "#ffffff", border: `1px solid ${LINE}`, borderRadius: "14px", padding: "20px", position: "sticky", top: 0 }}>
                {jobDetail && (
                  <>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "6px" }}>
                      <div style={{ fontSize: "10px", fontWeight: 700, color: BLUE, letterSpacing: "0.08em", textTransform: "uppercase" }}>
                        Current Job: {jobDetail.claim_id ?? "No claim"}
                      </div>
                      <button
                        onClick={() => onSelectJob(jobDetail.job_id)}
                        style={{ display: "flex", alignItems: "center", gap: "5px", fontSize: "11px", fontWeight: 700, color: INK, background: "#EFE8DC", border: "none", borderRadius: "8px", padding: "6px 10px", cursor: "pointer", flexShrink: 0 }}
                      >
                        <ExternalLink size={12} /> Open
                      </button>
                    </div>
                    <div style={{ fontSize: "11px", color: SUB, fontFamily: "monospace", marginBottom: "16px" }}>{jobDetail.job_id.slice(0, 18)}…</div>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginBottom: "16px" }}>
                      <StatBox label="Estimate" value={fmtCost(jobDetail.total_min, jobDetail.total_max)} valueColor={BLUE} />
                      <StatBox label="Confidence" value={currentAvgConfidence != null ? `${currentAvgConfidence}%` : "—"} valueColor={BLUE} />
                      <StatBox label="Severity" value={currentSeverity ? prettify(currentSeverity) : "—"} valueColor={currentSeverity ? SEV_COLOR[currentSeverity] : INK} />
                      <StatBox label="Components" value={String(damageMap.length)} />
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      {damageMap.map((d, i) => (
                        <ComponentRow key={i} part={prettify(d.part)} decision={d.decision} />
                      ))}
                    </div>

                    <div style={{ fontSize: "10px", color: FAINT, marginTop: "14px" }}>
                      Submitted {fmtDate(jobDetail.created_at)} · Completed {fmtDate(jobDetail.completed_at)}
                    </div>
                  </>
                )}
              </div>

              {/* Similar claims — multiple, stacked */}
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px" }}>
                  <Sparkles size={15} color={INK} />
                  <span style={{ fontSize: "13px", fontWeight: 700, color: INK }}>Similar Claims (all users)</span>
                  {!loadingCmp && <span style={{ fontSize: "11px", color: FAINT }}>({similar.length})</span>}
                </div>

                {loadingCmp && (
                  <div style={{ padding: "24px 0", textAlign: "center", color: FAINT, fontSize: "12px" }}>Searching…</div>
                )}
                {!loadingCmp && similar.length === 0 && (
                  <div style={{ background: "#ffffff", border: `1px dashed ${LINE}`, borderRadius: "14px", padding: "30px 20px", textAlign: "center", color: FAINT }}>
                    <p style={{ fontSize: "12.5px" }}>No comparable claims found yet.</p>
                  </div>
                )}

                <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                  {similar.map((s) => {
                    const sev = dominantSeverity(s.components.map((c: SimilarClaimComponent) => c.severity));
                    return (
                      <div key={s.job_id} style={{ background: "#ffffff", border: `1px solid ${LINE}`, borderRadius: "14px", padding: "20px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "6px" }}>
                          <div style={{ fontSize: "10px", fontWeight: 700, color: BLUE, letterSpacing: "0.08em", textTransform: "uppercase" }}>
                            Similar Claim: {s.claim_id ?? s.job_id.slice(0, 8)}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
                            <span style={{ fontSize: "11px", fontWeight: 700, background: "#EFE8DC", color: SUB, padding: "3px 10px", borderRadius: "20px" }}>
                              {Math.round(s.similarity * 100)}% match
                            </span>
                            <button
                              onClick={() => onSelectJob(s.job_id)}
                              title="Open job"
                              style={{ background: "transparent", border: "none", cursor: "pointer", color: FAINT, display: "flex" }}
                              onMouseEnter={(e) => (e.currentTarget.style.color = INK)}
                              onMouseLeave={(e) => (e.currentTarget.style.color = FAINT)}
                            >
                              <ExternalLink size={13} />
                            </button>
                          </div>
                        </div>

                        <div style={{ fontSize: "16px", fontWeight: 800, color: INK, marginBottom: "2px" }}>
                          {[s.vehicle_make, s.vehicle_model].filter(Boolean).join(" ") || "Unknown vehicle"}
                        </div>
                        <div style={{ fontSize: "12px", color: FAINT, marginBottom: "16px" }}>
                          {s.components.length} component{s.components.length === 1 ? "" : "s"} · {fmtDate(s.created_at)}
                        </div>

                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginBottom: "16px" }}>
                          <StatBox label="Estimate" value={fmtCost(s.total_min, s.total_max)} valueColor={BLUE} />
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
    </div>
  );
}
