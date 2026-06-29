/**
 * AdminClaimDetailPage — professional claim inspection & adjuster workspace.
 *
 * Layout:
 *   Top bar (2-tier): breadcrumb+status | save/rerun/sync actions
 *   Escalation alert when ESCALATE_TO_HUMAN
 *   Body: Left (canvas) | Right (tabs: Overview / Detections / Audit)
 *
 * Canvas: numbered boxes (1,2,3…) to avoid label overlap. Click selects.
 * Detect cards: numbered to match canvas, full cost display, inline editor.
 * Re-run: auto-saves corrections first so it never fails on "no corrections" error.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity, AlertTriangle, ArrowLeft, CheckCircle,
  Clock, Crosshair, Edit3, Eye, MousePointer, Plus, RefreshCw,
  Trash2, User, XCircle,
} from "lucide-react";
import {
  fetchJobImage,
  getJobDetail,
  overrideDecision,
  rerunWithCorrections,
  saveAdminCorrection,
  CORRECTION_LABELS,
  type DetectionWithBBox,
  type JobDetail,
  type DetectionCorrection,
  type CorrectionType,
} from "./adminApi";

// ── Constants ─────────────────────────────────────────────────────────────────

// MUST match the backend VALID_DAMAGE_CLASSES / VALID_PARTS sets
// (models/vlm_reasoning/pi_agent.py). Out of sync = the admin cannot keep or
// correct a detection to a class/part the model actually produces, which
// corrupts the GEPA ground-truth set.
const DAMAGE_TYPES = [
  "dent", "scratch", "crack", "glass_shatter", "lamp_broken", "tire_flat",
  "mirror_broken", "paint_damage", "scuff", "bent", "crumpled",
  "missing_part", "detached_part", "wheel_damage", "structural_damage",
];
const PARTS = [
  "front_bumper", "rear_bumper", "hood", "grill",
  "windshield", "rear_windshield",
  "left_fender", "right_fender",
  "front_left_door", "front_right_door", "rear_left_door", "rear_right_door",
  "front_left_window", "front_right_window", "rear_left_window", "rear_right_window",
  "roof_panel", "trunk_lid", "tailgate", "quarter_panel",
  "headlight", "taillight", "fog_lamp", "side_mirror",
  "wheel", "tire", "rocker_panel", "radiator_support",
];
const SEVERITIES = ["minor", "moderate", "severe"];

const SEV_COLOR: Record<string, { bg: string; fg: string }> = {
  minor:    { bg: "#d1fae5", fg: "#047857" },
  moderate: { bg: "#fff7ed", fg: "#c2410c" },
  severe:   { bg: "#fee2e2", fg: "#b91c1c" },
};

// Distinct colors per damage type for canvas boxes — covers every class in the
// backend VALID_DAMAGE_CLASSES set (models/vlm_reasoning/pi_agent.py).
const DMG_BOX_COLOR: Record<string, string> = {
  dent:              "#2563eb",
  scratch:           "#0891b2",
  crack:             "#7c3aed",
  glass_shatter:     "#059669",
  lamp_broken:       "#dc2626",
  tire_flat:         "#b45309",
  mirror_broken:     "#0ea5e9",
  paint_damage:      "#16a34a",
  scuff:             "#a3a30d",
  bent:              "#e0731a",
  crumpled:          "#c2410c",
  missing_part:      "#be123c",
  detached_part:     "#db2777",
  wheel_damage:      "#6b7280",
  structural_damage: "#991b1b",
};

type ImageTab = "original" | "annotated" | "masked" | "merged";
type RightTab = "overview" | "detections" | "audit";

// ── Types ─────────────────────────────────────────────────────────────────────

interface DetItem {
  uid: string;
  index: number;
  source: "ai" | "human";
  bbox: number[];
  damage: string;
  part: string;
  severity: string;
  confidence: number;
  deleted: boolean;
  bboxChanged: boolean;
  classChanged: boolean;
  origDamage: string;
  origPart: string;
  origSeverity: string;
  origBbox: number[];
  costMin: number;
  costMax: number;
}

interface AuditEntry {
  id: number;
  ts: string;
  action: "add" | "edit" | "delete" | "restore" | "save" | "rerun" | "sync" | "approve" | "reject";
  description: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const prettify = (s: string) =>
  s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const fmtCost = (min: number, max: number) => {
  if (!min && !max) return "—";
  return `₹${min.toLocaleString("en-IN")} – ₹${max.toLocaleString("en-IN")}`;
};

const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
};

function detItemsFromRaw(raw: DetectionWithBBox[] | undefined): DetItem[] {
  if (!raw) return [];
  return raw.map((d, i) => ({
    uid: `ai-${i}`,
    index: typeof d.index === "number" ? d.index : i,
    source: "ai" as const,
    bbox: d.bbox ?? [0, 0, 100, 100],
    damage: d.damage ?? "dent",
    part: d.part ?? "front_bumper",
    severity: d.severity ?? "moderate",
    confidence: d.confidence ?? 0,
    deleted: false, bboxChanged: false, classChanged: false,
    origDamage: d.damage ?? "dent",
    origPart: d.part ?? "front_bumper",
    origSeverity: d.severity ?? "moderate",
    origBbox: [...(d.bbox ?? [0, 0, 100, 100])],
    costMin: d.cost_min ?? 0,
    costMax: d.cost_max ?? 0,
  }));
}

function buildDetections(report: JobDetail["report"]): DetItem[] {
  return detItemsFromRaw(report?.detections_with_bbox);
}

/** Multi-view jobs: each uploaded photo has its own independent detection list. */
function buildViewDetections(report: JobDetail["report"], view: string): DetItem[] {
  return detItemsFromRaw(report?.per_view_detections?.[view]);
}

function buildCorrections(dets: DetItem[], view?: string | null): DetectionCorrection[] {
  const out: DetectionCorrection[] = [];
  let humanIdx = -1;
  for (const det of dets) {
    if (det.source === "ai") {
      let ct: CorrectionType = 1;
      if (det.deleted) ct = 4;
      else if (det.bboxChanged && det.classChanged) ct = 4;
      else if (det.bboxChanged) ct = 2;
      else if (det.classChanged) ct = 3;
      out.push({
        detection_index: det.index,
        correction_type: ct,
        correction_label: CORRECTION_LABELS[ct],
        original: { damage: det.origDamage, part: det.origPart, severity: det.origSeverity, bbox: det.origBbox },
        corrected_bbox: (ct !== 1 && !det.deleted) ? det.bbox : null,
        corrected_damage: (ct !== 1 && !det.deleted) ? det.damage : null,
        corrected_part: (ct !== 1 && !det.deleted) ? det.part : null,
        corrected_severity: (ct !== 1 && !det.deleted) ? det.severity : null,
        view: view ?? null,
      });
    } else if (!det.deleted) {
      // Only include human-drawn detections that were NOT subsequently trashed.
      // Deleted human detections have no correction record — they never existed
      // from the AI's perspective, so omitting them is the correct no-op.
      out.push({
        detection_index: humanIdx--,
        correction_type: 5,
        correction_label: CORRECTION_LABELS[5],
        original: null,
        corrected_bbox: det.bbox,
        corrected_damage: det.damage,
        corrected_part: det.part,
        corrected_severity: det.severity,
        view: view ?? null,
      });
    }
  }
  return out;
}

/**
 * Flattens corrections across every view for multi-view jobs (each view's
 * detections are tagged with their own `view` so the backend can apply them
 * independently — see _apply_corrections_for_sync_multi). Single-image jobs
 * (activeView === null) behave exactly as before.
 */
function buildAllCorrections(
  detectionsByView: Record<string, DetItem[]>,
  activeView: string | null,
  activeDets: DetItem[],
): DetectionCorrection[] {
  if (!activeView) return buildCorrections(activeDets);
  const merged = { ...detectionsByView, [activeView]: activeDets };
  return Object.entries(merged).flatMap(([v, dets]) => buildCorrections(dets, v));
}

/** original/annotated/masked/merged, namespaced per-view for multi-view jobs. */
function imgTypeFor(tab: ImageTab, view: string | null): string {
  return view ? `${tab}__${view}` : tab;
}

// ── Component ─────────────────────────────────────────────────────────────────

export interface AdminClaimDetailPageProps {
  jobId: string;
  adminName: string;
  onBack: () => void;
}

export function AdminClaimDetailPage({ jobId, adminName, onBack }: AdminClaimDetailPageProps) {
  const [job,        setJob]        = useState<JobDetail | null>(null);
  const [detections, setDetections] = useState<DetItem[]>([]);
  const [loading,    setLoading]    = useState(true);
  const [loadError,  setLoadError]  = useState<string | null>(null);

  // Multi-view jobs only: `detections` always reflects the CURRENTLY VIEWED
  // photo; the other views' (possibly already-edited) detections sit here
  // until switchView() commits the active ones back in. null/empty for
  // single-image jobs — every multi-view code path is gated on activeView.
  const [activeView,       setActiveView]       = useState<string | null>(null);
  const [detectionsByView, setDetectionsByView] = useState<Record<string, DetItem[]>>({});

  const [imgTab,       setImgTab]       = useState<ImageTab>("original");
  const [rightTab,     setRightTab]     = useState<RightTab>("detections");
  const [selectedUid,  setSelectedUid]  = useState<string | null>(null);
  const [expandedUid,  setExpandedUid]  = useState<string | null>(null);
  const [drawMode,     setDrawMode]     = useState(false);

  const [imgSrc,    setImgSrc]    = useState<string | null>(null);
  const [altImgs,   setAltImgs]   = useState<Partial<Record<ImageTab, string>>>({});
  const [imgLoaded, setImgLoaded] = useState(false);

  const [rerunning, setRerunning] = useState(false);
  const [syncing,   setSyncing]   = useState(false);
  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);

  const [currentDecision, setCurrentDecision] = useState<string | null>(null);

  // activeJobId: starts as the original job; switches to the re-run job once
  // that job completes. All sync / correction operations use this.
  const [activeJobId, setActiveJobId] = useState(jobId);

  // Re-run lifecycle: idle → polling (waiting for new job) → done | failed
  const [rerunJobId,   setRerunJobId]   = useState<string | null>(null);
  type RerunPhase = "idle" | "polling" | "done" | "failed";
  const [rerunPhase,   setRerunPhase]   = useState<RerunPhase>("idle");
  const [rerunElapsed, setRerunElapsed] = useState(0); // seconds elapsed while polling
  const rerunStartRef = useRef<number>(0);

  const [banner, setBanner] = useState<{ type: "success" | "info" | "warn" | "error"; msg: string } | null>(null);
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([]);
  const auditSeq = useRef(0);

  const canvasRef     = useRef<HTMLCanvasElement>(null);
  const imgElem       = useRef<HTMLImageElement | null>(null);
  // Always points to the latest redraw — avoids stale closure in img.onload
  const redrawRef     = useRef<() => void>(() => {});
  const drawStart     = useRef<{ x: number; y: number } | null>(null);
  const isDragging    = useRef(false);
  // store canvas transform so click hit-testing uses same coords
  const canvasTransform = useRef<{ scale: number; ox: number; oy: number }>({ scale: 1, ox: 0, oy: 0 });

  // ── Load original job ─────────────────────────────────────────────────────

  useEffect(() => {
    setLoading(true);
    getJobDetail(jobId)
      .then((j) => {
        setJob(j);
        if (j.is_multi_view) {
          const views = j.views_processed ?? Object.keys(j.report?.per_view_detections ?? {});
          const byView: Record<string, DetItem[]> = {};
          views.forEach((v) => { byView[v] = buildViewDetections(j.report, v); });
          setDetectionsByView(byView);
          const first = views[0] ?? null;
          setActiveView(first);
          setDetections(first ? byView[first] : []);
        } else {
          setActiveView(null);
          setDetectionsByView({});
          setDetections(buildDetections(j.report));
        }
        setCurrentDecision(j.approval_decision ?? (j.report as any)?.approval_decision ?? null);
      })
      .catch((e) => setLoadError(e.message))
      .finally(() => setLoading(false));
  }, [jobId]);

  // ── Poll re-run job until it completes, then load its results ─────────────

  useEffect(() => {
    if (!rerunJobId || rerunPhase !== "polling") return;

    const INTERVAL_MS = 4000;
    let stopped = false;

    rerunStartRef.current = Date.now();
    setRerunElapsed(0);

    // Tick the elapsed counter every second for live feedback
    const elapsedId = setInterval(() => {
      if (!stopped) setRerunElapsed(Math.floor((Date.now() - rerunStartRef.current) / 1000));
    }, 1000);

    const tick = async () => {
      try {
        const j = await getJobDetail(rerunJobId);
        if (stopped) return;
        const finished = j.status === "complete" || j.status === "pending_review";
        if (finished) {
          clearInterval(elapsedId);
          const elapsed = Math.floor((Date.now() - rerunStartRef.current) / 1000);
          setRerunPhase("done");
          setJob(j);
          let cnt: number;
          let nextView: string | null = null;
          if (j.is_multi_view) {
            const views = j.views_processed ?? Object.keys(j.report?.per_view_detections ?? {});
            const byView: Record<string, DetItem[]> = {};
            views.forEach((v) => { byView[v] = buildViewDetections(j.report, v); });
            setDetectionsByView(byView);
            nextView = activeView && views.includes(activeView) ? activeView : (views[0] ?? null);
            setActiveView(nextView);
            setDetections(nextView ? byView[nextView] : []);
            cnt = Object.values(byView).reduce((s, d) => s + d.length, 0);
          } else {
            setDetections(buildDetections(j.report));
            cnt = (j.report?.detections_with_bbox as any[])?.length ?? 0;
          }
          setActiveJobId(rerunJobId);
          setSelectedUid(null);
          setExpandedUid(null);
          setAltImgs({});
          setCurrentDecision(j.approval_decision ?? (j.report as any)?.approval_decision ?? null);
          fetchJobImage(rerunJobId, imgTypeFor("original", nextView)).then(setImgSrc).catch(() => {});
          const escalated = j.status === "pending_review";
          addAudit("rerun", `Re-run complete in ${elapsed}s — ${cnt} detection(s) found${escalated ? " · escalated for review" : ""}`);
          showBanner("success", `Re-run complete in ${elapsed}s — AI found ${cnt} detection(s).${escalated ? " Escalated for human review." : " Review, then click \"Sync to User\"."}`);
        } else if (j.status === "failed") {
          clearInterval(elapsedId);
          setRerunPhase("failed");
          showBanner("error", "Re-run failed. Check the job error log and try again.");
        }
        // still processing → keep polling
      } catch {
        /* transient network error — try again next tick */
      }
    };

    tick(); // first check immediately
    const pollId = setInterval(tick, INTERVAL_MS);
    return () => { stopped = true; clearInterval(elapsedId); clearInterval(pollId); };
  }, [rerunJobId, rerunPhase]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Load image whenever activeJobId changes ───────────────────────────────

  useEffect(() => {
    if (!job) return;
    fetchJobImage(activeJobId, imgTypeFor("original", activeView)).then(setImgSrc).catch(() => setImgSrc(null));
  }, [job, activeJobId, activeView]);

  // Switching views means the alt-image cache (annotated/masked/merged) is for
  // a different photo entirely — drop it so the effect below refetches fresh.
  useEffect(() => { setAltImgs({}); }, [activeView]);

  useEffect(() => {
    if (imgTab === "original" || altImgs[imgTab]) return;
    fetchJobImage(activeJobId, imgTypeFor(imgTab, activeView)).then((u) => setAltImgs((p) => ({ ...p, [imgTab]: u }))).catch(() => {});
  }, [imgTab, jobId, altImgs, activeView]);

  // ── Canvas ────────────────────────────────────────────────────────────────

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const img    = imgElem.current;
    if (!canvas || !img || !img.complete || !img.naturalWidth) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    const scale = Math.min(W / img.naturalWidth, H / img.naturalHeight);
    const dw    = img.naturalWidth * scale;
    const dh    = img.naturalHeight * scale;
    const ox    = (W - dw) / 2;
    const oy    = (H - dh) / 2;
    canvasTransform.current = { scale, ox, oy };

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#111111";
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, ox, oy, dw, dh);

    // Draw active detections with a number badge (avoids long label overlap)
    const active = detections.filter((d) => !d.deleted);
    active.forEach((det, idx) => {
      const [x1, y1, x2, y2] = det.bbox;
      const cx = ox + x1 * scale;
      const cy = oy + y1 * scale;
      const cw = (x2 - x1) * scale;
      const ch = (y2 - y1) * scale;

      const selected = selectedUid === det.uid;
      const color    = selected ? "#232323" : det.source === "human" ? "#a855f7" : (DMG_BOX_COLOR[det.damage] ?? "#2563eb");
      const lw       = selected ? 3 : 1.5;

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth   = lw;
      if (det.source === "human") ctx.setLineDash([6, 3]);
      else ctx.setLineDash([]);
      ctx.strokeRect(cx, cy, cw, ch);

      // Number badge (top-left of box)
      const badgeSize = selected ? 20 : 16;
      const badge     = String(idx + 1);
      const bx        = cx;
      const by        = cy > badgeSize ? cy - badgeSize : cy;
      ctx.fillStyle   = color;
      ctx.setLineDash([]);
      ctx.fillRect(bx, by, badgeSize + (badge.length > 1 ? 4 : 0), badgeSize);
      ctx.fillStyle = selected ? "#232323" : "#ffffff";
      ctx.font = `bold ${selected ? 11 : 9}px ui-monospace,monospace`;
      ctx.textBaseline = "middle";
      ctx.fillText(badge, bx + 3, by + badgeSize / 2);

      ctx.restore();
    });
  }, [detections, selectedUid]);

  // Keep redrawRef current so img.onload never holds a stale closure
  useEffect(() => { redrawRef.current = redraw; }, [redraw]);

  useEffect(() => { if (imgLoaded) redraw(); }, [redraw, imgLoaded]);

  // Resize canvas when container resizes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => {
      const parent = canvas.parentElement;
      if (!parent) return;
      canvas.width  = parent.clientWidth;
      canvas.height = parent.clientHeight;
      redraw();
    });
    if (canvas.parentElement) ro.observe(canvas.parentElement);
    return () => ro.disconnect();
  }, [redraw]);

  // ── Canvas interaction ────────────────────────────────────────────────────

  function toImg(e: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const { scale, ox, oy } = canvasTransform.current;
    return {
      x: (e.clientX - rect.left - ox) / scale,
      y: (e.clientY - rect.top  - oy) / scale,
    };
  }

  function handleCanvasMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!drawMode) return;
    const pt = toImg(e);
    if (pt) { drawStart.current = pt; isDragging.current = false; }
  }

  function handleCanvasMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!drawMode || !drawStart.current) return;
    isDragging.current = true;
    const pt = toImg(e);
    if (!pt) return;
    redraw();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { scale, ox, oy } = canvasTransform.current;
    const sx = ox + drawStart.current.x * scale;
    const sy = oy + drawStart.current.y * scale;
    const ex = ox + pt.x * scale;
    const ey = oy + pt.y * scale;
    ctx.save();
    ctx.strokeStyle = "#a855f7";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 3]);
    ctx.strokeRect(sx, sy, ex - sx, ey - sy);
    ctx.restore();
  }

  function handleCanvasMouseUp(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!drawMode || !drawStart.current || !isDragging.current) {
      drawStart.current = null; isDragging.current = false; return;
    }
    const pt    = toImg(e);
    const start = drawStart.current;
    drawStart.current = null; isDragging.current = false;
    if (!pt) return;
    const bbox = [
      Math.max(0, Math.min(start.x, pt.x)),
      Math.max(0, Math.min(start.y, pt.y)),
      Math.max(0, Math.max(start.x, pt.x)),
      Math.max(0, Math.max(start.y, pt.y)),
    ];
    if (bbox[2] - bbox[0] < 8 || bbox[3] - bbox[1] < 8) return;
    const uid = `human-${Date.now()}`;
    const det: DetItem = {
      uid, index: -1, source: "human",
      bbox, damage: "dent", part: "front_bumper", severity: "moderate",
      confidence: 1, deleted: false, bboxChanged: false, classChanged: false,
      origDamage: "dent", origPart: "front_bumper", origSeverity: "moderate",
      origBbox: [...bbox], costMin: 0, costMax: 0,
    };
    setDetections((p) => [...p, det]);
    setSelectedUid(uid);
    setExpandedUid(uid);
    setRightTab("detections");
    setDrawMode(false);
    addAudit("add", "Added human detection (dent · Front Bumper)");
    setTimeout(() => document.getElementById(`det-${uid}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 80);
  }

  function handleCanvasClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (drawMode || isDragging.current) return;
    const pt = toImg(e);
    if (!pt) return;
    const hit = [...detections].reverse().find(
      (d) => !d.deleted && pt.x >= d.bbox[0] && pt.x <= d.bbox[2] && pt.y >= d.bbox[1] && pt.y <= d.bbox[3]
    );
    setSelectedUid(hit?.uid ?? null);
    if (hit) {
      setRightTab("detections");
      setTimeout(() => document.getElementById(`det-${hit.uid}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);
    }
  }

  // ── Audit ─────────────────────────────────────────────────────────────────

  function addAudit(action: AuditEntry["action"], description: string) {
    setAuditLog((p) => [{ id: auditSeq.current++, ts: new Date().toISOString(), action, description }, ...p]);
  }

  // ── Detection CRUD ────────────────────────────────────────────────────────

  function deleteDet(uid: string) {
    const d = detections.find((x) => x.uid === uid);
    setDetections((p) => p.map((x) => x.uid === uid ? { ...x, deleted: true } : x));
    if (selectedUid === uid) setSelectedUid(null);
    if (d) addAudit("delete", `Removed: ${prettify(d.damage)} on ${prettify(d.part)}`);
  }

  function restoreDet(uid: string) {
    const d = detections.find((x) => x.uid === uid);
    setDetections((p) => p.map((x) => x.uid === uid ? { ...x, deleted: false } : x));
    if (d) addAudit("restore", `Restored: ${prettify(d.damage)} on ${prettify(d.part)}`);
  }

  function updateDet(uid: string, patch: Partial<DetItem>) {
    setDetections((p) => p.map((d) => {
      if (d.uid !== uid) return d;
      const next = { ...d, ...patch };
      next.classChanged = next.damage !== next.origDamage || next.part !== next.origPart || next.severity !== next.origSeverity;
      return next;
    }));
  }

  // ── Multi-view: switch which uploaded photo is being viewed/corrected ─────

  function switchView(view: string) {
    if (view === activeView) return;
    // Commit the outgoing view's edits before swapping away from it.
    if (activeView) setDetectionsByView((prev) => ({ ...prev, [activeView]: detections }));
    setDetections(detectionsByView[view] ?? buildViewDetections(job?.report ?? null, view));
    setActiveView(view);
    setSelectedUid(null);
    setExpandedUid(null);
    setImgTab("original");
  }

  // ── Actions ───────────────────────────────────────────────────────────────

  async function handleRerun() {
    setRerunning(true);
    try {
      // Save corrections first — rerun endpoint requires them. Multi-view: flatten
      // ALL views' edits (not just the one currently on screen), tagged per view.
      const corrections = buildAllCorrections(detectionsByView, activeView, detections);
      await saveAdminCorrection(activeJobId, { corrections, annotated_by: adminName });
      addAudit("save", `Auto-saved ${corrections.length} correction(s) before re-run`);

      const result = await rerunWithCorrections(activeJobId);
      setRerunJobId(result.new_job_id);
      setRerunPhase("polling");
      addAudit("rerun", `Re-run queued → Job: ${result.new_job_id}`);
      showBanner("info", `Re-run started. The AI is re-analyzing the image using your corrected bounding boxes as ground truth. Results load automatically when done (~30–90 s).`);
    } catch (err: any) {
      showBanner("error", `Re-run failed: ${err.message}`);
      setRerunPhase("idle");
    } finally {
      setRerunning(false);
    }
  }

  async function handleSync() {
    setSyncing(true);
    try {
      // Auto-save any final corrections on the active job (original or re-run).
      // Multi-view: flatten ALL views' edits, tagged per view.
      const corrections = buildAllCorrections(detectionsByView, activeView, detections);
      await saveAdminCorrection(activeJobId, { corrections, annotated_by: adminName });

      const API_BASE = (import.meta as any).env?.VITE_API_URL?.replace(/\/$/, "") || "http://localhost:8000";
      const token = localStorage.getItem("admin_token") ?? "";
      const res = await fetch(`${API_BASE}/admin/jobs/${activeJobId}/sync-claim`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? `HTTP ${res.status}`);
      }
      const data = await res.json();
      const claimLabel = job?.claim_id ?? data.claim_id ?? jobId;
      const humanAdded  = corrections.filter((c) => c.correction_type === 5).length;
      const removed     = corrections.filter((c) => c.correction_type === 4 && !c.corrected_bbox).length;
      const edited      = corrections.filter((c) => c.correction_type === 2 || c.correction_type === 3).length;
      let detail = `${data.detections_synced} detection(s)`;
      if (edited || removed || humanAdded) {
        const parts = [];
        if (edited)     parts.push(`${edited} edited`);
        if (removed)    parts.push(`${removed} removed`);
        if (humanAdded) parts.push(`${humanAdded} human-added`);
        detail += ` (${parts.join(", ")})`;
      }
      addAudit("sync", `Synced corrected detections → ${claimLabel}`);
      showBanner("success", `User dashboard updated — ${detail} pushed to ${claimLabel}.`);
    } catch (err: any) {
      showBanner("error", `Sync failed: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  }

  async function handleApprove() {
    setApproving(true);
    try {
      await overrideDecision(activeJobId, "ADMIN_APPROVED");
      setCurrentDecision("ADMIN_APPROVED");
      addAudit("approve", `Claim approved by ${adminName}`);
      showBanner("success", `Claim approved — status updated in user dashboard.`);
    } catch (err: any) {
      showBanner("error", `Approve failed: ${err.message}`);
    } finally {
      setApproving(false);
    }
  }

  async function handleReject() {
    setRejecting(true);
    try {
      await overrideDecision(activeJobId, "ADMIN_REJECTED");
      setCurrentDecision("ADMIN_REJECTED");
      addAudit("reject", `Claim rejected by ${adminName}`);
      showBanner("info", `Claim rejected — status updated in user dashboard.`);
    } catch (err: any) {
      showBanner("error", `Reject failed: ${err.message}`);
    } finally {
      setRejecting(false);
    }
  }

  function showBanner(type: "success" | "info" | "warn" | "error", msg: string) {
    setBanner({ type, msg });
    setTimeout(() => setBanner(null), 7000);
  }

  // ── Computed ──────────────────────────────────────────────────────────────

  const activeDets  = detections.filter((d) => !d.deleted);
  const deletedCnt  = detections.filter((d) => d.deleted).length;
  const humanCnt    = detections.filter((d) => d.source === "human" && !d.deleted).length;
  const hasChanges  = detections.some((d) => d.deleted || d.bboxChanged || d.classChanged || d.source === "human");
  const totalMin    = activeDets.reduce((s, d) => s + d.costMin, 0);
  const totalMax    = activeDets.reduce((s, d) => s + d.costMax, 0);
  const isApproved  = currentDecision === "ADMIN_APPROVED" || currentDecision === "AUTO_APPROVED";
  const isRejected  = currentDecision === "ADMIN_REJECTED";

  // ── Loading / error guards ────────────────────────────────────────────────

  if (loading) return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", background: "#EFE8DC", flexDirection: "column", gap: "12px" }}>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
      <div style={{ width: "36px", height: "36px", border: "3px solid rgba(0,0,0,0.1)", borderTop: "3px solid #232323", borderRadius: "50%", animation: "spin 0.8s linear infinite" }} />
      <p style={{ fontSize: "13px", color: "#685D54" }}>Loading claim…</p>
    </div>
  );

  if (loadError || !job) return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", background: "#EFE8DC", flexDirection: "column", gap: "10px" }}>
      <AlertTriangle size={34} color="#ef4444" />
      <p style={{ fontSize: "15px", fontWeight: 700, color: "#232323" }}>Could not load job</p>
      <p style={{ fontSize: "13px", color: "#685D54" }}>{loadError}</p>
      <button onClick={onBack} style={btnStyle("dark")}>Go Back</button>
    </div>
  );

  const BANNER_CFG = {
    success: { bg: "#f0fdf4", border: "#bbf7d0", color: "#15803d", Icon: CheckCircle },
    info:    { bg: "#eff6ff", border: "#bfdbfe", color: "#1d4ed8", Icon: Activity },
    warn:    { bg: "#fffbeb", border: "#fde68a", color: "#92400e", Icon: AlertTriangle },
    error:   { bg: "#fef2f2", border: "#fecaca", color: "#b91c1c", Icon: XCircle },
  };

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", background: "#EFE8DC", overflow: "hidden" }}>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>

      {/* ── TOP BAR (single tier) ────────────────────────────────────────── */}
      <div style={{
        background: "#ffffff",
        borderBottom: "1px solid rgba(0,0,0,0.08)",
        display: "flex",
        alignItems: "center",
        height: "56px",
        padding: "0 20px",
        gap: "10px",
        flexShrink: 0,
      }}>
        {/* Back */}
        <button onClick={onBack} style={{ display: "flex", alignItems: "center", gap: "5px", background: "transparent", border: "none", color: "#685D54", fontSize: "13px", fontWeight: 600, cursor: "pointer", padding: "6px 8px", borderRadius: "6px" }}>
          <ArrowLeft size={14} /> Back
        </button>

        <div style={{ width: "1px", height: "20px", background: "#e5e5e0", flexShrink: 0 }} />

        {/* Claim ID + decision */}
        <span style={{ fontSize: "14px", fontWeight: 800, color: "#232323", whiteSpace: "nowrap" }}>
          {job.claim_id ?? jobId.slice(0, 12)}
        </span>
        {currentDecision && <DecisionPill decision={currentDecision} />}

        <div style={{ flex: 1 }} />

        {/* Re-run AI — polling shows spinner+elapsed inline */}
        <button
          onClick={handleRerun}
          disabled={rerunning || rerunPhase === "polling"}
          style={{
            display: "flex", alignItems: "center", gap: "6px",
            padding: "7px 14px", borderRadius: "8px", border: "none",
            fontSize: "12px", fontWeight: 700, cursor: rerunPhase === "polling" ? "default" : "pointer",
            background: rerunPhase === "polling" ? "#eaf1fd" : "#232323",
            color: rerunPhase === "polling" ? "#1d4ed8" : "#ffffff",
            opacity: (rerunning) ? 0.7 : 1,
          }}
        >
          {(rerunning || rerunPhase === "polling") ? <SpinIcon color={rerunPhase === "polling" ? "#1d4ed8" : "#ffffff"} /> : <RefreshCw size={12} />}
          {rerunning
            ? "Starting…"
            : rerunPhase === "polling"
              ? `AI Analyzing… ${rerunElapsed}s`
              : rerunPhase === "done"
                ? "Re-run Again"
                : "Re-run AI"}
        </button>

        {/* Sync to user */}
        <button
          onClick={handleSync}
          disabled={syncing || rerunPhase === "polling"}
          style={{
            display: "flex", alignItems: "center", gap: "6px",
            padding: "7px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 700,
            cursor: (syncing || rerunPhase === "polling") ? "default" : "pointer",
            background: rerunPhase === "done" ? "#232323" : "#EFE8DC",
            color: rerunPhase === "done" ? "#ffffff" : "#463d34",
            border: rerunPhase === "done" ? "none" : "1px solid rgba(0,0,0,0.1)",
            opacity: rerunPhase === "polling" ? 0.4 : syncing ? 0.7 : 1,
          }}
        >
          {syncing ? <SpinIcon /> : <Activity size={12} />}
          {syncing ? "Syncing…" : "Sync to User"}
        </button>

        <div style={{ width: "1px", height: "20px", background: "#e5e5e0", flexShrink: 0 }} />

        {/* Approve */}
        <button
          onClick={handleApprove}
          disabled={approving || rejecting || isApproved}
          style={{
            display: "flex", alignItems: "center", gap: "6px",
            padding: "7px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 700,
            cursor: (approving || isApproved) ? "default" : "pointer",
            background: isApproved ? "#16a34a" : "#ffffff",
            color: isApproved ? "#ffffff" : "#16a34a",
            border: isApproved ? "none" : "1px solid #bbf7d0",
            opacity: (!isApproved && (approving || rejecting)) ? 0.7 : 1,
          }}
        >
          {approving ? <SpinIcon color={isApproved ? "#fff" : "#16a34a"} /> : <CheckCircle size={13} />}
          {isApproved ? "Approved" : approving ? "Approving…" : "Approve"}
        </button>

        {/* Reject */}
        <button
          onClick={handleReject}
          disabled={approving || rejecting || isRejected}
          style={{
            display: "flex", alignItems: "center", gap: "6px",
            padding: "7px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 700,
            cursor: (rejecting || isRejected) ? "default" : "pointer",
            background: isRejected ? "#b91c1c" : "#ffffff",
            color: isRejected ? "#ffffff" : "#b91c1c",
            border: isRejected ? "none" : "1px solid #fecaca",
            opacity: (!isRejected && (approving || rejecting)) ? 0.7 : 1,
          }}
        >
          {rejecting ? <SpinIcon color={isRejected ? "#fff" : "#b91c1c"} /> : <XCircle size={13} />}
          {isRejected ? "Rejected" : rejecting ? "Rejecting…" : "Reject"}
        </button>
      </div>

      {/* ── Banner ───────────────────────────────────────────────────────── */}
      {banner && (() => {
        const cfg = BANNER_CFG[banner.type];
        return (
          <div style={{ padding: "8px 20px", background: cfg.bg, borderBottom: `1px solid ${cfg.border}`, display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
            <cfg.Icon size={14} color={cfg.color} />
            <span style={{ fontSize: "12px", color: cfg.color, fontWeight: 500 }}>{banner.msg}</span>
            <button onClick={() => setBanner(null)} style={{ marginLeft: "auto", background: "transparent", border: "none", cursor: "pointer", color: cfg.color, display: "flex" }}>
              <XCircle size={13} />
            </button>
          </div>
        );
      })()}

      {/* ── Body ─────────────────────────────────────────────────────────── */}
      <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>

        {/* LEFT RAIL: claim context */}
        <div style={{ flex: "0 0 300px", display: "flex", flexDirection: "column", gap: "12px", padding: "18px 10px 18px 18px", overflowY: "auto" }}>
          <Card title="Claim Info">
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px 14px" }}>
              {job.claim_id && <MetaRow label="Claim ID" value={job.claim_id} />}
              {job.vehicle_id && <MetaRow label="Vehicle ID" value={job.vehicle_id.slice(0, 14)} mono />}
              <div style={{ gridColumn: "1 / -1" }}><MetaRow label="Job ID" value={jobId} mono /></div>
              <div style={{ gridColumn: "1 / -1" }}><MetaRow label="Submitted" value={fmtDate(job.created_at)} /></div>
              <div style={{ gridColumn: "1 / -1" }}><MetaRow label="Completed" value={fmtDate(job.completed_at)} /></div>
              {job.parent_job_id && <div style={{ gridColumn: "1 / -1" }}><MetaRow label="Parent Job" value={job.parent_job_id} mono /></div>}
            </div>
          </Card>
          <Card title="Cost Estimate">
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <div style={{ background: "#EFE8DC", borderRadius: "10px", padding: "12px" }}>
                <div style={{ fontSize: "10px", color: "#685D54", marginBottom: "4px" }}>Original (AI)</div>
                <div style={{ fontSize: "15px", fontWeight: 800, color: "#232323" }}>{fmtCost(job.total_min ?? 0, job.total_max ?? 0)}</div>
              </div>
              <div style={{ background: hasChanges ? "#fffbeb" : "#EFE8DC", border: hasChanges ? "1px solid #232323" : "none", borderRadius: "10px", padding: "12px" }}>
                <div style={{ fontSize: "10px", color: "#685D54", marginBottom: "4px" }}>Adjusted</div>
                <div style={{ fontSize: "15px", fontWeight: 800, color: "#232323" }}>{fmtCost(totalMin, totalMax)}</div>
              </div>
            </div>
          </Card>
          <Card title="Pipeline">
            <PRow label="Status" value={prettify(job.status)} />
            <PRow label="Images" value={job.available_images?.join(", ") || "—"} />
            {rerunJobId && <PRow label="Re-run Job" value={rerunJobId.slice(0, 16) + "…"} highlight />}
          </Card>
          {job.is_multi_view && (
            <Card title={`Multi-View Analysis (${job.views_processed?.length ?? 0} photos)`}>
              <PRow label="Views" value={job.views_processed?.map(prettify).join(", ") || "—"} />

              {((job.report?.impact_zones as any[]) ?? []).length > 0 && (
                <div style={{ marginTop: "10px" }}>
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "#9a978f", letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: "6px" }}>Impact Zones</div>
                  {(job.report!.impact_zones as any[]).map((z, i) => (
                    <div key={i} style={{ display: "flex", flexDirection: "column", gap: "2px", padding: "6px 8px", marginBottom: "4px", background: z.zone_severity === "structural" ? "#fef2f2" : "#EFE8DC", borderRadius: "6px", fontSize: "11px" }}>
                      <div style={{ display: "flex", gap: "8px", alignItems: "baseline" }}>
                        <span style={{ fontWeight: 700, color: z.zone_severity === "structural" ? "#b91c1c" : "#232323" }}>{prettify(z.epicenter)}</span>
                        <span style={{ fontWeight: 700, fontSize: "9px", textTransform: "uppercase", color: z.zone_severity === "structural" ? "#b91c1c" : "#c2410c", marginLeft: "auto" }}>{z.zone_severity}</span>
                      </div>
                      <span style={{ color: "#685D54" }}>+ {(z.connected_damage ?? []).map(prettify).join(", ")}</span>
                    </div>
                  ))}
                </div>
              )}

              {((job.report?.contradictions as any[]) ?? []).length > 0 && (
                <div style={{ marginTop: "10px" }}>
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "#9a978f", letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: "6px" }}>Severity Contradictions</div>
                  {(job.report!.contradictions as any[]).map((c, i) => (
                    <div key={i} style={{ padding: "6px 8px", marginBottom: "4px", background: "#fffbeb", border: "1px solid #f5c518", borderRadius: "6px" }}>
                      <div style={{ fontSize: "11px", fontWeight: 700, color: "#232323" }}>{prettify(c.part)}</div>
                      <div style={{ fontSize: "10px", color: "#685D54" }}>{c.reason}</div>
                    </div>
                  ))}
                </div>
              )}

              {job.report?.corroboration_map && Object.keys(job.report.corroboration_map as object).length > 0 && (
                <div style={{ marginTop: "10px" }}>
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "#9a978f", letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: "6px" }}>View Corroboration</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {Object.entries(job.report.corroboration_map as Record<string, number>).map(([part, score]) => (
                      <span key={part} style={{ fontSize: "10px", padding: "3px 8px", borderRadius: "6px", background: score >= 0.75 ? "#d1fae5" : score >= 0.5 ? "#fffbeb" : "#EFE8DC" }}>
                        <strong>{prettify(part)}</strong> {Math.round(score * 100)}%
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          )}
          {job.report?.warnings && (job.report.warnings as string[]).length > 0 && (
            <Card title="Warnings">
              {(job.report.warnings as string[]).map((w, i) => (
                <div key={i} style={{ display: "flex", gap: "6px", fontSize: "11px", color: "#b45309", background: "#fffbeb", padding: "6px 8px", borderRadius: "6px", marginBottom: "4px" }}>
                  <AlertTriangle size={11} style={{ flexShrink: 0, marginTop: "1px" }} /> {w}
                </div>
              ))}
            </Card>
          )}
        </div>

        {/* CENTER: image canvas */}
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", padding: "18px 10px", gap: "12px", overflow: "hidden" }}>

          {/* Multi-view: switch which uploaded photo is being inspected/corrected */}
          {job.is_multi_view && job.views_processed && job.views_processed.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
              <span style={{ fontSize: "10px", fontWeight: 700, color: "#9a978f", letterSpacing: "0.06em", flexShrink: 0 }}>VIEW</span>
              <TabBar
                tabs={job.views_processed.map((v) => [v, prettify(v)]) as [string, string][]}
                active={activeView ?? job.views_processed[0]}
                onSelect={switchView}
              />
            </div>
          )}

          {/* Image tab bar + toolbar */}
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
            <TabBar
              tabs={[["original","Original"],["annotated","AI Annotated"],["masked","SAM Masks"],["merged","Merged"]] as [ImageTab,string][]}
              active={imgTab}
              onSelect={setImgTab}
            />
            <div style={{ flex: 1 }} />
            {imgTab === "original" && (
              <TabBar
                tabs={[["select","Select"],["draw","Draw"]] as any}
                active={drawMode ? "draw" : "select"}
                onSelect={(v: string) => setDrawMode(v === "draw")}
                icons={[<MousePointer size={11} />, <Crosshair size={11} />]}
                activeColor={drawMode ? "#a855f7" : undefined}
              />
            )}
          </div>

          {/* Canvas stats */}
          <div style={{ flexShrink: 0, fontSize: "11px", color: "#685D54", display: "flex", gap: "12px", alignItems: "center" }}>
            {drawMode
              ? <><Crosshair size={10} color="#a855f7" /> <span style={{ color: "#a855f7" }}>Draw mode — drag to place a new detection box</span></>
              : <><MousePointer size={10} /> Click a numbered box to select it</>}
            <span style={{ color: "#232323", fontWeight: 600, marginLeft: "auto" }}>{activeDets.length} active</span>
            {deletedCnt > 0 && <span style={{ color: "#ef4444" }}>{deletedCnt} removed</span>}
            {humanCnt   > 0 && <span style={{ color: "#a855f7" }}>{humanCnt} human</span>}
          </div>

          {/* Canvas area */}
          <div style={{ flex: 1, borderRadius: "14px", overflow: "hidden", background: "#0e0e10", border: "1px solid #E5DED2", position: "relative", cursor: imgTab === "original" ? (drawMode ? "crosshair" : "default") : "default" }}>
            {imgTab === "original" ? (
              <>
                <canvas
                  ref={(el) => {
                    (canvasRef as any).current = el;
                    if (el?.parentElement) {
                      el.width  = el.parentElement.clientWidth;
                      el.height = el.parentElement.clientHeight;
                    }
                  }}
                  style={{ width: "100%", height: "100%", display: "block" }}
                  onMouseDown={handleCanvasMouseDown}
                  onMouseMove={handleCanvasMouseMove}
                  onMouseUp={handleCanvasMouseUp}
                  onClick={handleCanvasClick}
                />
                {imgSrc && (
                  <img src={imgSrc} ref={(el) => {
                    imgElem.current = el;
                    if (el) {
                      el.onload = () => { setImgLoaded(true); redrawRef.current(); };
                      if (el.complete && el.naturalWidth) { setImgLoaded(true); redrawRef.current(); }
                    }
                  }} style={{ display: "none" }} alt="" />
                )}
                {!imgSrc && (
                  <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#444" }}>
                    <div style={{ textAlign: "center" }}><Eye size={28} style={{ opacity: 0.3 }} /><p style={{ fontSize: "12px", marginTop: "8px" }}>No image</p></div>
                  </div>
                )}
              </>
            ) : (
              <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
                {altImgs[imgTab]
                  ? <img src={altImgs[imgTab]} alt={imgTab} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
                  : <div style={{ color: "#555", textAlign: "center" }}><Eye size={24} style={{ opacity: 0.3 }} /><p style={{ fontSize: "12px", marginTop: "8px" }}>Loading…</p></div>}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT RAIL: detections + audit */}
        <div style={{ flex: "0 0 360px", display: "flex", flexDirection: "column", padding: "18px 18px 18px 10px", gap: "12px", overflow: "hidden", borderLeft: "1px solid #E5DED2", background: "#faf8f4" }}>

          <TabBar
            tabs={[["detections",`Detections (${activeDets.length})`],["audit",`Audit (${auditLog.length})`]] as [RightTab,string][]}
            active={rightTab}
            onSelect={setRightTab}
          />

          <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: "12px", paddingRight: "2px" }}>

            {/* ── DETECTIONS ───────────────────────────────────────────── */}
            {rightTab === "detections" && <>
              {activeDets.length === 0 && detections.length === 0 && (
                <Card title="">
                  <div style={{ textAlign: "center", padding: "24px 0", color: "#aaaaaa" }}>
                    <Eye size={26} style={{ marginBottom: "8px" }} />
                    <p style={{ fontSize: "12px" }}>No AI detections. Use Draw mode to add manually.</p>
                  </div>
                </Card>
              )}

              {detections.map((det) => {
                // visible index (position in active list, 0-based → 1-based for display)
                const visIdx = activeDets.indexOf(det);
                return (
                  <DetCard
                    key={det.uid}
                    det={det}
                    number={det.deleted ? null : visIdx + 1}
                    selected={selectedUid === det.uid}
                    expanded={expandedUid === det.uid && !det.deleted}
                    onSelect={() => {
                      setSelectedUid(det.uid);
                      setExpandedUid(expandedUid === det.uid ? null : det.uid);
                    }}
                    onDelete={() => deleteDet(det.uid)}
                    onRestore={() => restoreDet(det.uid)}
                    onUpdate={(patch) => {
                      updateDet(det.uid, patch);
                      addAudit("edit", `Edited detection ${visIdx + 1}: ${prettify(det.damage)} → ${prettify(patch.damage ?? det.damage)}`);
                    }}
                  />
                );
              })}

              <button
                onClick={() => { setDrawMode(true); setImgTab("original"); }}
                style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", padding: "11px", background: "#ffffff", border: "2px dashed rgba(168,85,247,0.35)", borderRadius: "10px", fontSize: "12px", fontWeight: 600, color: "#a855f7", cursor: "pointer" }}>
                <Plus size={13} /> Add Detection (Draw on Image)
              </button>
            </>}

            {/* ── AUDIT ────────────────────────────────────────────────── */}
            {rightTab === "audit" && (
              auditLog.length === 0
                ? <Card title=""><div style={{ textAlign: "center", padding: "24px 0", color: "#aaaaaa", fontSize: "12px" }}>No changes yet</div></Card>
                : auditLog.map((e) => (
                    <div key={e.id} style={{ background: "#ffffff", border: "1px solid #E5DED2", borderRadius: "8px", padding: "10px 12px", display: "flex", gap: "10px", alignItems: "flex-start" }}>
                      <div style={{ width: "26px", height: "26px", borderRadius: "50%", background: AUDIT_BG[e.action] ?? "#EFE8DC", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "12px", flexShrink: 0 }}>
                        {AUDIT_ICON[e.action]}
                      </div>
                      <div>
                        <div style={{ fontSize: "12px", fontWeight: 600, color: "#232323" }}>{e.description}</div>
                        <div style={{ fontSize: "10px", color: "#aaaaaa", marginTop: "2px" }}>
                          {new Date(e.ts).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                        </div>
                      </div>
                    </div>
                  ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

const AUDIT_BG: Record<string, string> = {
  add: "#f0fdf4", edit: "#eff6ff", delete: "#fef2f2", restore: "#f5f3ff",
  save: "#d1fae5", rerun: "#fffbeb", sync: "#dbeafe", approve: "#d1fae5", reject: "#fee2e2",
};
const AUDIT_ICON: Record<string, string> = {
  add: "＋", edit: "✎", delete: "✕", restore: "↩", save: "✓", rerun: "↺", sync: "⇄", approve: "✓", reject: "✕",
};

function SpinIcon({ color = "#232323" }: { color?: string }) {
  return (
    <div style={{ width: "12px", height: "12px", border: `2px solid ${color}30`, borderTop: `2px solid ${color}`, borderRadius: "50%", animation: "spin 0.7s linear infinite", flexShrink: 0 }} />
  );
}



function TabBar({ tabs, active, onSelect, icons, activeColor }: {
  tabs: [string, string][];
  active: string;
  onSelect: (v: any) => void;
  icons?: React.ReactNode[];
  activeColor?: string;
}) {
  return (
    <div style={{ display: "flex", gap: "2px", background: "#e4e4e0", borderRadius: "8px", padding: "3px" }}>
      {tabs.map(([val, label], i) => {
        const isActive = active === val;
        return (
          <button key={val} onClick={() => onSelect(val)}
            style={{ display: "flex", alignItems: "center", gap: "4px", padding: "5px 12px", borderRadius: "6px", border: "none", fontSize: "12px", fontWeight: 600, cursor: "pointer", background: isActive ? "#ffffff" : "transparent", color: isActive ? (activeColor ?? "#232323") : "#685D54", boxShadow: isActive ? "0 1px 3px rgba(0,0,0,0.12)" : "none", whiteSpace: "nowrap", transition: "all 0.1s" }}>
            {icons?.[i]}{label}
          </button>
        );
      })}
    </div>
  );
}

function DecisionPill({ decision }: { decision: string }) {
  const m: Record<string, [string,string,string]> = {
    AUTO_APPROVED:     ["#d1fae5","#065f46","Auto-Approved"],
    ADMIN_APPROVED:    ["#d1fae5","#065f46","Admin Approved"],
    ESCALATE_TO_HUMAN: ["#fef9c3","#854d0e","Needs Review"],
    ADMIN_REJECTED:    ["#fee2e2","#991b1b","Rejected"],
    UNKNOWN:           ["#EFE8DC","#685D54","Unknown"],
  };
  const [bg, fg, label] = m[decision] ?? ["#EFE8DC","#685D54", decision];
  return <span style={{ fontSize: "11px", fontWeight: 700, background: bg, color: fg, padding: "3px 9px", borderRadius: "20px" }}>{label}</span>;
}

// Shared button styles
function btnStyle(variant: string): React.CSSProperties {
  const m: Record<string, React.CSSProperties> = {
    dark:           { background: "#232323", color: "#ffffff", border: "none", padding: "7px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer" },
    yellow:         { background: "#232323", color: "#ffffff", border: "none", padding: "7px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer" },
    ghost:          { background: "#EFE8DC", color: "#463d34", border: "1px solid rgba(0,0,0,0.1)", padding: "7px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 600, cursor: "pointer" },
    approve:        { background: "#ffffff", color: "#16a34a", border: "1px solid #bbf7d0", padding: "6px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer" },
    reject:         { background: "#ffffff", color: "#b91c1c", border: "1px solid #fecaca", padding: "6px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer" },
    "success-filled": { background: "#16a34a", color: "#fff", border: "none", padding: "6px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "not-allowed" },
    "reject-filled":  { background: "#b91c1c", color: "#fff", border: "none", padding: "6px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "not-allowed" },
  };
  return m[variant] ?? m.ghost;
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ background: "#ffffff", border: "1px solid #E5DED2", borderRadius: "14px", padding: "16px 18px", flexShrink: 0, boxShadow: "0 1px 2px rgba(35,35,35,0.03)" }}>
      {title && <div style={{ fontSize: "10px", fontWeight: 700, color: "#9a978f", letterSpacing: "0.1em", textTransform: "uppercase", marginBottom: "13px" }}>{title}</div>}
      {children}
    </div>
  );
}

function MetaRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <div style={{ fontSize: "10px", color: "#9a978f", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", marginBottom: "3px" }}>{label}</div>
      <div style={{ fontSize: "12.5px", fontWeight: 600, color: "#232323", fontFamily: mono ? "monospace" : "inherit", wordBreak: "break-word", lineHeight: 1.35, minWidth: 0 }}>{value}</div>
    </div>
  );
}

function PRow({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div style={{ padding: "8px 0", borderBottom: "1px solid rgba(0,0,0,0.05)" }}>
      <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "#9a978f", marginBottom: "3px" }}>{label}</div>
      <div style={{ fontSize: "12.5px", fontWeight: 600, color: highlight ? "#2563eb" : "#232323", fontFamily: highlight ? "monospace" : "inherit", wordBreak: "break-word", lineHeight: 1.4 }}>{value}</div>
    </div>
  );
}

function DetCard({ det, number, selected, expanded, onSelect, onDelete, onRestore, onUpdate }: {
  det: DetItem;
  number: number | null;
  selected: boolean;
  expanded: boolean;
  onSelect: () => void;
  onDelete: () => void;
  onRestore: () => void;
  onUpdate: (patch: Partial<DetItem>) => void;
}) {
  const sev = SEV_COLOR[det.severity] ?? SEV_COLOR.moderate;
  const boxColor = DMG_BOX_COLOR[det.damage] ?? "#2563eb";

  return (
    <div id={`det-${det.uid}`}
      style={{
        background: "#ffffff",
        border: `1px solid ${selected ? "#232323" : det.deleted ? "#fecaca" : "#E5DED2"}`,
        borderRadius: "12px", overflow: "hidden", flexShrink: 0,
        opacity: det.deleted ? 0.55 : 1,
        boxShadow: selected ? "0 0 0 3px rgba(20,20,20,0.15)" : "none",
        transition: "all 0.1s",
      }}
    >
      {/* Header row */}
      <div onClick={onSelect} style={{ display: "flex", alignItems: "center", gap: "8px", padding: "10px 12px", cursor: "pointer" }}>
        {/* Number badge */}
        {number !== null ? (
          <div style={{ width: "22px", height: "22px", borderRadius: "6px", background: boxColor, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: "11px", fontWeight: 800, flexShrink: 0 }}>
            {number}
          </div>
        ) : (
          <div style={{ width: "22px", height: "22px", borderRadius: "6px", background: "#fecaca", display: "flex", alignItems: "center", justifyContent: "center", color: "#b91c1c", fontSize: "14px", fontWeight: 800, flexShrink: 0 }}>✕</div>
        )}

        {/* Info */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "13px", fontWeight: 700, color: det.deleted ? "#b91c1c" : "#232323" }}>{prettify(det.damage)}</span>
            <span style={{ fontSize: "10px", fontWeight: 700, background: sev.bg, color: sev.fg, padding: "2px 7px", borderRadius: "20px" }}>{prettify(det.severity)}</span>
            {det.source === "human" && <span style={{ fontSize: "10px", fontWeight: 700, background: "#f5f3ff", color: "#7c3aed", padding: "2px 7px", borderRadius: "20px" }}>Human</span>}
            {(det.bboxChanged || det.classChanged) && !det.deleted && <span style={{ fontSize: "10px", fontWeight: 700, background: "#fffbeb", color: "#b45309", padding: "2px 7px", borderRadius: "20px" }}>Edited</span>}
          </div>
          <div style={{ fontSize: "11px", color: "#685D54", marginTop: "1px" }}>
            {prettify(det.part)}
            {det.confidence > 0 && det.source === "ai" && <span style={{ color: "#cccccc" }}> · {Math.round(det.confidence * 100)}%</span>}
          </div>
        </div>

        {/* Cost — always visible, full width */}
        <div style={{ flexShrink: 0, textAlign: "right", minWidth: "100px" }}>
          <div style={{ fontSize: "11px", fontWeight: 700, color: "#232323", whiteSpace: "nowrap" }}>{fmtCost(det.costMin, det.costMax)}</div>
        </div>

        {/* Action buttons */}
        <div style={{ display: "flex", gap: "3px", flexShrink: 0 }}>
          {!det.deleted ? (
            <>
              <button onClick={(e) => { e.stopPropagation(); onDelete(); }}
                style={{ padding: "4px 6px", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "6px", cursor: "pointer", display: "flex", alignItems: "center", color: "#b91c1c" }}>
                <Trash2 size={11} />
              </button>
              <button onClick={(e) => { e.stopPropagation(); onSelect(); }}
                style={{ padding: "4px 6px", background: expanded ? "#EFE8DC" : "transparent", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "6px", cursor: "pointer", display: "flex", alignItems: "center", color: "#685D54" }}>
                <Edit3 size={11} />
              </button>
            </>
          ) : (
            <button onClick={(e) => { e.stopPropagation(); onRestore(); }}
              style={{ padding: "4px 10px", background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: "6px", cursor: "pointer", fontSize: "11px", fontWeight: 600, color: "#16a34a" }}>
              ↩ Restore
            </button>
          )}
        </div>
      </div>

      {/* Inline editor */}
      {expanded && (
        <div style={{ borderTop: "1px solid rgba(0,0,0,0.06)", background: "#EFE8DC", padding: "12px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginBottom: "8px" }}>
            <Field label="DAMAGE TYPE">
              <select value={det.damage} onChange={(e) => onUpdate({ damage: e.target.value })} style={selectStyle}>
                {DAMAGE_TYPES.map((d) => <option key={d} value={d}>{prettify(d)}</option>)}
              </select>
            </Field>
            <Field label="SEVERITY">
              <select value={det.severity} onChange={(e) => onUpdate({ severity: e.target.value })} style={selectStyle}>
                {SEVERITIES.map((s) => <option key={s} value={s}>{prettify(s)}</option>)}
              </select>
            </Field>
          </div>
          <Field label="VEHICLE PART">
            <select value={det.part} onChange={(e) => onUpdate({ part: e.target.value })} style={selectStyle}>
              {PARTS.map((p) => <option key={p} value={p}>{prettify(p)}</option>)}
            </select>
          </Field>
          <div style={{ marginTop: "8px", fontSize: "10px", color: "#cccccc" }}>
            BBox: [{det.bbox.map((n) => Math.round(n)).join(", ")}]px
          </div>
        </div>
      )}
    </div>
  );
}

const selectStyle: React.CSSProperties = {
  width: "100%", padding: "6px 8px", fontSize: "12px",
  border: "1px solid rgba(0,0,0,0.12)", borderRadius: "7px",
  background: "#ffffff", color: "#232323", outline: "none",
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
      <span style={{ fontSize: "10px", fontWeight: 700, color: "#aaaaaa", letterSpacing: "0.06em" }}>{label}</span>
      {children}
    </label>
  );
}

// User component reference for overview tab
function _User() { return <User size={13} />; }
void _User;
void Clock;
