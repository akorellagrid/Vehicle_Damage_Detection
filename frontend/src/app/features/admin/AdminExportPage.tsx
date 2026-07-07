import { useEffect, useState } from "react";
import { AlertTriangle, Download, RefreshCw } from "lucide-react";
import { AdminSidebar } from "./AdminSidebar";
import { getAdminStats, getExportUrl, getReasoningExportUrl, AdminStats } from "./adminApi";

interface Props {
  adminName: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
}

// ── Inline bar ────────────────────────────────────────────────────────────────

function TypeBar({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const pct = total > 0 ? Math.max(2, (value / total) * 100) : 0;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "8px" }}>
      <div style={{ width: "110px", fontSize: "12px", color: "#685D54", flexShrink: 0 }}>{label}</div>
      <div style={{ flex: 1, height: "8px", background: "#EFE8DC", borderRadius: "4px", overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: color, borderRadius: "4px", transition: "width 0.5s ease" }} />
      </div>
      <div style={{ width: "30px", textAlign: "right", fontSize: "12px", fontWeight: 700, color: "#232323", flexShrink: 0 }}>{value}</div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export function AdminExportPage({ adminName, onNavigate, onLogout }: Props) {
  const [stats,   setStats]   = useState<AdminStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const s = await getAdminStats();
      setStats(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load stats");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const bd = stats?.corrections.type_breakdown ?? {};
  const bdTotal = Object.values(bd).reduce((a, b) => a + b, 0);

  const typeRows = [
    { key: "no_error",        label: "T1 No Error",    color: "#22c55e" },
    { key: "wrong_bbox_only", label: "T2 Wrong BBox",  color: "#f59e0b" },
    { key: "wrong_cls_only",  label: "T3 Wrong Class", color: "#3b82f6" },
    { key: "wrong_both",      label: "T4 Both Wrong",  color: "#ef4444" },
    { key: "not_detected",    label: "T5 Missed",      color: "#a855f7" },
  ];

  const correctionsSample = `{
  "job_id": "vda_abc123",
  "corrections": [
    {
      "detection_index": 0,
      "correction_type": 1,
      "original": { "damage": "dent", "part": "hood", "severity": "moderate" },
      "corrected_damage": null,
      "corrected_part": null
    }
  ],
  "summary": { "no_error": 2, "wrong_cls_only": 1 }
}`;

  const reasoningSample = `{
  "job_id": "vda_abc123",
  "reasoning_layer": "vlm_thought",
  "vlm_reasoning_text": "I see a dent on the front bumper...",
  "admin_comment": "Correct observation, but missed the scratch",
  "reasoning_quality": "incomplete"
}`;

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: "#FBF7F4", overflow: "hidden" }}>
      <AdminSidebar adminName={adminName} activePage="export" onNavigate={onNavigate} onLogout={onLogout} />

      <div className="anim-page" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Top bar */}
        <div style={{ height: "60px", background: "#ffffff", borderBottom: "1px solid rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 28px", flexShrink: 0, boxShadow: "0 1px 3px rgba(130,110,88,0.07)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <Download size={18} color="#232323" />
            <span style={{ fontSize: "15px", fontWeight: 700, color: "#232323" }}>Export & Training Data</span>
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

          {/* Row 1 — training readiness cards */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "16px" }}>
            {[
              {
                label: "Corrections Ready",
                value: stats?.corrections.total ?? "—",
                sub: "For GEPA fine-tuning",
                accent: "#10b981",
              },
              {
                label: "Coverage",
                value: stats ? `${stats.corrections.coverage_pct}%` : "—",
                sub: "Jobs with human review",
                accent: "#232323",
              },
              {
                label: "Reasoning Comments",
                value: stats?.corrections.reasoning_comments ?? "—",
                sub: "VLM thought annotations",
                accent: "#f59e0b",
              },
            ].map((card) => (
              <div key={card.label} style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2", padding: "20px 22px", boxShadow: "0 1px 3px rgba(130,110,88,0.07)" }}>
                <div style={{ fontSize: "11px", fontWeight: 600, color: "#685D54", letterSpacing: "0.04em", textTransform: "uppercase", marginBottom: "8px" }}>{card.label}</div>
                <div style={{ fontSize: "28px", fontWeight: 800, color: card.accent, lineHeight: 1.1 }}>{card.value}</div>
                <div style={{ fontSize: "11px", color: "#aaaaaa", marginTop: "6px" }}>{card.sub}</div>
              </div>
            ))}
          </div>

          {/* Row 2 — export panels */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>

            {/* Panel 1 — Correction Annotations */}
            <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2", padding: "24px", boxShadow: "0 1px 3px rgba(130,110,88,0.07)", display: "flex", flexDirection: "column", gap: "16px" }}>
              <div>
                <div style={{ fontSize: "14px", fontWeight: 700, color: "#232323", marginBottom: "6px" }}>Correction Annotations (JSONL)</div>
                <div style={{ fontSize: "12px", color: "#685D54", lineHeight: 1.6 }}>
                  Human-in-the-loop correction records. Each line is a job with detection-level annotation types (T1–T5). Use for GEPA supervised fine-tuning.
                </div>
              </div>

              {bdTotal > 0 && (
                <div>
                  <div style={{ fontSize: "11px", fontWeight: 600, color: "#685D54", letterSpacing: "0.04em", textTransform: "uppercase", marginBottom: "10px" }}>Correction Type Breakdown</div>
                  {typeRows.map((row) => (
                    <TypeBar key={row.key} label={row.label} value={bd[row.key] ?? 0} total={bdTotal} color={row.color} />
                  ))}
                </div>
              )}

              {bdTotal === 0 && (
                <div style={{ fontSize: "12px", color: "#aaaaaa", padding: "12px 0" }}>No corrections yet — breakdown will appear here once jobs are reviewed.</div>
              )}

              <button
                onClick={() => { window.location.href = getExportUrl(); }}
                style={{ alignSelf: "flex-start", display: "flex", alignItems: "center", gap: "8px", padding: "10px 20px", background: "var(--admin-accent, #232323)", color: "var(--admin-accent-fg, #fff)", border: "none", borderRadius: "9px", fontSize: "13px", fontWeight: 700, cursor: "pointer", marginTop: "auto" }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "#222")}
                onMouseLeave={(e) => (e.currentTarget.style.background = "#232323")}
              >
                <Download size={14} /> Download JSONL
              </button>
            </div>

            {/* Panel 2 — VLM Reasoning Comments */}
            <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2", padding: "24px", boxShadow: "0 1px 3px rgba(130,110,88,0.07)", display: "flex", flexDirection: "column", gap: "16px" }}>
              <div>
                <div style={{ fontSize: "14px", fontWeight: 700, color: "#232323", marginBottom: "6px" }}>VLM Reasoning Comments (JSONL)</div>
                <div style={{ fontSize: "12px", color: "#685D54", lineHeight: 1.6 }}>
                  Admin annotations on VLM thought process — final thoughts, tool call quality, detection descriptions. Use for reasoning RLHF or DPO datasets.
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: "12px", color: "#685D54" }}>Total comments</span>
                  <span style={{ fontSize: "14px", fontWeight: 700, color: "#232323" }}>{stats?.corrections.reasoning_comments ?? "—"}</span>
                </div>
                <div style={{ fontSize: "11px", color: "#aaaaaa", lineHeight: 1.5 }}>
                  Comments cover reasoning layers: <em>vlm_thought</em>, <em>tool_call</em>, <em>detection_description</em>, and <em>overall</em>. Each comment includes a quality rating (correct / misleading / wrong / incomplete).
                </div>
              </div>

              <button
                onClick={() => { window.location.href = getReasoningExportUrl(); }}
                style={{ alignSelf: "flex-start", display: "flex", alignItems: "center", gap: "8px", padding: "10px 20px", background: "var(--admin-accent, #232323)", color: "var(--admin-accent-fg, #fff)", border: "none", borderRadius: "9px", fontSize: "13px", fontWeight: 700, cursor: "pointer", marginTop: "auto" }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "#463d34")}
                onMouseLeave={(e) => (e.currentTarget.style.background = "#232323")}
              >
                <Download size={14} /> Download JSONL
              </button>
            </div>
          </div>

          {/* Row 3 — How to use + format samples */}
          <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #EAE0D2", padding: "24px", boxShadow: "0 1px 3px rgba(130,110,88,0.07)" }}>
            <div style={{ fontSize: "14px", fontWeight: 700, color: "#232323", marginBottom: "16px" }}>How to Use This Data</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "24px" }}>
              <div>
                <div style={{ fontSize: "12px", fontWeight: 700, color: "#232323", marginBottom: "6px" }}>Correction Annotations → GEPA Fine-tuning</div>
                <div style={{ fontSize: "12px", color: "#685D54", lineHeight: 1.7, marginBottom: "12px" }}>
                  The corrections JSONL contains detection-level annotation types (T1–T5) for every reviewed job. Feed this to a GEPA (Grounded Error-corrected Prediction Annotation) pipeline to supervise VLM fine-tuning. Focus on T3 (wrong class) and T4 (both wrong) to improve spatial and semantic understanding.
                </div>
                <div style={{ fontSize: "11px", fontWeight: 600, color: "#685D54", marginBottom: "6px", letterSpacing: "0.04em", textTransform: "uppercase" }}>Format sample</div>
                <pre style={{ background: "#EFE8DC", borderRadius: "8px", padding: "12px 14px", fontSize: "11px", color: "#232323", overflowX: "auto", lineHeight: 1.6, margin: 0, whiteSpace: "pre-wrap" }}>{correctionsSample}</pre>
              </div>
              <div>
                <div style={{ fontSize: "12px", fontWeight: 700, color: "#232323", marginBottom: "6px" }}>Reasoning Comments → RLHF / DPO</div>
                <div style={{ fontSize: "12px", color: "#685D54", lineHeight: 1.7, marginBottom: "12px" }}>
                  Reasoning comments annotate the quality of the VLM's thought process at multiple layers. Use correct vs wrong/misleading pairs for DPO (Direct Preference Optimisation) or as a reward signal for RLHF to improve chain-of-thought quality without sacrificing detection accuracy.
                </div>
                <div style={{ fontSize: "11px", fontWeight: 600, color: "#685D54", marginBottom: "6px", letterSpacing: "0.04em", textTransform: "uppercase" }}>Format sample</div>
                <pre style={{ background: "#EFE8DC", borderRadius: "8px", padding: "12px 14px", fontSize: "11px", color: "#232323", overflowX: "auto", lineHeight: 1.6, margin: 0, whiteSpace: "pre-wrap" }}>{reasoningSample}</pre>
              </div>
            </div>
          </div>
        </div>
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
