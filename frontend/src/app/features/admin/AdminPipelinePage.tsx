import { useEffect, useState } from "react";
import { Cpu, BarChart2, Clock, Repeat, Wrench, RefreshCw } from "lucide-react";
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid,
  LineChart, Line, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar,
} from "recharts";
import { AdminSidebar } from "./AdminSidebar";
import { getPerformanceStats, PerformanceStats } from "./adminApi";
import { PASTEL, PASTEL_TINT, ADMIN_BG } from "./adminTheme";

interface Props {
  adminName: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
}

const INK = "#232323", SUB = "#685D54", FAINT = "#A99F92", LINE = "#EAE0D2", SURFACE = "#ffffff";
const TEAL = "#8FBFB4", TEAL_TINT = "#E5F0ED";

const card: React.CSSProperties = {
  background: SURFACE, borderRadius: "16px", border: `1px solid ${LINE}`,
  boxShadow: "0 1px 2px rgba(130,110,88,0.05), 0 6px 20px rgba(130,110,88,0.04)",
};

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

export function AdminPipelinePage({ adminName, onNavigate, onLogout }: Props) {
  const [perf, setPerf] = useState<PerformanceStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      setPerf(await getPerformanceStats());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load pipeline data");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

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
      <AdminSidebar adminName={adminName} activePage="pipeline" onNavigate={onNavigate} onLogout={onLogout} />

      <div className="anim-page" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Top bar */}
        <div style={{ height: "60px", background: SURFACE, borderBottom: `1px solid ${LINE}`, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 28px", flexShrink: 0, boxShadow: "0 1px 3px rgba(130,110,88,0.06)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <Cpu size={18} color={INK} />
            <span style={{ fontSize: "15px", fontWeight: 700, color: INK }}>Pipeline Performance</span>
          </div>
          <button onClick={load} title="Refresh"
            style={{ display: "inline-flex", alignItems: "center", gap: "7px", background: ADMIN_BG, border: `1px solid ${LINE}`, borderRadius: "999px", padding: "7px 14px", fontSize: "12px", fontWeight: 600, color: SUB, cursor: "pointer" }}>
            <RefreshCw size={13} style={loading ? { animation: "spin 1s linear infinite" } : undefined} /> Refresh
          </button>
        </div>

        {/* Scrollable body */}
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "26px 28px 40px", display: "flex", flexDirection: "column", gap: "18px" }}>
          <div>
            <h1 style={{ fontSize: "20px", fontWeight: 800, color: INK, margin: 0, letterSpacing: "-0.02em" }}>Pipeline performance</h1>
            <p style={{ fontSize: "13px", color: SUB, margin: "4px 0 0" }}>
              Real latency, iteration, and tool-usage data pulled from every finished job's report — not estimated.
            </p>
          </div>

          {error && (
            <div style={{ ...card, padding: "16px 20px", color: "#b91c1c", fontSize: "13px" }}>{error}</div>
          )}

          {!hasPerfData && !loading && !error && (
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
                <ChartCard title="Inference Time Trend" subtitle="Average wall-clock time per job, by day">
                  {trendData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={240}>
                      <LineChart data={trendData} margin={{ top: 8, right: 8, left: -12, bottom: 4 }}>
                        <CartesianGrid vertical={false} stroke={LINE} strokeDasharray="3 3" />
                        <XAxis dataKey="label" tick={{ fontSize: 11, fill: SUB }} tickLine={false} axisLine={{ stroke: LINE }} />
                        <YAxis tick={{ fontSize: 11, fill: FAINT }} tickLine={false} axisLine={false} unit="s" />
                        <Tooltip formatter={(val: number, _n, p: any) => [`${val}s avg · ${p?.payload?.job_count} job(s)`, "Inference time"]} contentStyle={tooltipStyle} />
                        <Line type="monotone" dataKey="avg_inference_s" stroke={PASTEL.blue} strokeWidth={2.5} dot={{ r: 3, fill: PASTEL.blue }} />
                      </LineChart>
                    </ResponsiveContainer>
                  ) : (
                    <div style={{ height: "220px", display: "flex", alignItems: "center", justifyContent: "center", color: FAINT, fontSize: "13px" }}>No data yet</div>
                  )}
                </ChartCard>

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

              <ChartCard title="Tool Usage Profile" subtitle="Average calls per job, by VLM tool (hover for success rate &amp; latency)">
                {radarData.length > 0 ? (
                  <ResponsiveContainer width="100%" height={300}>
                    <RadarChart data={radarData} outerRadius="72%">
                      <PolarGrid stroke={LINE} />
                      <PolarAngleAxis dataKey="tool" tick={{ fontSize: 12, fill: SUB }} />
                      <PolarRadiusAxis tick={{ fontSize: 10, fill: FAINT }} axisLine={false} />
                      <Radar name="Avg calls/job" dataKey="avg_calls_per_job" stroke={PASTEL.blue} fill={PASTEL.blue} fillOpacity={0.35} />
                      <Tooltip formatter={(val: number, _n, p: any) => [`${val} calls/job · ${p?.payload?.success_rate}% success · ${p?.payload?.avg_elapsed_s}s avg`, "Tool"]} contentStyle={tooltipStyle} />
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
