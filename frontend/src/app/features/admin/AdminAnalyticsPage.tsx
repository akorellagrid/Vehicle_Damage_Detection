import { useEffect, useState } from "react";
import { AlertTriangle, RefreshCw, BarChart2 } from "lucide-react";
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Cell,
  PieChart, Pie, Legend,
} from "recharts";
import { AdminSidebar } from "./AdminSidebar";
import {
  getAdminStats, listCorrections,
  AdminStats, AdminCorrectionRecord,
} from "./adminApi";
import { PASTEL, PASTEL_TINT, ADMIN_BG } from "./adminTheme";

interface Props {
  adminName: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
}

// ── Colour helpers ─────────────────────────────────────────────────────────────

function accuracyColor(pct: number): string {
  if (pct > 70) return PASTEL.green;
  if (pct >= 40) return PASTEL.gold;
  return PASTEL.pink;
}

const CORRECTION_TYPE_COLORS: Record<number, string> = {
  1: PASTEL.green,   // no error
  2: PASTEL.gold,    // wrong bbox
  3: PASTEL.blue,    // wrong class
  4: PASTEL.pink,    // both wrong
  5: PASTEL.purple,  // missed
};
const CORRECTION_TYPE_LABELS: Record<number, string> = {
  1: "T1 No Error",
  2: "T2 Wrong BBox",
  3: "T3 Wrong Class",
  4: "T4 Both Wrong",
  5: "T5 Missed",
};

const DAMAGE_CLASSES = ["dent", "scratch", "crack", "glass_shatter", "lamp_broken", "tire_flat"];

// ── KPI card ──────────────────────────────────────────────────────────────────

function KpiCard({ label, value, sub, accent, tint }: { label: string; value: string | number; sub?: string; accent?: string; tint?: string }) {
  return (
    <div style={{
      background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2",
      borderTop: `3px solid ${accent ?? "#EAE0D2"}`,
      padding: "18px 22px 20px", boxShadow: "0 1px 3px rgba(130,110,88,0.07)",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: "7px", marginBottom: "8px" }}>
        <span style={{ width: "9px", height: "9px", borderRadius: "3px", background: tint ?? accent ?? "#EAE0D2", flexShrink: 0 }} />
        <span style={{ fontSize: "11px", fontWeight: 600, color: "#4F6B6B", letterSpacing: "0.04em", textTransform: "uppercase" }}>{label}</span>
      </div>
      <div style={{ fontSize: "28px", fontWeight: 800, color: "#2F4F4F", lineHeight: 1.1 }}>{value}</div>
      {sub && <div style={{ fontSize: "11px", color: "#aaaaaa", marginTop: "6px" }}>{sub}</div>}
    </div>
  );
}

// ── Per-class accuracy table row ───────────────────────────────────────────────

function AccuracyRow({ cls, total, correct, accuracy, idx }: { cls: string; total: number; correct: number; accuracy: number; idx: number }) {
  const color = accuracyColor(accuracy);
  return (
    <tr style={{ background: idx % 2 === 0 ? "#fff" : "#EFE8DC", borderBottom: "1px solid rgba(130,110,88,0.07)" }}>
      <td style={{ padding: "11px 16px", fontWeight: 600, fontSize: "13px", color: "#2F4F4F" }}>{cls}</td>
      <td style={{ padding: "11px 16px", textAlign: "center", fontSize: "13px", color: "#2F4F4F" }}>{total}</td>
      <td style={{ padding: "11px 16px", textAlign: "center", fontSize: "13px", color: "#10b981", fontWeight: 700 }}>{correct}</td>
      <td style={{ padding: "11px 16px", textAlign: "center", fontSize: "13px", color: "#ef4444", fontWeight: 700 }}>{total - correct}</td>
      <td style={{ padding: "11px 16px", textAlign: "center" }}>
        <span style={{ fontWeight: 700, fontSize: "13px", color: "#2F4F4F" }}>{accuracy.toFixed(1)}%</span>
      </td>
      <td style={{ padding: "11px 16px", minWidth: "120px" }}>
        <div style={{ height: "8px", background: "#EFE8DC", borderRadius: "4px", overflow: "hidden" }}>
          <div style={{ width: `${Math.max(1, accuracy)}%`, height: "100%", background: color, borderRadius: "4px", transition: "width 0.5s ease" }} />
        </div>
      </td>
    </tr>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export function AdminAnalyticsPage({ adminName, onNavigate, onLogout }: Props) {
  const [stats,       setStats]       = useState<AdminStats | null>(null);
  const [corrections, setCorrections] = useState<AdminCorrectionRecord[]>([]);
  const [loading,     setLoading]     = useState(true);
  const [error,       setError]       = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [statsData, corrData] = await Promise.all([getAdminStats(), listCorrections()]);
      setStats(statsData);
      setCorrections((corrData.corrections as AdminCorrectionRecord[]) ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load analytics");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  // ── Derived data ─────────────────────────────────────────────────────────────

  // Per-class accuracy
  const classAccuracy: Record<string, { total: number; correct: number }> = {};
  DAMAGE_CLASSES.forEach((cls) => { classAccuracy[cls] = { total: 0, correct: 0 }; });

  // Correction type distribution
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

  // Chart data
  const barData = DAMAGE_CLASSES.map((cls) => {
    const { total, correct } = classAccuracy[cls];
    const acc = total > 0 ? (correct / total) * 100 : 0;
    return { name: cls, accuracy: parseFloat(acc.toFixed(1)), total, correct };
  });

  const pieData = [1, 2, 3, 4, 5].map((t) => ({
    name: CORRECTION_TYPE_LABELS[t],
    value: typeCount[t] ?? 0,
    fill: CORRECTION_TYPE_COLORS[t],
  })).filter((d) => d.value > 0);

  const tableRows = [...barData].sort((a, b) => a.accuracy - b.accuracy);

  const hasData = totalCorrections > 0;

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: ADMIN_BG, overflow: "hidden" }}>
      <AdminSidebar adminName={adminName} activePage="analytics" onNavigate={onNavigate} onLogout={onLogout} />

      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Top bar */}
        <div style={{ height: "60px", background: "#ffffff", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 28px", flexShrink: 0, boxShadow: "0 1px 3px rgba(130,110,88,0.07)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <BarChart2 size={18} color="#2F4F4F" />
            <span style={{ fontSize: "15px", fontWeight: 700, color: "#2F4F4F" }}>Analytics & Model Performance</span>
          </div>
          {loading && <RefreshCw size={13} style={{ animation: "spin 1s linear infinite", color: "#aaaaaa" }} />}
        </div>

        {/* Scrollable body */}
        <div style={{ flex: 1, overflowY: "auto", padding: "28px", display: "flex", flexDirection: "column", gap: "20px" }}>

          {error && (
            <div style={{ display: "flex", alignItems: "center", gap: "10px", background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: "10px", padding: "12px 16px", fontSize: "13px", color: "#991b1b" }}>
              <AlertTriangle size={15} /> {error}
            </div>
          )}

          {!hasData && !loading && (
            <div style={{ textAlign: "center", padding: "64px 32px", background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2", color: "#4F6B6B", fontSize: "14px" }}>
              No corrections saved yet. Review jobs on the Assessment Jobs page to generate analytics.
            </div>
          )}

          {/* KPI row */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "16px" }}>
            <KpiCard label="Total Corrections" value={totalCorrections} sub="Detection-level annotations" accent={PASTEL.blue} tint={PASTEL_TINT.blue} />
            <KpiCard label="Coverage" value={`${coverage}%`} sub="Jobs with human review" accent={PASTEL.purple} tint={PASTEL_TINT.purple} />
            <KpiCard label="AI Accuracy" value={`${aiAccuracy.toFixed(1)}%`} sub="Type-1 (no error) fraction" accent={PASTEL.green} tint={PASTEL_TINT.green} />
            <KpiCard label="Correction Rate" value={`${corrRate.toFixed(1)}%`} sub="Errors found by reviewers" accent={PASTEL.gold} tint={PASTEL_TINT.gold} />
          </div>

          {hasData && (
            <>
              {/* Charts row */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>

                {/* Bar chart — accuracy by class */}
                <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2", padding: "20px 22px" }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#2F4F4F", marginBottom: "18px" }}>AI Accuracy by Damage Class</div>
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={barData} margin={{ top: 4, right: 8, left: -10, bottom: 4 }}>
                      <XAxis dataKey="name" tick={{ fontSize: 11, fill: "#4F6B6B" }} tickLine={false} axisLine={false} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: "#4F6B6B" }} tickLine={false} axisLine={false} unit="%" />
                      <Tooltip
                        formatter={(val: number) => [`${val}%`, "Accuracy"]}
                        contentStyle={{ borderRadius: "8px", border: "1px solid rgba(0,0,0,0.08)", fontSize: "12px" }}
                      />
                      <Bar dataKey="accuracy" radius={[4, 4, 0, 0]}>
                        {barData.map((entry) => (
                          <Cell key={entry.name} fill={accuracyColor(entry.accuracy)} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                {/* Pie chart — correction type breakdown */}
                <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2", padding: "20px 22px" }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#2F4F4F", marginBottom: "18px" }}>Correction Type Breakdown</div>
                  {pieData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={220}>
                      <PieChart>
                        <Pie
                          data={pieData}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="45%"
                          outerRadius={80}
                          stroke="none"
                        >
                          {pieData.map((entry) => (
                            <Cell key={entry.name} fill={entry.fill} />
                          ))}
                        </Pie>
                        <Tooltip
                          formatter={(val: number, name: string) => [`${val}`, name]}
                          contentStyle={{ borderRadius: "8px", border: "1px solid rgba(0,0,0,0.08)", fontSize: "12px" }}
                        />
                        <Legend iconType="circle" iconSize={10} wrapperStyle={{ fontSize: "11px", paddingTop: "4px" }} />
                      </PieChart>
                    </ResponsiveContainer>
                  ) : (
                    <div style={{ height: "220px", display: "flex", alignItems: "center", justifyContent: "center", color: "#aaaaaa", fontSize: "13px" }}>No data yet</div>
                  )}
                </div>
              </div>

              {/* Detail table */}
              <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2", overflow: "hidden" }}>
                <div style={{ padding: "16px 22px", borderBottom: "1px solid rgba(0,0,0,0.06)" }}>
                  <span style={{ fontSize: "13px", fontWeight: 700, color: "#2F4F4F" }}>Damage Class Accuracy Detail</span>
                  <span style={{ marginLeft: "8px", fontSize: "11px", color: "#aaaaaa" }}>(sorted worst first)</span>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr style={{ background: "#EFE8DC", position: "sticky", top: 0, zIndex: 1 }}>
                        {["Class", "Total Detections", "Correct (T1)", "Errors", "Accuracy", "Error Rate Bar"].map((h) => (
                          <th key={h} style={{ padding: "9px 16px", textAlign: h === "Class" || h === "Error Rate Bar" ? "left" : "center", fontSize: "10px", fontWeight: 700, color: "#4F6B6B", letterSpacing: "0.06em", borderBottom: "1px solid rgba(0,0,0,0.05)", whiteSpace: "nowrap" }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {tableRows.map((row, idx) => (
                        <AccuracyRow
                          key={row.name}
                          cls={row.name}
                          total={row.total}
                          correct={row.correct}
                          accuracy={row.accuracy}
                          idx={idx}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
