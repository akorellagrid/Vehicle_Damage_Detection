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
  ArrowLeft, Save, RefreshCw, CheckCircle, AlertTriangle,
  MousePointer, Pencil, Car, Shield,
} from "lucide-react";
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

type ImageTab     = "original" | "annotated" | "masked" | "merged";
type WorkspaceTab = "corrections" | "reasoning";
type CanvasMode   = "select" | "draw";

interface CorrectionState {
  correction_type: CorrectionType;
  corrected_bbox: number[] | null;
  corrected_damage: string | null;
  corrected_part: string | null;
  corrected_severity: string | null;
}

interface ManualDetection {
  localId: number;
  bbox: [number, number, number, number];
  damage: string;
  part: string;
  severity: string;
}

interface ReasoningCommentDraft {
  admin_comment: string;
  reasoning_quality: ReasoningQuality | "";
}

// ── Constants ─────────────────────────────────────────────────────────────────

// MUST match the backend VALID_DAMAGE_CLASSES / VALID_PARTS sets
// (models/vlm_reasoning/pi_agent.py) so an admin can keep or correct a detection
// to ANY class/part the model can produce. Out of sync = admin cannot record the
// right ground truth, which corrupts the GEPA correction set.
const DAMAGE_CLASSES = [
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
const MANUAL_COLOR = "#8b5cf6";

const QUALITY_LABELS: Record<ReasoningQuality, { label: string; color: string }> = {
  correct:    { label: "Correct",    color: "#10b981" },
  misleading: { label: "Misleading", color: "#f59e0b" },
  wrong:      { label: "Wrong",      color: "#ef4444" },
  incomplete: { label: "Incomplete", color: "#6b7280" },
};

// ── Light-theme token helpers ─────────────────────────────────────────────────

const T = {
  bg:          "#f5f5f0",
  surface:     "#ffffff",
  border:      "rgba(0,0,0,0.06)",
  borderMed:   "rgba(0,0,0,0.1)",
  text:        "#0a0a0a",
  textSub:     "#888882",
  textMuted:   "#aaaaaa",
  accent:      "var(--accent)",
  accentText:  "#0a0a0a",
  sidebar:     "#0a0a0a",
  imgBg:       "#141414",
};

// ── Correction type chips ─────────────────────────────────────────────────────

const CT_STYLE: Record<CorrectionType, { bg: string; text: string; border: string }> = {
  1: { bg: "#d1fae5", text: "#065f46", border: "#a7f3d0" },
  2: { bg: "#fef9c3", text: "#854d0e", border: "#fde68a" },
  3: { bg: "#dbeafe", text: "#1e40af", border: "#bfdbfe" },
  4: { bg: "#fee2e2", text: "#991b1b", border: "#fca5a5" },
  5: { bg: "#ede9fe", text: "#5b21b6", border: "#ddd6fe" },
};

// ── Component ─────────────────────────────────────────────────────────────────

export function AdminCorrectionPage({ jobId, adminName, onBack }: Props) {
  const [job,       setJob]       = useState<JobDetail | null>(null);
  const [reasoning, setReasoning] = useState<VlmReasoning | null>(null);
  const [loading,   setLoading]   = useState(true);
  const [error,     setError]     = useState("");

  const [corrections,      setCorrections]      = useState<Record<number, CorrectionState>>({});
  const [manualDetections, setManualDetections] = useState<ManualDetection[]>([]);
  const [notes,            setNotes]            = useState("");
  const [saving,  setSaving]  = useState(false);
  const [saved,   setSaved]   = useState(false);

  const [rerunning,  setRerunning]  = useState(false);
  const [rerunJobId, setRerunJobId] = useState<string | null>(null);
  const [rerunError, setRerunError] = useState("");

  const [reasoningComments, setReasoningComments] = useState<Record<string, ReasoningCommentDraft>>({});
  const [overallComment,    setOverallComment]    = useState<ReasoningCommentDraft>({ admin_comment: "", reasoning_quality: "" });
  const [savingComments,    setSavingComments]    = useState(false);
  const [savedComments,     setSavedComments]     = useState(false);

  const [activeTab,      setActiveTab]      = useState<ImageTab>("annotated");
  const [workspaceTab,   setWorkspaceTab]   = useState<WorkspaceTab>("corrections");
  const [imageUrl,       setImageUrl]       = useState<string | null>(null);
  const [imageLoading,   setImageLoading]   = useState(false);
  const [selectedDet,    setSelectedDet]    = useState<{ kind: "vlm" | "manual"; idx: number } | null>(null);
  const [imgNaturalSize, setImgNaturalSize] = useState({ w: 1, h: 1 });
  const [canvasSize,     setCanvasSize]     = useState({ w: 0, h: 0 });
  const [canvasMode,     setCanvasMode]     = useState<CanvasMode>("select");
  const [manualIdSeq,    setManualIdSeq]    = useState(0);

  const isDrawing    = useRef(false);
  const drawStart    = useRef<{ x: number; y: number } | null>(null);
  const drawCurrent  = useRef<{ x: number; y: number } | null>(null);
  const rafPending   = useRef(false);
  const canvasRef    = useRef<HTMLCanvasElement>(null);
  const imgRef       = useRef<HTMLImageElement>(null);
  const imgUrlsRef   = useRef<Record<string, string>>({});

  const detections = useMemo<DetectionWithBBox[]>(() => job?.report?.detections_with_bbox ?? [], [job]);
  const damageMap  = useMemo(() => job?.report?.damage_part_map ?? [], [job]);
  const availableTabs = useMemo(() => (job?.available_images ?? []) as ImageTab[], [job]);

  const scaleX = canvasSize.w / imgNaturalSize.w;
  const scaleY = canvasSize.h / imgNaturalSize.h;

  function toCanvas(imgX: number, imgY: number) { return { cx: imgX * scaleX, cy: imgY * scaleY }; }
  function toImage(cx: number, cy: number) { return { imgX: cx / scaleX, imgY: cy / scaleY }; }

  useEffect(() => {
    async function load() {
      setLoading(true);
      try {
        const [detail, reasoningData] = await Promise.all([getJobDetail(jobId), getJobReasoning(jobId)]);
        setJob(detail);
        setReasoning(reasoningData);
        if (detail.existing_correction) {
          const prefilled: Record<number, CorrectionState> = {};
          for (const c of detail.existing_correction.corrections) {
            prefilled[c.detection_index] = { correction_type: c.correction_type as CorrectionType, corrected_bbox: c.corrected_bbox, corrected_damage: c.corrected_damage, corrected_part: c.corrected_part, corrected_severity: c.corrected_severity };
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

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || canvasSize.w === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    detections.forEach((det, i) => {
      const corr    = corrections[i];
      const cType   = corr?.correction_type ?? null;
      const isSelVLM = selectedDet?.kind === "vlm" && selectedDet.idx === i;
      const bbox    = corr?.corrected_bbox ?? det.bbox;
      const [x1, y1, x2, y2] = bbox;
      const { cx: sx, cy: sy } = toCanvas(x1, y1);
      const sw = (x2 - x1) * scaleX, sh = (y2 - y1) * scaleY;
      const color = cType ? CORRECTION_COLORS[cType] : (det.needs_review ? "#f59e0b" : "#6366f1");

      ctx.globalAlpha = isSelVLM ? 1 : 0.85;
      ctx.strokeStyle = color;
      ctx.lineWidth   = isSelVLM ? 3 : 2;
      ctx.setLineDash(corr?.corrected_bbox ? [6, 3] : []);
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.setLineDash([]);
      ctx.fillStyle   = color;
      ctx.globalAlpha = isSelVLM ? 0.18 : 0.08;
      ctx.fillRect(sx, sy, sw, sh);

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

    manualDetections.forEach((md, mi) => {
      const isSelManual = selectedDet?.kind === "manual" && selectedDet.idx === mi;
      const [x1, y1, x2, y2] = md.bbox;
      const { cx: sx, cy: sy } = toCanvas(x1, y1);
      const sw = (x2 - x1) * scaleX, sh = (y2 - y1) * scaleY;
      ctx.globalAlpha = isSelManual ? 1 : 0.9;
      ctx.strokeStyle = MANUAL_COLOR;
      ctx.lineWidth   = isSelManual ? 3 : 2;
      ctx.setLineDash([8, 4]);
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.setLineDash([]);
      ctx.fillStyle   = MANUAL_COLOR;
      ctx.globalAlpha = 0.1;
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
      ctx.fillStyle = ctx.strokeStyle;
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
    isDrawing.current = true;
    drawStart.current = { x, y };
    drawCurrent.current = { x, y };
  }

  function handleMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!isDrawing.current || canvasMode !== "draw") return;
    e.preventDefault();
    drawCurrent.current = getCanvasXY(e);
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
    if (Math.abs(bx - ax) < 10 || Math.abs(by - ay) < 10) { drawCanvas(); return; }
    const { imgX: ix1, imgY: iy1 } = toImage(Math.min(ax, bx), Math.min(ay, by));
    const { imgX: ix2, imgY: iy2 } = toImage(Math.max(ax, bx), Math.max(ay, by));
    const newBbox: [number, number, number, number] = [
      Math.round(Math.max(0, ix1)), Math.round(Math.max(0, iy1)),
      Math.round(Math.min(imgNaturalSize.w, ix2)), Math.round(Math.min(imgNaturalSize.h, iy2)),
    ];
    if (selectedDet?.kind === "vlm") {
      const i = selectedDet.idx;
      updateCorrection(i, { corrected_bbox: newBbox, correction_type: corrections[i]?.correction_type === 2 || corrections[i]?.correction_type === 4 ? corrections[i].correction_type : 2 });
    } else {
      const newId = manualIdSeq;
      setManualIdSeq((n) => n + 1);
      const newMD: ManualDetection = { localId: newId, bbox: newBbox, damage: "dent", part: "front_bumper", severity: "moderate" };
      setManualDetections((prev) => [...prev, newMD]);
      setSelectedDet({ kind: "manual", idx: manualDetections.length });
    }
    drawCanvas();
  }

  function handleMouseLeave(e: React.MouseEvent<HTMLCanvasElement>) { if (isDrawing.current) handleMouseUp(e); }

  function handleCanvasClick(e: React.MouseEvent<HTMLCanvasElement>) {
    if (canvasMode !== "select") return;
    const { x, y } = getCanvasXY(e);
    const vlmHit    = hitTestVLM(x, y);
    const manualHit = vlmHit === null ? hitTestManual(x, y) : null;
    if (vlmHit !== null) setSelectedDet(selectedDet?.kind === "vlm" && selectedDet.idx === vlmHit ? null : { kind: "vlm", idx: vlmHit });
    else if (manualHit !== null) setSelectedDet(selectedDet?.kind === "manual" && selectedDet.idx === manualHit ? null : { kind: "manual", idx: manualHit });
    else setSelectedDet(null);
  }

  function updateCorrection(idx: number, updates: Partial<CorrectionState>) {
    const defaults: CorrectionState = { correction_type: 1, corrected_bbox: null, corrected_damage: null, corrected_part: null, corrected_severity: null };
    setCorrections((prev) => ({ ...prev, [idx]: { ...defaults, ...prev[idx], ...updates } }));
  }

  function updateManual(idx: number, updates: Partial<ManualDetection>) {
    setManualDetections((prev) => prev.map((md, i) => i === idx ? { ...md, ...updates } : md));
  }

  function deleteManual(idx: number) {
    setManualDetections((prev) => prev.filter((_, i) => i !== idx));
    if (selectedDet?.kind === "manual" && selectedDet.idx === idx) setSelectedDet(null);
  }

  function updateReasoningComment(key: string, updates: Partial<ReasoningCommentDraft>) {
    const defaults: ReasoningCommentDraft = { admin_comment: "", reasoning_quality: "" };
    setReasoningComments((prev) => ({ ...prev, [key]: { ...defaults, ...prev[key], ...updates } }));
  }

  async function handleSaveCorrections() {
    if (!job) return;
    const correctionList: DetectionCorrection[] = [];
    detections.forEach((det, i) => {
      const state = corrections[i] ?? { correction_type: 1 as CorrectionType, corrected_bbox: null, corrected_damage: null, corrected_part: null, corrected_severity: null };
      correctionList.push({ detection_index: i, correction_type: state.correction_type, correction_label: CORRECTION_LABELS[state.correction_type], original: { damage: det.damage, part: det.part, severity: det.severity, bbox: det.bbox, confidence: det.confidence, source: "vlm" }, corrected_bbox: state.corrected_bbox, corrected_damage: state.corrected_damage, corrected_part: state.corrected_part, corrected_severity: state.corrected_severity });
    });
    manualDetections.forEach((md, mi) => {
      correctionList.push({ detection_index: detections.length + mi, correction_type: 5, correction_label: CORRECTION_LABELS[5], original: null, corrected_bbox: [...md.bbox], corrected_damage: md.damage, corrected_part: md.part, corrected_severity: md.severity });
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

  if (loading) return <FullscreenMsg icon={<RefreshCw size={32} />} msg="Loading job…" />;
  if (error)   return <FullscreenMsg icon={<AlertTriangle size={32} />} msg={error} onBack={onBack} />;

  const vlmCount     = detections.length;
  const manualCount  = manualDetections.length;
  const labeledCount = Object.keys(corrections).length + manualCount;
  const totalCount   = vlmCount + manualCount;

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", fontFamily: "'Inter', system-ui, sans-serif", background: T.bg }}>

      {/* ── Top header bar ────────────────────────────────────────────────── */}
      <div style={{ height: "60px", background: T.surface, borderBottom: `1px solid ${T.border}`, display: "flex", alignItems: "center", padding: "0 20px", gap: "14px", flexShrink: 0, boxShadow: "0 1px 3px rgba(0,0,0,0.04)" }}>
        {/* Logo */}
        <div style={{ display: "flex", alignItems: "center", gap: "10px", paddingRight: "14px", borderRight: `1px solid ${T.border}` }}>
          <div style={{ width: "30px", height: "30px", background: T.accent, borderRadius: "7px", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Car size={17} color="#0a0a0a" />
          </div>
          <div style={{ fontSize: "11px", color: "#888882", letterSpacing: "0.06em", fontWeight: 700 }}>ADMIN</div>
        </div>

        <button onClick={onBack} style={{ display: "flex", alignItems: "center", gap: "6px", background: "#f5f5f0", border: `1px solid ${T.borderMed}`, borderRadius: "8px", padding: "6px 12px", fontSize: "13px", fontWeight: 600, color: T.text, cursor: "pointer" }}
          onMouseEnter={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
          onMouseLeave={(e) => (e.currentTarget.style.borderColor = T.borderMed)}>
          <ArrowLeft size={14} /> Back to Jobs
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: "8px", flex: 1 }}>
          <span style={{ fontSize: "15px", fontWeight: 700, color: T.text }}>Correction Workspace</span>
          <code style={{ fontSize: "11px", color: "#888882", background: "#f0f0eb", padding: "2px 8px", borderRadius: "5px" }}>{jobId.slice(0, 16)}…</code>
          {job?.claim_id && (
            <span style={{ fontSize: "11px", color: "#2563eb", background: "#eff6ff", padding: "2px 8px", borderRadius: "5px", fontWeight: 600 }}>
              {job.claim_id}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          {workspaceTab === "corrections" ? (
            <>
              <span style={{ fontSize: "12px", color: "#888882" }}>{labeledCount}/{totalCount} labeled</span>
              <button id="admin-save-correction-btn" onClick={handleSaveCorrections} disabled={saving}
                style={{ display: "flex", alignItems: "center", gap: "7px", padding: "8px 16px", background: saved ? "#10b981" : "var(--accent)", color: saved ? "#ffffff" : "#0a0a0a", border: "none", borderRadius: "8px", fontSize: "13px", fontWeight: 700, cursor: saving ? "wait" : "pointer", opacity: saving ? 0.7 : 1, transition: "background 0.2s" }}>
                {saved ? <><CheckCircle size={14} /> Saved!</> : saving ? "Saving…" : <><Save size={14} /> Save Corrections</>}
              </button>
              <button id="admin-rerun-btn" onClick={handleRerun}
                disabled={rerunning || !(saved || job?.existing_correction)}
                title={!(saved || job?.existing_correction) ? "Save corrections first" : "Re-run the pipeline with these corrections"}
                style={{ display: "flex", alignItems: "center", gap: "7px", padding: "8px 16px", background: "#f0f0eb", color: (rerunning || !(saved || job?.existing_correction)) ? "#aaaaaa" : T.text, border: `1px solid ${T.borderMed}`, borderRadius: "8px", fontSize: "13px", fontWeight: 700, cursor: (rerunning || !(saved || job?.existing_correction)) ? "not-allowed" : "pointer" }}
                onMouseEnter={(e) => { if (saved || job?.existing_correction) e.currentTarget.style.borderColor = "var(--accent)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = T.borderMed; }}>
                <RefreshCw size={14} style={{ animation: rerunning ? "spin 1s linear infinite" : "none" }} />
                {rerunning ? "Starting…" : "Re-run Pipeline"}
              </button>
            </>
          ) : (
            <button id="admin-save-reasoning-btn" onClick={handleSaveReasoningComments} disabled={savingComments}
              style={{ display: "flex", alignItems: "center", gap: "7px", padding: "8px 16px", background: savedComments ? "#10b981" : "var(--accent)", color: savedComments ? "#ffffff" : "#0a0a0a", border: "none", borderRadius: "8px", fontSize: "13px", fontWeight: 700, cursor: savingComments ? "wait" : "pointer", opacity: savingComments ? 0.7 : 1 }}>
              {savedComments ? <><CheckCircle size={14} /> Saved!</> : savingComments ? "Saving…" : <><Save size={14} /> Save Comments</>}
            </button>
          )}

          {/* Admin badge */}
          <div style={{ display: "flex", alignItems: "center", gap: "7px", background: "rgba(245,197,24,0.1)", border: "1px solid rgba(245,197,24,0.25)", borderRadius: "8px", padding: "6px 12px" }}>
            <Shield size={13} color="var(--accent)" />
            <span style={{ fontSize: "12px", fontWeight: 600, color: "#0a0a0a" }}>{adminName}</span>
          </div>
        </div>
      </div>

      {/* ── Re-run result banner ──────────────────────────────────────────── */}
      {(rerunJobId || rerunError) && (
        <div style={{ padding: "10px 20px", background: rerunError ? "#fee2e2" : "#d1fae5", borderBottom: `1px solid ${rerunError ? "#fca5a5" : "#a7f3d0"}`, display: "flex", alignItems: "center", gap: "12px", fontSize: "13px", color: rerunError ? "#991b1b" : "#065f46" }}>
          {rerunError ? (
            <><AlertTriangle size={16} /><span>{rerunError}</span></>
          ) : (
            <>
              <CheckCircle size={16} />
              <span>Re-run started — new job <code style={{ fontSize: "11px", background: "rgba(0,0,0,0.06)", padding: "1px 6px", borderRadius: "4px" }}>{rerunJobId!.slice(0, 16)}…</code></span>
              <span style={{ color: "#065f46", opacity: 0.7, fontSize: "12px" }}>The user's claim will reflect the corrected detections once this job completes.</span>
              <button onClick={onBack} style={{ marginLeft: "auto", padding: "5px 12px", background: "#065f46", color: "#ffffff", border: "none", borderRadius: "6px", fontSize: "12px", fontWeight: 700, cursor: "pointer" }}>
                View Jobs
              </button>
            </>
          )}
          <button onClick={() => { setRerunJobId(null); setRerunError(""); }} style={{ marginLeft: rerunError ? "auto" : undefined, background: "transparent", border: "none", cursor: "pointer", color: "currentColor", opacity: 0.6, fontSize: "16px" }}>✕</button>
        </div>
      )}

      {/* ── Workspace ─────────────────────────────────────────────────────── */}
      <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>

        {/* LEFT: Image & Canvas — kept dark for best image contrast */}
        <div style={{ flex: "0 0 52%", display: "flex", flexDirection: "column", borderRight: `1px solid ${T.border}`, background: T.imgBg }}>

          {/* Image tabs */}
          <div style={{ display: "flex", gap: "2px", padding: "8px 12px", background: "#1a1a1a", borderBottom: "1px solid #2a2a2a" }}>
            {(["original","annotated","masked","merged"] as ImageTab[]).map((tab) => {
              const avail = availableTabs.includes(tab);
              const active = activeTab === tab;
              return (
                <button key={tab} onClick={() => avail && setActiveTab(tab)}
                  style={{ padding: "5px 12px", fontSize: "12px", fontWeight: 500, background: active ? "var(--accent)" : "transparent", color: active ? "#0a0a0a" : avail ? "rgba(255,255,255,0.5)" : "rgba(255,255,255,0.2)", border: "none", borderRadius: "6px", cursor: avail ? "pointer" : "not-allowed" }}>
                  {tab.charAt(0).toUpperCase() + tab.slice(1)}
                </button>
              );
            })}
          </div>

          {/* Mode bar */}
          <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "8px 12px", background: "#1e1e1e", borderBottom: "1px solid #2a2a2a" }}>
            <div style={{ display: "flex", gap: "3px", background: "#111111", borderRadius: "8px", padding: "3px" }}>
              <button id="canvas-mode-select" onClick={() => setCanvasMode("select")}
                style={{ display: "flex", alignItems: "center", gap: "5px", padding: "5px 12px", fontSize: "12px", fontWeight: 600, border: "none", borderRadius: "6px", cursor: "pointer", background: canvasMode === "select" ? "var(--accent)" : "transparent", color: canvasMode === "select" ? "#0a0a0a" : "rgba(255,255,255,0.4)" }}>
                <MousePointer size={13} /> Select
              </button>
              <button id="canvas-mode-draw" onClick={() => setCanvasMode("draw")}
                style={{ display: "flex", alignItems: "center", gap: "5px", padding: "5px 12px", fontSize: "12px", fontWeight: 600, border: "none", borderRadius: "6px", cursor: "pointer", background: canvasMode === "draw" ? "#8b5cf6" : "transparent", color: canvasMode === "draw" ? "#ffffff" : "rgba(255,255,255,0.4)" }}>
                <Pencil size={13} /> Draw BBox
              </button>
            </div>
            <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.3)", fontStyle: "italic", flex: 1 }}>
              {canvasMode === "select" ? "Click a box to select it" : selectedDet?.kind === "vlm" ? `Drag to update bbox for #${selectedDet.idx + 1}` : "Drag on image to mark missed damage"}
            </span>
          </div>

          {/* Image + Canvas */}
          <div style={{ flex: 1, position: "relative", overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", cursor: canvasMode === "draw" ? "crosshair" : "default" }}>
            {imageLoading && <div style={{ color: "rgba(255,255,255,0.3)", fontSize: "14px" }}>Loading image…</div>}
            {imageUrl && (
              <>
                <img ref={imgRef} src={imageUrl} alt="Vehicle" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", display: "block", pointerEvents: "none", userSelect: "none" }} onLoad={handleImageLoad} />
                <canvas ref={canvasRef} width={canvasSize.w} height={canvasSize.h}
                  style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", cursor: canvasMode === "draw" ? "crosshair" : "pointer" }}
                  onClick={handleCanvasClick} onMouseDown={handleMouseDown} onMouseMove={handleMouseMove} onMouseUp={handleMouseUp} onMouseLeave={handleMouseLeave} />
              </>
            )}
            {!imageUrl && !imageLoading && <div style={{ color: "rgba(255,255,255,0.25)", fontSize: "14px" }}>No image available</div>}
          </div>

          {/* Legend */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", padding: "8px 12px", borderTop: "1px solid #2a2a2a", background: "#1a1a1a" }}>
            {([1,2,3,4,5] as CorrectionType[]).map((t) => (
              <div key={t} style={{ display: "flex", alignItems: "center", gap: "5px", fontSize: "10px", color: "rgba(255,255,255,0.45)" }}>
                <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: CORRECTION_COLORS[t], flexShrink: 0 }} />
                T{t}: {CORRECTION_LABELS[t]}
              </div>
            ))}
            <div style={{ display: "flex", alignItems: "center", gap: "5px", fontSize: "10px", color: "rgba(255,255,255,0.45)" }}>
              <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: MANUAL_COLOR, flexShrink: 0 }} />
              Admin-drawn
            </div>
          </div>
        </div>

        {/* RIGHT: Light panel ────────────────────────────────────────────── */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", background: T.bg }}>

          {/* Tab bar */}
          <div style={{ display: "flex", borderBottom: `1px solid ${T.border}`, background: T.surface, flexShrink: 0 }}>
            {(["corrections","reasoning"] as WorkspaceTab[]).map((tab) => (
              <button key={tab} onClick={() => setWorkspaceTab(tab)}
                style={{ flex: 1, padding: "12px", fontSize: "13px", fontWeight: 600, background: "transparent", border: "none", cursor: "pointer", color: workspaceTab === tab ? "#0a0a0a" : "#888882", borderBottom: workspaceTab === tab ? "2px solid var(--accent)" : "2px solid transparent", transition: "all 0.15s" }}>
                {tab === "corrections" ? "Corrections" : "VLM Reasoning"}
              </button>
            ))}
          </div>

          {/* ── CORRECTIONS TAB ──────────────────────────────────────────── */}
          {workspaceTab === "corrections" && (
            <div style={{ flex: 1, overflowY: "auto", padding: "14px 12px", display: "flex", flexDirection: "column", gap: "10px" }}>

              {canvasMode === "draw" && (
                <div style={{ display: "flex", alignItems: "center", gap: "8px", background: "#ede9fe", border: "1px solid #ddd6fe", borderRadius: "10px", padding: "10px 12px", fontSize: "12px", color: "#5b21b6" }}>
                  <Pencil size={14} />
                  <span>Draw mode active —</span>
                  {selectedDet?.kind === "vlm"
                    ? <span>drag to <strong>replace bbox</strong> for detection #{selectedDet.idx + 1}</span>
                    : <span>drag to <strong>mark missed damage</strong></span>}
                  <button onClick={() => setCanvasMode("select")} style={{ marginLeft: "auto", background: "#5b21b6", color: "#fff", border: "none", borderRadius: "5px", fontSize: "11px", padding: "3px 8px", cursor: "pointer", fontWeight: 600 }}>Exit draw</button>
                </div>
              )}

              {vlmCount === 0 && manualCount === 0 && (
                <div style={{ textAlign: "center", padding: "40px 20px", color: "#aaaaaa", fontSize: "13px" }}>
                  <div style={{ fontSize: "28px", marginBottom: "8px" }}>🔍</div>
                  No detections — switch to Draw mode and add boxes manually.
                </div>
              )}

              {/* VLM detections */}
              {vlmCount > 0 && (
                <div style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.07em", textTransform: "uppercase", padding: "2px 4px" }}>
                  VLM Detections ({vlmCount})
                </div>
              )}

              {detections.map((det, i) => {
                const corr    = corrections[i];
                const cType   = corr?.correction_type ?? null;
                const isSelVLM = selectedDet?.kind === "vlm" && selectedDet.idx === i;
                const ctStyle = cType ? CT_STYLE[cType] : null;
                return (
                  <div key={i} id={`detection-vlm-${i}`}
                    onClick={() => setSelectedDet(isSelVLM ? null : { kind: "vlm", idx: i })}
                    style={{ background: T.surface, border: `1px solid ${isSelVLM ? "var(--accent)" : T.border}`, borderLeft: `3px solid ${cType ? CORRECTION_COLORS[cType] : (isSelVLM ? "var(--accent)" : T.border)}`, borderRadius: "10px", padding: "11px 12px", cursor: "pointer", boxShadow: isSelVLM ? "0 0 0 2px rgba(245,197,24,0.15)" : "none", transition: "border-color 0.15s" }}>

                    <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "5px" }}>
                      <div style={{ width: "22px", height: "22px", background: "#f5f5f0", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "10px", fontWeight: 700, color: "#888882", flexShrink: 0 }}>#{i + 1}</div>
                      <div style={{ flex: 1, display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                        <span style={{ fontSize: "13px", fontWeight: 600, color: T.text }}>{det.part}</span>
                        <span style={{ fontSize: "10px", color: "#888882", background: "#f5f5f0", padding: "1px 6px", borderRadius: "4px" }}>{det.damage}</span>
                        <span style={{ fontSize: "10px", color: "#888882" }}>{det.severity}</span>
                      </div>
                      <div style={{ display: "flex", gap: "5px", alignItems: "center" }}>
                        <span style={{ fontSize: "10px", color: "#10b981", background: "#d1fae5", padding: "1px 6px", borderRadius: "4px", fontWeight: 600 }}>{Math.round(det.confidence * 100)}%</span>
                        {det.needs_review && <span style={{ fontSize: "10px", color: "#d97706", background: "#fef9c3", padding: "1px 6px", borderRadius: "4px" }}>Review</span>}
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "10px", color: "#aaaaaa", flexWrap: "wrap", marginBottom: isSelVLM ? "10px" : 0 }}>
                      <span style={{ fontWeight: 600 }}>VLM BBox:</span>
                      <code style={{ fontFamily: "monospace", fontSize: "10px" }}>[{det.bbox.map((v) => Math.round(v)).join(", ")}]</code>
                      {corr?.corrected_bbox && (
                        <>
                          <span style={{ fontWeight: 600, color: "#d97706" }}>→ Admin:</span>
                          <code style={{ fontFamily: "monospace", fontSize: "10px", color: "#d97706" }}>[{corr.corrected_bbox.map((v) => Math.round(v)).join(", ")}]</code>
                          <button onClick={(e) => { e.stopPropagation(); updateCorrection(i, { corrected_bbox: null }); }} style={{ fontSize: "10px", color: "#ef4444", background: "transparent", border: "none", cursor: "pointer" }}>✕</button>
                        </>
                      )}
                    </div>

                    {cType && (
                      <span style={{ display: "inline-block", marginTop: "5px", padding: "2px 8px", borderRadius: "20px", fontSize: "10px", fontWeight: 700, background: ctStyle!.bg, color: ctStyle!.text, border: `1px solid ${ctStyle!.border}` }}>
                        T{cType}: {CORRECTION_LABELS[cType]}
                      </span>
                    )}

                    {isSelVLM && (
                      <div onClick={(e) => e.stopPropagation()} style={{ marginTop: "12px", paddingTop: "12px", borderTop: `1px solid ${T.border}`, display: "flex", flexDirection: "column", gap: "10px" }}>
                        <button onClick={() => setCanvasMode("draw")}
                          style={{ display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", fontSize: "12px", fontWeight: 600, color: "#5b21b6", background: "#ede9fe", border: "1px dashed #c4b5fd", borderRadius: "8px", cursor: "pointer", width: "100%" }}>
                          <Pencil size={13} /> Draw corrected bbox on image
                        </button>

                        <div>
                          <div style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "6px" }}>Correction Type</div>
                          <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                            {([1,2,3,4,5] as CorrectionType[]).map((t) => {
                              const cs = CT_STYLE[t];
                              const active = cType === t;
                              return (
                                <button key={t} id={`correction-type-${i}-${t}`}
                                  onClick={() => updateCorrection(i, { correction_type: t })}
                                  style={{ display: "flex", alignItems: "center", gap: "8px", padding: "7px 10px", background: active ? cs.bg : "#f5f5f0", border: `1px solid ${active ? cs.border : T.border}`, borderRadius: "7px", cursor: "pointer", color: active ? cs.text : "#666660", textAlign: "left", fontWeight: active ? 700 : 400, fontSize: "12px" }}>
                                  <span style={{ fontWeight: 800, fontSize: "10px", minWidth: "20px" }}>T{t}</span>
                                  <span>{CORRECTION_LABELS[t]}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {(cType === 2 || cType === 4) && (
                          <div>
                            <div style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "6px" }}>Corrected BBox (px)</div>
                            <div style={{ display: "flex", gap: "5px" }}>
                              {["x1","y1","x2","y2"].map((axis, ai) => (
                                <input key={axis} type="number" placeholder={axis}
                                  value={corr?.corrected_bbox?.[ai] ?? Math.round(det.bbox[ai])}
                                  onChange={(e) => { const cur = corr?.corrected_bbox ?? [...det.bbox]; const upd = [...cur]; upd[ai] = Number(e.target.value); updateCorrection(i, { corrected_bbox: upd }); }}
                                  style={{ flex: 1, background: "#f5f5f0", border: `1px solid ${T.borderMed}`, borderRadius: "6px", padding: "6px 7px", fontSize: "12px", color: T.text, outline: "none", minWidth: 0, fontFamily: "inherit" }} />
                              ))}
                            </div>
                          </div>
                        )}

                        {(cType === 3 || cType === 4 || cType === 5) && (
                          <div>
                            <div style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "6px" }}>Corrected Classification</div>
                            <div style={{ display: "flex", gap: "6px" }}>
                              {[
                                { label: "Damage", val: corr?.corrected_damage ?? det.damage, key: "corrected_damage" as const, opts: DAMAGE_CLASSES },
                                { label: "Part",   val: corr?.corrected_part   ?? det.part,   key: "corrected_part"   as const, opts: PARTS },
                                { label: "Sev.",   val: corr?.corrected_severity ?? det.severity, key: "corrected_severity" as const, opts: SEVERITIES },
                              ].map((sel) => (
                                <div key={sel.label} style={{ flex: 1, display: "flex", flexDirection: "column", gap: "3px", minWidth: 0 }}>
                                  <label style={{ fontSize: "10px", color: "#888882", fontWeight: 600 }}>{sel.label}</label>
                                  <select value={sel.val} onChange={(e) => updateCorrection(i, { [sel.key]: e.target.value })}
                                    style={{ background: "#f5f5f0", border: `1px solid ${T.borderMed}`, borderRadius: "6px", padding: "5px 7px", fontSize: "11px", color: T.text, cursor: "pointer", outline: "none", fontFamily: "inherit" }}>
                                    {sel.opts.map((o) => <option key={o} value={o}>{o}</option>)}
                                  </select>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Admin-drawn detections */}
              {manualCount > 0 && (
                <div style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.07em", textTransform: "uppercase", padding: "2px 4px", marginTop: "6px" }}>
                  Admin-Drawn — Missed Damage ({manualCount})
                </div>
              )}

              {manualDetections.map((md, mi) => {
                const isSelManual = selectedDet?.kind === "manual" && selectedDet.idx === mi;
                return (
                  <div key={md.localId} id={`detection-manual-${mi}`}
                    onClick={() => setSelectedDet(isSelManual ? null : { kind: "manual", idx: mi })}
                    style={{ background: T.surface, border: `1px solid ${isSelManual ? "#c4b5fd" : T.border}`, borderLeft: `3px solid ${MANUAL_COLOR}`, borderRadius: "10px", padding: "11px 12px", cursor: "pointer" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "5px" }}>
                      <div style={{ width: "22px", height: "22px", background: "#ede9fe", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "10px", fontWeight: 700, color: "#5b21b6", flexShrink: 0 }}>+{mi+1}</div>
                      <div style={{ flex: 1, display: "flex", alignItems: "center", gap: "6px" }}>
                        <span style={{ fontSize: "13px", fontWeight: 600, color: T.text }}>{md.part}</span>
                        <span style={{ fontSize: "10px", color: "#5b21b6", background: "#ede9fe", padding: "1px 6px", borderRadius: "4px" }}>{md.damage}</span>
                        <span style={{ fontSize: "10px", color: "#888882" }}>{md.severity}</span>
                      </div>
                      <span style={{ fontSize: "10px", fontWeight: 700, background: "#ede9fe", color: "#5b21b6", padding: "2px 7px", borderRadius: "20px", border: "1px solid #ddd6fe" }}>T5</span>
                      <button onClick={(e) => { e.stopPropagation(); deleteManual(mi); }}
                        style={{ background: "transparent", border: "none", cursor: "pointer", color: "#ef4444", opacity: 0.6, padding: "2px", fontSize: "14px" }}>🗑</button>
                    </div>
                    <div style={{ fontSize: "10px", color: "#aaaaaa", display: "flex", alignItems: "center", gap: "6px" }}>
                      <span style={{ fontWeight: 600 }}>Drawn BBox:</span>
                      <code style={{ fontFamily: "monospace", color: "#5b21b6" }}>[{md.bbox.map((v) => Math.round(v)).join(", ")}]</code>
                      <button onClick={(e) => { e.stopPropagation(); setSelectedDet({ kind: "manual", idx: mi }); setCanvasMode("draw"); }}
                        style={{ marginLeft: "4px", fontSize: "10px", color: "#5b21b6", background: "#ede9fe", border: "1px solid #ddd6fe", borderRadius: "4px", padding: "1px 6px", cursor: "pointer" }}>Redraw</button>
                    </div>
                    {isSelManual && (
                      <div onClick={(e) => e.stopPropagation()} style={{ marginTop: "12px", paddingTop: "12px", borderTop: `1px solid ${T.border}` }}>
                        <div style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: "6px" }}>Classify this missed damage</div>
                        <div style={{ display: "flex", gap: "6px" }}>
                          {[
                            { label: "Damage", val: md.damage,   key: "damage"   as const, opts: DAMAGE_CLASSES },
                            { label: "Part",   val: md.part,     key: "part"     as const, opts: PARTS },
                            { label: "Sev.",   val: md.severity, key: "severity" as const, opts: SEVERITIES },
                          ].map((sel) => (
                            <div key={sel.label} style={{ flex: 1, display: "flex", flexDirection: "column", gap: "3px", minWidth: 0 }}>
                              <label style={{ fontSize: "10px", color: "#888882", fontWeight: 600 }}>{sel.label}</label>
                              <select value={sel.val} onChange={(e) => updateManual(mi, { [sel.key]: e.target.value })}
                                style={{ background: "#f5f5f0", border: `1px solid ${T.borderMed}`, borderRadius: "6px", padding: "5px 7px", fontSize: "11px", color: T.text, cursor: "pointer", outline: "none", fontFamily: "inherit" }}>
                                {sel.opts.map((o) => <option key={o} value={o}>{o}</option>)}
                              </select>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Add bbox button */}
              <button id="add-manual-detection-btn" onClick={() => setCanvasMode("draw")}
                style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", width: "100%", padding: "10px", fontSize: "13px", fontWeight: 600, color: "#5b21b6", background: "#faf5ff", border: "1px dashed #c4b5fd", borderRadius: "10px", cursor: "pointer" }}>
                <Pencil size={14} /> Draw New Bbox (Missed Damage)
              </button>

              {/* Notes */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "4px" }}>
                <label style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em", textTransform: "uppercase" }}>Session Notes</label>
                <textarea id="admin-correction-notes" value={notes} onChange={(e) => setNotes(e.target.value)}
                  placeholder="Overall notes about this VLM output…" rows={3}
                  style={{ background: T.surface, border: `1px solid ${T.borderMed}`, borderRadius: "8px", padding: "9px 11px", fontSize: "12px", color: T.text, resize: "vertical", outline: "none", fontFamily: "inherit", lineHeight: 1.5 }} />
              </div>

              {/* VLM damage map reference */}
              {damageMap.length > 0 && (
                <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: "10px", overflow: "hidden" }}>
                  <div style={{ padding: "10px 12px", borderBottom: `1px solid ${T.border}`, fontSize: "11px", fontWeight: 700, color: "#888882", textTransform: "uppercase", letterSpacing: "0.06em" }}>VLM Damage Map (reference)</div>
                  {damageMap.map((d, i) => (
                    <div key={i} style={{ display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", borderBottom: i < damageMap.length - 1 ? `1px solid ${T.border}` : "none", fontSize: "12px" }}>
                      <span style={{ flex: 1, fontWeight: 500, color: T.text }}>{d.part}</span>
                      <span style={{ color: "#888882", background: "#f5f5f0", padding: "1px 6px", borderRadius: "4px", fontSize: "11px" }}>{d.damage}</span>
                      <span style={{ color: "#888882", fontSize: "11px" }}>{d.severity}</span>
                      <span style={{ color: "#10b981", fontWeight: 700, whiteSpace: "nowrap" }}>₹{d.cost_min.toLocaleString()}–{d.cost_max.toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── REASONING TAB ─────────────────────────────────────────────── */}
          {workspaceTab === "reasoning" && (
            <div style={{ flex: 1, overflowY: "auto", padding: "14px 12px", display: "flex", flexDirection: "column", gap: "12px" }}>
              {!reasoning ? (
                <div style={{ textAlign: "center", padding: "40px", color: "#aaaaaa", fontSize: "13px" }}>Loading reasoning…</div>
              ) : (
                <>
                  {reasoning.final_thought && (
                    <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: "12px", padding: "14px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
                        <span style={{ fontSize: "16px" }}>🧠</span>
                        <span style={{ fontSize: "13px", fontWeight: 700, color: T.text }}>VLM Final Thought</span>
                        <span style={{ marginLeft: "auto", fontSize: "10px", color: "#6366f1", background: "#eef2ff", padding: "2px 7px", borderRadius: "20px", fontWeight: 700 }}>vlm_thought</span>
                      </div>
                      <div style={{ fontSize: "12px", color: "#444440", lineHeight: 1.65, background: "#f5f5f0", borderRadius: "8px", padding: "10px 12px", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{reasoning.final_thought}</div>
                      {reasoning.final_uncertainty.length > 0 && (
                        <div style={{ marginTop: "8px", background: "#fef9c3", border: "1px solid #fde68a", borderRadius: "7px", padding: "8px 10px" }}>
                          <div style={{ fontSize: "10px", fontWeight: 700, color: "#854d0e", marginBottom: "3px" }}>Uncertainties</div>
                          <ul style={{ margin: "0 0 0 14px", padding: 0, fontSize: "11px", color: "#92400e", lineHeight: 1.6 }}>
                            {reasoning.final_uncertainty.map((u, i) => <li key={i}>{u}</li>)}
                          </ul>
                        </div>
                      )}
                      <AdminCommentInput value={overallComment} onChange={setOverallComment} placeholder="Comment on the VLM's reasoning…" id="comment-overall" />
                    </div>
                  )}

                  {reasoning.warnings.length > 0 && (
                    <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: "12px", padding: "14px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
                        <AlertTriangle size={16} color="#d97706" />
                        <span style={{ fontSize: "13px", fontWeight: 700, color: T.text }}>Pipeline Warnings</span>
                      </div>
                      {reasoning.warnings.map((w, i) => (
                        <div key={i} style={{ fontSize: "12px", color: "#92400e", background: "#fef9c3", border: "1px solid #fde68a", borderRadius: "6px", padding: "7px 10px", marginBottom: "4px", lineHeight: 1.5 }}>{w}</div>
                      ))}
                    </div>
                  )}

                  {reasoning.tool_call_iterations.length > 0 && (
                    <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: "12px", padding: "14px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
                        <span style={{ fontSize: "16px" }}>🔧</span>
                        <span style={{ fontSize: "13px", fontWeight: 700, color: T.text }}>Tool Call Trace ({reasoning.tool_call_iterations.length} steps)</span>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                        {reasoning.tool_call_iterations.map((iter, i) => (
                          <div key={i} style={{ background: "#f5f5f0", border: `1px solid ${T.border}`, borderRadius: "8px", padding: "9px 11px" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "7px", marginBottom: "3px" }}>
                              <span style={{ fontSize: "12px", fontWeight: 700, color: iter.ok ? "#065f46" : "#991b1b", flex: 1 }}>{iter.ok ? "✓" : "✗"} {iter.tool}</span>
                              <span style={{ fontSize: "10px", color: "#888882", background: "#e8e8e3", padding: "1px 5px", borderRadius: "4px" }}>Turn {iter.turn}</span>
                              <span style={{ fontSize: "10px", color: "#888882", background: "#e8e8e3", padding: "1px 5px", borderRadius: "4px" }}>{iter.elapsed_s.toFixed(2)}s</span>
                            </div>
                            {iter.reason && <div style={{ fontSize: "11px", color: "#666660", fontStyle: "italic", marginBottom: "2px" }}><strong>Why:</strong> {iter.reason}</div>}
                            {iter.summary && <div style={{ fontSize: "11px", color: "#888882" }}>{iter.summary}</div>}
                            <AdminCommentInput value={reasoningComments[`tool_${i}`] ?? { admin_comment: "", reasoning_quality: "" }} onChange={(v) => updateReasoningComment(`tool_${i}`, v)} placeholder={`Comment on ${iter.tool} call…`} id={`comment-tool_${i}`} compact />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {reasoning.detection_reasoning.length > 0 && (
                    <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: "12px", padding: "14px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
                        <span style={{ fontSize: "16px" }}>🔍</span>
                        <span style={{ fontSize: "13px", fontWeight: 700, color: T.text }}>Per-Detection VLM Descriptions</span>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                        {reasoning.detection_reasoning.map((det, i) => {
                          const isSel = selectedDet?.kind === "vlm" && selectedDet.idx === i;
                          return (
                            <div key={i} onClick={() => setSelectedDet(isSel ? null : { kind: "vlm", idx: i })}
                              style={{ background: isSel ? "#fefce8" : "#f5f5f0", border: `1px solid ${isSel ? "var(--accent)" : T.border}`, borderLeft: `3px solid ${isSel ? "var(--accent)" : T.border}`, borderRadius: "8px", padding: "9px 11px", cursor: "pointer" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: "7px", marginBottom: "4px" }}>
                                <div style={{ width: "20px", height: "20px", background: "#e8e8e3", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "9px", fontWeight: 700, color: "#888882" }}>#{i+1}</div>
                                <span style={{ fontSize: "12px", fontWeight: 600, color: T.text }}>{det.part}</span>
                                <span style={{ fontSize: "10px", color: "#888882", background: "#e8e8e3", padding: "1px 5px", borderRadius: "4px" }}>{det.damage}</span>
                                <span style={{ fontSize: "10px", color: "#888882" }}>{det.severity}</span>
                                <span style={{ marginLeft: "auto", fontSize: "10px", color: "#10b981", background: "#d1fae5", padding: "1px 5px", borderRadius: "4px", fontWeight: 600 }}>{Math.round(det.confidence * 100)}%</span>
                              </div>
                              {det.description
                                ? <div style={{ fontSize: "11px", color: "#444440", background: T.surface, borderRadius: "6px", padding: "6px 8px", lineHeight: 1.6 }}><span style={{ fontWeight: 700, color: "#6366f1" }}>VLM: </span>{det.description}</div>
                                : <div style={{ fontSize: "10px", color: "#aaaaaa", fontStyle: "italic" }}>No description available.</div>}
                              <div onClick={(e) => e.stopPropagation()}>
                                <AdminCommentInput value={reasoningComments[`det_${i}`] ?? { admin_comment: "", reasoning_quality: "" }} onChange={(v) => updateReasoningComment(`det_${i}`, v)} placeholder={`Comment on VLM reasoning for #${i+1}…`} id={`comment-det_${i}`} compact />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {!reasoning.final_thought && reasoning.tool_call_iterations.length === 0 && reasoning.detection_reasoning.length === 0 && (
                    <div style={{ textAlign: "center", padding: "40px 20px", color: "#aaaaaa", fontSize: "13px" }}>
                      <div style={{ fontSize: "28px", marginBottom: "8px" }}>📭</div>
                      No VLM reasoning data captured for this job.
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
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
        <span style={{ fontSize: 10, fontWeight: 700, color: "#888882", textTransform: "uppercase", letterSpacing: "0.05em" }}>Admin Comment</span>
        <div style={{ display: "flex", gap: 4, marginLeft: "auto" }}>
          {(Object.entries(QUALITY_LABELS) as [ReasoningQuality, { label: string; color: string }][]).map(([q, m]) => {
            const active = value.reasoning_quality === q;
            return (
              <button key={q} onClick={() => onChange({ ...value, reasoning_quality: active ? "" : q })}
                style={{ padding: "2px 7px", fontSize: 10, fontWeight: 700, borderRadius: 20, cursor: "pointer", border: `1px solid ${active ? m.color : "rgba(0,0,0,0.1)"}`, background: active ? m.color + "20" : "transparent", color: active ? m.color : "#aaaaaa", fontFamily: "inherit" }}>
                {m.label}
              </button>
            );
          })}
        </div>
      </div>
      <textarea id={id} value={value.admin_comment} onChange={(e) => onChange({ ...value, admin_comment: e.target.value })}
        placeholder={placeholder} rows={compact ? 2 : 3}
        style={{ background: "#f0f0eb", border: "1px solid rgba(0,0,0,0.08)", borderRadius: 8, padding: "8px 10px", fontSize: 12, color: "#0a0a0a", resize: "vertical", outline: "none", fontFamily: "inherit", lineHeight: 1.5 }} />
    </div>
  );
}

// ── FullscreenMsg ──────────────────────────────────────────────────────────────

function FullscreenMsg({ icon, msg, onBack }: { icon: React.ReactNode; msg: string; onBack?: () => void }) {
  return (
    <div style={{ minHeight: "100vh", background: "#f5f5f0", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "Inter, sans-serif", color: "#888882" }}>
      <div style={{ textAlign: "center" }}>
        <div style={{ marginBottom: 12, color: "#aaaaaa" }}>{icon}</div>
        <div style={{ fontSize: 14, color: "#888882" }}>{msg}</div>
        {onBack && <button onClick={onBack} style={{ marginTop: 16, background: "#0a0a0a", color: "#ffffff", border: "none", borderRadius: 8, padding: "9px 18px", cursor: "pointer", fontSize: 13, fontWeight: 600 }}>← Back to Jobs</button>}
      </div>
    </div>
  );
}
