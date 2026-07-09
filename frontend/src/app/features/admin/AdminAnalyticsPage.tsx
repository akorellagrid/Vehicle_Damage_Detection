import { useEffect, useState } from "react";
import {
  AlertTriangle, RefreshCw, BarChart2, ClipboardList, ShieldCheck, Target, TrendingUp,
  Clock, Repeat, Wrench,
} from "lucide-react";
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Cell, CartesianGrid,
  PieChart, Pie, LineChart, Line, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar,
} from "recharts";
import { AdminSidebar } from "./AdminSidebar";
import {
  getAdminStats, listCorrections, getPerformanceStats,
  AdminStats, AdminCorrectionRecord, PerformanceStats,
} from "./adminApi";
import { PASTEL, PASTEL_TINT, ADMIN_BG } from "./adminTheme";

interface Props {
  adminName: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
}

// ── Theme tokens ────────────────────────────────────────────────────────────────
const INK = "#232323", SUB = "#685D54", FAINT = "#A99F92", LINE = "#EAE0D2", SURFACE = "#ffffff";
const TEAL = "#8FBFB4", TEAL_TINT = "#E5F0ED";

function accuracyColor(pct: number): string {
  if (pct > 70) return PASTEL.blue;   // high accuracy → dusty blue
  if (pct >= 40) return PASTEL.gold;
  return PASTEL.pink;
}

const CORRECTION_TYPE_COLORS: Record<number, string> = {
  1: PASTEL.blue,    // no error
  2: PASTEL.gold,    // wrong bbox
  3: TEAL,           // wrong class
  4: PASTEL.pink,    // both wrong
  5: PASTEL.purple,  // missed
};
const CORRECTION_TYPE_LABELS: Record<number, string> = {
  1: "No Error",
  2: "Wrong BBox",
  3: "Wrong Class",
  4: "Both Wrong",
  5: "Missed",
};

const DAMAGE_CLASSES = ["dent", "scratch", "crack", "glass_shatter", "lamp_broken", "tire_flat"];

const card: React.CSSProperties = {
  background: SURFACE, borderRadius: "16px", border: `1px solid ${LINE}`,
  boxShadow: "0 1px 2px rgba(130,110,88,0.05), 0 6px 20px rgba(130,110,88,0.04)",
};

// ── KPI card ──────────────────────────────────────────────────────────────────
function KpiCard({ label, value, sub, accent, tint, icon }: {
  label: string; value: string | number; sub?: string; accent: string; tint: string; icon: React.ReactNode;
}) {
  return (
    <div style={{ ...card, borderTop: `3px solid ${accent}`, padding: "20px 22px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "14px" }}>
        <span style={{ fontSize: "10.5px", fontWeight: 700, color: SUB, letterSpacing: "0.08em", textTransform: "uppercase" }}>{label}</span>
        <span style={{ width: "34px", height: "34px", borderRadius: "10px", background: tint, color: INK, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{icon}</span>
      </div>
      <div style={{ fontSize: "30px", fontWeight: 800, color: INK, lineHeight: 1, letterSpacing: "-0.02em", fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {sub && <div style={{ fontSize: "11.5px", color: FAINT, marginTop: "8px" }}>{sub}</div>}
    </div>
  );
}

// ── Chart card shell ────────────────────────────────────────────────────────────
function ChartCard({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div style={{ ...card, padding: "20px 22px 16px", display: "flex", flexDirection: "column" }}>
      <div style={{ marginBottom: "16px" }}>
        <div style={{ fontSize: "14px", fontWeight: 700, color: INK, letterSpacing: "-0.01em" }}>{title}</div>
        <div style={{ fontSize: "11.5px", color: FAINT, marginTop: "2px" }}>{subtitle}</div>
      </div>
      {children}
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────
export function AdminAnalyticsPage({ adminName, onNavigate, onLogout }: Props) {
  const [stats,       setStats]       = useState<AdminStats | null>(null);
  const [corrections, setCorrections] = useState<AdminCorrectionRecord[]>([]);
  const [perf,        setPerf]        = useState<PerformanceStats | null>(null);
  const [loading,     setLoading]     = useState(true);
  const [error,       setError]       = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [statsData, corrData, perfData] = await Promise.all([getAdminStats(), listCorrections(), getPerformanceStats()]);
      setStats(statsData);
      setCorrections((corrData.corrections as AdminCorrectionRecord[]) ?? []);
      setPerf(perfData);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load analytics");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  // ── Derived data ─────────────────────────────────────────────────────────────
  const classAccuracy: Record<string, { total: number; correct: number }> = {};
  DAMAGE_CLASSES.forEach((cls) => { classAccuracy[cls] = { total: 0, correct: 0 }; });

  const typeCount: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let totalCorrections = 0;

  corrections.forEach((record) => {
    (record.corrections ?? []).forEach((c) => {
      const dmg = (c.original?.damage as string) ?? "";
      const t = c.correction_type as number;
      if (dmg && classAccuracy[dmg] !== undefined) {
        classAccuracy[dmg].total += 1;
        if (t === 1) classAccuracy[dmg].correct += 1;
      }
      if (t >= 1 && t <= 5) typeCount[t] = (typeCount[t] ?? 0) + 1;
      totalCorrections += 1;
    });
  });

  const type1Total = typeCount[1] ?? 0;
  const nonType1   = totalCorrections - type1Total;
  const aiAccuracy = totalCorrections > 0 ? (type1Total / totalCorrections) * 100 : 0;
  const corrRate   = totalCorrections > 0 ? (nonType1 / totalCorrections) * 100 : 0;
  const coverage   = stats ? stats.corrections.coverage_pct : 0;

  const barData = DAMAGE_CLASSES.map((cls) => {
    const { total, correct } = classAccuracy[cls];
    const acc = total > 0 ? (correct / total) * 100 : 0;
    return { name: cls, accuracy: parseFloat(acc.toFixed(1)), total, correct };
  });

  const pieData = [1, 2, 3, 4, 5].map((t) => ({
    key: t,
    name: CORRECTION_TYPE_LABELS[t],
    value: typeCount[t] ?? 0,
    fill: CORRECTION_TYPE_COLORS[t],
  })).filter((d) => d.value > 0);

  const hasData = totalCorrections > 0;

  // ── Model performance derived data ──────────────────────────────────────────
  const trendData = (perf?.inference_trend ?? []).map((d) => ({
    ...d,
    label: new Date(d.date).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
  }));
  const totalToolCalls = (perf?.tool_usage ?? []).reduce((s, t) => s + t.calls, 0);
  const radarData = (perf?.tool_usage ?? []).map((t) => ({
    tool: t.tool.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    avg_calls_per_job: t.avg_calls_per_job,
    success_rate: t.success_rate,
    avg_elapsed_s: t.avg_elapsed_s,
  }));
  const hasPerfData = (perf?.jobs_analyzed ?? 0) > 0;

  const tooltipStyle: React.CSSProperties = {
    borderRadius: "10px", border: `1px solid ${LINE}`, fontSize: "12px",
    boxShadow: "0 6px 20px rgba(130,110,88,0.14)", padding: "8px 12px",
  };

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: ADMIN_BG, overflow: "hidden" }}>
      <AdminSidebar adminName={adminName} activePage="analytics" onNavigate={onNavigate} onLogout={onLogout} />

      <div className="anim-page" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Top bar */}
        <div style={{ height: "60px", background: SURFACE, borderBottom: `1px solid ${LINE}`, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 28px", flexShrink: 0, boxShadow: "0 1px 3px rgba(130,110,88,0.06)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <BarChart2 size={18} color={INK} />
            <span style={{ fontSize: "15px", fontWeight: 700, color: INK }}>Analytics &amp; Model Performance</span>
          </div>
          <button onClick={load} title="Refresh"
            style={{ display: "inline-flex", alignItems: "center", gap: "7px", background: ADMIN_BG, border: `1px solid ${LINE}`, borderRadius: "999px", padding: "7px 14px", fontSize: "12px", fontWeight: 600, color: SUB, cursor: "pointer" }}>
            <RefreshCw size={13} style={loading ? { animation: "spin 1s linear infinite" } : undefined} /> Refresh
          </button>
        </div>

        {/* Scrollable body */}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "26px 28px 40px", display: "flex", flexDirection: "column", gap: "18px" }}>

          {/* Section intro */}
          <div>
            <h1 style={{ fontSize: "20px", fontWeight: 800, color: INK, margin: 0, letterSpacing: "-0.02em" }}>Model performance</h1>
            <p style={{ fontSize: "13px", color: SUB, margin: "4px 0 0" }}>How the AI is doing, measured against human corrections.</p>
          </div>

          {error && (
            <div style={{ display: "flex", alignItems: "center", gap: "10px", background: "#fdecec", border: "1px solid #f5b5b5", borderRadius: "12px", padding: "12px 16px", fontSize: "13px", color: "#b91c1c" }}>
              <AlertTriangle size={15} /> {error}
            </div>
          )}

          {/* KPI row */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: "16px" }}>
            <KpiCard label="Total Corrections" value={totalCorrections} sub="Detection-level annotations" accent={PASTEL.blue} tint={PASTEL_TINT.blue} icon={<ClipboardList size={17} />} />
            <KpiCard label="Coverage" value={`${coverage}%`} sub="Jobs with human review" accent={PASTEL.purple} tint={PASTEL_TINT.purple} icon={<ShieldCheck size={17} />} />
            <KpiCard label="AI Accuracy" value={`${aiAccuracy.toFixed(1)}%`} sub="Type-1 (no error) fraction" accent={TEAL} tint={TEAL_TINT} icon={<Target size={17} />} />
            <KpiCard label="Correction Rate" value={`${corrRate.toFixed(1)}%`} sub="Errors found by reviewers" accent={PASTEL.gold} tint={PASTEL_TINT.gold} icon={<TrendingUp size={17} />} />
          </div>

          {!hasData && !loading && (
            <div style={{ ...card, textAlign: "center", padding: "64px 32px", color: SUB, fontSize: "14px" }}>
              No corrections saved yet. Review jobs on the <b style={{ color: INK }}>Assessment Jobs</b> page to generate analytics.
            </div>
          )}

          {hasData && (
            <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: "18px" }}>

              {/* Bar chart — accuracy by class */}
              <ChartCard title="AI Accuracy by Damage Class" subtitle="Share of detections the reviewer marked correct (T1)">
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={barData} margin={{ top: 8, right: 8, left: -12, bottom: 4 }} barCategoryGap="28%">
                    <CartesianGrid vertical={false} stroke={LINE} strokeDasharray="3 3" />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: SUB }} tickLine={false} axisLine={{ stroke: LINE }} interval={0} angle={-12} dy={8} height={40} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: FAINT }} tickLine={false} axisLine={false} unit="%" />
                    <Tooltip
                      cursor={{ fill: "rgba(130,110,88,0.06)" }}
                      formatter={(val: number, _n, p: any) => [`${val}%  ·  ${p?.payload?.correct}/${p?.payload?.total} correct`, "Accuracy"]}
                      contentStyle={tooltipStyle}
                    />
                    <Bar dataKey="accuracy" radius={[6, 6, 0, 0]} maxBarSize={54}>
                      {barData.map((entry) => (
                        <Cell key={entry.name} fill={entry.total > 0 ? accuracyColor(entry.accuracy) : "#EEE7DC"} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </ChartCard>

              {/* Donut — correction type breakdown */}
              <ChartCard title="Correction Type Breakdown" subtitle="What kind of errors reviewers found">
                {pieData.length > 0 ? (
                  <>
                    <div style={{ position: "relative", width: "100%", height: 190 }}>
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%"
                            innerRadius={58} outerRadius={86} paddingAngle={2} stroke="none">
                            {pieData.map((entry) => <Cell key={entry.key} fill={entry.fill} />)}
                          </Pie>
                          <Tooltip formatter={(val: number, name: string) => [`${val}`, name]} contentStyle={tooltipStyle} />
                        </PieChart>
                      </ResponsiveContainer>
                      {/* center total */}
                      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
                        <div style={{ fontSize: "26px", fontWeight: 800, color: INK, lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>{totalCorrections}</div>
                        <div style={{ fontSize: "10.5px", color: FAINT, letterSpacing: "0.04em", textTransform: "uppercase", marginTop: "3px" }}>Corrections</div>
                      </div>
                    </div>
                    {/* custom legend with counts */}
                    <div style={{ display: "flex", flexDirection: "column", gap: "7px", marginTop: "14px", paddingTop: "12px", borderTop: `1px solid ${LINE}` }}>
                      {pieData.map((d) => (
                        <div key={d.key} style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" }}>
                          <span style={{ width: "9px", height: "9px", borderRadius: "3px", background: d.fill, flexShrink: 0 }} />
                          <span style={{ color: SUB, flex: 1 }}>{d.name}</span>
                          <span style={{ color: INK, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{d.value}</span>
                          <span style={{ color: FAINT, width: "42px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                            {Math.round((d.value / totalCorrections) * 100)}%
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div style={{ height: "220px", display: "flex", alignItems: "center", justifyContent: "center", color: FAINT, fontSize: "13px" }}>No data yet</div>
                )}
              </ChartCard>
            </div>
          )}

          {/* ── Model Performance (latency, iterations, tool usage) ────────── */}
          <div style={{ marginTop: "6px" }}>
            <h2 style={{ fontSize: "17px", fontWeight: 800, color: INK, margin: 0, letterSpacing: "-0.02em" }}>Pipeline performance</h2>
            <p style={{ fontSize: "12.5px", color: SUB, margin: "4px 0 0" }}>
              Real latency, iteration, and tool-usage data pulled from every finished job's report — not estimated.
            </p>
          </div>

          {!hasPerfData && !loading && (
            <div style={{ ...card, textAlign: "center", padding: "48px 32px", color: SUB, fontSize: "14px" }}>
              No finished jobs with performance data yet.
            </div>
          )}

          {hasPerfData && (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: "16px" }}>
                <KpiCard label="Avg Inference Time" value={`${perf!.avg_inference_s ?? 0}s`} sub={`Peak ${perf!.max_inference_s ?? 0}s`} accent={PASTEL.blue} tint={PASTEL_TINT.blue} icon={<Clock size={17} />} />
                <KpiCard label="Avg Iterations / Job" value={perf!.avg_iterations ?? 0} sub="VLM agent loop turns" accent={PASTEL.purple} tint={PASTEL_TINT.purple} icon={<Repeat size={17} />} />
                <KpiCard label="Total Tool Calls" value={totalToolCalls} sub={`Across ${perf!.jobs_analyzed} jobs`} accent={TEAL} tint={TEAL_TINT} icon={<Wrench size={17} />} />
                <KpiCard label="Jobs Analyzed" value={perf!.jobs_analyzed} sub="With a persisted report" accent={PASTEL.gold} tint={PASTEL_TINT.gold} icon={<BarChart2 size={17} />} />
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: "18px" }}>
                {/* Inference time trend */}
                <ChartCard title="Inference Time Trend" subtitle="Average wall-clock time per job, by day">
                  {trendData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={240}>
                      <LineChart data={trendData} margin={{ top: 8, right: 8, left: -12, bottom: 4 }}>
                        <CartesianGrid vertical={false} stroke={LINE} strokeDasharray="3 3" />
                        <XAxis dataKey="label" tick={{ fontSize: 11, fill: SUB }} tickLine={false} axisLine={{ stroke: LINE }} />
                        <YAxis tick={{ fontSize: 11, fill: FAINT }} tickLine={false} axisLine={false} unit="s" />
                        <Tooltip
                          formatter={(val: number, _n, p: any) => [`${val}s avg · ${p?.payload?.job_count} job(s)`, "Inference time"]}
                          contentStyle={tooltipStyle}
                        />
                        <Line type="monotone" dataKey="avg_inference_s" stroke={PASTEL.blue} strokeWidth={2.5} dot={{ r: 3, fill: PASTEL.blue }} />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <div style={{ height: "220px", display: "flex", alignItems: "center", justifyContent: "center", color: FAINT, fontSize: "13px" }}>No data yet</div>
                  )}
                </ChartCard>

                {/* Iteration count distribution */}
                <ChartCard title="Iteration Distribution" subtitle="How many agent-loop turns jobs typically take">
                  {(perf?.iteration_distribution.length ?? 0) > 0 ? (
                    <ResponsiveContainer width="100%" height={240}>
                      <BarChart data={perf!.iteration_distribution} margin={{ top: 8, right: 8, left: -12, bottom: 4 }} barCategoryGap="24%">
                        <CartesianGrid vertical={false} stroke={LINE} strokeDasharray="3 3" />
                        <XAxis dataKey="iterations" tick={{ fontSize: 11, fill: SUB }} tickLine={false} axisLine={{ stroke: LINE }} />
                        <YAxis tick={{ fontSize: 11, fill: FAINT }} tickLine={false} axisLine={false} allowDecimals={false} />
                        <Tooltip formatter={(val: number) => [`${val} job(s)`, "Count"]} contentStyle={tooltipStyle} />
                        <Bar dataKey="job_count" radius={[6, 6, 0, 0]} maxBarSize={40} fill={PASTEL.purple} />
                      </BarChart>
                    </ResponsiveContainer>
                  ) : (
                    <div style={{ height: "220px", display: "flex", alignItems: "center", justifyContent: "center", color: FAINT, fontSize: "13px" }}>No data yet</div>
                  )}
                </ChartCard>
              </div>

              {/* Tool usage profile — spider/radar chart */}
              <ChartCard title="Tool Usage Profile" subtitle="Average calls per job, by VLM tool (hover for success rate &amp; latency)">
                {radarData.length > 0 ? (
                  <ResponsiveContainer width="100%" height={300}>
                    <RadarChart data={radarData} outerRadius="72%">
                      <PolarGrid stroke={LINE} />
                      <PolarAngleAxis dataKey="tool" tick={{ fontSize: 12, fill: SUB }} />
                      <PolarRadiusAxis tick={{ fontSize: 10, fill: FAINT }} axisLine={false} />
                      <Radar name="Avg calls/job" dataKey="avg_calls_per_job" stroke={PASTEL.blue} fill={PASTEL.blue} fillOpacity={0.35} />
                      <Tooltip
                        formatter={(val: number, _n, p: any) => [
                          `${val} calls/job · ${p?.payload?.success_rate}% success · ${p?.payload?.avg_elapsed_s}s avg`,
                          "Tool",
                        ]}
                        contentStyle={tooltipStyle}
                      />
                    </RadarChart>
                  </ResponsiveContainer>
                ) : (
                  <div style={{ height: "220px", display: "flex", alignItems: "center", justifyContent: "center", color: FAINT, fontSize: "13px" }}>No tool calls recorded yet</div>
                )}
              </ChartCard>
            </>
          )}
        </div>
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
