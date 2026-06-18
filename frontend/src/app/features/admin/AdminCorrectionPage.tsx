/**
 * AdminCorrectionPage — Vehicle damage correction workspace.
 *
 * Canvas modes:
 *  SELECT  – click existing bbox to select / deselect it.
 *  DRAW    – drag to draw a new bbox on the canvas:
 *            • If a VLM detection is already selected → updates that detection's corrected_bbox.
 *            • Otherwise → creates a new "missed" manual detection (T5, not_detected) appended
 *              to the list; admin classifies it in the right panel.
 *
 * Both existing VLM detections AND admin-drawn boxes are saved together in the
 * POST /admin/jobs/{job_id}/correct payload.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getJobDetail,
  getJobReasoning,
  fetchJobImage,
  saveAdminCorrection,
  saveReasoningComments,
  rerunWithCorrections,
  JobDetail,
  DetectionWithBBox,
  DetectionCorrection,
  CorrectionType,
  CORRECTION_LABELS,
  CORRECTION_COLORS,
  VlmReasoning,
  ReasoningCommentIn,
  ReasoningLayer,
  ReasoningQuality,
} from "./adminApi";

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
  jobId: string;
  adminName: string;
  onBack: () => void;
}

type ImageTab      = "original" | "annotated" | "masked" | "merged";
type WorkspaceTab  = "corrections" | "reasoning";
type CanvasMode    = "select" | "draw";

interface CorrectionState {
  correction_type: CorrectionType;
  corrected_bbox: number[] | null;
  corrected_damage: string | null;
  corrected_part: string | null;
  corrected_severity: string | null;
}

/** Admin-drawn bbox for a damage the VLM missed or that the admin wants to add. */
interface ManualDetection {
  localId: number;
  bbox: [number, number, number, number]; // image-pixel coords [x1,y1,x2,y2]
  damage: string;
  part: string;
  severity: string;
}

interface ReasoningCommentDraft {
  admin_comment: string;
  reasoning_quality: ReasoningQuality | "";
}

// ── Constants ─────────────────────────────────────────────────────────────────

const DAMAGE_CLASSES = ["dent", "scratch", "crack", "glass_shatter", "lamp_broken", "tire_flat"];
const PARTS = [
  "front_bumper","rear_bumper","hood","windshield","rear_windshield",
  "front_left_door","front_right_door","rear_left_door","rear_right_door",
  "left_fender","right_fender","trunk_lid","roof_panel",
  "headlight","taillight","tire",
];
const SEVERITIES = ["minor", "moderate", "severe"];

const QUALITY_LABELS: Record<ReasoningQuality, { label: string; color: string }> = {
  correct:    { label: "✓ Correct",    color: "#22c55e" },
  misleading: { label: "⚠ Misleading", color: "#f59e0b" },
  wrong:      { label: "✗ Wrong",      color: "#ef4444" },
  incomplete: { label: "◎ Incomplete", color: "#94a3b8" },
};

/** Color used for admin-drawn manual detections (always T5). */
const MANUAL_COLOR = "#a855f7";

// ── Component ─────────────────────────────────────────────────────────────────

export function AdminCorrectionPage({ jobId, adminName, onBack }: Props) {
  // ── Data state ──────────────────────────────────────────────────────────────
  const [job,       setJob]       = useState<JobDetail | null>(null);
  const [reasoning, setReasoning] = useState<VlmReasoning | null>(null);
  const [loading,   setLoading]   = useState(true);
  const [error,     setError]     = useState("");

  // ── Correction state ────────────────────────────────────────────────────────
  const [corrections,      setCorrections]      = useState<Record<number, CorrectionState>>({});
  const [manualDetections, setManualDetections] = useState<ManualDetection[]>([]);
  const [notes,            setNotes]            = useState("");
  const [saving,  setSaving]  = useState(false);
  const [saved,   setSaved]   = useState(false);

  // ── Re-run state ─────────────────────────────────────────────────────────────
  const [rerunning,   setRerunning]   = useState(false);
  const [rerunJobId,  setRerunJobId]  = useState<string | null>(null);
  const [rerunError,  setRerunError]  = useState("");

  // ── Reasoning comments ──────────────────────────────────────────────────────
  const [reasoningComments, setReasoningComments] = useState<Record<string, ReasoningCommentDraft>>({});
  const [overallComment,    setOverallComment]    = useState<ReasoningCommentDraft>({ admin_comment: "", reasoning_quality: "" });
  const [savingComments,    setSavingComments]    = useState(false);
  const [savedComments,     setSavedComments]     = useState(false);

  // ── UI state ────────────────────────────────────────────────────────────────
  const [activeTab,      setActiveTab]      = useState<ImageTab>("annotated");
  const [workspaceTab,   setWorkspaceTab]   = useState<WorkspaceTab>("corrections");
  const [imageUrl,       setImageUrl]       = useState<string | null>(null);
  const [imageLoading,   setImageLoading]   = useState(false);
  const [selectedDet,    setSelectedDet]    = useState<{ kind: "vlm" | "manual"; idx: number } | null>(null);
  const [imgNaturalSize, setImgNaturalSize] = useState({ w: 1, h: 1 });
  const [canvasSize,     setCanvasSize]     = useState({ w: 0, h: 0 });
  const [canvasMode,     setCanvasMode]     = useState<CanvasMode>("select");
  const [manualIdSeq,    setManualIdSeq]    = useState(0);

  // ── Draw state (refs so mouse handlers don't need to re-register) ──────────
  const isDrawing    = useRef(false);
  const drawStart    = useRef<{ x: number; y: number } | null>(null);
  const drawCurrent  = useRef<{ x: number; y: number } | null>(null);
  const rafPending   = useRef(false);

  // ── DOM refs ────────────────────────────────────────────────────────────────
  const canvasRef  = useRef<HTMLCanvasElement>(null);
  const imgRef     = useRef<HTMLImageElement>(null);
  const imgUrlsRef = useRef<Record<string, string>>({});

  // ── Derived: VLM detections ─────────────────────────────────────────────────
  const detections = useMemo<DetectionWithBBox[]>(() => {
    return job?.report?.detections_with_bbox ?? [];
  }, [job]);

  const damageMap = useMemo(() => {
    return job?.report?.damage_part_map ?? [];
  }, [job]);

  const availableTabs = useMemo(() => (job?.available_images ?? []) as ImageTab[], [job]);

  // ── Canvas scale helpers ────────────────────────────────────────────────────
  const scaleX = canvasSize.w / imgNaturalSize.w;
  const scaleY = canvasSize.h / imgNaturalSize.h;

  function toCanvas(imgX: number, imgY: number) {
    return { cx: imgX * scaleX, cy: imgY * scaleY };
  }
  function toImage(cx: number, cy: number) {
    return { imgX: cx / scaleX, imgY: cy / scaleY };
  }

  // ── Data loading ────────────────────────────────────────────────────────────
  useEffect(() => {
    async function load() {
      setLoading(true);
      try {
        const [detail, reasoningData] = await Promise.all([
          getJobDetail(jobId),
          getJobReasoning(jobId),
        ]);
        setJob(detail);
        setReasoning(reasoningData);

        if (detail.existing_correction) {
          const prefilled: Record<number, CorrectionState> = {};
          for (const c of detail.existing_correction.corrections) {
            prefilled[c.detection_index] = {
              correction_type: c.correction_type as CorrectionType,
              corrected_bbox: c.corrected_bbox,
              corrected_damage: c.corrected_damage,
              corrected_part: c.corrected_part,
              corrected_severity: c.corrected_severity,
            };
          }
          setCorrections(prefilled);
          setNotes(detail.existing_correction.notes ?? "");
        }

        if (reasoningData.admin_comments) {
          const drafts: Record<string, ReasoningCommentDraft> = {};
          for (const c of reasoningData.admin_comments) {
            const key = c.detection_index != null ? `det_${c.detection_index}` : "overall";
            drafts[key] = { admin_comment: c.admin_comment, reasoning_quality: (c.reasoning_quality as ReasoningQuality) || "" };
          }
          if (drafts["overall"]) { setOverallComment(drafts["overall"]); delete drafts["overall"]; }
          setReasoningComments(drafts);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load job");
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [jobId]);

  // ── Image loading ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (!job) return;
    if (imgUrlsRef.current[activeTab]) { setImageUrl(imgUrlsRef.current[activeTab]); return; }
    setImageLoading(true);
    fetchJobImage(jobId, activeTab)
      .then((url) => { imgUrlsRef.current[activeTab] = url; setImageUrl(url); })
      .catch(() => {
        if (activeTab !== "original") {
          fetchJobImage(jobId, "original").then((url) => { imgUrlsRef.current[activeTab] = url; setImageUrl(url); }).catch(() => setImageUrl(null));
        } else { setImageUrl(null); }
      })
      .finally(() => setImageLoading(false));
  }, [activeTab, job, jobId]);

  // ── Canvas drawing ──────────────────────────────────────────────────────────
  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || canvasSize.w === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // ── VLM detections ────────────────────────────────────────────────────────
    detections.forEach((det, i) => {
      const corr    = corrections[i];
      const cType   = corr?.correction_type ?? null;
      const isSelVLM = selectedDet?.kind === "vlm" && selectedDet.idx === i;
      const bbox    = corr?.corrected_bbox ?? det.bbox;
      const [x1, y1, x2, y2] = bbox;
      const { cx: sx, cy: sy } = toCanvas(x1, y1);
      const sw = (x2 - x1) * scaleX, sh = (y2 - y1) * scaleY;
      const color = cType ? CORRECTION_COLORS[cType] : (det.needs_review ? "#f59e0b" : "#6366f1");

      ctx.globalAlpha = isSelVLM ? 1 : 0.8;
      ctx.strokeStyle = color;
      ctx.lineWidth   = isSelVLM ? 3 : 2;

      // Dashed for "corrected bbox" to distinguish from original
      if (corr?.corrected_bbox) {
        ctx.setLineDash([6, 3]);
      } else {
        ctx.setLineDash([]);
      }

      ctx.strokeRect(sx, sy, sw, sh);
      ctx.setLineDash([]);
      ctx.fillStyle   = color;
      ctx.globalAlpha = isSelVLM ? 0.18 : 0.1;
      ctx.fillRect(sx, sy, sw, sh);

      // Label badge
      ctx.globalAlpha = 1;
      const label = `#${i + 1} ${det.part}`;
      ctx.font = "600 11px Inter, system-ui, sans-serif";
      const tw = ctx.measureText(label).width;
      const by = Math.max(sy - 20, 0);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(sx, by, tw + 10, 18, [4]);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(label, sx + 5, by + 13);

      // Correction type badge (top-right of box)
      if (cType && cType !== 1) {
        ctx.font = "bold 10px Inter, system-ui, sans-serif";
        const badgeTxt = `T${cType}`;
        const bw = ctx.measureText(badgeTxt).width + 8;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(sx + sw - bw, sy + 2, bw, 16, [4]);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.fillText(badgeTxt, sx + sw - bw + 4, sy + 14);
      }
    });

    // ── Admin-drawn manual detections ─────────────────────────────────────────
    manualDetections.forEach((md, mi) => {
      const isSelManual = selectedDet?.kind === "manual" && selectedDet.idx === mi;
      const [x1, y1, x2, y2] = md.bbox;
      const { cx: sx, cy: sy } = toCanvas(x1, y1);
      const sw = (x2 - x1) * scaleX, sh = (y2 - y1) * scaleY;

      ctx.globalAlpha = isSelManual ? 1 : 0.85;
      ctx.strokeStyle = MANUAL_COLOR;
      ctx.lineWidth   = isSelManual ? 3 : 2;
      ctx.setLineDash([8, 4]); // dashed = admin-drawn
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.setLineDash([]);
      ctx.fillStyle   = MANUAL_COLOR;
      ctx.globalAlpha = 0.12;
      ctx.fillRect(sx, sy, sw, sh);

      ctx.globalAlpha = 1;
      const label = `+${mi + 1} ${md.part || "?"} [NEW]`;
      ctx.font = "600 11px Inter, system-ui, sans-serif";
      const tw = ctx.measureText(label).width;
      const by = Math.max(sy - 20, 0);
      ctx.fillStyle = MANUAL_COLOR;
      ctx.beginPath();
      ctx.roundRect(sx, by, tw + 10, 18, [4]);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(label, sx + 5, by + 13);
    });

    ctx.globalAlpha = 1;

    // ── In-progress rubber-band rectangle ─────────────────────────────────────
    if (isDrawing.current && drawStart.current && drawCurrent.current) {
      const { x: ax, y: ay } = drawStart.current;
      const { x: bx, y: by } = drawCurrent.current;
      const rx = Math.min(ax, bx), ry = Math.min(ay, by);
      const rw = Math.abs(bx - ax), rh = Math.abs(by - ay);

      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = canvasMode === "draw" && selectedDet?.kind === "vlm" ? "#f59e0b" : MANUAL_COLOR;
      ctx.lineWidth   = 2;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);
      ctx.fillStyle   = ctx.strokeStyle;
      ctx.globalAlpha = 0.08;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.globalAlpha = 1;
    }
  }, [detections, corrections, manualDetections, selectedDet, canvasSize, scaleX, scaleY, canvasMode]);

  useEffect(() => { drawCanvas(); }, [drawCanvas]);

  function handleImageLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const img = e.currentTarget;
    setImgNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
    const rect = img.getBoundingClientRect();
    setCanvasSize({ w: rect.width, h: rect.height });
  }

  // ── Canvas mouse handlers ───────────────────────────────────────────────────

  function getCanvasXY(e: React.MouseEvent<HTMLCanvasElement>) {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function hitTestVLM(cx: number, cy: number): number | null {
    for (let i = detections.length - 1; i >= 0; i--) {
      const bbox = corrections[i]?.corrected_bbox ?? detections[i].bbox;
      const { cx: sx, cy: sy } = toCanvas(bbox[0], bbox[1]);
      const sw = (bbox[2] - bbox[0]) * scaleX, sh = (bbox[3] - bbox[1]) * scaleY;
      if (cx >= sx && cx <= sx + sw && cy >= sy && cy <= sy + sh) return i;
    }
    return null;
  }

  function hitTestManual(cx: number, cy: number): number | null {
    for (let i = manualDetections.length - 1; i >= 0; i--) {
      const [x1, y1, x2, y2] = manualDetections[i].bbox;
      const { cx: sx, cy: sy } = toCanvas(x1, y1);
      const sw = (x2 - x1) * scaleX, sh = (y2 - y1) * scaleY;
      if (cx >= sx && cx <= sx + sw && cy >= sy && cy <= sy + sh) return i;
    }
    return null;
  }

  function handleMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
    if (canvasMode !== "draw") return;
    e.preventDefault();
    const { x, y } = getCanvasXY(e);
    isDrawing.current  = true;
    drawStart.current  = { x, y };
    drawCurrent.current = { x, y };
  }

  function handleMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!isDrawing.current || canvasMode !== "draw") return;
    e.preventDefault();
    drawCurrent.current = getCanvasXY(e);
    // Throttle redraws with rAF
    if (!rafPending.current) {
      rafPending.current = true;
      requestAnimationFrame(() => { drawCanvas(); rafPending.current = false; });
    }
  }

  function handleMouseUp(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!isDrawing.current || !drawStart.current || !drawCurrent.current) return;
    e.preventDefault();
    isDrawing.current = false;

    const { x: ax, y: ay } = drawStart.current;
    const { x: bx, y: by } = drawCurrent.current;
    drawStart.current = null;
    drawCurrent.current = null;

    // Minimum drag threshold (10 canvas px) to avoid accidental clicks creating tiny boxes
    if (Math.abs(bx - ax) < 10 || Math.abs(by - ay) < 10) { drawCanvas(); return; }

    // Convert canvas coords → image-natural pixel coords
    const { imgX: ix1, imgY: iy1 } = toImage(Math.min(ax, bx), Math.min(ay, by));
    const { imgX: ix2, imgY: iy2 } = toImage(Math.max(ax, bx), Math.max(ay, by));
    const newBbox: [number, number, number, number] = [
      Math.round(Math.max(0, ix1)),
      Math.round(Math.max(0, iy1)),
      Math.round(Math.min(imgNaturalSize.w, ix2)),
      Math.round(Math.min(imgNaturalSize.h, iy2)),
    ];

    if (selectedDet?.kind === "vlm") {
      // Update the corrected_bbox for the selected VLM detection
      const i = selectedDet.idx;
      updateCorrection(i, {
        corrected_bbox: newBbox,
        // Auto-set correction type if it's still "no_error" → bump to "wrong_bbox"
        correction_type: corrections[i]?.correction_type === 2 || corrections[i]?.correction_type === 4
          ? corrections[i].correction_type
          : 2,
      });
    } else {
      // Create a brand-new manual detection
      const newId = manualIdSeq;
      setManualIdSeq((n) => n + 1);
      const newMD: ManualDetection = { localId: newId, bbox: newBbox, damage: "dent", part: "front_bumper", severity: "moderate" };
      setManualDetections((prev) => [...prev, newMD]);
      setSelectedDet({ kind: "manual", idx: manualDetections.length }); // will be the last index after set
    }

    drawCanvas();
  }

  function handleMouseLeave(e: React.MouseEvent<HTMLCanvasElement>) {
    if (isDrawing.current) handleMouseUp(e);
  }

  function handleCanvasClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (canvasMode !== "select") return;
    const { x, y } = getCanvasXY(e);

    // Hit test VLM first, then manual
    const vlmHit    = hitTestVLM(x, y);
    const manualHit = vlmHit === null ? hitTestManual(x, y) : null;

    if (vlmHit !== null) {
      setSelectedDet(selectedDet?.kind === "vlm" && selectedDet.idx === vlmHit ? null : { kind: "vlm", idx: vlmHit });
    } else if (manualHit !== null) {
      setSelectedDet(selectedDet?.kind === "manual" && selectedDet.idx === manualHit ? null : { kind: "manual", idx: manualHit });
    } else {
      setSelectedDet(null);
    }
  }

  // ── State updaters ──────────────────────────────────────────────────────────

  function updateCorrection(idx: number, updates: Partial<CorrectionState>) {
    setCorrections((prev) => ({
      ...prev,
      [idx]: { correction_type: 1, corrected_bbox: null, corrected_damage: null, corrected_part: null, corrected_severity: null, ...prev[idx], ...updates },
    }));
  }

  function updateManual(idx: number, updates: Partial<ManualDetection>) {
    setManualDetections((prev) => prev.map((md, i) => i === idx ? { ...md, ...updates } : md));
  }

  function deleteManual(idx: number) {
    setManualDetections((prev) => prev.filter((_, i) => i !== idx));
    if (selectedDet?.kind === "manual" && selectedDet.idx === idx) setSelectedDet(null);
  }

  function updateReasoningComment(key: string, updates: Partial<ReasoningCommentDraft>) {
    setReasoningComments((prev) => ({ ...prev, [key]: { admin_comment: "", reasoning_quality: "", ...prev[key], ...updates } }));
  }

  // ── Save corrections ────────────────────────────────────────────────────────

  async function handleSaveCorrections() {
    if (!job) return;

    const correctionList: DetectionCorrection[] = [];

    // VLM detections
    detections.forEach((det, i) => {
      const state = corrections[i] ?? { correction_type: 1 as CorrectionType, corrected_bbox: null, corrected_damage: null, corrected_part: null, corrected_severity: null };
      correctionList.push({
        detection_index: i,
        correction_type: state.correction_type,
        correction_label: CORRECTION_LABELS[state.correction_type],
        original: { damage: det.damage, part: det.part, severity: det.severity, bbox: det.bbox, confidence: det.confidence, source: "vlm" },
        corrected_bbox: state.corrected_bbox,
        corrected_damage: state.corrected_damage,
        corrected_part: state.corrected_part,
        corrected_severity: state.corrected_severity,
      });
    });

    // Admin-drawn manual detections (always T5 — not_detected/missed)
    manualDetections.forEach((md, mi) => {
      correctionList.push({
        detection_index: detections.length + mi,  // offset so indices don't collide
        correction_type: 5,
        correction_label: CORRECTION_LABELS[5],
        original: null,  // no original VLM detection
        corrected_bbox: [...md.bbox],
        corrected_damage: md.damage,
        corrected_part: md.part,
        corrected_severity: md.severity,
      });
    });

    if (correctionList.length === 0) { alert("Nothing to save yet — label at least one detection."); return; }

    setSaving(true);
    try {
      await saveAdminCorrection(jobId, { corrections: correctionList, notes, annotated_by: adminName });
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  // ── Re-run pipeline with saved corrections ──────────────────────────────────

  async function handleRerun() {
    setRerunning(true);
    setRerunError("");
    setRerunJobId(null);
    try {
      const result = await rerunWithCorrections(jobId);
      setRerunJobId(result.new_job_id);
    } catch (err) {
      setRerunError(err instanceof Error ? err.message : "Re-run failed");
    } finally {
      setRerunning(false);
    }
  }

  // ── Save reasoning comments ─────────────────────────────────────────────────

  async function handleSaveReasoningComments() {
    const comments: ReasoningCommentIn[] = [];
    if (overallComment.admin_comment.trim()) {
      comments.push({ detection_index: null, reasoning_layer: "vlm_thought" as ReasoningLayer, vlm_reasoning_text: reasoning?.final_thought?.slice(0, 500) || null, admin_comment: overallComment.admin_comment.trim(), reasoning_quality: overallComment.reasoning_quality || null });
    }
    for (const [key, draft] of Object.entries(reasoningComments)) {
      if (!draft.admin_comment.trim()) continue;
      if (key.startsWith("det_")) {
        const idx = parseInt(key.replace("det_", ""), 10);
        const dr = reasoning?.detection_reasoning?.[idx];
        comments.push({ detection_index: idx, reasoning_layer: "detection_description" as ReasoningLayer, vlm_reasoning_text: dr?.description?.slice(0, 500) || null, admin_comment: draft.admin_comment.trim(), reasoning_quality: draft.reasoning_quality || null });
      } else if (key.startsWith("tool_")) {
        const ti = parseInt(key.replace("tool_", ""), 10);
        const iter = reasoning?.tool_call_iterations?.[ti];
        comments.push({ detection_index: null, reasoning_layer: "tool_call" as ReasoningLayer, vlm_reasoning_text: iter ? `${iter.tool}: ${iter.reason} → ${iter.summary}`.slice(0, 500) : null, admin_comment: draft.admin_comment.trim(), reasoning_quality: draft.reasoning_quality || null });
      }
    }
    if (comments.length === 0) { alert("No comments to save."); return; }
    setSavingComments(true);
    try {
      await saveReasoningComments(jobId, comments);
      setSavedComments(true);
      setTimeout(() => setSavedComments(false), 3000);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSavingComments(false);
    }
  }

  // ── Render guards ───────────────────────────────────────────────────────────

  if (loading) return <FullscreenMsg icon="⟳" msg="Loading job…" />;
  if (error)   return <FullscreenMsg icon="⚠️" msg={error} onBack={onBack} />;

  const vlmCount    = detections.length;
  const manualCount = manualDetections.length;
  const labeledCount = Object.keys(corrections).length + manualCount;
  const totalCount  = vlmCount + manualCount;

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div style={S.root}>

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div style={S.header}>
        <button onClick={onBack} style={S.backBtn}>← Back</button>
        <div style={S.headerCenter}>
          <span style={S.headerTitle}>Correction Workspace</span>
          <code style={S.headerJobId}>{jobId.slice(0, 16)}…</code>
        </div>
        <div style={S.headerRight}>
          {workspaceTab === "corrections" ? (
            <>
              <span style={S.progressText}>{labeledCount}/{totalCount} labeled</span>
              <button id="admin-save-correction-btn" onClick={handleSaveCorrections} disabled={saving}
                style={{ ...S.saveBtn, ...(saving ? S.saveBtnOff : {}), ...(saved ? S.saveBtnOk : {}) }}>
                {saving ? "Saving…" : saved ? "✓ Saved!" : "Save Corrections"}
              </button>
              <button id="admin-rerun-btn" onClick={handleRerun}
                disabled={rerunning || !(saved || job?.existing_correction)}
                title={!(saved || job?.existing_correction) ? "Save corrections first" : "Re-run the pipeline with these corrections"}
                style={{ ...S.rerunBtn, ...((rerunning || !(saved || job?.existing_correction)) ? S.saveBtnOff : {}) }}>
                {rerunning ? "Starting…" : "🔄 Re-run Pipeline"}
              </button>
            </>
          ) : (
            <button id="admin-save-reasoning-btn" onClick={handleSaveReasoningComments} disabled={savingComments}
              style={{ ...S.saveBtn, ...(savingComments ? S.saveBtnOff : {}), ...(savedComments ? S.saveBtnOk : {}) }}>
              {savingComments ? "Saving…" : savedComments ? "✓ Saved!" : "Save Comments"}
            </button>
          )}
        </div>
      </div>

      {/* ── Re-run result / error banner ──────────────────────────────────── */}
      {(rerunJobId || rerunError) && (
        <div style={rerunError ? S.rerunBannerErr : S.rerunBannerOk}>
          {rerunError ? (
            <span>⚠️ {rerunError}</span>
          ) : (
            <>
              <span>✓ Re-run started — new job <code style={S.headerJobId}>{rerunJobId!.slice(0, 16)}…</code></span>
              <span style={S.rerunHint}>The VLM is re-assessing with your corrections as confirmed context. Go to the jobs list and refresh to track progress.</span>
              <button onClick={onBack} style={S.rerunGoBtn}>Go to Jobs List</button>
            </>
          )}
          <button onClick={() => { setRerunJobId(null); setRerunError(""); }} style={S.bannerClose}>✕</button>
        </div>
      )}

      <div style={S.workspace}>

        {/* ── LEFT: Image & Canvas ──────────────────────────────────────────── */}
        <div style={S.imagePanel}>

          {/* Image tabs */}
          <div style={S.tabBar}>
            {(["original","annotated","masked","merged"] as ImageTab[]).map((tab) => {
              const avail = availableTabs.includes(tab);
              return (
                <button key={tab} onClick={() => avail && setActiveTab(tab)}
                  style={{ ...S.tabBtn, ...(activeTab === tab ? S.tabBtnActive : {}), ...(!avail ? S.tabBtnOff : {}) }}>
                  {tab.charAt(0).toUpperCase() + tab.slice(1)}{!avail ? " –" : ""}
                </button>
              );
            })}
          </div>

          {/* Mode toolbar */}
          <div style={S.modeBar}>
            <div style={S.modeBtnGroup}>
              <button id="canvas-mode-select" onClick={() => setCanvasMode("select")}
                style={{ ...S.modeBtn, ...(canvasMode === "select" ? S.modeBtnActive : {}) }}>
                <span>↖</span> Select
              </button>
              <button id="canvas-mode-draw" onClick={() => setCanvasMode("draw")}
                style={{ ...S.modeBtn, ...(canvasMode === "draw" ? S.modeDrawActive : {}) }}>
                <span>✏</span> Draw BBox
              </button>
            </div>
            <span style={S.modeHint}>
              {canvasMode === "select"
                ? "Click a box to select it"
                : selectedDet?.kind === "vlm"
                  ? `✏ Drag to update bbox for #${selectedDet.idx + 1}`
                  : "✏ Drag on image to draw a new missed-damage box"}
            </span>
          </div>

          {/* Image + Canvas */}
          <div style={{ ...S.imageWrap, cursor: canvasMode === "draw" ? "crosshair" : "default" }}>
            {imageLoading && <div style={S.imgPlaceholder}>⟳ Loading…</div>}
            {imageUrl && (
              <>
                <img ref={imgRef} src={imageUrl} alt="Vehicle" style={S.img} onLoad={handleImageLoad} />
                <canvas
                  ref={canvasRef}
                  width={canvasSize.w}
                  height={canvasSize.h}
                  style={{ ...S.canvas, cursor: canvasMode === "draw" ? "crosshair" : "pointer" }}
                  onClick={handleCanvasClick}
                  onMouseDown={handleMouseDown}
                  onMouseMove={handleMouseMove}
                  onMouseUp={handleMouseUp}
                  onMouseLeave={handleMouseLeave}
                />
              </>
            )}
            {!imageUrl && !imageLoading && <div style={S.imgPlaceholder}>No image available</div>}
          </div>

          {/* Legend */}
          <div style={S.legend}>
            {([1,2,3,4,5] as CorrectionType[]).map((t) => (
              <div key={t} style={S.legendItem}>
                <div style={{ ...S.legendDot, background: CORRECTION_COLORS[t] }} />
                <span>T{t}: {CORRECTION_LABELS[t]}</span>
              </div>
            ))}
            <div style={S.legendItem}>
              <div style={{ ...S.legendDot, background: MANUAL_COLOR, border: "1px dashed " + MANUAL_COLOR }} />
              <span>Admin-drawn</span>
            </div>
          </div>
        </div>

        {/* ── RIGHT: Tabbed panel ───────────────────────────────────────────── */}
        <div style={S.rightPanel}>
          <div style={S.wsTabBar}>
            {(["corrections","reasoning"] as WorkspaceTab[]).map((tab) => (
              <button key={tab} onClick={() => setWorkspaceTab(tab)}
                style={{ ...S.wsTabBtn, ...(workspaceTab === tab ? S.wsTabBtnActive : {}) }}>
                {tab === "corrections" ? "🔧 Corrections" : "🧠 VLM Reasoning"}
              </button>
            ))}
          </div>

          {/* ──── CORRECTIONS TAB ─────────────────────────────────────────── */}
          {workspaceTab === "corrections" && (
            <div style={S.tabContent}>

              {/* Draw-mode hint banner */}
              {canvasMode === "draw" && (
                <div style={S.drawBanner}>
                  <span>✏ Draw mode active —</span>
                  {selectedDet?.kind === "vlm"
                    ? <span> drag on the image to <strong>replace the bbox</strong> for detection #{selectedDet.idx + 1}</span>
                    : <span> drag on the image to <strong>mark a missed damage</strong> (new T5 box)</span>}
                  <button onClick={() => setCanvasMode("select")} style={S.bannerClose}>✕ Exit draw</button>
                </div>
              )}

              {vlmCount === 0 && manualCount === 0 && (
                <div style={S.empty}>
                  <div>🔍</div>
                  <div>No detections yet. Switch to <strong>Draw mode</strong> and draw bboxes for each damage.</div>
                </div>
              )}

              {/* ── VLM detections ─────────────────────────────────────────── */}
              {vlmCount > 0 && (
                <div style={S.sectionHeader}>
                  VLM Detections <span style={S.countBadge}>{vlmCount}</span>
                </div>
              )}

              {detections.map((det, i) => {
                const corr    = corrections[i];
                const cType   = corr?.correction_type ?? null;
                const isSelVLM = selectedDet?.kind === "vlm" && selectedDet.idx === i;
                return (
                  <div key={i} id={`detection-vlm-${i}`}
                    onClick={() => setSelectedDet(isSelVLM ? null : { kind: "vlm", idx: i })}
                    style={{ ...S.detCard, ...(isSelVLM ? S.detCardSel : {}), borderLeftColor: cType ? CORRECTION_COLORS[cType] : "rgba(255,255,255,0.08)" }}>

                    <div style={S.detHeader}>
                      <div style={S.detBadge}>#{i + 1}</div>
                      <div style={S.detInfo}>
                        <span style={S.detPart}>{det.part}</span>
                        <span style={S.detDmgTag}>{det.damage}</span>
                        <span style={S.detSevTag}>{det.severity}</span>
                      </div>
                      <div style={S.detMeta}>
                        <span style={S.confBadge}>{Math.round(det.confidence * 100)}%</span>
                        {det.needs_review && <span style={S.reviewFlag}>⚠</span>}
                      </div>
                    </div>

                    {/* BBox display */}
                    <div style={S.bboxRow}>
                      <span style={S.bboxLabel}>VLM BBox:</span>
                      <code style={S.bboxCode}>[{det.bbox.map((v) => Math.round(v)).join(", ")}]</code>
                      {corr?.corrected_bbox && (
                        <>
                          <span style={{ ...S.bboxLabel, color: "#f59e0b", marginLeft: 8 }}>→ Admin:</span>
                          <code style={{ ...S.bboxCode, color: "#fde68a" }}>[{corr.corrected_bbox.map((v) => Math.round(v)).join(", ")}]</code>
                          <button onClick={(e) => { e.stopPropagation(); updateCorrection(i, { corrected_bbox: null }); }} style={S.clearBboxBtn} title="Clear corrected bbox">✕</button>
                        </>
                      )}
                    </div>

                    {/* Draw bbox shortcut */}
                    {isSelVLM && (
                      <button onClick={(e) => { e.stopPropagation(); setCanvasMode("draw"); }}
                        style={S.drawShortcutBtn}>
                        ✏ Draw corrected bbox on image
                      </button>
                    )}

                    {/* Controls (when selected) */}
                    {isSelVLM && (
                      <div style={S.controls} onClick={(e) => e.stopPropagation()}>
                        <div style={S.ctrlGroup}>
                          <label style={S.ctrlLabel}>Correction Type</label>
                          <div style={S.typeGrid}>
                            {([1,2,3,4,5] as CorrectionType[]).map((t) => (
                              <button key={t} id={`correction-type-${i}-${t}`}
                                onClick={() => updateCorrection(i, { correction_type: t })}
                                style={{ ...S.typeBtn, ...(cType === t ? { background: CORRECTION_COLORS[t] + "30", borderColor: CORRECTION_COLORS[t], color: CORRECTION_COLORS[t] } : {}) }}>
                                <span style={S.typeBtnNum}>T{t}</span>
                                <span style={S.typeBtnLbl}>{CORRECTION_LABELS[t]}</span>
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Manual bbox coordinate inputs (fallback/fine-tune) */}
                        {(cType === 2 || cType === 4) && (
                          <div style={S.ctrlGroup}>
                            <label style={S.ctrlLabel}>Corrected BBox (px) — or draw on image ↑</label>
                            <div style={S.bboxInputRow}>
                              {["x1","y1","x2","y2"].map((axis, ai) => (
                                <input key={axis} type="number" placeholder={axis}
                                  value={corr?.corrected_bbox?.[ai] ?? Math.round(det.bbox[ai])}
                                  onChange={(e) => {
                                    const cur = corr?.corrected_bbox ?? [...det.bbox];
                                    const upd = [...cur]; upd[ai] = Number(e.target.value);
                                    updateCorrection(i, { corrected_bbox: upd });
                                  }} style={S.bboxInput} />
                              ))}
                            </div>
                          </div>
                        )}

                        {(cType === 3 || cType === 4 || cType === 5) && (
                          <div style={S.ctrlGroup}>
                            <label style={S.ctrlLabel}>Corrected Classification</label>
                            <div style={S.classRow}>
                              <div style={S.selectWrap}>
                                <label style={S.selectLabel}>Damage</label>
                                <select value={corr?.corrected_damage ?? det.damage}
                                  onChange={(e) => updateCorrection(i, { corrected_damage: e.target.value })} style={S.select}>
                                  {DAMAGE_CLASSES.map((d) => <option key={d} value={d}>{d}</option>)}
                                </select>
                              </div>
                              <div style={S.selectWrap}>
                                <label style={S.selectLabel}>Part</label>
                                <select value={corr?.corrected_part ?? det.part}
                                  onChange={(e) => updateCorrection(i, { corrected_part: e.target.value })} style={S.select}>
                                  {PARTS.map((p) => <option key={p} value={p}>{p}</option>)}
                                </select>
                              </div>
                              <div style={S.selectWrap}>
                                <label style={S.selectLabel}>Severity</label>
                                <select value={corr?.corrected_severity ?? det.severity}
                                  onChange={(e) => updateCorrection(i, { corrected_severity: e.target.value })} style={S.select}>
                                  {SEVERITIES.map((sv) => <option key={sv} value={sv}>{sv}</option>)}
                                </select>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {cType && (
                      <div style={{ ...S.corrBadge, background: CORRECTION_COLORS[cType] + "20", color: CORRECTION_COLORS[cType], borderColor: CORRECTION_COLORS[cType] + "40" }}>
                        T{cType}: {CORRECTION_LABELS[cType]}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* ── Admin-drawn (manual) detections ─────────────────────────── */}
              {manualCount > 0 && (
                <div style={{ ...S.sectionHeader, marginTop: 12 }}>
                  Admin-Drawn (Missed) <span style={{ ...S.countBadge, background: MANUAL_COLOR + "33", color: MANUAL_COLOR }}>{manualCount}</span>
                  <span style={S.sectionHint}> — T5 not_detected</span>
                </div>
              )}

              {manualDetections.map((md, mi) => {
                const isSelManual = selectedDet?.kind === "manual" && selectedDet.idx === mi;
                return (
                  <div key={md.localId} id={`detection-manual-${mi}`}
                    onClick={() => setSelectedDet(isSelManual ? null : { kind: "manual", idx: mi })}
                    style={{ ...S.detCard, ...(isSelManual ? S.detCardSel : {}), borderLeftColor: MANUAL_COLOR }}>

                    <div style={S.detHeader}>
                      <div style={{ ...S.detBadge, background: MANUAL_COLOR + "33", color: MANUAL_COLOR }}>+{mi + 1}</div>
                      <div style={S.detInfo}>
                        <span style={S.detPart}>{md.part}</span>
                        <span style={{ ...S.detDmgTag, background: MANUAL_COLOR + "22", color: MANUAL_COLOR }}>{md.damage}</span>
                        <span style={S.detSevTag}>{md.severity}</span>
                      </div>
                      <div style={S.detMeta}>
                        <span style={{ ...S.corrBadge, background: MANUAL_COLOR + "20", color: MANUAL_COLOR, borderColor: MANUAL_COLOR + "40", padding: "2px 6px", display: "inline-block" }}>T5</span>
                        <button onClick={(e) => { e.stopPropagation(); deleteManual(mi); }}
                          style={S.deleteBtn} title="Remove this manual detection">🗑</button>
                      </div>
                    </div>

                    <div style={S.bboxRow}>
                      <span style={S.bboxLabel}>Drawn BBox:</span>
                      <code style={{ ...S.bboxCode, color: MANUAL_COLOR }}>[{md.bbox.map((v) => Math.round(v)).join(", ")}]</code>
                      <button onClick={(e) => { e.stopPropagation(); setSelectedDet({ kind: "manual", idx: mi }); setCanvasMode("draw"); }}
                        style={S.redrawBtn} title="Redraw this box">✏ Redraw</button>
                    </div>

                    {isSelManual && (
                      <div style={S.controls} onClick={(e) => e.stopPropagation()}>
                        <div style={S.ctrlLabel}>Classify this missed damage</div>
                        <div style={S.classRow}>
                          <div style={S.selectWrap}>
                            <label style={S.selectLabel}>Damage Type</label>
                            <select value={md.damage} onChange={(e) => updateManual(mi, { damage: e.target.value })} style={S.select}>
                              {DAMAGE_CLASSES.map((d) => <option key={d} value={d}>{d}</option>)}
                            </select>
                          </div>
                          <div style={S.selectWrap}>
                            <label style={S.selectLabel}>Part</label>
                            <select value={md.part} onChange={(e) => updateManual(mi, { part: e.target.value })} style={S.select}>
                              {PARTS.map((p) => <option key={p} value={p}>{p}</option>)}
                            </select>
                          </div>
                          <div style={S.selectWrap}>
                            <label style={S.selectLabel}>Severity</label>
                            <select value={md.severity} onChange={(e) => updateManual(mi, { severity: e.target.value })} style={S.select}>
                              {SEVERITIES.map((sv) => <option key={sv} value={sv}>{sv}</option>)}
                            </select>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Add new manual detection button */}
              <div style={S.addManualBtnWrap}>
                <button id="add-manual-detection-btn"
                  onClick={() => setCanvasMode("draw")}
                  style={S.addManualBtn}>
                  <span>✏</span> Draw New Bbox (Missed Damage)
                </button>
              </div>

              {/* Session notes */}
              <div style={S.notesSection}>
                <label style={S.ctrlLabel}>Session Notes</label>
                <textarea id="admin-correction-notes" value={notes} onChange={(e) => setNotes(e.target.value)}
                  placeholder="Overall notes about this VLM output…" rows={3} style={S.textarea} />
              </div>

              {/* VLM damage map reference */}
              {damageMap.length > 0 && (
                <div style={S.dmgMapSection}>
                  <div style={S.sectionTitle}>VLM Damage Map (reference)</div>
                  {damageMap.map((d, i) => (
                    <div key={i} style={S.dmgRow}>
                      <span style={S.dmgPart}>{d.part}</span>
                      <span style={S.dmgDmgTag}>{d.damage}</span>
                      <span style={S.dmgSev}>{d.severity}</span>
                      <span style={S.dmgCost}>₹{d.cost_min.toLocaleString()}–{d.cost_max.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ──── REASONING TAB ───────────────────────────────────────────── */}
          {workspaceTab === "reasoning" && (
            <div style={S.tabContent}>
              {!reasoning ? (
                <div style={S.empty}><div>⟳</div><div>Loading reasoning…</div></div>
              ) : (
                <>
                  {reasoning.final_thought && (
                    <div style={S.reasonSection}>
                      <div style={S.reasonHeader}><span>🧠</span><span style={S.sectionTitle}>VLM Final Thought</span><span style={S.rBadge}>vlm_thought</span></div>
                      <div style={S.thoughtBox}>{reasoning.final_thought}</div>
                      {reasoning.final_uncertainty.length > 0 && (
                        <div style={S.uncertaintyBox}>
                          <span style={S.uncLabel}>⚡ Uncertainties:</span>
                          <ul style={S.uncList}>{reasoning.final_uncertainty.map((u, i) => <li key={i}>{u}</li>)}</ul>
                        </div>
                      )}
                      <AdminCommentInput value={overallComment} onChange={setOverallComment} placeholder="Comment on the VLM's reasoning process…" id="comment-overall" />
                    </div>
                  )}

                  {reasoning.warnings.length > 0 && (
                    <div style={S.reasonSection}>
                      <div style={S.reasonHeader}><span>⚠️</span><span style={S.sectionTitle}>Pipeline Warnings</span></div>
                      {reasoning.warnings.map((w, i) => <div key={i} style={S.warningRow}>{w}</div>)}
                    </div>
                  )}

                  {reasoning.tool_call_iterations.length > 0 && (
                    <div style={S.reasonSection}>
                      <div style={S.reasonHeader}><span>🔧</span><span style={S.sectionTitle}>Tool Call Trace ({reasoning.tool_call_iterations.length} steps)</span><span style={S.rBadge}>tool_call</span></div>
                      {reasoning.tool_call_iterations.map((iter, i) => {
                        const key = `tool_${i}`;
                        return (
                          <div key={i} style={S.iterCard}>
                            <div style={S.iterHeader}>
                              <span style={{ ...S.iterTool, color: iter.ok ? "#22c55e" : "#ef4444" }}>{iter.ok ? "✓" : "✗"} {iter.tool}</span>
                              <span style={S.iterMeta}>Turn {iter.turn}</span>
                              <span style={S.iterMeta}>{iter.elapsed_s.toFixed(2)}s</span>
                            </div>
                            {iter.reason && <div style={S.iterReason}><strong>Why:</strong> {iter.reason}</div>}
                            {iter.summary && <div style={S.iterSummary}>{iter.summary}</div>}
                            <AdminCommentInput value={reasoningComments[key] ?? { admin_comment: "", reasoning_quality: "" }} onChange={(v) => updateReasoningComment(key, v)} placeholder={`Comment on the ${iter.tool} call…`} id={`comment-${key}`} compact />
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {reasoning.detection_reasoning.length > 0 && (
                    <div style={S.reasonSection}>
                      <div style={S.reasonHeader}><span>🔍</span><span style={S.sectionTitle}>Per-Detection VLM Descriptions</span><span style={S.rBadge}>detection_description</span></div>
                      {reasoning.detection_reasoning.map((det, i) => {
                        const key = `det_${i}`;
                        const isSel = selectedDet?.kind === "vlm" && selectedDet.idx === i;
                        return (
                          <div key={i} style={{ ...S.detReasonCard, ...(isSel ? S.detReasonCardSel : {}) }} onClick={() => setSelectedDet(isSel ? null : { kind: "vlm", idx: i })}>
                            <div style={S.detHeader}>
                              <div style={S.detBadge}>#{i + 1}</div>
                              <div style={S.detInfo}><span style={S.detPart}>{det.part}</span><span style={S.detDmgTag}>{det.damage}</span><span style={S.detSevTag}>{det.severity}</span></div>
                              <span style={S.confBadge}>{Math.round(det.confidence * 100)}%</span>
                              {det.needs_review && <span style={S.reviewFlag}>⚠</span>}
                            </div>
                            {det.description
                              ? <div style={S.descBox}><span style={S.descLabel}>VLM says:</span> {det.description}</div>
                              : <div style={S.noDesc}>No description available.</div>}
                            <div onClick={(e) => e.stopPropagation()}>
                              <AdminCommentInput value={reasoningComments[key] ?? { admin_comment: "", reasoning_quality: "" }} onChange={(v) => updateReasoningComment(key, v)} placeholder={`Comment on VLM reasoning for #${i + 1}…`} id={`comment-${key}`} compact />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {!reasoning.final_thought && reasoning.tool_call_iterations.length === 0 && reasoning.detection_reasoning.length === 0 && (
                    <div style={S.empty}><div>📭</div><div>No VLM reasoning data captured for this job.</div></div>
                  )}
                </>
              )}
            </div>
          )}

        </div>{/* rightPanel */}
      </div>{/* workspace */}
    </div>
  );
}

// ── AdminCommentInput ──────────────────────────────────────────────────────────

interface ACI {
  value: ReasoningCommentDraft;
  onChange: (v: ReasoningCommentDraft) => void;
  placeholder: string;
  id: string;
  compact?: boolean;
}
function AdminCommentInput({ value, onChange, placeholder, id, compact = false }: ACI) {
  return (
    <div style={{ marginTop: compact ? 8 : 12, display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ fontSize: 10, fontWeight: 700, color: "rgba(255,255,255,0.35)", textTransform: "uppercase", letterSpacing: "0.05em" }}>Admin Comment</span>
        <div style={{ display: "flex", gap: 4, marginLeft: "auto" }}>
          {(Object.entries(QUALITY_LABELS) as [ReasoningQuality, { label: string; color: string }][]).map(([q, m]) => (
            <button key={q} onClick={() => onChange({ ...value, reasoning_quality: value.reasoning_quality === q ? "" : q })}
              style={{ padding: "2px 7px", fontSize: 10, fontWeight: 600, borderRadius: 20, cursor: "pointer", border: `1px solid ${value.reasoning_quality === q ? m.color : "rgba(255,255,255,0.1)"}`, background: value.reasoning_quality === q ? m.color + "22" : "transparent", color: value.reasoning_quality === q ? m.color : "rgba(255,255,255,0.3)" }}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <textarea id={id} value={value.admin_comment} onChange={(e) => onChange({ ...value, admin_comment: e.target.value })}
        placeholder={placeholder} rows={compact ? 2 : 3}
        style={{ background: "rgba(99,102,241,0.06)", border: "1px solid rgba(99,102,241,0.2)", borderRadius: 8, padding: "8px 10px", fontSize: 12, color: "#e2e8f0", resize: "vertical", outline: "none", fontFamily: "inherit", lineHeight: 1.5 }} />
    </div>
  );
}

// ── FullscreenMsg ──────────────────────────────────────────────────────────────

function FullscreenMsg({ icon, msg, onBack }: { icon: string; msg: string; onBack?: () => void }) {
  return (
    <div style={{ minHeight: "100vh", background: "#0f1117", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "Inter, sans-serif", color: "#94a3b8" }}>
      <div style={{ textAlign: "center" }}>
        <div style={{ fontSize: 32, marginBottom: 12 }}>{icon}</div>
        <div>{msg}</div>
        {onBack && <button onClick={onBack} style={{ marginTop: 16, background: "rgba(255,255,255,0.1)", color: "#e2e8f0", border: "none", borderRadius: 8, padding: "8px 16px", cursor: "pointer" }}>← Back</button>}
      </div>
    </div>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const S: Record<string, React.CSSProperties> = {
  root:           { minHeight: "100vh", background: "#0f1117", fontFamily: "'Inter', system-ui, sans-serif", color: "#e2e8f0", display: "flex", flexDirection: "column" },
  header:         { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 20px", height: 56, background: "rgba(255,255,255,0.04)", borderBottom: "1px solid rgba(255,255,255,0.08)", position: "sticky", top: 0, zIndex: 20, gap: 12 },
  backBtn:        { background: "transparent", color: "#94a3b8", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, padding: "5px 12px", fontSize: 13, cursor: "pointer" },
  headerCenter:   { display: "flex", alignItems: "center", gap: 10, flex: 1, justifyContent: "center" },
  headerTitle:    { fontSize: 15, fontWeight: 700, color: "#fff" },
  headerJobId:    { fontSize: 11, color: "#94a3b8", background: "rgba(255,255,255,0.06)", padding: "2px 8px", borderRadius: 4 },
  headerRight:    { display: "flex", alignItems: "center", gap: 10 },
  progressText:   { fontSize: 12, color: "#94a3b8" },
  saveBtn:        { background: "linear-gradient(135deg,#6366f1,#8b5cf6)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer" },
  saveBtnOff:     { opacity: 0.5, cursor: "not-allowed" },
  saveBtnOk:      { background: "linear-gradient(135deg,#22c55e,#16a34a)" },

  rerunBtn:       { background: "rgba(168,85,247,0.15)", color: "#c084fc", border: "1px solid rgba(168,85,247,0.35)", borderRadius: 8, padding: "7px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer" },
  rerunBannerOk:  { display: "flex", alignItems: "center", gap: 12, padding: "9px 16px", background: "rgba(168,85,247,0.1)", borderBottom: "1px solid rgba(168,85,247,0.25)", fontSize: 12, color: "#e9d5ff", flexWrap: "wrap" },
  rerunBannerErr: { display: "flex", alignItems: "center", gap: 12, padding: "9px 16px", background: "rgba(239,68,68,0.1)", borderBottom: "1px solid rgba(239,68,68,0.25)", fontSize: 12, color: "#fca5a5", flexWrap: "wrap" },
  rerunHint:      { color: "rgba(255,255,255,0.45)", fontSize: 11 },
  rerunGoBtn:     { marginLeft: "auto", background: "rgba(168,85,247,0.2)", border: "1px solid rgba(168,85,247,0.35)", borderRadius: 6, color: "#c084fc", fontSize: 11, padding: "4px 10px", cursor: "pointer", fontWeight: 600 },

  workspace:      { display: "flex", flex: 1, overflow: "hidden", height: "calc(100vh - 56px)" },

  imagePanel:     { flex: "0 0 52%", display: "flex", flexDirection: "column", borderRight: "1px solid rgba(255,255,255,0.08)" },
  tabBar:         { display: "flex", gap: 2, padding: "6px 10px", background: "rgba(255,255,255,0.02)", borderBottom: "1px solid rgba(255,255,255,0.06)" },
  tabBtn:         { padding: "4px 10px", fontSize: 12, fontWeight: 500, color: "rgba(255,255,255,0.4)", background: "transparent", border: "1px solid transparent", borderRadius: 6, cursor: "pointer" },
  tabBtnActive:   { background: "rgba(99,102,241,0.18)", color: "#818cf8", borderColor: "rgba(99,102,241,0.35)" },
  tabBtnOff:      { opacity: 0.3, cursor: "not-allowed" },

  modeBar:        { display: "flex", alignItems: "center", gap: 10, padding: "7px 12px", background: "rgba(0,0,0,0.25)", borderBottom: "1px solid rgba(255,255,255,0.06)" },
  modeBtnGroup:   { display: "flex", gap: 4, background: "rgba(255,255,255,0.05)", borderRadius: 8, padding: 3 },
  modeBtn:        { display: "flex", alignItems: "center", gap: 5, padding: "5px 12px", fontSize: 12, fontWeight: 600, border: "none", borderRadius: 6, cursor: "pointer", color: "rgba(255,255,255,0.5)", background: "transparent" },
  modeBtnActive:  { background: "rgba(99,102,241,0.25)", color: "#818cf8" },
  modeDrawActive: { background: "rgba(168,85,247,0.25)", color: "#c084fc" },
  modeHint:       { fontSize: 11, color: "rgba(255,255,255,0.3)", flex: 1, fontStyle: "italic" },

  imageWrap:      { flex: 1, position: "relative", overflow: "hidden", background: "#0a0a0f", display: "flex", alignItems: "center", justifyContent: "center" },
  img:            { maxWidth: "100%", maxHeight: "100%", objectFit: "contain", display: "block", pointerEvents: "none", userSelect: "none" },
  canvas:         { position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)" },
  imgPlaceholder: { color: "rgba(255,255,255,0.25)", fontSize: 14 },

  legend:         { display: "flex", flexWrap: "wrap", gap: 8, padding: "6px 10px", borderTop: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.02)" },
  legendItem:     { display: "flex", alignItems: "center", gap: 5, fontSize: 10, color: "rgba(255,255,255,0.3)" },
  legendDot:      { width: 7, height: 7, borderRadius: "50%", flexShrink: 0 },

  rightPanel:     { flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" },
  wsTabBar:       { display: "flex", borderBottom: "1px solid rgba(255,255,255,0.08)", background: "rgba(255,255,255,0.02)" },
  wsTabBtn:       { flex: 1, padding: 11, fontSize: 13, fontWeight: 500, color: "rgba(255,255,255,0.4)", background: "transparent", border: "none", cursor: "pointer", borderBottom: "2px solid transparent" },
  wsTabBtnActive: { color: "#818cf8", borderBottomColor: "#6366f1", background: "rgba(99,102,241,0.05)" },
  tabContent:     { flex: 1, overflowY: "auto" },
  empty:          { textAlign: "center", padding: "40px 20px", color: "rgba(255,255,255,0.28)", fontSize: 13, display: "flex", flexDirection: "column", gap: 8 },

  drawBanner:     { display: "flex", alignItems: "center", gap: 8, margin: "8px 10px", padding: "8px 12px", background: "rgba(168,85,247,0.12)", border: "1px solid rgba(168,85,247,0.3)", borderRadius: 8, fontSize: 12, color: "#c084fc", flexWrap: "wrap" },
  bannerClose:    { marginLeft: "auto", background: "rgba(168,85,247,0.2)", border: "1px solid rgba(168,85,247,0.3)", borderRadius: 6, color: "#c084fc", fontSize: 11, padding: "2px 8px", cursor: "pointer" },

  sectionHeader:  { display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", fontSize: 11, fontWeight: 700, color: "rgba(255,255,255,0.4)", textTransform: "uppercase", letterSpacing: "0.05em", borderTop: "1px solid rgba(255,255,255,0.06)" },
  countBadge:     { background: "rgba(99,102,241,0.2)", color: "#818cf8", borderRadius: 20, padding: "1px 7px", fontSize: 11, fontWeight: 700 },
  sectionHint:    { fontWeight: 400, textTransform: "none", color: "rgba(255,255,255,0.25)", letterSpacing: 0 },
  sectionTitle:   { fontSize: 12, fontWeight: 700, color: "#e2e8f0" },

  detCard:        { margin: "6px 10px", padding: "10px 12px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)", borderLeft: "3px solid rgba(255,255,255,0.08)", borderRadius: 10, cursor: "pointer" },
  detCardSel:     { background: "rgba(99,102,241,0.08)", borderColor: "rgba(99,102,241,0.25)" },
  detHeader:      { display: "flex", alignItems: "center", gap: 8, marginBottom: 5 },
  detBadge:       { width: 22, height: 22, background: "rgba(255,255,255,0.07)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 700, color: "#94a3b8", flexShrink: 0 },
  detInfo:        { flex: 1, display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" },
  detPart:        { fontSize: 13, fontWeight: 600, color: "#e2e8f0" },
  detDmgTag:      { fontSize: 10, color: "#94a3b8", background: "rgba(255,255,255,0.06)", padding: "1px 6px", borderRadius: 4 },
  detSevTag:      { fontSize: 10, color: "#94a3b8" },
  detMeta:        { display: "flex", gap: 5, alignItems: "center" },
  confBadge:      { fontSize: 10, color: "#22c55e", background: "rgba(34,197,94,0.1)", padding: "1px 5px", borderRadius: 4 },
  reviewFlag:     { fontSize: 10, color: "#fbbf24", background: "rgba(245,158,11,0.1)", padding: "1px 5px", borderRadius: 4 },

  bboxRow:        { display: "flex", alignItems: "center", gap: 6, fontSize: 10, color: "rgba(255,255,255,0.3)", flexWrap: "wrap", marginTop: 2 },
  bboxLabel:      { fontWeight: 600 },
  bboxCode:       { fontFamily: "monospace", fontSize: 10, color: "#94a3b8" },
  clearBboxBtn:   { fontSize: 10, color: "#ef4444", background: "transparent", border: "none", cursor: "pointer", padding: "0 2px" },
  redrawBtn:      { marginLeft: 8, fontSize: 10, color: "#c084fc", background: "rgba(168,85,247,0.1)", border: "1px solid rgba(168,85,247,0.25)", borderRadius: 4, padding: "1px 6px", cursor: "pointer" },
  deleteBtn:      { fontSize: 12, background: "transparent", border: "none", cursor: "pointer", color: "#ef4444", opacity: 0.6, padding: "0 2px" },

  drawShortcutBtn:{ display: "block", marginTop: 8, padding: "7px 12px", fontSize: 12, fontWeight: 600, color: "#c084fc", background: "rgba(168,85,247,0.1)", border: "1px dashed rgba(168,85,247,0.35)", borderRadius: 8, cursor: "pointer", width: "100%", textAlign: "left" },

  controls:       { marginTop: 10, paddingTop: 10, borderTop: "1px solid rgba(255,255,255,0.06)", display: "flex", flexDirection: "column", gap: 10 },
  ctrlGroup:      { display: "flex", flexDirection: "column", gap: 5 },
  ctrlLabel:      { fontSize: 10, fontWeight: 700, color: "rgba(255,255,255,0.38)", letterSpacing: "0.05em", textTransform: "uppercase" },
  typeGrid:       { display: "flex", flexDirection: "column", gap: 3 },
  typeBtn:        { display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 7, cursor: "pointer", color: "rgba(255,255,255,0.5)", textAlign: "left" },
  typeBtnNum:     { fontWeight: 700, fontSize: 10, flexShrink: 0 },
  typeBtnLbl:     { fontSize: 11 },
  bboxInputRow:   { display: "flex", gap: 5 },
  bboxInput:      { flex: 1, background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 6, padding: "5px 7px", fontSize: 12, color: "#e2e8f0", outline: "none", minWidth: 0 },
  classRow:       { display: "flex", gap: 6, flexWrap: "wrap" },
  selectWrap:     { flex: 1, display: "flex", flexDirection: "column", gap: 3, minWidth: 80 },
  selectLabel:    { fontSize: 10, color: "rgba(255,255,255,0.3)" },
  select:         { background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 6, padding: "5px 7px", fontSize: 12, color: "#e2e8f0", cursor: "pointer", outline: "none" },
  corrBadge:      { display: "inline-block", marginTop: 7, padding: "2px 8px", borderRadius: 20, fontSize: 10, fontWeight: 600, border: "1px solid" },

  addManualBtnWrap: { padding: "10px 12px" },
  addManualBtn:   { display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "9px 14px", fontSize: 13, fontWeight: 600, color: "#c084fc", background: "rgba(168,85,247,0.08)", border: "1px dashed rgba(168,85,247,0.3)", borderRadius: 10, cursor: "pointer", justifyContent: "center" },

  notesSection:   { padding: "10px 12px", borderTop: "1px solid rgba(255,255,255,0.06)", display: "flex", flexDirection: "column", gap: 5 },
  textarea:       { background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, padding: "8px 10px", fontSize: 12, color: "#e2e8f0", resize: "vertical", outline: "none", fontFamily: "inherit" },

  dmgMapSection:  { padding: "10px 12px", borderTop: "1px solid rgba(255,255,255,0.06)", display: "flex", flexDirection: "column", gap: 5 },
  dmgRow:         { display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", background: "rgba(255,255,255,0.02)", borderRadius: 5, fontSize: 11 },
  dmgPart:        { flex: 1, color: "#e2e8f0", fontWeight: 500 },
  dmgDmgTag:      { color: "#94a3b8", background: "rgba(255,255,255,0.05)", padding: "1px 5px", borderRadius: 4 },
  dmgSev:         { color: "#94a3b8" },
  dmgCost:        { color: "#22c55e", fontWeight: 600, whiteSpace: "nowrap" },

  reasonSection:  { margin: "10px 10px", background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 8 },
  reasonHeader:   { display: "flex", alignItems: "center", gap: 7 },
  rBadge:         { marginLeft: "auto", fontSize: 10, color: "#6366f1", background: "rgba(99,102,241,0.1)", border: "1px solid rgba(99,102,241,0.2)", padding: "1px 7px", borderRadius: 20, fontWeight: 600 },
  thoughtBox:     { fontSize: 12, color: "rgba(255,255,255,0.78)", lineHeight: 1.65, background: "rgba(99,102,241,0.05)", border: "1px solid rgba(99,102,241,0.12)", borderRadius: 8, padding: "10px 12px", whiteSpace: "pre-wrap", wordBreak: "break-word" },
  uncertaintyBox: { background: "rgba(245,158,11,0.05)", border: "1px solid rgba(245,158,11,0.18)", borderRadius: 7, padding: "8px 10px" },
  uncLabel:       { fontSize: 10, fontWeight: 700, color: "#fbbf24", display: "block", marginBottom: 3 },
  uncList:        { margin: "0 0 0 14px", padding: 0, fontSize: 11, color: "#fde68a", lineHeight: 1.6 },
  warningRow:     { fontSize: 11, color: "#fbbf24", background: "rgba(245,158,11,0.07)", border: "1px solid rgba(245,158,11,0.15)", borderRadius: 6, padding: "7px 10px", lineHeight: 1.5 },
  iterCard:       { background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)", borderRadius: 7, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 4 },
  iterHeader:     { display: "flex", alignItems: "center", gap: 7 },
  iterTool:       { fontSize: 12, fontWeight: 700, flex: 1 },
  iterMeta:       { fontSize: 10, color: "rgba(255,255,255,0.28)", background: "rgba(255,255,255,0.04)", padding: "1px 5px", borderRadius: 4 },
  iterReason:     { fontSize: 11, color: "rgba(255,255,255,0.5)", fontStyle: "italic" },
  iterSummary:    { fontSize: 11, color: "#94a3b8" },
  detReasonCard:  { background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)", borderLeft: "3px solid rgba(255,255,255,0.06)", borderRadius: 7, padding: "8px 10px", cursor: "pointer", display: "flex", flexDirection: "column", gap: 7 },
  detReasonCardSel: { borderLeftColor: "#6366f1", background: "rgba(99,102,241,0.06)" },
  descBox:        { fontSize: 11, color: "rgba(255,255,255,0.65)", background: "rgba(255,255,255,0.03)", borderRadius: 6, padding: "7px 9px", lineHeight: 1.6 },
  descLabel:      { fontWeight: 700, color: "#818cf8" },
  noDesc:         { fontSize: 10, color: "rgba(255,255,255,0.22)", fontStyle: "italic" },
};
