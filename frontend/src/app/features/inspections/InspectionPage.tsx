import { useEffect, useReducer, useRef, useState } from "react";
import {
  CheckCircle, Camera, Upload, X, Zap, FileText,
  ChevronRight, AlertTriangle,
} from "lucide-react";
import { getVehicles, subscribeVehicles } from "../../lib/vehiclesStore";
import type { VehicleRegistration } from "../../types/vehicle";
import {
  assessDamageMulti,
  prettifyLabel,
  capitalize,
  formatCostRange,
  type DetectionWithBBox,
  type MultiViewDamageReport,
} from "../../lib/api";
import { AnnotatedImage, CLASS_COLORS } from "./AnnotatedImage";
import { SeverityHeatmap } from "./SeverityHeatmap";
import { SeverityHeatmap3D } from "./SeverityHeatmap3D";
import { CostEstimationTable, DecisionBadge } from "./CostEstimationTable";
import { ReviewPanel } from "./ReviewPanel";
import {
  getInspectionState,
  setInspectionState,
  subscribeInspection,
  runAnalysis,
  type DisplayResult,
} from "../../lib/inspectionStore";
import {
  saveClaim,
  makeThumbnail,
  newClaimId,
  statusFromApproval,
  type ClaimView,
  type ClaimDetection,
} from "../../lib/claimsStore";

interface InspectionPageProps {
  onNavigate: (page: string) => void;
  activeVehicle: VehicleRegistration | null;
}

type Step = "select" | "upload" | "analyze" | "report";
const stepOrder: Step[] = ["select", "upload", "analyze", "report"];

export function InspectionPage({ onNavigate, activeVehicle }: InspectionPageProps) {
  // ── Subscribe to store (single source of truth for single-view analysis state) ──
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


  // ── Read current state from the module-level store ───────────────────────────
  const {
    step, selectedVehicle, file, preview,
    analyzing, analysisDone, progress,
    results, detections,
    maskUrl, maskFailed, mergedUrl, mergedFailed, imageView,
    totalMin, totalMax, approval, warnings, error,
    internalInferences, internalExpectedMin, internalExpectedMax, teardownRequired,
    reviewSessionId, reviewFindings,
  } = getInspectionState();

  // ── Photo slots — up to 4 generic photos. 1 routes through the single-image
  // pipeline, 2-4 route through the multi-view pipeline (slots map positionally
  // onto the backend's named front/left/right/rear fields, which only care about
  // having >=2 filled, not which slot is which). Kept local, not part of the
  // persistent store, since multi-view is a separate input flow with its own
  // trigger/results. ──────────────────────────────────────────────────────────
  const MULTI_VIEWS = ["front", "left", "right", "rear"] as const;
  type ViewKey = typeof MULTI_VIEWS[number];
  const [multiFiles, setMultiFiles] = useState<Record<ViewKey, File | null>>({ front: null, left: null, right: null, rear: null });
  const [multiPreviews, setMultiPreviews] = useState<Record<ViewKey, string | null>>({ front: null, left: null, right: null, rear: null });
  const [multiReport, setMultiReport] = useState<MultiViewDamageReport | null>(null);
  const [multiResults, setMultiResults] = useState<DisplayResult[]>([]);
  const [multiAnalyzing, setMultiAnalyzing] = useState(false);
  const [multiProgress, setMultiProgress] = useState(0);
  const [multiError, setMultiError] = useState<string | null>(null);
  const multiFileRefs = useRef<Record<ViewKey, HTMLInputElement | null>>({ front: null, left: null, right: null, rear: null });

  const filledSlots = MULTI_VIEWS.filter((v) => multiFiles[v]);
  // Derived, not user-chosen: 1 photo = single-image pipeline, 2+ = multi-view.
  const viewMode: "single" | "multi" = filledSlots.length >= 2 ? "multi" : "single";

  // Keep the store's single-image file/preview in sync with the slots whenever
  // exactly one photo is present, so the existing single-image render paths
  // (Step 2/3/4, all driven by the store) keep working unchanged. The store's
  // preview gets its OWN blob URL (never reuses multiPreviews[view]'s string) —
  // sharing one URL between the store and a slot meant revoking it here (when
  // a 2nd/3rd/4th photo got added) also killed the slot's still-in-use <img>.
  function syncSingleFromSlots(files: Record<ViewKey, File | null>) {
    const filled = MULTI_VIEWS.filter((v) => files[v]);
    const prevStorePreview = getInspectionState().preview;
    if (filled.length === 1) {
      const newPreview = URL.createObjectURL(files[filled[0]]!);
      if (prevStorePreview) URL.revokeObjectURL(prevStorePreview);
      setInspectionState({ file: files[filled[0]], preview: newPreview });
    } else {
      if (prevStorePreview) URL.revokeObjectURL(prevStorePreview);
      setInspectionState({ file: null, preview: null });
    }
  }

  // ── File handlers (photo slots) ────────────────────────────────────────────────
  function handleSlotFile(view: ViewKey, e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    const prev = multiPreviews[view];
    if (prev) URL.revokeObjectURL(prev);
    const nextFiles = { ...multiFiles, [view]: f };
    const nextPreviews = { ...multiPreviews, [view]: URL.createObjectURL(f) };
    setMultiFiles(nextFiles);
    setMultiPreviews(nextPreviews);
    setMultiReport(null);
    setMultiResults([]);
    setMultiError(null);
    syncSingleFromSlots(nextFiles);
  }

  function removeSlotFile(view: ViewKey) {
    const prev = multiPreviews[view];
    if (prev) URL.revokeObjectURL(prev);
    const nextFiles = { ...multiFiles, [view]: null };
    const nextPreviews = { ...multiPreviews, [view]: null };
    setMultiFiles(nextFiles);
    setMultiPreviews(nextPreviews);
    const ref = multiFileRefs.current[view];
    if (ref) ref.value = "";
    syncSingleFromSlots(nextFiles);
  }

  async function startMultiAnalysis() {
    const provided = Object.fromEntries(
      MULTI_VIEWS.filter((v) => multiFiles[v] != null).map((v) => [v, multiFiles[v]!])
    ) as { front?: File; left?: File; right?: File; rear?: File };
    if (Object.keys(provided).length < 2) {
      setMultiError("Upload at least 2 view photos for multi-view analysis.");
      return;
    }

    setMultiError(null);
    setMultiAnalyzing(true);
    setMultiProgress(8);
    setMultiResults([]);
    setMultiReport(null);

    const ticker = setInterval(() => {
      setMultiProgress((p) => (p < 90 ? p + Math.random() * 3 : p));
    }, 2000);

    const thisClaimId = newClaimId();
    let capturedJobId: string | undefined;

    try {
      const report = await assessDamageMulti(
        provided,
        { claimId: thisClaimId, onJobStart: (jobId) => { capturedJobId = jobId; } },
        (elapsed) => setMultiProgress(Math.min(88, (elapsed / (Object.keys(provided).length * 45)) * 90)),
      );
      setMultiReport(report);
      const findings = report.unified_damage_map.map((d) => ({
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
      setMultiResults(findings);
      setMultiProgress(100);
      setInspectionState({
        step: "analyze",
        analysisDone: true,
        totalMin: report.total_min,
        totalMax: report.total_max,
        approval: report.approval_decision,
        warnings: report.warnings ?? [],
        internalInferences: report.internal_damage_inferences ?? [],
      });

      // Save claim in the background — never block the UI. Build one thumbnail
      // + detection set per uploaded view so Claims/Reports can show every
      // photo that was analyzed, not just a single representative image.
      try {
        const perViewDets = report.per_view_detections ?? {};
        const views: ClaimView[] = await Promise.all(
          (Object.entries(provided) as [string, File][]).map(async ([name, file]) => {
            const thumb = await makeThumbnail(file);
            const dets: DetectionWithBBox[] = perViewDets[name] ?? [];
            return {
              name,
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
          viewsProcessed: report.views_processed,
          impactZones: report.impact_zones.map((z) => ({
            epicenter: z.epicenter, connectedDamage: z.connected_damage, zoneSeverity: z.zone_severity,
          })),
          contradictions: report.contradictions.map((c) => ({ part: c.part, reason: c.reason })),
          corroborationMap: report.corroboration_map,
        });
      } catch (saveErr) {
        console.error("Failed to save multi-view claim:", saveErr);
      }
    } catch (e) {
      setMultiError(e instanceof Error ? e.message : "Multi-view analysis failed.");
    } finally {
      clearInterval(ticker);
      setMultiAnalyzing(false);
    }
  }

  function handleStartAnalysis() {
    if (viewMode === "multi") {
      startMultiAnalysis();
    } else if (file) {
      runAnalysis(file, selectedVehicle);
    }
  }

  // ── Overlay tabs ──────────────────────────────────────────────────────────────
  const overlayImgStyle: React.CSSProperties = {
    width: "100%", maxHeight: "460px", objectFit: "contain",
    background: "#0a0a0a", borderRadius: "12px", display: "block",
    border: "1px solid rgba(0,0,0,0.06)",
  };

  const VIEW_CAPTION: Record<string, string> = {
    boxes:     "AI-detected damage regions with bounding boxes.",
    mask:      "Pixel-level SAM2 segmentation of each damaged region.",
    merged:    "Union of the VLM damage boxes and SAM2 regions (source-coloured).",
    heatmap:   "Severity heatmap — colour-coded panel schematic.",
    heatmap3d: "Interactive 3D model — rotate to inspect damaged panels.",
  };

  function ImageTabs() {
    if (!preview) return null;
    const tabs = [
      { key: "boxes"     as const, label: "Detections",          show: true },
      { key: "mask"      as const, label: "SAM2 Mask",           show: !!maskUrl && !maskFailed },
      { key: "merged"    as const, label: "Merged (VLM ∪ SAM2)", show: !!mergedUrl && !mergedFailed },
      { key: "heatmap"   as const, label: "Severity Heatmap",    show: detections.length > 0 },
      { key: "heatmap3d" as const, label: "3D View",             show: detections.length > 0 },
    ].filter((t) => t.show);
    const active = tabs.some((t) => t.key === imageView) ? imageView : "boxes";
    return (
      <div>
        {tabs.length > 1 && (
          <div style={{
            display: "inline-flex", background: "#f0f0eb", borderRadius: "10px",
            padding: "3px", marginBottom: "12px", gap: "2px",
          }}>
            {tabs.map((t) => (
              <button key={t.key}
                onClick={() => setInspectionState({ imageView: t.key })}
                style={{
                  padding: "6px 14px", borderRadius: "8px", border: "none", cursor: "pointer",
                  fontSize: "11px", fontWeight: 700,
                  background: active === t.key ? "#ffffff" : "transparent",
                  color: active === t.key ? "#0a0a0a" : "#888882",
                  boxShadow: active === t.key ? "0 1px 3px rgba(0,0,0,0.12)" : "none",
                }}>
                {t.label}
              </button>
            ))}
          </div>
        )}
        {active === "boxes" && <AnnotatedImage src={preview} detections={detections} />}
        {active === "heatmap" && <SeverityHeatmap detections={detections} />}
        {active === "heatmap3d" && <SeverityHeatmap3D detections={detections} />}
        {active === "mask" && maskUrl && (
          <img src={maskUrl} alt="SAM2 damage mask"
            onError={() => setInspectionState({ maskFailed: true })}
            style={overlayImgStyle} />
        )}
        {active === "merged" && mergedUrl && (
          <img src={mergedUrl} alt="Merged VLM ∪ SAM2 overlay"
            onError={() => setInspectionState({ mergedFailed: true })}
            style={overlayImgStyle} />
        )}
        {active !== "heatmap" && active !== "heatmap3d" && (
          <p style={{ fontSize: "10px", color: "#888882", marginTop: "8px" }}>
            {VIEW_CAPTION[active]}
          </p>
        )}
      </div>
    );
  }

  function StackedImages() {
    if (!preview) return null;
    const labelled = (title: string, node: React.ReactNode, caption: string) => (
      <div style={{ marginTop: "20px" }}>
        <div style={{ fontSize: "11px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "8px" }}>{title}</div>
        {node}
        <p style={{ fontSize: "10px", color: "#888882", marginTop: "6px" }}>{caption}</p>
      </div>
    );
    return (
      <div>
        <AnnotatedImage src={preview} detections={detections} />
        {maskUrl && !maskFailed && detections.length > 0 &&
          labelled("SAM2 Damage Mask",
            <img src={maskUrl} alt="SAM2 damage mask" onError={() => setInspectionState({ maskFailed: true })} style={overlayImgStyle} />,
            VIEW_CAPTION.mask)}
        {mergedUrl && !mergedFailed && detections.length > 0 &&
          labelled("Merged (VLM ∪ SAM2)",
            <img src={mergedUrl} alt="Merged overlay" onError={() => setInspectionState({ mergedFailed: true })} style={overlayImgStyle} />,
            VIEW_CAPTION.merged)}
        {detections.length > 0 && (
          <div style={{ marginTop: "20px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "8px" }}>Severity Heatmap</div>
            <SeverityHeatmap detections={detections} />
          </div>
        )}
      </div>
    );
  }

  // ── Multi-view: 2×2 grid of annotated images (one per uploaded view) ────────
  function MultiViewImageGrid() {
    const views = MULTI_VIEWS.filter((v) => multiPreviews[v]);
    if (!views.length) return null;
    const perViewDets = multiReport?.per_view_detections ?? {};
    return (
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
        {views.map((view) => {
          const src = multiPreviews[view]!;
          const dets: DetectionWithBBox[] = (perViewDets[view] ?? []).map((d: any, i: number) => ({
            index: d.index ?? i,
            bbox: d.bbox ?? [],
            damage: d.damage ?? "",
            part: d.part ?? "",
            severity: d.severity ?? "",
            confidence: d.confidence ?? 0,
          }));
          return (
            <div key={view}>
              <div style={{ fontSize: "10px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "6px" }}>
                {view} view · {dets.length} region{dets.length !== 1 ? "s" : ""}
              </div>
              <AnnotatedImage src={src} detections={dets} />
            </div>
          );
        })}
      </div>
    );
  }

  function DetectionView() {
    if (!preview) return null;

    // Heatmap views are self-contained — render full-width, no detection list alongside
    if (imageView === "heatmap" || imageView === "heatmap3d") {
      return <div><ImageTabs /></div>;
    }

    return (
      <div style={{ display: "grid", gridTemplateColumns: detections.length ? "1.6fr 1fr" : "1fr", gap: "20px", alignItems: "start" }}>
        <div>
          <ImageTabs />
          {detections.length > 0 && imageView === "boxes" && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", marginTop: "12px" }}>
              {Array.from(new Set(detections.map((d) => d.damage))).map((cls) => (
                <div key={cls} style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <span style={{ width: "12px", height: "12px", borderRadius: "3px", background: CLASS_COLORS[cls] ?? "#ef4444", display: "inline-block" }} />
                  <span style={{ fontSize: "11px", color: "#444440", textTransform: "capitalize" }}>{cls.replace(/_/g, " ")}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {detections.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "2px" }}>
              Detected damage ({detections.length})
            </div>
            {detections.map((d, i) => {
              const color = CLASS_COLORS[d.damage] ?? "#ef4444";
              return (
                <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: "10px", padding: "10px 12px", background: "#fafafa", borderRadius: "10px", border: "1px solid rgba(0,0,0,0.05)" }}>
                  <div style={{ width: "20px", height: "20px", borderRadius: "5px", background: color, color: "#fff", fontSize: "11px", fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    {d.index}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: "12px", fontWeight: 600, color: "#0a0a0a", textTransform: "capitalize" }}>
                      {d.damage.replace(/_/g, " ")} · {prettifyLabel(d.part)}
                    </div>
                    <div style={{ fontSize: "10px", color: "#888882", textTransform: "capitalize" }}>
                      {d.severity} · {Math.round(d.confidence * 100)}% confidence
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // ── Stepper ───────────────────────────────────────────────────────────────────
  const stepDefs: { key: Step; label: string; icon: React.ReactNode }[] = [
    { key: "select",  label: "Select Vehicle", icon: <Camera size={14} /> },
    { key: "upload",  label: "Upload Photo",   icon: <Upload size={14} /> },
    { key: "analyze", label: "AI Analysis",    icon: <Zap size={14} /> },
    { key: "report",  label: "Report",         icon: <FileText size={14} /> },
  ];
  const currentIndex = stepOrder.indexOf(step);

  // ── Background banner (shown when analysis is running but step ≠ analyze) ───
  const showBgBanner = analyzing && step !== "analyze";

  // Effective results/totals for the active mode (multi-view results are local,
  // single-view results live in the store).
  const activeResults = viewMode === "multi" ? multiResults : results;

  const uploadDisabled =
    (step === "upload" && viewMode === "single" && !file) ||
    (step === "upload" && viewMode === "multi" && MULTI_VIEWS.filter((v) => multiFiles[v]).length < 2);

  return (
    <div style={{ padding: "24px", display: "flex", flexDirection: "column", gap: "18px" }}>

      {/* Background analysis banner */}
      {showBgBanner && (
        <div style={{
          display: "flex", alignItems: "center", gap: "10px",
          padding: "10px 16px", background: "#fffbeb",
          border: "1px solid var(--accent)", borderRadius: "10px",
        }}>
          <div style={{
            width: "22px", height: "22px", background: "var(--accent)", borderRadius: "6px",
            display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
          }}>
            <Zap size={12} color="#0a0a0a" />
          </div>
          <span style={{ fontSize: "12px", fontWeight: 600, color: "#854d0e", flex: 1 }}>
            AI analysis running in the background — {Math.round(Math.min(progress, 99))}% complete
          </span>
          <button
            onClick={() => setInspectionState({ step: "analyze" })}
            style={{ padding: "5px 12px", background: "var(--accent)", border: "none", borderRadius: "6px", fontSize: "11px", fontWeight: 700, color: "#0a0a0a", cursor: "pointer" }}>
            View progress
          </button>
        </div>
      )}

      {/* Stepper */}
      <div style={{ background: "#ffffff", borderRadius: "12px", border: "1px solid rgba(0,0,0,0.06)", padding: "18px 24px", display: "flex", alignItems: "center" }}>
        {stepDefs.map((s, i) => {
          const done   = i < currentIndex;
          const active = s.key === step;
          return (
            <div key={s.key} style={{ display: "flex", alignItems: "center", flex: i < stepDefs.length - 1 ? "1" : "none" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", whiteSpace: "nowrap" }}>
                <div style={{
                  width: "30px", height: "30px", borderRadius: "50%", flexShrink: 0,
                  background: done ? "#0a0a0a" : active ? "var(--accent)" : "#f0f0eb",
                  display: "flex", alignItems: "center", justifyContent: "center",
                  color: done ? "var(--accent)" : active ? "#0a0a0a" : "#888882",
                }}>
                  {done ? <CheckCircle size={14} /> : s.icon}
                </div>
                <div>
                  <div style={{ fontSize: "9px", color: "#888882" }}>Step {i + 1}</div>
                  <div style={{ fontSize: "11px", fontWeight: active ? 600 : 400, color: active ? "#0a0a0a" : done ? "#0a0a0a" : "#888882" }}>{s.label}</div>
                </div>
              </div>
              {i < stepDefs.length - 1 && (
                <div style={{ flex: 1, height: "2px", background: done ? "var(--accent)" : "#f0f0eb", margin: "0 12px", minWidth: "20px" }} />
              )}
            </div>
          );
        })}
      </div>

      {/* Step content */}
      <div style={{ background: "#ffffff", borderRadius: "12px", border: "1px solid rgba(0,0,0,0.06)", padding: "28px" }}>

        {/* ── Step 1: Select Vehicle ── */}
        {step === "select" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#0a0a0a", marginBottom: "4px" }}>Select Vehicle for Inspection</h3>
            <p style={{ fontSize: "11px", color: "#888882", marginBottom: "20px" }}>Choose the vehicle you want to inspect</p>
            {vehicles.length === 0 && (
              <div style={{ padding: "32px", textAlign: "center", background: "#fafafa", borderRadius: "12px", border: "1px dashed rgba(0,0,0,0.12)" }}>
                <p style={{ fontSize: "13px", color: "#888882", marginBottom: "16px" }}>No vehicles registered yet.</p>
                <button onClick={() => onNavigate("register")}
                  style={{ padding: "10px 20px", background: "var(--accent)", color: "#0a0a0a", border: "none", borderRadius: "8px", fontSize: "13px", fontWeight: 700, cursor: "pointer" }}>
                  + Register a Vehicle
                </button>
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {vehicles.map((v) => {
                const sel = selectedVehicle?.id === v.id;
                return (
                  <button key={v.id}
                    onClick={() => setInspectionState({ selectedVehicle: v })}
                    style={{
                      display: "flex", alignItems: "center", gap: "14px", padding: "14px 16px",
                      background: sel ? "#fffbeb" : "#fafafa",
                      border: `1px solid ${sel ? "var(--accent)" : "rgba(0,0,0,0.06)"}`,
                      borderRadius: "10px", cursor: "pointer", textAlign: "left", width: "100%",
                    }}>
                    <div style={{ width: "40px", height: "40px", background: sel ? "var(--accent)" : "#f0f0eb", borderRadius: "10px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "11px", fontWeight: 800, color: sel ? "#0a0a0a" : "#888882", flexShrink: 0 }}>
                      {v.make.slice(0, 2).toUpperCase()}
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: "13px", fontWeight: 600, color: "#0a0a0a" }}>{v.year} {v.make} {v.model}</div>
                      <div style={{ fontSize: "11px", color: "#888882" }}>{v.licenseplate} · {v.registrationNumber}</div>
                    </div>
                    {sel && <CheckCircle size={18} color="var(--accent)" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* ── Step 2: Upload Photos ── */}
        {step === "upload" && (
          <div>
            <div style={{ marginBottom: "20px" }}>
              <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#0a0a0a" }}>
                Upload Photos — {selectedVehicle?.make} {selectedVehicle?.model}
              </h3>
              <p style={{ fontSize: "11px", color: "#888882", marginTop: "2px" }}>
                Upload 1 to 4 clear photos of the damaged area. JPG, PNG, WEBP up to 10MB.
                Adding more than one gives a consolidated multi-angle report.
              </p>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
              {MULTI_VIEWS.map((view, i) => {
                const prev = multiPreviews[view];
                return (
                  <div key={view}>
                    <div style={{ fontSize: "10px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "6px" }}>
                      Photo {i + 1}{i === 0 ? "" : " (optional)"}
                    </div>
                    {prev ? (
                      <div style={{ position: "relative" }}>
                        <img src={prev} alt={`Photo ${i + 1}`} style={{ width: "100%", height: "160px", objectFit: "cover", borderRadius: "10px", background: "#0a0a0a", display: "block" }} />
                        <button onClick={() => removeSlotFile(view)}
                          style={{ position: "absolute", top: "8px", right: "8px", width: "26px", height: "26px", background: "#0a0a0a", border: "none", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "#ffffff" }}>
                          <X size={13} />
                        </button>
                      </div>
                    ) : (
                      <button onClick={() => multiFileRefs.current[view]?.click()}
                        style={{ width: "100%", height: "160px", background: "#fafafa", border: "2px dashed rgba(0,0,0,0.15)", borderRadius: "10px", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "8px", color: "#888882" }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = "#f0f0eb")}
                        onMouseLeave={(e) => (e.currentTarget.style.background = "#fafafa")}>
                        <Camera size={22} color="#aaaaaa" />
                        <span style={{ fontSize: "11px", color: "#aaaaaa" }}>Add photo</span>
                      </button>
                    )}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      style={{ display: "none" }}
                      ref={(el) => { multiFileRefs.current[view] = el; }}
                      onChange={(e) => handleSlotFile(view, e)}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ── Step 3: AI Analysis ── */}
        {step === "analyze" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#0a0a0a", marginBottom: "4px" }}>AI Damage Analysis</h3>
            <p style={{ fontSize: "11px", color: "#888882", marginBottom: "20px" }}>
              The model scans the photo and marks each damaged region with a bounding box.
            </p>

            {/* Idle — not started yet */}
            {!(viewMode === "multi" ? multiAnalyzing : analyzing) && !(viewMode === "multi" ? analysisDone : analysisDone) && (
              <div style={{ textAlign: "center", padding: "20px 0" }}>
                {viewMode === "single" && preview && (
                  <img src={preview} alt="To analyze"
                    style={{ width: "100%", maxHeight: "380px", objectFit: "contain", background: "#0a0a0a", borderRadius: "12px", display: "block", marginBottom: "24px" }} />
                )}
                {(viewMode === "multi" ? multiError : error) && (
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", justifyContent: "center", maxWidth: "440px", margin: "0 auto 18px", padding: "10px 14px", background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: "8px" }}>
                    <AlertTriangle size={14} color="#b91c1c" />
                    <span style={{ fontSize: "11px", color: "#b91c1c", textAlign: "left" }}>{viewMode === "multi" ? multiError : error}</span>
                  </div>
                )}
                <button onClick={handleStartAnalysis} disabled={viewMode === "single" ? !file : MULTI_VIEWS.filter((v) => multiFiles[v]).length < 2}
                  style={{ padding: "13px 32px", background: (viewMode === "single" ? file : MULTI_VIEWS.filter((v) => multiFiles[v]).length >= 2) ? "var(--accent)" : "#e8e8e3", color: (viewMode === "single" ? file : MULTI_VIEWS.filter((v) => multiFiles[v]).length >= 2) ? "#0a0a0a" : "#888882", border: "none", borderRadius: "10px", fontSize: "14px", fontWeight: 700, cursor: (viewMode === "single" ? file : MULTI_VIEWS.filter((v) => multiFiles[v]).length >= 2) ? "pointer" : "not-allowed", display: "inline-flex", alignItems: "center", gap: "8px" }}>
                  <Zap size={16} /> Start AI Analysis
                </button>
              </div>
            )}

            {/* Analysing in progress */}
            {(viewMode === "multi" ? multiAnalyzing : analyzing) && (
              <div style={{ textAlign: "center", padding: "20px 0" }}>
                {viewMode === "single" && preview && (
                  <div style={{ position: "relative", marginBottom: "24px" }}>
                    <img src={preview} alt="Analyzing"
                      style={{ width: "100%", maxHeight: "380px", objectFit: "contain", background: "#0a0a0a", borderRadius: "12px", display: "block", opacity: 0.6 }} />
                    <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "10px" }}>
                      <div style={{ width: "60px", height: "60px", background: "var(--accent)", borderRadius: "18px", display: "flex", alignItems: "center", justifyContent: "center", animation: "pulse 1s infinite" }}>
                        <Zap size={26} color="#0a0a0a" />
                      </div>
                      <span style={{ fontSize: "13px", fontWeight: 700, color: "#ffffff", textShadow: "0 1px 4px rgba(0,0,0,0.6)" }}>Analysing damage…</span>
                    </div>
                  </div>
                )}
                <div style={{ maxWidth: "360px", margin: "0 auto" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                    <span style={{ fontSize: "11px", color: "#888882" }}>Progress</span>
                    <span style={{ fontSize: "11px", fontWeight: 600, color: "#0a0a0a" }}>{Math.round(Math.min(viewMode === "multi" ? multiProgress : progress, 100))}%</span>
                  </div>
                  <div style={{ background: "#f0f0eb", borderRadius: "4px", height: "8px", overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${Math.min(viewMode === "multi" ? multiProgress : progress, 100)}%`, background: "var(--accent)", borderRadius: "4px", transition: "width 0.4s ease" }} />
                  </div>
                  <p style={{ fontSize: "10px", color: "#aaaaaa", marginTop: "10px" }}>
                    You can navigate to other sections — the analysis keeps running in the background.
                  </p>
                </div>
              </div>
            )}

            {/* Analysis complete */}
            {analysisDone && (
              <div>
                {(() => {
                  const esc = approval === "ESCALATE_TO_HUMAN";
                  const ban = esc
                    ? { bg: "#fffbeb", border: "var(--accent)", fg: "#854d0e" }
                    : { bg: "#d1fae5", border: "#10b981", fg: "#065f46" };

                  // Extract escalation reasons from warnings (lines prefixed "ESCALATED:")
                  const escReasons = warnings
                    .filter((w) => w.startsWith("ESCALATED:"))
                    .map((w) => w.replace(/^ESCALATED:\s*/, ""));

                  // Human-readable labels for common reason patterns
                  const friendlyReason = (r: string) => {
                    if (r.includes("no damage") || r.includes("no items"))
                      return "No damage detected in either AI pass";
                    if (r.includes("exceeds threshold"))
                      return r.replace(/total_max\s+/, "Repair cost ");
                    if (r.includes("structural impact zone"))
                      return "Structural impact zone detected — collision damage suspected";
                    if (r.includes("severity contradiction"))
                      return "Conflicting severity readings across views";
                    if (r.includes("teardown"))
                      return "Physical teardown required to confirm internal damage";
                    if (r.includes("individually escalated"))
                      return r.replace(/view '(\w+)' was individually escalated.*/, "View $1 failed quality check");
                    return r;
                  };

                  return (
                    <div style={{ padding: "12px 16px", background: ban.bg, borderRadius: "10px", marginBottom: "20px", border: `1px solid ${ban.border}` }}>
                      <div style={{ display: "flex", alignItems: "flex-start", gap: "10px" }}>
                        {esc ? <AlertTriangle size={18} color="#d97706" style={{ flexShrink: 0, marginTop: "1px" }} /> : <CheckCircle size={18} color="#10b981" style={{ flexShrink: 0, marginTop: "1px" }} />}
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: "13px", fontWeight: 600, color: ban.fg }}>
                            {esc ? "Analysis complete — flagged for human review" : "Analysis complete — auto-approved"}
                          </div>
                          <div style={{ fontSize: "11px", color: ban.fg, marginTop: "2px" }}>
                            {viewMode === "multi"
                              ? `${multiResults.length} unique damage item${multiResults.length === 1 ? "" : "s"} across ${multiReport?.views_processed.length ?? 0} views`
                              : `${detections.length} damage ${detections.length === 1 ? "region" : "regions"} detected`}
                          </div>
                          {esc && escReasons.length > 0 && (
                            <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "4px" }}>
                              <div style={{ fontSize: "10px", fontWeight: 700, color: "#92400e", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                                Why it was escalated
                              </div>
                              {escReasons.map((r, i) => (
                                <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: "6px" }}>
                                  <span style={{ fontSize: "11px", color: "#92400e", flexShrink: 0 }}>•</span>
                                  <span style={{ fontSize: "11px", color: "#92400e" }}>{friendlyReason(r)}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {viewMode === "multi" ? (
                  multiResults.length === 0 ? (
                    <div style={{ textAlign: "center", padding: "20px", fontSize: "12px", color: "#888882" }}>
                      No visible damage was detected across the uploaded views.
                    </div>
                  ) : (
                    <MultiViewImageGrid />
                  )
                ) : detections.length === 0 && results.length === 0 ? (
                  <div>
                    {preview && <AnnotatedImage src={preview} detections={[]} />}
                    <div style={{ textAlign: "center", padding: "20px", fontSize: "12px", color: "#888882" }}>
                      No visible damage was detected in this photo.
                    </div>
                  </div>
                ) : (
                  <DetectionView />
                )}

                {warnings.length > 0 && (
                  <div style={{ marginTop: "16px", padding: "10px 14px", background: "#fff7ed", border: "1px solid #fed7aa", borderRadius: "8px" }}>
                    <div style={{ fontSize: "11px", fontWeight: 600, color: "#9a3412", marginBottom: "4px" }}>Pipeline notes</div>
                    {warnings.map((w, i) => (
                      <div key={i} style={{ fontSize: "10px", color: "#9a3412" }}>• {w}</div>
                    ))}
                  </div>
                )}

                <div style={{ marginTop: "16px", padding: "12px 16px", background: "#fffbeb", border: "1px solid var(--accent)", borderRadius: "8px" }}>
                  <div style={{ fontSize: "11px", fontWeight: 600, color: "#0a0a0a", marginBottom: "2px" }}>Estimated Total Repair Cost</div>
                  <div style={{ fontSize: "22px", fontWeight: 800, color: "#0a0a0a" }}>{formatCostRange(totalMin, totalMax)}</div>
                  <div style={{ fontSize: "10px", color: "#888882" }}>
                    Computed from COST_DB as of {new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" })}
                  </div>
                </div>

                {/* TEMP: human review to collect GEPA ground truth (shown when escalated). */}
                {viewMode === "single" && reviewSessionId && (
                  <ReviewPanel sessionId={reviewSessionId} initialFindings={reviewFindings} />
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Step 4: Report ── */}
        {step === "report" && (
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "20px" }}>
              <div>
                <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#0a0a0a", marginBottom: "2px" }}>Inspection Report Generated</h3>
                <p style={{ fontSize: "11px", color: "#888882" }}>{selectedVehicle?.year} {selectedVehicle?.make} {selectedVehicle?.model}</p>
              </div>
            </div>

            <div style={{ background: "#fafafa", borderRadius: "10px", padding: "24px", border: "1px solid rgba(0,0,0,0.06)" }}>
              <div style={{ textAlign: "center", marginBottom: "20px" }}>
                <div style={{ fontSize: "10px", fontWeight: 700, color: "var(--accent)", letterSpacing: "0.1em", marginBottom: "6px" }}>VEHICLE DAMAGE ASSESSMENT REPORT</div>
                <h2 style={{ fontSize: "18px", fontWeight: 800, color: "#0a0a0a", marginBottom: "4px" }}>
                  {selectedVehicle?.year} {selectedVehicle?.make} {selectedVehicle?.model}
                </h2>
                <p style={{ fontSize: "11px", color: "#888882" }}>
                  Generated {new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
                  {(() => {
                    const scored = activeResults.filter((r) => r.confidence > 0);
                    if (!scored.length) return null;
                    const avg = Math.round(scored.reduce((s, r) => s + r.confidence, 0) / scored.length);
                    return ` | AI Confidence: ${avg}%`;
                  })()}
                </p>
              </div>

              <div style={{ marginBottom: "20px" }}>
                {viewMode === "multi" ? <MultiViewImageGrid /> : preview ? <StackedImages /> : null}
              </div>

              <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "16px" }}>
                <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>Executive Summary</h4>
                <p style={{ fontSize: "12px", color: "#444440", lineHeight: 1.75 }}>
                  This report presents an AI-assisted damage assessment for a {selectedVehicle?.year} {selectedVehicle?.make} {selectedVehicle?.model}.
                  {" "}{activeResults.length} damaged component{activeResults.length === 1 ? " was" : "s were"} identified, with an estimated total repair cost of <strong>{formatCostRange(totalMin, totalMax)}</strong>.
                  {" "}The claim was {approval === "ESCALATE_TO_HUMAN" ? "flagged for human review" : "auto-approved"} by the assessment pipeline.
                </p>

                {/* ── Detailed damage narrative — exterior findings, the internal
                       cascade they imply, and the repair/replace reasoning. ── */}
                {(() => {
                  const verb = (d?: string) =>
                    d === "replace" ? "requires replacement" : d === "repair" ? "can be repaired" : "needs assessment";

                  // Exterior findings, worst severity first.
                  const sevRank: Record<string, number> = { Severe: 3, Moderate: 2, Minor: 1 };
                  const exterior = [...activeResults].sort(
                    (a, b) => (sevRank[b.severity] ?? 0) - (sevRank[a.severity] ?? 0),
                  );

                  if (exterior.length === 0 && internalInferences.length === 0) return null;

                  return (
                    <div style={{ marginTop: "14px", display: "flex", flexDirection: "column", gap: "12px" }}>
                      {/* Exterior damage explanation */}
                      {exterior.length > 0 && (
                        <div>
                          <div style={{ fontSize: "11px", fontWeight: 700, color: "#0a0a0a", marginBottom: "6px" }}>
                            Exterior Damage
                          </div>
                          <ul style={{ margin: 0, paddingLeft: "18px", display: "flex", flexDirection: "column", gap: "5px" }}>
                            {exterior.map((r, i) => (
                              <li key={i} style={{ fontSize: "12px", color: "#444440", lineHeight: 1.6 }}>
                                The <strong>{r.area}</strong> shows {r.severity.toLowerCase()} {r.damage.toLowerCase().replace(new RegExp(`^${r.severity.toLowerCase()}\\s+`), "")}
                                {" "}and <strong>{verb(r.decision)}</strong> (est. {formatCostRange(r.costMin, r.costMax)}).
                                {r.decisionReason ? ` ${r.decisionReason}` : ""}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* Internal cascade explanation — the "why" of hidden damage */}
                      {internalInferences.length > 0 && (
                        <div>
                          <div style={{ fontSize: "11px", fontWeight: 700, color: "#0a0a0a", marginBottom: "6px" }}>
                            Likely Internal Damage & Why
                          </div>
                          <ul style={{ margin: 0, paddingLeft: "18px", display: "flex", flexDirection: "column", gap: "8px" }}>
                            {internalInferences.map((inf, i) => {
                              const comps = inf.costed_components ?? [];
                              const compNames = (comps.length > 0
                                ? comps.map((c) => prettifyLabel(c.component))
                                : (inf.likely_internal ?? []).map(prettifyLabel));
                              const replaceComps = comps.filter((c) => c.decision === "replace").map((c) => prettifyLabel(c.component));
                              return (
                                <li key={i} style={{ fontSize: "12px", color: "#444440", lineHeight: 1.6 }}>
                                  Because the <strong>{prettifyLabel(inf.exterior_part)}</strong> sustained {inf.exterior_severity} impact
                                  {" "}(impact score {Math.round(inf.impact_score * 100)}%), the force likely carried through to hidden components behind it:
                                  {" "}<strong>{compNames.join(", ")}</strong>.
                                  {replaceComps.length > 0 && (
                                    <> {replaceComps.length === 1 ? "This part" : "These parts"} ({replaceComps.join(", ")}) would most likely need <strong>replacement</strong>.</>
                                  )}
                                  {(inf.expected_max ?? 0) > 0 && (
                                    <> Risk-adjusted internal cost: {formatCostRange(inf.expected_min, inf.expected_max)}.</>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                          <p style={{ fontSize: "10px", color: "#888882", marginTop: "8px", lineHeight: 1.5 }}>
                            Internal damage cannot be confirmed from photos (it is a 3D force-propagation problem) — these are
                            probability-weighted estimates, not asserted costs.{" "}
                            {teardownRequired && <strong style={{ color: "#a33" }}>A physical teardown is required to confirm structural components.</strong>}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px" }}>
                  <div style={{ padding: "5px 10px", background: approval === "ESCALATE_TO_HUMAN" ? "#fffbeb" : "#fafafa", borderRadius: "6px", border: `1px solid ${approval === "ESCALATE_TO_HUMAN" ? "var(--accent)" : "rgba(0,0,0,0.06)"}` }}>
                    <span style={{ fontSize: "10px", color: "#888882" }}>Decision: </span>
                    <span style={{ fontSize: "10px", fontWeight: 700, color: approval === "ESCALATE_TO_HUMAN" ? "#854d0e" : "#065f46" }}>
                      {approval === "ESCALATE_TO_HUMAN" ? "Escalated to human review" : approval === "AUTO_APPROVED" ? "Auto-approved" : approval || "Unknown"}
                    </span>
                  </div>
                  {approval === "ESCALATE_TO_HUMAN" && warnings.filter((w) => w.startsWith("ESCALATED:")).length > 0 && (
                    <div style={{ width: "100%", marginTop: "4px", padding: "8px 10px", background: "#fffbeb", borderRadius: "6px", border: "1px solid var(--accent)" }}>
                      <div style={{ fontSize: "10px", fontWeight: 700, color: "#92400e", marginBottom: "4px" }}>Escalation reason</div>
                      {warnings.filter((w) => w.startsWith("ESCALATED:")).map((w, i) => (
                        <div key={i} style={{ fontSize: "10px", color: "#92400e" }}>• {w.replace(/^ESCALATED:\s*/, "")}</div>
                      ))}
                    </div>
                  )}
                  {(() => {
                    const scored = activeResults.filter((r) => r.confidence > 0);
                    if (!scored.length) return null;
                    const avg = Math.round(scored.reduce((s, r) => s + r.confidence, 0) / scored.length);
                    return (
                      <div style={{ padding: "5px 10px", background: "#fafafa", borderRadius: "6px", border: "1px solid rgba(0,0,0,0.06)" }}>
                        <span style={{ fontSize: "10px", color: "#888882" }}>Avg AI confidence: </span>
                        <span style={{ fontSize: "10px", fontWeight: 700, color: "#0a0a0a" }}>{avg}%</span>
                      </div>
                    );
                  })()}
                  {viewMode === "multi" && multiReport && (
                    <>
                      <div style={{ padding: "5px 10px", background: "#fafafa", borderRadius: "6px", border: "1px solid rgba(0,0,0,0.06)" }}>
                        <span style={{ fontSize: "10px", color: "#888882" }}>Views processed: </span>
                        <span style={{ fontSize: "10px", fontWeight: 700, color: "#0a0a0a" }}>{multiReport.views_processed.join(", ")}</span>
                      </div>
                      <div style={{ padding: "5px 10px", background: "#fafafa", borderRadius: "6px", border: "1px solid rgba(0,0,0,0.06)" }}>
                        <span style={{ fontSize: "10px", color: "#888882" }}>Inference time: </span>
                        <span style={{ fontSize: "10px", fontWeight: 700, color: "#0a0a0a" }}>{multiReport.total_inference_s.toFixed(1)}s</span>
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "14px", marginTop: "14px" }}>
                <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>Damage Findings</h4>
                {activeResults.length === 0 ? (
                  <p style={{ fontSize: "11px", color: "#888882" }}>No damage findings recorded.</p>
                ) : (
                  activeResults.map((r, i) => (
                    <div key={`${r.area}-${i}`} style={{ marginBottom: "8px", padding: "8px 10px", background: "#fafafa", borderRadius: "8px", border: "1px solid rgba(0,0,0,0.05)" }}>
                      <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                        <span style={{ fontSize: "11px", fontWeight: 600, color: "#0a0a0a", minWidth: "120px" }}>{r.area}</span>
                        <span style={{ fontSize: "11px", color: "#666660", flex: 1 }}>{r.damage} ({formatCostRange(r.costMin, r.costMax)})</span>
                        {r.confidence > 0 && (
                          <span style={{ fontSize: "10px", color: "#888882" }}>{r.confidence}% confidence</span>
                        )}
                        <DecisionBadge decision={r.decision} />
                        <span style={{ fontSize: "10px", fontWeight: 700, color: r.severity === "Severe" ? "#b91c1c" : r.severity === "Moderate" ? "#c2410c" : "#854d0e" }}>{r.severity}</span>
                      </div>
                      {r.decisionReason && (
                        <div style={{ fontSize: "10px", color: "#888882", marginTop: "4px", paddingLeft: "130px" }}>{r.decisionReason}</div>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Multi-view specific sections */}
              {multiReport && multiReport.impact_zones.length > 0 && (
                <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "14px", marginTop: "14px" }}>
                  <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>Impact Zones</h4>
                  {multiReport.impact_zones.map((z, i) => (
                    <div key={i} style={{ display: "flex", gap: "10px", marginBottom: "8px", padding: "10px 12px", background: z.zone_severity === "structural" ? "#fff1f2" : "#fafafa", borderRadius: "8px", border: `1px solid ${z.zone_severity === "structural" ? "#fca5a5" : "rgba(0,0,0,0.05)"}` }}>
                      <span style={{ fontSize: "11px", fontWeight: 700, color: z.zone_severity === "structural" ? "#b91c1c" : "#0a0a0a", minWidth: "100px" }}>{prettifyLabel(z.epicenter)}</span>
                      <span style={{ fontSize: "11px", color: "#666660", flex: 1 }}>
                        + {z.connected_damage.map(prettifyLabel).join(", ")}
                      </span>
                      <span style={{ fontSize: "10px", fontWeight: 700, color: z.zone_severity === "structural" ? "#b91c1c" : "#c2410c", textTransform: "uppercase" }}>{z.zone_severity}</span>
                    </div>
                  ))}
                </div>
              )}

              {multiReport && multiReport.contradictions.length > 0 && (
                <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "14px", marginTop: "14px" }}>
                  <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>Severity Contradictions</h4>
                  <p style={{ fontSize: "10px", color: "#888882", marginBottom: "8px" }}>Same damage reported at conflicting severities from different views — human review recommended.</p>
                  {multiReport.contradictions.map((c, i) => (
                    <div key={i} style={{ marginBottom: "8px", padding: "10px 12px", background: "#fffbeb", borderRadius: "8px", border: "1px solid var(--accent)" }}>
                      <div style={{ fontSize: "11px", fontWeight: 700, color: "#0a0a0a", marginBottom: "4px" }}>{prettifyLabel(c.part)}</div>
                      <div style={{ fontSize: "10px", color: "#666660" }}>{c.reason}</div>
                    </div>
                  ))}
                </div>
              )}

              {multiReport && (
                <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "14px", marginTop: "14px" }}>
                  <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>View Corroboration</h4>
                  <p style={{ fontSize: "10px", color: "#888882", marginBottom: "8px" }}>How many views confirmed each damaged part (1.0 = all views agree).</p>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                    {Object.entries(multiReport.corroboration_map).map(([part, score]) => (
                      <div key={part} style={{ padding: "5px 10px", background: score >= 0.75 ? "#d1fae5" : score >= 0.5 ? "#fffbeb" : "#fafafa", borderRadius: "6px", border: `1px solid ${score >= 0.75 ? "#6ee7b7" : score >= 0.5 ? "var(--accent)" : "rgba(0,0,0,0.06)"}` }}>
                        <span style={{ fontSize: "10px", fontWeight: 600, color: "#0a0a0a" }}>{prettifyLabel(part)}</span>
                        <span style={{ fontSize: "10px", color: "#888882", marginLeft: "6px" }}>{Math.round(score * 100)}%</span>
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

              {warnings.length > 0 && (
                <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "14px", marginTop: "14px" }}>
                  <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>Pipeline Notes</h4>
                  <div style={{ padding: "10px 14px", background: "#fff7ed", border: "1px solid #fed7aa", borderRadius: "8px" }}>
                    {warnings.map((w, i) => (
                      <div key={i} style={{ fontSize: "10px", color: "#9a3412" }}>• {w}</div>
                    ))}
                  </div>
                </div>
              )}

              {teardownRequired && (
                <div style={{ marginTop: "14px", padding: "10px 12px", background: "#fdf2f2", border: "1px solid #e8c4c4", borderRadius: "6px" }}>
                  <span style={{ fontSize: "11px", fontWeight: 700, color: "#a33" }}>⚠ Physical teardown required</span>
                  <p style={{ fontSize: "10px", color: "#a33", marginTop: "2px" }}>High-confidence structural internal damage inferred — cannot be confirmed from the photo. Routed to an adjuster for physical inspection.</p>
                </div>
              )}

              {internalInferences.length > 0 && (
                <div style={{ paddingTop: "10px", marginTop: "6px" }}>
                  <p style={{ fontSize: "10px", color: "#888882" }}>
                    Hidden-damage source panels (impact score): {internalInferences.map((inf) =>
                      `${prettifyLabel(inf.exterior_part)} ${Math.round(inf.impact_score * 100)}`).join(" · ")}.
                    {" "}Risk-adjusted internal {formatCostRange(internalExpectedMin, internalExpectedMax)}.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Nav */}
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <button
          onClick={() => {
            if (currentIndex > 0) setInspectionState({ step: stepOrder[currentIndex - 1] });
            else onNavigate("dashboard");
          }}
          style={{ padding: "10px 20px", background: "#f5f5f0", color: "#444440", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 500, cursor: "pointer" }}>
          {currentIndex === 0 ? "Cancel" : "Back"}
        </button>

        {step === "report" ? (
          <button
            onClick={() => onNavigate("reports")}
            style={{ padding: "10px 22px", background: "#0a0a0a", color: "var(--accent)", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", gap: "6px" }}
          >
            <FileText size={13} /> View in Reports
          </button>
        ) : step === "analyze" && !analysisDone ? (
          // No button here — the centered "Start AI Analysis" handles this step.
          <span />
        ) : (
          <button
            onClick={() => {
              if (step === "select" && selectedVehicle) setInspectionState({ step: "upload" });
              else if (step === "upload" && !uploadDisabled) setInspectionState({ step: "analyze" });
              else if (step === "analyze" && analysisDone) setInspectionState({ step: "report" });
            }}
            disabled={(step === "select" && !selectedVehicle) || uploadDisabled}
            style={{
              padding: "10px 22px",
              background: (step === "select" && !selectedVehicle) || uploadDisabled ? "#e8e8e3" : "var(--accent)",
              color:      (step === "select" && !selectedVehicle) || uploadDisabled ? "#888882" : "#0a0a0a",
              border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700,
              cursor: (step === "select" && !selectedVehicle) || uploadDisabled ? "not-allowed" : "pointer",
              display: "flex", alignItems: "center", gap: "6px",
            }}>
            Continue <ChevronRight size={13} />
          </button>
        )}
      </div>
    </div>
  );
}
