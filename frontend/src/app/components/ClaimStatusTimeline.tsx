import { useEffect, useState } from "react";
import { FileText, ScanSearch, UserCheck, CheckCircle2, Check, X, Clock } from "lucide-react";
import type { Claim } from "../lib/claimsStore";
import { useNarrow } from "../lib/useNarrow";

type StageStatus = "done" | "current" | "pending" | "rejected";

interface Stage {
  key: string;
  label: string;
  actor: string;
  ts?: string;
  status: StageStatus;
  icon: React.ReactNode;
}

// Warm, muted palette matching the dashboard theme.
const STATUS_COLOR: Record<StageStatus, string> = {
  done: "#5c9e70",
  current: "#c79a2e",
  pending: "#c4bcae",
  rejected: "#c0392b",
};

function fmtTs(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Derive the five lifecycle stages + their status from the claim. */
export function buildClaimTimeline(c: Claim): Stage[] {
  const rejected = c.adminDecision === "ADMIN_REJECTED";
  const revised = !!c.humanRevised;
  const auto = c.status === "auto-approved" || c.status === "no-damage";
  const reviewer = c.reviewedBy ?? "Adjuster";
  const reviewTs = c.adminRevisionAt;

  const fnol: Stage = { key: "fnol", label: "FNOL", actor: "Policyholder", ts: c.createdAt, status: "done", icon: <FileText size={16} /> };
  const assess: Stage = { key: "assess", label: "AI Assessment", actor: "CrashLens AI", ts: c.createdAt, status: "done", icon: <ScanSearch size={16} /> };

  let review: Stage, approval: Stage;

  if (rejected) {
    review = { key: "review", label: "Human Review", actor: reviewer, ts: reviewTs, status: "done", icon: <UserCheck size={16} /> };
    approval = { key: "approval", label: "Rejected", actor: reviewer, ts: reviewTs, status: "rejected", icon: <X size={16} /> };
  } else if (revised) {
    review = { key: "review", label: "Human Review", actor: reviewer, ts: reviewTs, status: "done", icon: <UserCheck size={16} /> };
    approval = { key: "approval", label: "Approved", actor: reviewer, ts: reviewTs, status: "done", icon: <CheckCircle2 size={16} /> };
  } else if (auto) {
    review = { key: "review", label: "Human Review", actor: "Not required", status: "done", icon: <UserCheck size={16} /> };
    approval = { key: "approval", label: c.status === "no-damage" ? "No Damage" : "Auto-Approved", actor: "CrashLens AI", ts: c.createdAt, status: "done", icon: <CheckCircle2 size={16} /> };
  } else {
    // pending review
    review = { key: "review", label: "Human Review", actor: "Adjuster", status: "current", icon: <UserCheck size={16} /> };
    approval = { key: "approval", label: "Approval", actor: "Pending", status: "pending", icon: <CheckCircle2 size={16} /> };
  }

  return [fnol, assess, review, approval];
}

function NodeCircle({ stage, size = 38 }: { stage: Stage; size?: number }) {
  const c = STATUS_COLOR[stage.status];
  const filled = stage.status !== "pending";
  return (
    <span style={{ position: "relative", display: "inline-flex", flexShrink: 0 }}>
      {stage.status === "current" && (
        <span style={{ position: "absolute", inset: `-4px`, borderRadius: "50%", border: `2px solid ${c}`, animation: "cstPulse 1.6s ease-out infinite" }} />
      )}
      <span style={{
        width: `${size}px`, height: `${size}px`, borderRadius: "50%",
        display: "flex", alignItems: "center", justifyContent: "center",
        background: filled ? c : "#ffffff", border: `2px solid ${c}`,
        color: filled ? "#ffffff" : "#A39382", flexShrink: 0,
      }}>
        {stage.status === "done" ? <Check size={17} /> : stage.status === "rejected" ? <X size={17} /> : stage.status === "current" ? <Clock size={16} /> : stage.icon}
      </span>
    </span>
  );
}

export function ClaimStatusTimeline({ claim }: { claim: Claim }) {
  const stages = buildClaimTimeline(claim);
  const n = stages.length;
  const narrow = useNarrow(760);

  const currentIdx = stages.findIndex((s) => s.status === "current");
  const lastDone = stages.reduce((m, s, i) => (s.status === "done" || s.status === "rejected" ? i : m), -1);
  const activeIndex = currentIdx >= 0 ? currentIdx : Math.max(0, lastDone);
  const rejected = stages.some((s) => s.status === "rejected");
  const fillColor = rejected ? "#c0392b" : "#5c9e70";

  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const keyframes = `@keyframes cstPulse { 0% { transform: scale(1); opacity: 0.7; } 100% { transform: scale(1.5); opacity: 0; } }`;

  // ── Vertical (mobile) ───────────────────────────────────────────────────────
  if (narrow) {
    const fillPct = mounted ? (activeIndex / Math.max(1, n - 1)) * 100 : 0;
    return (
      <div style={{ position: "relative", padding: "4px 0", fontFamily: "'Inter', system-ui, sans-serif" }}>
        <style>{keyframes}</style>
        {/* vertical track */}
        <div style={{ position: "absolute", left: "18px", top: "24px", bottom: "24px", width: "2px", background: "#E5DED2" }} />
        <div style={{ position: "absolute", left: "18px", top: "24px", width: "2px", height: `calc(${fillPct}% )`, maxHeight: "calc(100% - 48px)", background: fillColor, transition: "height 0.9s cubic-bezier(0.16,1,0.3,1)" }} />
        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          {stages.map((s, i) => (
            <div key={s.key} style={{ display: "flex", alignItems: "flex-start", gap: "14px", opacity: mounted ? 1 : 0, transform: mounted ? "none" : "translateX(-6px)", transition: `opacity 0.4s ${i * 0.08}s, transform 0.4s ${i * 0.08}s` }}>
              <NodeCircle stage={s} size={36} />
              <div style={{ paddingTop: "2px" }}>
                <div style={{ fontSize: "13px", fontWeight: 700, color: "#232323" }}>{s.label}</div>
                <div style={{ fontSize: "11px", color: "#685D54" }}>{s.actor}{fmtTs(s.ts) ? ` · ${fmtTs(s.ts)}` : ""}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // ── Horizontal (desktop) ────────────────────────────────────────────────────
  const inset = 50 / n; // % — half a cell, aligns the track to node centers
  const fillW = mounted ? (activeIndex * 100) / n : 0;

  return (
    <div style={{ position: "relative", padding: "6px 0 2px", fontFamily: "'Inter', system-ui, sans-serif" }}>
      <style>{keyframes}</style>
      {/* Track + animated progress (node centers sit at top: 19px) */}
      <div style={{ position: "absolute", top: "19px", left: `${inset}%`, right: `${inset}%`, height: "2px", background: "#E5DED2" }} />
      <div style={{ position: "absolute", top: "19px", left: `${inset}%`, width: `${fillW}%`, height: "2px", background: fillColor, transition: "width 0.9s cubic-bezier(0.16,1,0.3,1)" }} />

      <div style={{ display: "flex" }}>
        {stages.map((s, i) => (
          <div key={s.key} style={{
            flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: "8px",
            opacity: mounted ? 1 : 0, transform: mounted ? "none" : "translateY(6px)",
            transition: `opacity 0.4s ${i * 0.09}s, transform 0.4s ${i * 0.09}s`,
          }}>
            <NodeCircle stage={s} />
            <div style={{ minWidth: 0, padding: "0 4px" }}>
              <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#232323", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.label}</div>
              <div style={{ fontSize: "10.5px", color: "#685D54", marginTop: "1px" }}>{s.actor}</div>
              {fmtTs(s.ts) && <div style={{ fontSize: "10px", color: "#A39382", marginTop: "1px" }}>{fmtTs(s.ts)}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
