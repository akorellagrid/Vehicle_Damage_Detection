import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  CheckCircle, Camera, X, Zap, FileText,
  ChevronRight, AlertTriangle, Gauge, Layers, ShieldCheck, ArrowLeft,
  Loader2, Circle,
} from "lucide-react";
import { getVehicles, subscribeVehicles } from "../../lib/vehiclesStore";
import type { VehicleRegistration } from "../../types/vehicle";
import {
  prettifyLabel,
  capitalize,
  formatCostRange,
  assessDamageMulti,
  jobMaskedImageUrl,
  jobMergedImageUrl,
  type DetectionWithBBox,
} from "../../lib/api";
import { AnnotatedImage, CLASS_COLORS } from "./AnnotatedImage";
import { DamageCropTile } from "./DamageCropTile";
import { groupDetectionsByPart, type PartGroup } from "../../lib/groupDetections";
import { getUiConfig } from "../../lib/uiConfigStore";
import { SeverityHeatmap3D } from "./SeverityHeatmap3D";
import { CostEstimationTable, DecisionBadge } from "./CostEstimationTable";
import {
  getInspectionState,
  setInspectionState,
  subscribeInspection,
  addPhoto,
  removePhoto,
  runAnalysis,
  resetInspection,
  MAX_PHOTOS,
  type DisplayResult,
} from "../../lib/inspectionStore";
import {
  saveClaim,
  getClaims,
  makeThumbnail,
  newClaimId,
  statusFromApproval,
  type ClaimView,
  type ClaimDetection,
} from "../../lib/claimsStore";
import { toast } from "../../lib/toast";

const SIDES = ["Front", "Rear", "Left", "Right"];

interface InspectionPageProps {
  onNavigate: (page: string) => void;
  activeVehicle: VehicleRegistration | null;
}

type Step = "select" | "upload" | "analyze" | "report";
const stepOrder: Step[] = ["select", "upload", "analyze", "report"];

// ── Palette ──────────────────────────────────────────────────────────────────
const INK = "#232323";
const SUB = "#685D54";
const LINE = "#E5DED2";
const PAGE = "#FBF7F4";
const CARD = "#ffffff";
const SOFT = "#EFE8DC";
const GREEN = "#16a34a", AMBER = "#ea8a16", RED = "#dc2626";
const SLATE = "#11212d", MIST = "#9ba8ab";

const SEV_RANK: Record<string, number> = { minor: 1, moderate: 2, severe: 3, low: 1, medium: 2, high: 3 };
const SEV_COLOR: Record<number, string> = { 0: SUB, 1: GREEN, 2: AMBER, 3: RED };
const SEV_LABEL: Record<number, string> = { 0: "None", 1: "Minor", 2: "Moderate", 3: "Severe" };

const card: React.CSSProperties = {
  background: CARD, border: `1px solid ${LINE}`, borderRadius: "22px",
  boxShadow: "0 1px 2px rgba(17,33,45,0.03)",
};

export function InspectionPage({ onNavigate, activeVehicle }: InspectionPageProps) {
  // ── Subscribe to store (single source of truth for all analysis state) ──────
  const [, forceUpdate] = useReducer((n) => n + 1, 0);
  useEffect(() => subscribeInspection(forceUpdate), []);

  // Seed the store with the active vehicle only if store is fresh
  useEffect(() => {
    const s = getInspectionState();
    if (!s.selectedVehicle) {
      setInspectionState({
        selectedVehicle: activeVehicle,
        step: activeVehicle ? "upload" : "select",
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // vehicles list stays local — it comes from a separate store
  const [vehicles, setVehicles] = useState<VehicleRegistration[]>(getVehicles());
  useEffect(() => {
    const load = () => setVehicles(getVehicles());
    load();
    return subscribeVehicles(load);
  }, []);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const pendingSide = useRef<string>("Front");

  // ── Read current state from the module-level store ───────────────────────────
  const {
    step, selectedVehicle, photos, file, preview,
    analyzing, analysisDone, progress,
    results, detections, multiReport, multiResults, jobId, savedClaimId,
    maskUrl, maskFailed, mergedUrl, mergedFailed, imageView,
    totalMin, totalMax, approval, warnings, error,
    internalInferences, internalExpectedMin, internalExpectedMax, teardownRequired,
    reviewSessionId,
    incidentDescription, incidentAssessment, view, viewConfidence,
    logLines, intakeFailed, intakeFailureReason,
  } = getInspectionState();

  // ── Multi-photo handlers ──────────────────────────────────────────────────────
  function openPicker(side: string) {
    pendingSide.current = side;
    fileRef.current?.click();
  }
  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (f) addPhoto(pendingSide.current, f);
    if (fileRef.current) fileRef.current.value = "";
  }
  const photoFor = (side: string) => photos.find((p) => p.side === side);

  // ── Multi-view assessment — 2+ named-side photos route through the backend's
  // multi-view pipeline instead of the single-image one. Derived from `photos`
  // (not user-chosen), mirroring the named front/left/right/rear slots the
  // backend's /assess/multi-view endpoint expects. ────────────────────────────
  const namedPhotos = photos.filter((p) => SIDES.includes(p.side));
  const viewMode: "single" | "multi" = namedPhotos.length >= 2 ? "multi" : "single";
  // Photos to show in the analysing-state timeline — the named sides normally,
  // falling back to the primary photo so the panel never renders empty.
  const logViewPhotos = namedPhotos.length > 0 ? namedPhotos : (photos[0] ? [photos[0]] : []);

  // Incident assessment shown for both modes (single from store; multi from report).
  const activeIncident = viewMode === "multi"
    ? (multiReport?.incident_assessment ?? null)
    : incidentAssessment;

  // Incident textarea is LOCAL state — writing to the shared store on every keystroke
  // forces a full-page re-render (subscribeInspection→forceUpdate), which flickers the
  // photos. Draft stays local; it is flushed to the store just before analysis starts.
  const [incidentDraft, setIncidentDraft] = useState(incidentDescription);

  // Re-uploading invalidates any previous multi-view result. Skip the first run
  // (mount) so navigating back to a finished/running analysis doesn't wipe the
  // store-persisted results.
  const photosKey = photos.map((p) => p.id).join(",");
  const photosFirstRun = useRef(true);
  useEffect(() => {
    if (photosFirstRun.current) { photosFirstRun.current = false; return; }
    setInspectionState({ multiReport: null, multiResults: [] });
  }, [photosKey]);

  async function startMultiAnalysis() {
    const provided: { front?: File; left?: File; right?: File; rear?: File } = {};
    namedPhotos.forEach((p) => { (provided as any)[p.side.toLowerCase()] = p.file; });
    if (Object.keys(provided).length < 2) {
      setInspectionState({ error: "Upload at least 2 named-side photos for multi-view analysis." });
      return;
    }

    // All multi-view state lives in the store so it survives leaving the page.
    setInspectionState({ error: null, analyzing: true, analysisDone: false, progress: 8, multiResults: [], multiReport: null });

    const ticker = setInterval(() => {
      const p = getInspectionState().progress;
      setInspectionState({ progress: p < 90 ? p + Math.random() * 3 : p });
    }, 2000);

    const thisClaimId = newClaimId();
    let capturedJobId: string | undefined;

    try {
      const report = await assessDamageMulti(
        provided,
        { claimId: thisClaimId, vehicleId: selectedVehicle?.id, incidentDescription: getInspectionState().incidentDescription,
          onJobStart: (jobId) => { capturedJobId = jobId; setInspectionState({ jobId }); },
          onLogUpdate: (lines) => setInspectionState({ logLines: lines }) },
        (elapsed) => setInspectionState({ progress: Math.min(88, (elapsed / (Object.keys(provided).length * 45)) * 90) }),
      );
      setInspectionState({ multiReport: report });
      const findings: DisplayResult[] = report.unified_damage_map.map((d) => ({
        area: prettifyLabel(d.part),
        damage: `${capitalize(d.severity)} ${d.damage.replace(/_/g, " ")}`,
        severity: capitalize(d.severity),
        confidence: Math.round((d.confidence ?? 0) * 100),
        costMin: d.cost_min,
        costMax: d.cost_max,
        decision: d.decision,
        decisionReason: d.decision_reason,
        breakdown: d.breakdown,
      }));
      // Result is ready — stop the progress bar NOW, before the (slower)
      // background thumbnail + claim save below.
      clearInterval(ticker);
      setInspectionState({
        multiResults: findings,
        progress: 100,
        step: "analyze",
        analysisDone: true,
        analyzing: false,
        totalMin: report.total_min,
        totalMax: report.total_max,
        approval: report.approval_decision,
        warnings: report.warnings ?? [],
        internalInferences: report.internal_damage_inferences ?? [],
        savedClaimId: thisClaimId,
        intakeFailed: report.intake_failed ?? false,
        intakeFailureReason: report.intake_failure_reason ?? null,
      });

      toast(
        findings.length
          ? `Multi-view analysis complete — ${findings.length} ${findings.length === 1 ? "item" : "items"} found across ${report.views_processed.length} views`
          : "Multi-view analysis complete — no damage detected",
      );

      // Save claim in the background — never block the UI. One thumbnail +
      // detection set per uploaded view so Claims/Reports can show every photo.
      // Skip entirely on an upload-integrity rejection (wrong/no vehicle, or
      // mismatched views) — there's no valid assessment to record.
      if (!report.intake_failed)
      try {
        const perViewDets = report.per_view_detections ?? {};
        const perViewViews = report.per_view_views ?? {};
        const views: ClaimView[] = await Promise.all(
          (Object.entries(provided) as [string, File][]).map(async ([name, viewFile]) => {
            const thumb = await makeThumbnail(viewFile);
            const dets: DetectionWithBBox[] = perViewDets[name] ?? [];
            return {
              name,
              classifiedView: perViewViews[name],
              thumbnail: thumb.dataUrl,
              imgW: thumb.w,
              imgH: thumb.h,
              detections: dets.map((d): ClaimDetection => ({
                index: d.index, bbox: d.bbox, damage: d.damage, part: d.part,
                severity: d.severity, confidence: d.confidence,
              })),
            };
          }),
        );
        const primary = views[0];
        saveClaim({
          id: thisClaimId,
          createdAt: new Date().toISOString(),
          vehicle: selectedVehicle
            ? `${selectedVehicle.year} ${selectedVehicle.make} ${selectedVehicle.model}`
            : "Unregistered vehicle",
          vehicleId: selectedVehicle?.id,
          thumbnail: primary.thumbnail,
          imgW: primary.imgW,
          imgH: primary.imgH,
          detections: primary.detections,
          findings,
          totalMin: report.total_min,
          totalMax: report.total_max,
          approval: report.approval_decision,
          status: statusFromApproval(report.approval_decision, findings.length),
          inferenceS: report.total_inference_s,
          jobId: capturedJobId,
          internalInferences: report.internal_damage_inferences ?? [],
          internalExpectedMin: (report.internal_damage_inferences ?? []).reduce((s, inf) => s + (inf.expected_min ?? 0), 0),
          internalExpectedMax: (report.internal_damage_inferences ?? []).reduce((s, inf) => s + (inf.expected_max ?? 0), 0),
          teardownRequired: (report.warnings ?? []).some((w) => w.includes("TEARDOWN_REQUIRED") || w.includes("teardown")),
          warnings: report.warnings ?? [],
          views,
          // The real Stage-0 classified corner views (e.g. "front_left"), not the raw
          // upload-slot names ("front"/"left"/…) — those are just where the photo was
          // dropped, not what angle the pipeline actually determined it to be.
          viewsProcessed: Object.keys(perViewViews).length > 0
            ? Array.from(new Set(Object.values(perViewViews)))
            : report.views_processed,
          impactZones: report.impact_zones.map((z) => ({
            epicenter: z.epicenter, connectedDamage: z.connected_damage, zoneSeverity: z.zone_severity,
          })),
          contradictions: report.contradictions.map((c) => ({ part: c.part, reason: c.reason })),
          corroborationMap: report.corroboration_map,
        });
      } catch (saveErr) {
        console.warn("Could not save multi-view claim:", saveErr);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Multi-view analysis failed.";
      setInspectionState({ error: msg });
      toast("Multi-view analysis failed — " + msg, "error");
    } finally {
      clearInterval(ticker);
      setInspectionState({ analyzing: false });
    }
  }

  function handleStartAnalysis() {
    // Flush the local incident draft to the store so the analysis runners pick it up.
    setInspectionState({ incidentDescription: incidentDraft });
    if (viewMode === "multi") startMultiAnalysis();
    else if (file) runAnalysis(file, selectedVehicle);
  }

  // Effective results for the active mode (multi-view results are local state;
  // single-view results live in the persistent store).
  const activeResults = viewMode === "multi" ? multiResults : results;

  // Multi-view 3D: combine every view's detections into one set so the 3D car
  // model colours all damaged panels across all uploaded photos. Memoised on the
  // report so the 3D receives a STABLE reference (a fresh array each render would
  // make the canvas repaint/redraw every parent render — a source of jitter).
  const multiAllDetections: DetectionWithBBox[] = useMemo(
    () => Object.values((multiReport?.per_view_detections ?? {}) as Record<string, any[]>)
      .flat().map((d: any, i: number) => ({
        index: d?.index ?? i, bbox: d?.bbox ?? [], damage: d?.damage ?? "",
        part: d?.part ?? "", severity: d?.severity ?? "", confidence: d?.confidence ?? 0,
      })),
    [multiReport],
  );
  const [multiView, setMultiView] = useState<"boxes" | "crops" | "masks" | "merged" | "3d">("boxes");
  // Crop-tile drill-down: click a part's tile to see each individual damage
  // instance on it cropped separately (e.g. 3 distinct dents on one bumper).
  const [cropDetail, setCropDetail] = useState<{ src: string; group: PartGroup } | null>(null);

  // ── User-adjustable estimate: per-part repair/replace + remove, total recomputes live ──
  const [removedFindings, setRemovedFindings] = useState<Set<number>>(new Set());
  const [decisionOverride, setDecisionOverride] = useState<Record<number, "repair" | "replace">>({});
  // Reset adjustments whenever a fresh analysis produces new findings.
  useEffect(() => { setRemovedFindings(new Set()); setDecisionOverride({}); }, [results, multiResults]);

  const isReplaceDecision = (d?: string) => (d ?? "").toLowerCase().includes("replace");
  const decisionFor = (r: DisplayResult, i: number): "repair" | "replace" =>
    decisionOverride[i] ?? (isReplaceDecision(r.decision) ? "replace" : "repair");
  // Replace = repair labour/paint + the part's parts_price; repair drops parts_price.
  const findingCost = (r: DisplayResult, dec: "repair" | "replace"): [number, number] => {
    const parts = r.breakdown?.parts_price ?? 0;
    const aiReplace = isReplaceDecision(r.decision);
    let mn = r.costMin, mx = r.costMax;
    if (dec === "replace" && !aiReplace) { mn += parts; mx += parts; }
    else if (dec === "repair" && aiReplace) { mn = Math.max(0, mn - parts); mx = Math.max(0, mx - parts); }
    return [mn, mx];
  };
  const [adjMin, adjMax] = activeResults.reduce<[number, number]>((acc, r, i) => {
    if (removedFindings.has(i)) return acc;
    const [mn, mx] = findingCost(r, decisionFor(r, i));
    return [acc[0] + mn, acc[1] + mx];
  }, [0, 0]);
  const hasAdjustments = removedFindings.size > 0 || Object.keys(decisionOverride).length > 0;

  // Persist the user's repair/replace + removals back to the saved claim, so the
  // Reports page and Claims reflect the adjusted estimate (not just the AI's).
  function persistAdjustments() {
    if (!savedClaimId) return;
    const claim = getClaims().find((c) => c.id === savedClaimId);
    if (!claim) return;
    const adjustedFindings = activeResults
      .map((r, i) => ({ r, i }))
      .filter(({ i }) => !removedFindings.has(i))
      .map(({ r, i }) => {
        const dec = decisionFor(r, i);
        const [mn, mx] = findingCost(r, dec);
        return { ...r, decision: dec, costMin: mn, costMax: mx, decisionReason: decisionOverride[i] != null ? undefined : r.decisionReason };
      });
    // Drop the removed parts' bounding boxes from the claim/report too.
    const removedAreas = new Set(activeResults.filter((_, i) => removedFindings.has(i)).map((r) => r.area));
    const keepDet = (d: ClaimDetection) => !removedAreas.has(prettifyLabel(d.part));
    const detections = (claim.detections ?? []).filter(keepDet);
    const views = claim.views?.map((v) => ({ ...v, detections: (v.detections ?? []).filter(keepDet) }));
    saveClaim({ ...claim, findings: adjustedFindings, totalMin: adjMin, totalMax: adjMax, detections, ...(views ? { views } : {}) });
  }

  // ── Derived ──────────────────────────────────────────────────────────────────
  const currentIndex = stepOrder.indexOf(step);
  const esc = approval === "ESCALATE_TO_HUMAN";
  // Backend warnings carry both escalation causes and merely-advisory notes (e.g.
  // "ADVISORY: ..."). Only the prefixes below actually explain WHY a claim escalated;
  // "ESCALATED: " itself is redundant with the banner title above it, so it's stripped.
  const escalationReasons = warnings
    .filter((w) => /^(ESCALATED:|INCIDENT_MISMATCH:|EMPTY_DAMAGE_MAP:|FORCED_HUMAN_REVIEW:|NOT_A_VEHICLE:|DUPLICATE_VIEW:|VEHICLE_MISMATCH_COLOR:|VEHICLE_COLOR_MISMATCH:|VEHICLE_MAKE_MISMATCH:)/.test(w))
    .map((w) => w.replace(/^ESCALATED:\s*/, ""));
  const topRank = detections.reduce((m, d) => Math.max(m, SEV_RANK[String(d.severity).toLowerCase()] ?? 0), 0);

  const overlayImgStyle: React.CSSProperties = {
    width: "100%", maxHeight: "440px", objectFit: "contain",
    background: "#0a0f14", borderRadius: "16px", display: "block",
  };

  // ── Image view toggles (vertical chips) ──────────────────────────────────────
  const showCropView = getUiConfig().showCropView;
  const views = [
    { key: "boxes" as const, label: "Boxes", show: true },
    { key: "crops" as const, label: "Crops", show: showCropView && detections.length > 0 },
    { key: "mask" as const, label: "Mask", show: !!maskUrl && !maskFailed },
    { key: "merged" as const, label: "Merged", show: !!mergedUrl && !mergedFailed },
    { key: "heatmap3d" as const, label: "3D", show: detections.length > 0 },
  ].filter((v) => v.show);
  const activeView = views.some((v) => v.key === imageView) ? imageView : "boxes";

  // ── Live progress panel (shown while AI is analysing) ────────────────────────
  // Never surfaces raw backend/VLM log text (tool calls, thoughts, iteration
  // counters, the AUTO_APPROVED/ESCALATE verdict). Instead each photo's real
  // pipeline milestones — image read, view classified, VLM+SAM2 analysis,
  // final verdict — are parsed off the backend's log lines into a fixed,
  // user-facing 4-step checklist. Anything else the backend logs is ignored.
  const STAGE_LABELS = ["Uploaded", "View identified", "Analyzing damage", "Complete"];
  type RowStatus = "done" | "active" | "pending";
  // Row status (Uploaded / View identified / Analyzing damage / Complete) for
  // each cumulative stage 0–4 reached so far. Stages 2 and 3 both keep
  // "Analyzing damage" active — reaching stage 3 (the VLM loop starting)
  // doesn't finish that row, it's still the same in-flight step.
  const ROW_STATUS_BY_STAGE: RowStatus[][] = [
    ["active", "pending", "pending", "pending"],  // 0: nothing seen yet
    ["done", "active", "pending", "pending"],      // 1: image read
    ["done", "done", "active", "pending"],         // 2: view classified
    ["done", "done", "active", "pending"],         // 3: VLM analysis started
    ["done", "done", "done", "done"],              // 4: final verdict logged
  ];

  interface ViewTimeline { stage: number; viewLabel: string | null; subtask: string | null; }
  const SINGLE_VIEW_KEY = "__single__";

  // Friendly sub-task labels shown under "Analyzing damage" while it's active —
  // the VLM's tool calls (run_damage_detection / zoom_region / detect_part /
  // next-iteration) translated to plain language, never the raw tool name or
  // its internal reasoning text.
  function subtaskFor(msg: string): string | null {
    if (msg.includes("Running damage detection scan")) return "Detecting damaged parts";
    if (msg.includes("Zooming into region")) return "Inspecting region closely";
    if (msg.includes("Detecting part:")) return "Identifying vehicle part";
    if (msg.includes("continuing analysis")) return "Reviewing findings";
    return null;
  }

  // The single current-step caption shown fading in/out over each photo while
  // it's processing — mirrors whichever row is "active" in that photo's
  // checklist (falling back to the sub-task text for "Analyzing damage").
  function activeStepLabel(t: ViewTimeline): string {
    const rowStatuses = ROW_STATUS_BY_STAGE[t.stage] ?? ROW_STATUS_BY_STAGE[0];
    const activeIdx = rowStatuses.indexOf("active");
    if (activeIdx === -1) return "Complete";
    if (activeIdx === 2 && t.subtask) return t.subtask;
    return STAGE_LABELS[activeIdx];
  }

  function parseTimelines(lines: string[], multiView: boolean): Record<string, ViewTimeline> {
    const out: Record<string, ViewTimeline> = {};
    for (const raw of lines) {
      let key = SINGLE_VIEW_KEY;
      let msg = raw;
      if (multiView) {
        const m = /^\[([^\]]+)]\s*(.*)$/.exec(raw);
        if (!m) continue;
        [, key, msg] = m;
      }
      const t = out[key] ?? (out[key] = { stage: 0, viewLabel: null, subtask: null });
      if (msg.includes("View detected")) {
        const label = msg.split(":").slice(1).join(":").trim();
        if (label) t.viewLabel = label.replace(/\b\w/g, (c) => c.toUpperCase());
        t.stage = Math.max(t.stage, 2);
      } else if (msg.includes("Image loaded")) {
        t.stage = Math.max(t.stage, 1);
      } else if (msg.includes("Starting AI damage assessment")) {
        t.stage = Math.max(t.stage, 3);
      } else if (msg.includes("AUTO_APPROVED") || msg.includes("ESCALATE TO HUMAN")) {
        t.stage = 4;
      } else {
        const sub = subtaskFor(msg);
        if (sub) t.subtask = sub;
      }
    }
    return out;
  }

  function LiveLogPanel({ lines, photos: viewPhotos, multiView }: {
    lines: string[];
    photos: typeof namedPhotos;
    multiView: boolean;
  }) {
    const timelines = useMemo(() => parseTimelines(lines, multiView), [lines, multiView]);
    const allComplete = multiView && viewPhotos.length > 0 &&
      viewPhotos.every((p) => (timelines[p.side.toLowerCase()]?.stage ?? 0) >= 4);

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
        <style>{`
          @keyframes spin { to { transform: rotate(360deg); } }
          @keyframes stepCaptionIn {
            from { opacity: 0; transform: translateY(6px); }
            to   { opacity: 1; transform: none; }
          }
          @keyframes stepCaptionPulse {
            0%, 100% { opacity: 1; }
            50%      { opacity: 0.45; }
          }
          @keyframes processingVeil {
            0%, 100% { opacity: 0.12; }
            50%      { opacity: 0.4; }
          }
          @keyframes textCrossfade {
            from { opacity: 0; }
            to   { opacity: 1; }
          }
        `}</style>

        {/* Photo grid — 2 columns; each tile carries its own live, fading step
            caption, so there's no separate checklist repeating the same info below. */}
        {viewPhotos.length > 0 && (
          <div style={{
            display: "grid",
            gridTemplateColumns: multiView ? "repeat(2, 1fr)" : "1fr",
            gap: "18px",
          }}>
            {viewPhotos.map((p) => {
              const key = multiView ? p.side.toLowerCase() : SINGLE_VIEW_KEY;
              // The backend processes views ONE AT A TIME (Ollama is single-threaded,
              // so running them in parallel would just queue behind each other with
              // no speed benefit — see multi_view_assessment.py). A view with no log
              // lines yet hasn't been picked up at all, so it's shown as "Waiting…"
              // (static, dim) rather than falsely animating as if it were active —
              // that's what made every tile look like it was "reloading" together.
              const started = key in timelines;
              const t = timelines[key] ?? { stage: 0, viewLabel: null, subtask: null };
              const label = started ? activeStepLabel(t) : "Waiting…";
              const done = t.stage >= 4;
              // The outer caption container only remounts on a PHASE change
              // (waiting → active → done), so its entrance/pulse animation runs
              // once per phase. The text inside gets its own quick, independent
              // crossfade whenever the specific label changes (e.g. between tool
              // calls) — that no longer restarts the icon or the whole caption.
              const phaseKey = done ? "done" : started ? "active" : "waiting";
              return (
                <div key={p.id} style={{ position: "relative", borderRadius: "14px", overflow: "hidden" }}>
                  <img src={p.preview} alt={p.side}
                    style={{
                      width: "100%", height: multiView ? "clamp(140px, 28vh, 280px)" : "260px",
                      objectFit: multiView ? "cover" : "contain",
                      background: "#f5f4f0", display: "block",
                    }} />
                  {/* Fades in/out over the whole photo while it's actively processing;
                      a static dim veil while queued; gone entirely once Complete. */}
                  {!done && (
                    <div style={started
                      ? { position: "absolute", inset: 0, background: "#000", opacity: 0.12, pointerEvents: "none" }
                      : { position: "absolute", inset: 0, background: "#000", opacity: 0.28, pointerEvents: "none" }}
                    />
                  )}
                  <div style={{
                    position: "absolute", inset: 0,
                    background: "linear-gradient(to top, rgba(10,15,20,0.68), transparent 45%)",
                    pointerEvents: "none",
                  }} />
                  <span style={{ position: "absolute", top: "8px", left: "10px", fontSize: "10px", fontWeight: 700, background: "rgba(35,35,35,0.65)", color: "#fff", padding: "2px 8px", borderRadius: "20px" }}>
                    {t.viewLabel ?? p.side}
                  </span>
                  <div
                    style={{
                      position: "absolute", left: "10px", right: "10px", bottom: "9px",
                      display: "flex", alignItems: "center", gap: "6px",
                    }}
                  >
                    {done
                      ? <CheckCircle size={12} color="#4ade80" style={{ flexShrink: 0 }} />
                      : started
                        ? <Loader2 size={12} color="#fff" style={{ flexShrink: 0, animation: "spin 0.9s linear infinite" }} />
                        : <Circle size={12} color="rgba(255,255,255,0.55)" style={{ flexShrink: 0 }} />}
                    <span style={{
                      fontSize: "11.5px", fontWeight: 600, lineHeight: 1.3,
                      color: started || done ? "#fff" : "rgba(255,255,255,0.55)",
                      display: "inline-block",
                    }}>
                      {label}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {allComplete && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "9px", padding: "14px", background: CARD, border: `1px solid ${LINE}`, borderRadius: "14px" }}>
            <Loader2 size={15} color={INK} style={{ animation: "spin 0.9s linear infinite" }} />
            <span style={{ fontSize: "13px", color: INK, fontWeight: 600 }}>Generating final estimate…</span>
          </div>
        )}
      </div>
    );
  }

  function StageImage() {
    if (!preview) return null;
    return (
      <>
        {activeView === "boxes" && <AnnotatedImage src={preview} detections={detections} />}
        {activeView === "crops" && preview && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: "12px" }}>
            {groupDetectionsByPart(detections).map((g, i) => (
              <div key={i} onClick={() => setCropDetail({ src: preview, group: g })} style={{ cursor: "pointer", minWidth: 0 }} title={g.instances.length > 1 ? `Click to see ${g.instances.length} individual damage spots` : undefined}>
                <DamageCropTile src={preview} bbox={g.partRoi ?? g.bbox} damages={g.damages} confidence={g.confidence} fill />
                <div style={{ marginTop: "6px", fontSize: "11px", fontWeight: 700, color: INK, display: "flex", alignItems: "center", gap: "5px" }}>
                  {prettifyLabel(g.part)}
                  {g.instances.length > 1 && <span style={{ fontSize: "9px", fontWeight: 700, color: SUB, background: SOFT, borderRadius: "999px", padding: "1px 7px" }}>{g.instances.length}</span>}
                </div>
                <div style={{ fontSize: "10px", color: SUB, textTransform: "capitalize" }}>{capitalize(g.severity)} {g.damages.map((d) => d.replace(/_/g, " ")).join(" + ")}</div>
              </div>
            ))}
          </div>
        )}
        {activeView === "heatmap3d" && <SeverityHeatmap3D detections={detections} />}
        {activeView === "mask" && maskUrl && <img src={maskUrl} alt="SAM2 mask" onError={() => setInspectionState({ maskFailed: true })} style={overlayImgStyle} />}
        {activeView === "merged" && mergedUrl && <img src={mergedUrl} alt="Merged overlay" onError={() => setInspectionState({ mergedFailed: true })} style={overlayImgStyle} />}
      </>
    );
  }

  function ViewChips() {
    if (views.length <= 1) return null;
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "8px", flexShrink: 0 }}>
        {views.map((v) => {
          const on = activeView === v.key;
          return (
            <button key={v.key} onClick={() => setInspectionState({ imageView: v.key })}
              title={v.label}
              style={{
                width: "52px", height: "52px", borderRadius: "14px", cursor: "pointer",
                border: `1px solid ${on ? INK : LINE}`, background: on ? "var(--accent, #232323)" : CARD,
                color: on ? "var(--accent-foreground, #ffffff)" : SUB, fontSize: "10px", fontWeight: 700, letterSpacing: "0.02em",
                transition: "all 0.14s ease",
              }}>
              {v.label}
            </button>
          );
        })}
      </div>
    );
  }

  // ── Multi-view: grid of annotated images, one per uploaded named-side photo ──
  function MultiViewGrid() {
    if (!namedPhotos.length) return null;
    const perViewDets = multiReport?.per_view_detections ?? {};
    const perViewViews = multiReport?.per_view_views ?? {};
    return (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "14px" }}>
        {namedPhotos.map((p) => {
          const view = p.side.toLowerCase();
          const classified = perViewViews[view];
          const dets: DetectionWithBBox[] = (perViewDets[view] ?? []).map((d: any, i: number) => ({
            index: d.index ?? i,
            bbox: d.bbox ?? [],
            damage: d.damage ?? "",
            part: d.part ?? "",
            severity: d.severity ?? "",
            confidence: d.confidence ?? 0,
          }));
          return (
            <div key={p.id}>
              <div style={{ fontSize: "10px", fontWeight: 700, color: INK, textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "6px" }}>
                {classified ? prettifyLabel(classified) : p.side} · {dets.length} region{dets.length !== 1 ? "s" : ""}
              </div>
              <AnnotatedImage src={p.preview} detections={dets} />
            </div>
          );
        })}
      </div>
    );
  }

  // ── Multi-view: zoomed-in crop tile per detected damage, grouped by side ────
  function MultiViewCropGrid() {
    if (!namedPhotos.length) return null;
    const perViewDets = multiReport?.per_view_detections ?? {};
    // One tile per (side, part) — a part with multiple damage instances on
    // the SAME photo becomes one crop covering all of them, same as single-image.
    const tiles = namedPhotos.flatMap((p) => {
      const view = p.side.toLowerCase();
      const dets: any[] = (perViewDets[view] ?? []).map((d: any) => ({
        bbox: d.bbox ?? [], damage: d.damage ?? "", part: d.part ?? "",
        severity: d.severity ?? "", confidence: d.confidence ?? 0, part_roi: d.part_roi ?? null,
      }));
      return groupDetectionsByPart(dets).map((g, i) => ({ p, g, key: `${p.id}-${i}` }));
    });
    if (!tiles.length) {
      return <div style={{ textAlign: "center", padding: "18px", fontSize: "12px", color: SUB }}>No visible damage was detected across the uploaded views.</div>;
    }
    return (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: "12px" }}>
        {tiles.map(({ p, g, key }) => (
          <div key={key} onClick={() => setCropDetail({ src: p.preview, group: g })} style={{ cursor: "pointer", minWidth: 0 }} title={g.instances.length > 1 ? `Click to see ${g.instances.length} individual damage spots` : undefined}>
            <DamageCropTile src={p.preview} bbox={g.partRoi ?? g.bbox} damages={g.damages} confidence={g.confidence} fill />
            <div style={{ marginTop: "6px", fontSize: "10px", fontWeight: 700, color: INK, textTransform: "uppercase", letterSpacing: "0.04em" }}>{p.side}</div>
            <div style={{ fontSize: "11px", fontWeight: 700, color: INK, display: "flex", alignItems: "center", gap: "5px" }}>
              {prettifyLabel(g.part)}
              {g.instances.length > 1 && <span style={{ fontSize: "9px", fontWeight: 700, color: SUB, background: SOFT, borderRadius: "999px", padding: "1px 7px" }}>{g.instances.length}</span>}
            </div>
            <div style={{ fontSize: "10px", color: SUB, textTransform: "capitalize" }}>{capitalize(g.severity)} {g.damages.map((d) => d.replace(/_/g, " ")).join(" + ")}</div>
          </div>
        ))}
      </div>
    );
  }

  // Per-view SAM2 masks / merged-union overlays for a multi-view job. The backend
  // persists these as "masked__{view}" / "merged__{view}"; fetched via ?view=.
  function MultiViewImageGrid({ kind }: { kind: "masked" | "merged" }) {
    if (!jobId) {
      return <div style={{ textAlign: "center", padding: "18px", fontSize: "12px", color: SUB }}>{kind === "masked" ? "Mask" : "Union"} overlays aren't available for this assessment.</div>;
    }
    const perViewViews = multiReport?.per_view_views ?? {};
    return (
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "14px" }}>
        {namedPhotos.map((p) => {
          const view = p.side.toLowerCase();
          const classified = perViewViews[view];
          const label = classified ? prettifyLabel(classified) : p.side;
          const url = kind === "masked" ? jobMaskedImageUrl(jobId, view) : jobMergedImageUrl(jobId, view);
          return (
            <div key={p.id}>
              <div style={{ fontSize: "10px", fontWeight: 700, color: INK, textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "6px" }}>
                {label} · {kind === "masked" ? "mask" : "union"}
              </div>
              <img src={url} alt={`${label} ${kind}`} style={{ width: "100%", aspectRatio: "4 / 3", objectFit: "cover", background: "#0a0f14", borderRadius: "14px", display: "block", border: `1px solid ${LINE}` }} />
            </div>
          );
        })}
      </div>
    );
  }

  // ── Primary CTA (black, professional) ────────────────────────────────────────
  function PrimaryCTA() {
    const btn = (label: string, onClick: () => void, opts: { disabled?: boolean; icon?: React.ReactNode } = {}) => (
      <button onClick={onClick} disabled={opts.disabled} className="insp-cta"
        style={{
          width: "100%", padding: "15px", borderRadius: "14px", border: "none",
          background: opts.disabled ? "#E5DED2" : "var(--accent, #232323)",
          color: opts.disabled ? "#A39382" : "var(--accent-foreground, #ffffff)", fontSize: "13.5px", fontWeight: 700, letterSpacing: "0.01em",
          cursor: opts.disabled ? "not-allowed" : "pointer",
          display: "flex", alignItems: "center", justifyContent: "center", gap: "8px",
          boxShadow: opts.disabled ? "none" : "0 8px 22px rgba(17,33,45,0.20)",
          transition: "transform 0.2s cubic-bezier(0.16,1,0.3,1), box-shadow 0.2s ease, background 0.2s ease",
        }}
        onMouseEnter={(e) => { if (!opts.disabled) { e.currentTarget.style.transform = "translateY(-2px)"; e.currentTarget.style.boxShadow = "0 12px 30px rgba(17,33,45,0.28)"; } }}
        onMouseLeave={(e) => { e.currentTarget.style.transform = "none"; e.currentTarget.style.boxShadow = opts.disabled ? "none" : "0 8px 22px rgba(17,33,45,0.20)"; }}>
        {opts.icon}{label}
      </button>
    );

    if (step === "select") return btn("Continue", () => selectedVehicle && setInspectionState({ step: "upload" }), { disabled: !selectedVehicle, icon: <ChevronRight size={15} /> });
    if (step === "upload") return btn("Continue to Analysis", () => file && setInspectionState({ step: "analyze" }), { disabled: !file, icon: <ChevronRight size={15} /> });
    if (step === "analyze" && !analyzing && !analysisDone) return btn("Run Analysis", handleStartAnalysis, { disabled: viewMode === "multi" ? namedPhotos.length < 2 : !file, icon: <Zap size={15} /> });
    if (step === "analyze" && (analyzing)) {
      const pct = progress;
      return (
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "7px" }}>
            <span style={{ fontSize: "11px", color: SUB }}>Analysing…</span>
            <span style={{ fontSize: "11px", fontWeight: 700, color: INK }}>{Math.round(Math.min(pct, 100))}%</span>
          </div>
          <div style={{ background: SOFT, borderRadius: "6px", height: "8px", overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${Math.min(pct, 100)}%`, background: "var(--accent, #232323)", borderRadius: "6px", transition: "width 0.4s ease" }} />
          </div>
        </div>
      );
    }
    if (step === "analyze" && analysisDone) return btn("View Full Report", () => { persistAdjustments(); onNavigate("reports"); }, { icon: <FileText size={15} /> });
    if (step === "report") return btn("Save to Reports", () => onNavigate("reports"), { icon: <FileText size={15} /> });
    return null;
  }

  // ── Multi-photo upload grid — front/rear/left/right, 2×2 ─────────────────────
  function PhotoGrid() {
    const primaryId = photos[0]?.id;
    const anim = (i: number): React.CSSProperties => ({ animation: "tileIn 0.55s cubic-bezier(0.16,1,0.3,1) both", animationDelay: `${i * 0.07}s` });

    const filledTile = (p: { id: string; side: string; preview: string }, i: number) => (
      <div key={p.id} className="ptile" style={{ position: "relative", height: "clamp(140px, 28vh, 280px)", borderRadius: "20px", overflow: "hidden", border: `1px solid ${LINE}`, background: "#0a0f14", boxShadow: "0 6px 20px rgba(17,33,45,0.08)", ...anim(i) }}>
        <img src={p.preview} alt={p.side} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to top, rgba(10,15,20,0.55), transparent 38%)", pointerEvents: "none" }} />
        <button onClick={() => removePhoto(p.id)} title="Remove"
          style={{ position: "absolute", top: "11px", right: "11px", width: "32px", height: "32px", background: "rgba(10,15,20,0.7)", backdropFilter: "blur(4px)", border: "none", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "var(--accent-foreground, #ffffff)" }}>
          <X size={15} />
        </button>
        {p.id === primaryId && (
          <div style={{ position: "absolute", left: "12px", bottom: "12px", display: "flex", gap: "7px", alignItems: "center" }}>
            <span style={{ background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", fontSize: "9px", fontWeight: 700, letterSpacing: "0.05em", padding: "4px 9px", borderRadius: "999px" }}>PRIMARY</span>
          </div>
        )}
      </div>
    );

    const emptyTile = (side: string, i: number) => (
      <button key={side} className="ptile-add" onClick={() => openPicker(side)}
        style={{ height: "clamp(140px, 28vh, 280px)", borderRadius: "20px", border: `2px dashed #d4d0c7`, background: SOFT, cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "11px", color: SUB, ...anim(i) }}>
        <span style={{ width: "48px", height: "48px", borderRadius: "15px", background: CARD, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 4px 12px rgba(17,33,45,0.06)" }}><Camera size={21} color={INK} /></span>
        <span style={{ fontSize: "11px", color: "#A39382" }}>Click to add photo</span>
      </button>
    );

    let idx = 0;
    return (
      <div>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px", marginBottom: "16px" }}>
          <div>
            <h3 style={{ fontSize: "15px", fontWeight: 600, color: INK, margin: 0 }}>Add Vehicle photos</h3>
          </div>
          <span style={{ fontSize: "12px", fontWeight: 700, color: INK, background: SOFT, borderRadius: "999px", padding: "7px 14px", whiteSpace: "nowrap" }}>{photos.length}/{MAX_PHOTOS}</span>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "18px" }}>
          {SIDES.map((s) => { const p = photoFor(s); const i = idx++; return p ? filledTile(p, i) : emptyTile(s, i); })}
        </div>
      </div>
    );
  }

  // ── Stage content (left, per step) ───────────────────────────────────────────
  function Stage() {
    // SELECT — vehicle picker
    if (step === "select") {
      return (
        <div>
          <h3 style={{ fontSize: "14px", fontWeight: 600, color: INK, marginBottom: "4px" }}>Select a vehicle</h3>
          <p style={{ fontSize: "12px", color: SUB, marginBottom: "18px" }}>Choose which vehicle you want to inspect.</p>
          {vehicles.length === 0 ? (
            <div style={{ padding: "40px", textAlign: "center", background: SOFT, borderRadius: "16px" }}>
              <p style={{ fontSize: "13px", color: SUB, marginBottom: "16px" }}>No vehicles registered yet.</p>
              <button onClick={() => onNavigate("register")} style={{ padding: "11px 20px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "999px", fontSize: "13px", fontWeight: 600, cursor: "pointer" }}>+ Register a vehicle</button>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {vehicles.map((v) => {
                const sel = selectedVehicle?.id === v.id;
                return (
                  <button key={v.id} onClick={() => setInspectionState({ selectedVehicle: v })}
                    style={{ display: "flex", alignItems: "center", gap: "14px", padding: "14px 16px", background: sel ? "var(--accent, #232323)" : SOFT, border: `1px solid ${sel ? INK : "transparent"}`, borderRadius: "14px", cursor: "pointer", textAlign: "left", width: "100%" }}>
                    <div style={{ width: "40px", height: "40px", background: sel ? "rgba(255,255,255,0.15)" : CARD, borderRadius: "11px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "11px", fontWeight: 800, color: sel ? "var(--accent-foreground, #ffffff)" : INK, flexShrink: 0 }}>{v.make.slice(0, 2).toUpperCase()}</div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: "13px", fontWeight: 600, color: sel ? "var(--accent-foreground, #ffffff)" : INK }}>{v.year} {v.make} {v.model}</div>
                      <div style={{ fontSize: "11px", color: sel ? MIST : SUB }}>{v.licenseplate} · {v.registrationNumber}</div>
                    </div>
                    {sel && <CheckCircle size={18} color="var(--accent-foreground, #ffffff)" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      );
    }

    // Upload step — four-side photo grid (+ add more, max 6)
    if (step === "upload") {
      return (
        <div>
          {PhotoGrid()}
          <div style={{ marginTop: "16px" }}>
            <label htmlFor="incident-desc" style={{ display: "block", fontSize: "13px", fontWeight: 600, color: INK, marginBottom: "6px" }}>
              Incident description
            </label>
            <p style={{ fontSize: "11px", color: SUB, margin: "0 0 8px" }}>
              Describe what happened (e.g. “rear-ended at a stoplight, low speed”). We cross-check it against the detected damage.
            </p>
            <textarea
              id="incident-desc"
              value={incidentDraft}
              onChange={(e) => setIncidentDraft(e.target.value)}
              placeholder="What happened?"
              rows={3}
              style={{ width: "100%", resize: "vertical", padding: "10px 12px", borderRadius: "12px", border: `1px solid ${LINE}`, background: CARD, color: INK, fontSize: "13px", fontFamily: "inherit", boxSizing: "border-box" }}
            />
          </div>
        </div>
      );
    }

    // Analyze — idle
    if (step === "analyze" && !analyzing && !analysisDone) {
      return (
        <div>
          {viewMode === "multi" ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "10px" }}>
              {namedPhotos.map((p) => (
                <img key={p.id} src={p.preview} alt={p.side} style={{ width: "100%", height: "150px", objectFit: "cover", background: "#0a0f14", borderRadius: "14px", display: "block" }} />
              ))}
            </div>
          ) : (
            <img src={preview ?? undefined} alt="To analyse" style={{ width: "100%", maxHeight: "440px", objectFit: "contain", background: "#0a0f14", borderRadius: "18px", display: "block" }} />
          )}
          {(error) && (
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "14px", padding: "10px 14px", background: "#fdecec", border: "1px solid #f5b5b5", borderRadius: "12px" }}>
              <AlertTriangle size={14} color={RED} /><span style={{ fontSize: "11px", color: "#b91c1c" }}>{error}</span>
            </div>
          )}
        </div>
      );
    }

    // Analyze — running: show live log panel
    if (step === "analyze" && (analyzing)) {
      return <LiveLogPanel lines={logLines} photos={logViewPhotos} multiView={viewMode === "multi"} />;
    }

    // Upload-integrity hard stop: not a vehicle, wrong vehicle, or duplicate/
    // mismatched views. Show ONLY the reason + a re-upload prompt — never the
    // (possibly bogus) damage analysis, since the photo itself is in question.
    if (intakeFailed) {
      return (
        <div style={{ textAlign: "center", padding: "48px 24px" }}>
          <AlertTriangle size={36} color={RED} style={{ marginBottom: "16px" }} />
          <div style={{ fontSize: "16px", fontWeight: 700, color: "#b91c1c", marginBottom: "10px" }}>
            Upload rejected
          </div>
          <p style={{ fontSize: "13px", color: SUB, maxWidth: "460px", margin: "0 auto 24px", lineHeight: 1.6 }}>
            {intakeFailureReason || "The uploaded photo(s) could not be verified against this claim."}
          </p>
          <button
            onClick={() => resetInspection(selectedVehicle)}
            style={{
              background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)",
              border: "none", borderRadius: "10px", padding: "10px 22px", fontSize: "13px",
              fontWeight: 700, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "8px",
            }}
          >
            <Camera size={15} /> Re-upload photos
          </button>
        </div>
      );
    }

    // Analyze done / Report — annotated stage with view chips
    return (
      <div>
        {viewMode === "multi" ? (
          activeResults.length === 0 ? (
            <div style={{ textAlign: "center", padding: "18px", fontSize: "12px", color: SUB }}>No visible damage was detected across the uploaded views.</div>
          ) : (
            (() => {
              const opts: { key: "boxes" | "crops" | "masks" | "merged" | "3d"; label: string }[] = [
                { key: "boxes", label: "Boxes" },
                ...(showCropView && multiAllDetections.length > 0 ? [{ key: "crops" as const, label: "Crops" }] : []),
                { key: "masks", label: "Masks" },
                { key: "merged", label: "Union" },
                ...(multiAllDetections.length > 0 ? [{ key: "3d" as const, label: "3D" }] : []),
              ];
              const view = opts.some((o) => o.key === multiView) ? multiView : "boxes";
              return (
                <div>
                  <div style={{ display: "flex", gap: "8px", marginBottom: "14px", flexWrap: "wrap" }}>
                    {opts.map((o) => {
                      const on = view === o.key;
                      return (
                        <button key={o.key} onClick={() => setMultiView(o.key)}
                          style={{ padding: "7px 16px", borderRadius: "999px", border: `1px solid ${on ? "var(--accent, #232323)" : LINE}`, background: on ? "var(--accent, #232323)" : CARD, color: on ? "var(--accent-foreground, #ffffff)" : SUB, fontSize: "12px", fontWeight: 700, cursor: "pointer" }}>
                          {o.label}
                        </button>
                      );
                    })}
                  </div>
                  {view === "boxes" && MultiViewGrid()}
                  {view === "crops" && MultiViewCropGrid()}
                  {view === "masks" && MultiViewImageGrid({ kind: "masked" })}
                  {view === "merged" && MultiViewImageGrid({ kind: "merged" })}
                  {view === "3d" && <SeverityHeatmap3D detections={multiAllDetections} />}
                </div>
              );
            })()
          )
        ) : detections.length === 0 && results.length === 0 ? (
          <div>
            <AnnotatedImage src={preview} detections={[]} />
            <div style={{ textAlign: "center", padding: "18px", fontSize: "12px", color: SUB }}>
              {warnings.some((w) => w.startsWith("NOT_A_VEHICLE:"))
                ? "This photo doesn't appear to show a vehicle."
                : "No visible damage was detected in this photo."}
            </div>
          </div>
        ) : (activeView === "heatmap3d") ? (
          <div>
            <div style={{ marginBottom: "12px" }}>{ViewChipsRow()}</div>
            {StageImage()}
          </div>
        ) : (
          <div style={{ display: "flex", gap: "12px", alignItems: "flex-start" }}>
            {ViewChips()}
            <div style={{ flex: 1, minWidth: 0 }}>{StageImage()}</div>
          </div>
        )}
        {viewMode === "single" && detections.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", marginTop: "14px" }}>
            {Array.from(new Set(detections.map((d) => d.damage))).map((cls) => (
              <div key={cls} style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <span style={{ width: "11px", height: "11px", borderRadius: "3px", background: CLASS_COLORS[cls] ?? RED }} />
                <span style={{ fontSize: "11px", color: SUB, textTransform: "capitalize" }}>{cls.replace(/_/g, " ")}</span>
              </div>
            ))}
          </div>
        )}

        {viewMode === "single" && view && view !== "ambiguous" && (
          <div style={{ marginTop: "12px", display: "inline-flex", alignItems: "center", gap: "6px", padding: "5px 12px", borderRadius: "999px", border: `1px solid ${LINE}`, background: CARD }}>
            <span style={{ fontSize: "11px", color: SUB }}>Detected view</span>
            <span style={{ fontSize: "11px", fontWeight: 700, color: INK, textTransform: "capitalize" }}>
              {view.replace(/_/g, "-")}
            </span>
            {viewConfidence > 0 && (
              <span style={{ fontSize: "10px", color: SUB }}>· {Math.round(viewConfidence * 100)}%</span>
            )}
          </div>
        )}

        {activeIncident && (() => {
          const v = activeIncident.verdict;
          const tone = v === "fail" ? { bg: "#fdecec", bd: "#f5b5b5", fg: "#b91c1c", label: "Mismatch" }
                     : v === "minor_mismatch" ? { bg: "#fef6e7", bd: "#f5d58a", fg: "#92600a", label: "Partial match" }
                     : { bg: "#eafaf0", bd: "#a8e6c1", fg: "#1a7f43", label: "Consistent" };
          return (
            <div style={{ marginTop: "14px", padding: "12px 14px", background: tone.bg, border: `1px solid ${tone.bd}`, borderRadius: "12px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: "6px" }}>
                <span style={{ fontSize: "12px", fontWeight: 700, color: tone.fg }}>Story check — {tone.label}</span>
                <span style={{ fontSize: "12px", fontWeight: 700, color: tone.fg }}>{activeIncident.match_score}/100</span>
              </div>
              <div style={{ fontSize: "11px", color: tone.fg, marginBottom: activeIncident.reasoning ? "6px" : 0 }}>
                Feasibility: <span style={{ textTransform: "capitalize" }}>{activeIncident.feasibility}</span>
              </div>
              {activeIncident.reasoning && (
                <p style={{ fontSize: "11px", color: tone.fg, margin: "0 0 6px", opacity: 0.9 }}>{activeIncident.reasoning}</p>
              )}
              {activeIncident.discrepancies.length > 0 && (
                <ul style={{ margin: 0, paddingLeft: "16px" }}>
                  {activeIncident.discrepancies.map((d, i) => (
                    <li key={i} style={{ fontSize: "11px", color: tone.fg }}>{d}</li>
                  ))}
                </ul>
              )}
            </div>
          );
        })()}

        {step === "analyze" && viewMode === "single" && reviewSessionId && (
          <div style={{ marginTop: "14px", padding: "12px 14px", background: "#fef6e7", border: "1px solid #f5d58a", borderRadius: "12px" }}>
            <div style={{ fontSize: "12px", fontWeight: 700, color: "#92600a", marginBottom: "4px" }}>
              Escalated for human review
            </div>
            <p style={{ fontSize: "11px", color: "#92600a", margin: 0 }}>
              This assessment needs verification by a claims reviewer before it's finalized. You'll be notified once it's reviewed.
            </p>
          </div>
        )}

        {step === "report" && <ReportExtras />}
      </div>
    );
  }

  // ── Report-only extras: damage narrative, impact zones/contradictions/
  // corroboration (multi-view), and the cost estimation breakdown table. ──────
  function ReportExtras() {
    const verb = (d?: string) =>
      d === "replace" ? "requires replacement" : d === "repair" ? "can be repaired" : "needs assessment";
    const sevRank: Record<string, number> = { Severe: 3, Moderate: 2, Minor: 1 };
    const exterior = [...activeResults].sort((a, b) => (sevRank[b.severity] ?? 0) - (sevRank[a.severity] ?? 0));

    return (
      <div style={{ marginTop: "22px", display: "flex", flexDirection: "column", gap: "18px" }}>
        {(exterior.length > 0 || internalInferences.length > 0) && (
          <div style={{ borderTop: `1px solid ${LINE}`, paddingTop: "16px" }}>
            <h4 style={{ fontSize: "13px", fontWeight: 700, color: INK, marginBottom: "10px" }}>Damage Narrative</h4>
            {exterior.length > 0 && (
              <div style={{ marginBottom: "12px" }}>
                <div style={{ fontSize: "11px", fontWeight: 700, color: INK, marginBottom: "6px" }}>Exterior Damage</div>
                <ul style={{ margin: 0, paddingLeft: "18px", display: "flex", flexDirection: "column", gap: "5px" }}>
                  {exterior.map((r, i) => (
                    <li key={i} style={{ fontSize: "12px", color: SUB, lineHeight: 1.6 }}>
                      The <strong style={{ color: INK }}>{r.area}</strong> shows {r.severity.toLowerCase()} {r.damage.toLowerCase().replace(new RegExp(`^${r.severity.toLowerCase()}\\s+`), "")}
                      {" "}and <strong style={{ color: INK }}>{verb(r.decision)}</strong> (est. {formatCostRange(r.costMin, r.costMax)}).
                      {r.decisionReason ? ` ${r.decisionReason}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {internalInferences.length > 0 && (
              <div>
                <div style={{ fontSize: "11px", fontWeight: 700, color: INK, marginBottom: "6px" }}>Likely Internal Damage &amp; Why</div>
                <ul style={{ margin: 0, paddingLeft: "18px", display: "flex", flexDirection: "column", gap: "8px" }}>
                  {internalInferences.map((inf, i) => {
                    const comps = inf.costed_components ?? [];
                    const compNames = comps.length > 0
                      ? comps.map((c) => prettifyLabel(c.component))
                      : (inf.likely_internal ?? []).map(prettifyLabel);
                    const replaceComps = comps.filter((c) => c.decision === "replace").map((c) => prettifyLabel(c.component));
                    return (
                      <li key={i} style={{ fontSize: "12px", color: SUB, lineHeight: 1.6 }}>
                        Because the <strong style={{ color: INK }}>{prettifyLabel(inf.exterior_part)}</strong> sustained {inf.exterior_severity} impact
                        {" "}(impact score {Math.round(inf.impact_score * 100)}%), the force likely carried through to hidden components behind it:
                        {" "}<strong style={{ color: INK }}>{compNames.join(", ")}</strong>.
                        {replaceComps.length > 0 && (
                          <> {replaceComps.length === 1 ? "This part" : "These parts"} ({replaceComps.join(", ")}) would most likely need <strong style={{ color: INK }}>replacement</strong>.</>
                        )}
                        {(inf.expected_max ?? 0) > 0 && (
                          <> Risk-adjusted internal cost: {formatCostRange(inf.expected_min, inf.expected_max)}.</>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <p style={{ fontSize: "10px", color: SUB, marginTop: "8px", lineHeight: 1.5 }}>
                  Internal damage cannot be confirmed from photos (it is a 3D force-propagation problem) — these are
                  probability-weighted estimates, not asserted costs.{" "}
                  {teardownRequired && <strong style={{ color: RED }}>A physical teardown is required to confirm structural components.</strong>}
                </p>
              </div>
            )}
          </div>
        )}

        {viewMode === "multi" && multiReport && multiReport.impact_zones.length > 0 && (
          <div style={{ borderTop: `1px solid ${LINE}`, paddingTop: "16px" }}>
            <h4 style={{ fontSize: "13px", fontWeight: 700, color: INK, marginBottom: "10px" }}>Impact Zones</h4>
            {multiReport.impact_zones.map((z, i) => (
              <div key={i} style={{ display: "flex", gap: "10px", marginBottom: "8px", padding: "10px 12px", background: z.zone_severity === "structural" ? "#fef2f2" : SOFT, borderRadius: "10px" }}>
                <span style={{ fontSize: "11px", fontWeight: 700, color: z.zone_severity === "structural" ? RED : INK, minWidth: "100px" }}>{prettifyLabel(z.epicenter)}</span>
                <span style={{ fontSize: "11px", color: SUB, flex: 1 }}>+ {z.connected_damage.map(prettifyLabel).join(", ")}</span>
                <span style={{ fontSize: "10px", fontWeight: 700, color: z.zone_severity === "structural" ? RED : AMBER, textTransform: "uppercase" }}>{z.zone_severity}</span>
              </div>
            ))}
          </div>
        )}

        {viewMode === "multi" && multiReport && multiReport.contradictions.length > 0 && (
          <div style={{ borderTop: `1px solid ${LINE}`, paddingTop: "16px" }}>
            <h4 style={{ fontSize: "13px", fontWeight: 700, color: INK, marginBottom: "10px" }}>Severity Contradictions</h4>
            <p style={{ fontSize: "10px", color: SUB, marginBottom: "8px" }}>Same damage reported at conflicting severities from different views — human review recommended.</p>
            {multiReport.contradictions.map((c, i) => (
              <div key={i} style={{ marginBottom: "8px", padding: "10px 12px", background: "#fffbeb", borderRadius: "10px", border: "1px solid #f5c518" }}>
                <div style={{ fontSize: "11px", fontWeight: 700, color: INK, marginBottom: "4px" }}>{prettifyLabel(c.part)}</div>
                <div style={{ fontSize: "10px", color: SUB }}>{c.reason}</div>
              </div>
            ))}
          </div>
        )}

        {viewMode === "multi" && multiReport && (
          <div style={{ borderTop: `1px solid ${LINE}`, paddingTop: "16px" }}>
            <h4 style={{ fontSize: "13px", fontWeight: 700, color: INK, marginBottom: "10px" }}>View Corroboration</h4>
            <p style={{ fontSize: "10px", color: SUB, marginBottom: "8px" }}>How many views confirmed each damaged part (1.0 = all views agree).</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              {Object.entries(multiReport.corroboration_map).map(([part, score]) => (
                <div key={part} style={{ padding: "5px 10px", background: score >= 0.75 ? "#d1fae5" : score >= 0.5 ? "#fffbeb" : SOFT, borderRadius: "8px" }}>
                  <span style={{ fontSize: "10px", fontWeight: 600, color: INK }}>{prettifyLabel(part)}</span>
                  <span style={{ fontSize: "10px", color: SUB, marginLeft: "6px" }}>{Math.round(score * 100)}%</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeResults.length > 0 && (
          <CostEstimationTable
            rows={activeResults.map((r) => ({ name: r.area, decision: r.decision, confidence: r.confidence, breakdown: r.breakdown }))}
            internalInferences={internalInferences}
          />
        )}

        {teardownRequired && (
          <div style={{ padding: "10px 12px", background: "#fef2f2", border: "1px solid #f5b5b5", borderRadius: "10px" }}>
            <span style={{ fontSize: "11px", fontWeight: 700, color: RED }}>⚠ Physical teardown required</span>
            <p style={{ fontSize: "10px", color: RED, marginTop: "2px" }}>High-confidence structural internal damage inferred — cannot be confirmed from the photo. Routed to an adjuster for physical inspection.</p>
          </div>
        )}
      </div>
    );
  }

  // horizontal chip row (used above self-contained heatmap views)
  function ViewChipsRow() {
    if (views.length <= 1) return null;
    return (
      <div style={{ display: "inline-flex", gap: "6px", background: SOFT, borderRadius: "12px", padding: "4px" }}>
        {views.map((v) => {
          const on = activeView === v.key;
          return (
            <button key={v.key} onClick={() => setInspectionState({ imageView: v.key })}
              style={{ padding: "6px 14px", borderRadius: "9px", border: "none", cursor: "pointer", fontSize: "11px", fontWeight: 700, background: on ? CARD : "transparent", color: on ? INK : SUB, boxShadow: on ? "0 1px 2px rgba(0,0,0,0.08)" : "none" }}>
              {v.label}
            </button>
          );
        })}
      </div>
    );
  }

  // ── Right panel content (per step) ───────────────────────────────────────────
  function Panel() {
    if (analysisDone && intakeFailed) {
      return (
        <div style={{ ...card, padding: "20px", display: "flex", flexDirection: "column", gap: "12px", height: "100%" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <AlertTriangle size={18} color={RED} />
            <div style={{ fontSize: "14px", fontWeight: 700, color: "#b91c1c" }}>Upload rejected</div>
          </div>
          <p style={{ fontSize: "11.5px", color: SUB, lineHeight: 1.6 }}>
            {intakeFailureReason || "The uploaded photo(s) could not be verified against this claim."}
          </p>
          <div style={{ flex: 1 }} />
          <button
            onClick={() => resetInspection(selectedVehicle)}
            style={{
              background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)",
              border: "none", borderRadius: "10px", padding: "11px", fontSize: "13px", fontWeight: 700,
              cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px",
            }}
          >
            <Camera size={15} /> Re-upload photos
          </button>
        </div>
      );
    }
    const title = step === "select" ? "Get started" : step === "upload" ? "Ready to analyse" : step === "analyze" ? (analysisDone ? "Assessment complete" : "AI Assessment") : "Inspection report";
    const detectedCount = Math.max(0, activeResults.length - removedFindings.size);
    const subtitle = step === "select" ? "Pick a vehicle and a photo" : step === "upload" ? "Run the vision model on your photo" : analysisDone ? `${detectedCount} ${detectedCount === 1 ? "region" : "regions"} detected` : "AI vision assessment";

    return (
      <div style={{ ...card, padding: "20px", display: "flex", flexDirection: "column", gap: "16px", height: "100%" }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px" }}>
          <div>
            <div style={{ fontSize: "15px", fontWeight: 700, color: INK, letterSpacing: "-0.01em" }}>{title}</div>
            <div style={{ fontSize: "11.5px", color: SUB, marginTop: "2px" }}>{subtitle}</div>
          </div>
          <span style={{ width: "34px", height: "34px", borderRadius: "11px", background: "var(--accent, #232323)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Zap size={16} color="var(--accent-foreground, #ffffff)" /></span>
        </div>

        {/* Result status strip */}
        {analysisDone && (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "12px 14px", borderRadius: "14px", background: esc ? "#fdf3e3" : SOFT }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              {esc ? <AlertTriangle size={16} color={AMBER} /> : <CheckCircle size={16} color={INK} />}
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: "12px", fontWeight: 700, color: esc ? "#b45309" : INK }}>{esc ? "Flagged for human review" : "Auto-approved"}</div>
                <div style={{ fontSize: "11px", color: SUB }}>
                  Est. {formatCostRange(adjMin, adjMax)}
                  {hasAdjustments && <span style={{ textDecoration: "line-through", marginLeft: "6px", color: MIST }}>{formatCostRange(totalMin, totalMax)}</span>}
                </div>
              </div>
            </div>
            {esc && escalationReasons.length > 0 && (
              <ul style={{ margin: 0, paddingLeft: "22px", display: "flex", flexDirection: "column", gap: "3px" }}>
                {escalationReasons.map((reason, i) => (
                  <li key={i} style={{ fontSize: "10.5px", color: "#92400e", lineHeight: 1.4 }}>{reason}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Editable findings — choose repair/replace or remove a damage; the total recomputes */}
        {analysisDone && activeResults.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px", flex: 1, minHeight: 0, overflowY: "auto" }}>
            {hasAdjustments && (
              <button onClick={() => { setRemovedFindings(new Set()); setDecisionOverride({}); }}
                style={{ alignSelf: "flex-start", background: "transparent", border: "none", color: SUB, fontSize: "10px", fontWeight: 700, cursor: "pointer", padding: 0, textDecoration: "underline" }}>
                Reset to AI estimate
              </button>
            )}
            {activeResults.map((r, i) => {
              if (removedFindings.has(i)) return null;
              const dec = decisionFor(r, i);
              const [mn, mx] = findingCost(r, dec);
              return (
                <div key={i} style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "10px 12px", background: SOFT, borderRadius: "12px" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: "12px", fontWeight: 700, color: INK }}>{r.area}</div>
                      <div style={{ fontSize: "10px", color: SUB, textTransform: "capitalize" }}>{r.damage}{r.confidence ? ` · ${r.confidence}%` : ""}</div>
                    </div>
                    <button onClick={() => setRemovedFindings((s) => new Set(s).add(i))} title="Remove this damage"
                      style={{ width: "22px", height: "22px", borderRadius: "50%", border: "none", background: "transparent", color: SUB, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = "#fdecec"; e.currentTarget.style.color = "#b91c1c"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = SUB; }}>
                      <X size={13} />
                    </button>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <div style={{ display: "inline-flex", background: CARD, borderRadius: "8px", padding: "2px", border: `1px solid ${LINE}` }}>
                      {(["repair", "replace"] as const).map((opt) => {
                        const on = dec === opt;
                        return (
                          <button key={opt} onClick={() => setDecisionOverride((o) => ({ ...o, [i]: opt }))}
                            style={{ padding: "4px 11px", borderRadius: "6px", border: "none", cursor: "pointer", fontSize: "10px", fontWeight: 700, textTransform: "capitalize", background: on ? "var(--accent, #232323)" : "transparent", color: on ? "var(--accent-foreground, #ffffff)" : SUB }}>
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                    <span style={{ marginLeft: "auto", fontSize: "11.5px", fontWeight: 700, color: INK }}>{formatCostRange(mn, mx)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Report findings */}
        {step === "report" && activeResults.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", flex: 1, minHeight: 0, overflowY: "auto" }}>
            {activeResults.map((r: DisplayResult, i) => (
              <div key={`${r.area}-${i}`} style={{ display: "flex", gap: "8px", alignItems: "center", padding: "8px 11px", background: SOFT, borderRadius: "11px" }}>
                <span style={{ fontSize: "11px", fontWeight: 600, color: INK, flex: 1 }}>{r.area}</span>
                <span style={{ fontSize: "10px", color: SUB }}>{formatCostRange(r.costMin, r.costMax)}</span>
                <DecisionBadge decision={r.decision} />
                <span style={{ fontSize: "10px", fontWeight: 700, color: r.severity === "Severe" ? RED : r.severity === "Moderate" ? AMBER : GREEN }}>{r.severity}</span>
              </div>
            ))}
          </div>
        )}

        {!analysisDone && <div style={{ flex: 1 }} />}
        {PrimaryCTA()}
      </div>
    );
  }

  // ── Render ───────────────────────────────────────────────────────────────────
  const stepLabels: { key: Step; label: string }[] = [
    { key: "select", label: "Select" },
    { key: "upload", label: "Upload" },
    { key: "analyze", label: "Analyse" },
  ];
  const vMake = selectedVehicle?.make ?? "Inspection";
  const vModel = selectedVehicle ? `${selectedVehicle.model} · ${selectedVehicle.year}` : "Select a vehicle to begin";

  return (
    <div style={{ padding: "max(22px, 2.2vw)", background: PAGE, minHeight: "100%", display: "flex", flexDirection: "column", gap: "18px" }}>
      <style>{`
        @keyframes inspIn { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
        @keyframes tileIn { from { opacity: 0; transform: translateY(16px) scale(0.96); } to { opacity: 1; transform: none; } }
        @keyframes stageIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
        .ptile img { transition: transform 0.6s cubic-bezier(0.16,1,0.3,1); }
        .ptile:hover img { transform: scale(1.07); }
        .ptile-add { transition: transform 0.2s ease, background 0.2s ease, border-color 0.2s ease; }
        .ptile-add:hover { transform: translateY(-3px); border-color: #232323; background: #eeece6; }
        .insp-stage { animation: stageIn 0.45s cubic-bezier(0.16,1,0.3,1) both; }
        .insp-cta:active { transform: translateY(0) !important; box-shadow: 0 4px 12px rgba(17,33,45,0.22) !important; }
        .insp-step { transition: background 0.18s ease, color 0.18s ease; }
        @media (max-width: 980px) { .insp-grid { grid-template-columns: 1fr !important; } }
      `}</style>

      {/* Header bar */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
        <button aria-label="Back" title="Back" onClick={() => { if (currentIndex > 0) setInspectionState({ step: stepOrder[currentIndex - 1] }); else onNavigate("dashboard"); }}
          style={{ width: "42px", height: "42px", borderRadius: "999px", background: CARD, border: `1px solid ${LINE}`, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: INK, flexShrink: 0 }}>
          <ArrowLeft size={17} />
        </button>

        <div style={{ display: "inline-flex", gap: "4px", background: CARD, border: `1px solid ${LINE}`, borderRadius: "999px", padding: "5px" }}>
          {stepLabels.map((s, i) => {
            const on = s.key === step;
            const done = i < currentIndex;
            const reachable = i <= currentIndex || (s.key === "upload" && selectedVehicle) || (s.key === "analyze" && file) || (s.key === "report" && analysisDone);
            return (
              <button key={s.key} disabled={!reachable} onClick={() => reachable && setInspectionState({ step: s.key })} className="insp-step"
                style={{ padding: "8px 18px", borderRadius: "999px", border: "none", cursor: reachable ? "pointer" : "not-allowed", fontSize: "12.5px", fontWeight: 600, background: on ? "var(--accent, #232323)" : "transparent", color: on ? "var(--accent-foreground, #ffffff)" : done ? INK : "#A39382", display: "flex", alignItems: "center", gap: "6px" }}>
                {done && <CheckCircle size={13} />}{s.label}
              </button>
            );
          })}
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", background: CARD, border: `1px solid ${LINE}`, borderRadius: "999px", padding: "8px 14px", flexShrink: 0 }}>
          <img src="/logo.png" alt="CrashLens" style={{ width: "20px", height: "20px", objectFit: "contain", flexShrink: 0 }} />
          <div style={{ lineHeight: 1.1 }}>
            <div style={{ fontSize: "9px", color: SUB, letterSpacing: "0.04em" }}>Vehicle</div>
            <div style={{ fontSize: "12px", fontWeight: 600, color: INK }}>{selectedVehicle ? `${selectedVehicle.make} ${selectedVehicle.model}` : "None"}</div>
          </div>
        </div>
      </div>

      {/* Hero grid */}
      {(() => {
        // Heatmap & 3D need the full width to fit — drop the side panel for those views.
        // 3D needs the full width to fit its canvas + summary — drop the side
        // panel for it, in BOTH single (activeView) and multi (multiView) modes.
        // Otherwise the 3D is squeezed into a narrow column and the canvas shakes.
        const heatView = activeView === "heatmap3d" || (viewMode === "multi" && multiView === "3d");
        const twoCol = (((step === "analyze" && analysisDone) || step === "report")) && !heatView;
        return (
          <div className="insp-grid" style={{ display: "grid", gridTemplateColumns: twoCol ? "1.55fr 1fr" : "1fr", gap: "18px", alignItems: "stretch", animation: "inspIn 0.5s cubic-bezier(0.16,1,0.3,1) both" }}>
            {/* Left — title + stage */}
            <div style={{ ...card, padding: "max(22px, 2vw)", display: "flex", flexDirection: "column", gap: "20px" }}>
              <div>
                <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.16em", textTransform: "uppercase", color: SUB, marginBottom: "8px" }}>Inspection Studio</div>
                <h1 style={{ fontSize: "clamp(30px, 4.4vw, 48px)", fontWeight: 700, letterSpacing: "-0.04em", color: INK, margin: 0, lineHeight: 0.95 }}>{vMake}</h1>
                <div style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontStyle: "italic", fontSize: "clamp(15px, 2vw, 22px)", color: "#4a5c6a", marginTop: "5px" }}>{vModel}</div>
              </div>
              <div key={`${step}-${analyzing}-${analysisDone}`} className="insp-stage">
                {Stage()}
              </div>
              <input type="file" accept="image/jpeg,image/png,image/webp" style={{ display: "none" }} ref={fileRef} onChange={handleFile} />
              {!twoCol && (
                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "auto", paddingTop: "4px" }}>
                  <div style={{ width: "min(280px, 100%)" }}>{PrimaryCTA()}</div>
                </div>
              )}
            </div>

            {/* Right — assessment panel (analyse + report only) */}
            {twoCol && Panel()}
          </div>
        );
      })()}

      {cropDetail && (
        <div
          onClick={() => setCropDetail(null)}
          style={{ position: "fixed", inset: 0, background: "rgba(10,15,20,0.72)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "24px" }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ ...card, maxWidth: "800px", maxHeight: "85vh", overflowY: "auto", padding: "22px", width: "100%" }}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: "14px" }}>
              <div>
                <div style={{ fontSize: "15px", fontWeight: 700, color: INK }}>{prettifyLabel(cropDetail.group.part)}</div>
                <div style={{ fontSize: "11.5px", color: SUB, marginTop: "2px" }}>
                  {cropDetail.group.instances.length} individual damage spot{cropDetail.group.instances.length !== 1 ? "s" : ""} on this part
                </div>
              </div>
              <button onClick={() => setCropDetail(null)} aria-label="Close" style={{ width: "30px", height: "30px", borderRadius: "999px", border: "none", background: SOFT, color: SUB, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                <X size={15} />
              </button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "12px" }}>
              {cropDetail.group.instances.map((inst, i) => (
                <div key={i} style={{ minWidth: 0 }}>
                  <DamageCropTile src={cropDetail.src} bbox={inst.bbox} damages={[inst.damage]} confidence={inst.confidence} fill />
                  <div style={{ marginTop: "6px", fontSize: "10px", color: SUB, textTransform: "capitalize" }}>{capitalize(inst.severity)} {inst.damage.replace(/_/g, " ")}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
