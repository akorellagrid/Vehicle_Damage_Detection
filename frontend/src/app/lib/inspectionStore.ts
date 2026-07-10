/**
 * Persistent inspection analysis state.
 *
 * Lives at module level so it survives InspectionPage unmounts — e.g. when the
 * user navigates to Reports while the AI job is still polling.  The fetch in
 * assessDamage() already runs in the background; this store just gives the
 * results somewhere to land and notifies any subscribed component when they do.
 */

import type { VehicleRegistration } from "../types/vehicle";
import {
  assessDamage,
  unwrapReport,
  getSessionId,
  prettifyLabel,
  capitalize,
  jobMaskedImageUrl,
  jobMergedImageUrl,
  type DetectionWithBBox,
  type FinalDamageReport,
  type DamagePartEntry,
  type InternalDamageInference,
  type MultiViewDamageReport,
  type IncidentAssessment,
} from "./api";
import {
  saveClaim,
  makeThumbnail,
  makeRemoteThumbnail,
  newClaimId,
  statusFromApproval,
  type ClaimFinding,
} from "./claimsStore";
import { toast } from "./toast";

export type { ClaimFinding as DisplayResult };
export type InspectionStep = "select" | "upload" | "analyze" | "report";
export type ImageView = "boxes" | "mask" | "merged" | "heatmap" | "heatmap3d" | "crops";

export interface UploadPhoto {
  id: string;
  side: string;       // "Front" | "Rear" | "Left" | "Right"
  file: File;
  preview: string;
}
export const MAX_PHOTOS = 4;

export interface InspectionState {
  step: InspectionStep;
  selectedVehicle: VehicleRegistration | null;
  photos: UploadPhoto[];
  file: File | null;       // primary photo (photos[0]) — drives the analysis pipeline
  preview: string | null;
  analyzing: boolean;
  analysisDone: boolean;
  progress: number;
  results: ClaimFinding[];
  detections: DetectionWithBBox[];
  // Multi-view (2+ named-side photos) — kept in the store so a running multi
  // analysis and its results survive navigating away from the Inspection page.
  multiReport: MultiViewDamageReport | null;
  multiResults: DisplayResult[];
  savedClaimId: string | null;   // claim row this assessment was saved as (for re-saving user adjustments)
  maskUrl: string | null;
  maskFailed: boolean;
  mergedUrl: string | null;
  mergedFailed: boolean;
  imageView: ImageView;
  totalMin: number;
  totalMax: number;
  approval: string;
  warnings: string[];
  error: string | null;
  jobId: string | null;
  // Hidden (internal) damage inference + its risk-adjusted totals (probabilistic).
  internalInferences: InternalDamageInference[];
  internalExpectedMin: number;
  internalExpectedMax: number;
  teardownRequired: boolean;
  // Claimant incident description (story verification) + the resulting assessment.
  incidentDescription: string;
  incidentAssessment: IncidentAssessment | null;
  // Stage-0 corner-view classification (single-image).
  view: string;
  viewConfidence: number;
  // TEMP human-review (GEPA ground-truth collection): set when a job escalates.
  reviewSessionId: string | null;
  reviewFindings: DamagePartEntry[];
  // Live log lines streamed from the backend while the pipeline is running.
  logLines: string[];
  // Upload-integrity hard-stop (not a vehicle / wrong vehicle / duplicate views).
  // When true, the UI shows ONLY the reason + a re-upload prompt.
  intakeFailed: boolean;
  intakeFailureReason: string | null;
}

const DEFAULT: InspectionState = {
  step: "upload",
  selectedVehicle: null,
  photos: [],
  file: null,
  preview: null,
  analyzing: false,
  analysisDone: false,
  progress: 0,
  results: [],
  detections: [],
  multiReport: null,
  multiResults: [],
  savedClaimId: null,
  maskUrl: null,
  maskFailed: false,
  mergedUrl: null,
  mergedFailed: false,
  imageView: "boxes",
  totalMin: 0,
  totalMax: 0,
  approval: "",
  warnings: [],
  error: null,
  jobId: null,
  internalInferences: [],
  internalExpectedMin: 0,
  internalExpectedMax: 0,
  teardownRequired: false,
  incidentDescription: "",
  incidentAssessment: null,
  view: "ambiguous",
  viewConfidence: 0,
  reviewSessionId: null,
  reviewFindings: [],
  logLines: [],
  intakeFailed: false,
  intakeFailureReason: null,
};

let _state: InspectionState = { ...DEFAULT };
const _listeners = new Set<() => void>();

export function getInspectionState(): InspectionState {
  return _state;
}

export function setInspectionState(patch: Partial<InspectionState>): void {
  _state = { ..._state, ...patch };
  _listeners.forEach((l) => l());
}

export function subscribeInspection(cb: () => void): () => void {
  _listeners.add(cb);
  return () => _listeners.delete(cb);
}

/** Add or replace a photo for a named side. Keeps file/preview synced to the primary. */
export function addPhoto(side: string, file: File): void {
  const photos = _state.photos.slice();
  const preview = URL.createObjectURL(file);
  const id = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`);
  const idx = photos.findIndex((p) => p.side === side);
  if (idx >= 0) {
    URL.revokeObjectURL(photos[idx].preview);
    photos[idx] = { id, side, file, preview };
  } else {
    if (photos.length >= MAX_PHOTOS) { URL.revokeObjectURL(preview); return; }
    photos.push({ id, side, file, preview });
  }
  syncPhotos(photos);
}

/** Remove a photo by id. */
export function removePhoto(id: string): void {
  const photos = _state.photos.filter((p) => {
    if (p.id === id) { URL.revokeObjectURL(p.preview); return false; }
    return true;
  });
  syncPhotos(photos);
}

function syncPhotos(photos: UploadPhoto[]): void {
  const primary = photos[0] ?? null;
  setInspectionState({
    photos,
    file: primary?.file ?? null,
    preview: primary?.preview ?? null,
    // a change to the photo set invalidates any previous analysis
    analysisDone: false,
    results: [],
    detections: [],
    maskUrl: null,
    maskFailed: false,
    mergedUrl: null,
    mergedFailed: false,
    imageView: "boxes",
    error: null,
    jobId: null,
    internalInferences: [],
    internalExpectedMin: 0,
    internalExpectedMax: 0,
    teardownRequired: false,
    reviewSessionId: null,
    reviewFindings: [],
  });
}

export function clearInspectionFile(): void {
  _state.photos.forEach((p) => URL.revokeObjectURL(p.preview));
  setInspectionState({
    photos: [],
    file: null,
    preview: null,
    analysisDone: false,
    results: [],
    detections: [],
    maskUrl: null,
    maskFailed: false,
    mergedUrl: null,
    mergedFailed: false,
    imageView: "boxes",
    error: null,
    jobId: null,
    internalInferences: [],
    internalExpectedMin: 0,
    internalExpectedMax: 0,
    teardownRequired: false,
    reviewSessionId: null,
    reviewFindings: [],
  });
}

export function resetInspection(vehicle: import("../types/vehicle").VehicleRegistration | null = null): void {
  _state.photos.forEach((p) => URL.revokeObjectURL(p.preview));
  _state = {
    ...DEFAULT,
    selectedVehicle: vehicle,
    step: vehicle ? "upload" : "select",
  };
  _listeners.forEach((l) => l());
}

// ── Pure helpers (moved here so runAnalysis can use them) ─────────────────────

function mapReport(report: FinalDamageReport): ClaimFinding[] {
  // Entries are PART-LEVEL — confidence = max detection confidence for that part.
  const confOf = (part: string): number => {
    const confs = report.detections_with_bbox
      .filter((d) => d.part === part)
      .map((d) => d.confidence);
    return confs.length ? Math.round(Math.max(...confs) * 100) : 0;
  };
  return report.damage_part_map.map((d) => ({
    area: prettifyLabel(d.part),
    damage: `${capitalize(d.severity)} ${d.damage.replace(/_/g, " ")}`,
    severity: capitalize(d.severity),
    confidence: confOf(d.part),
    costMin: d.cost_min,
    costMax: d.cost_max,
    decision: d.decision,
    decisionReason: d.decision_reason,
    breakdown: d.breakdown,
  }));
}

function refineBoxes(report: FinalDamageReport): DetectionWithBBox[] {
  const dets = report.detections_with_bbox ?? [];
  const sam2 = (report.merged_detections ?? []).filter(
    (m: any) => m?.source === "sam2" && Array.isArray(m.bbox),
  ) as any[];
  if (!sam2.length) return dets;
  const iou = (a: number[], b: number[]) => {
    const x1 = Math.max(a[0], b[0]);
    const y1 = Math.max(a[1], b[1]);
    const x2 = Math.min(a[2], b[2]);
    const y2 = Math.min(a[3], b[3]);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    if (inter <= 0) return 0;
    const areaA = (a[2] - a[0]) * (a[3] - a[1]);
    const areaB = (b[2] - b[0]) * (b[3] - b[1]);
    return inter / (areaA + areaB - inter);
  };
  return dets.map((d) => {
    let best: number[] | null = null;
    let bestIou = 0.1;
    for (const s of sam2) {
      const o = iou(d.bbox, s.bbox);
      if (o > bestIou) { bestIou = o; best = s.bbox; }
    }
    return best ? { ...d, bbox: best } : d;
  });
}

// ── The analysis job — runs independently of any component ───────────────────

export async function runAnalysis(
  file: File,
  selectedVehicle: VehicleRegistration | null,
): Promise<void> {
  setInspectionState({
    error: null,
    analyzing: true,
    analysisDone: false,
    progress: 8,
    results: [],
    detections: [],
    maskUrl: null,
    maskFailed: false,
    mergedUrl: null,
    mergedFailed: false,
    imageView: "boxes",
    warnings: [],
    jobId: null,
    internalInferences: [],
    teardownRequired: false,
    incidentAssessment: null,
    reviewSessionId: null,
    reviewFindings: [],
    logLines: [],
  });

  // Smooth indeterminate progress bar while the VLM job is polling.
  const ticker = setInterval(() => {
    const cur = getInspectionState().progress;
    setInspectionState({ progress: cur < 90 ? cur + Math.random() * 6 : cur });
  }, 1200);

  const thisClaimId = newClaimId();
  let capturedMaskUrl = "";
  let capturedMergedUrl = "";

  try {
    const raw = await assessDamage(file, {
      vehicleId: selectedVehicle?.id,
      claimId: thisClaimId,
      incidentDescription: getInspectionState().incidentDescription,
      onJobStart: (jobId) => {
        capturedMaskUrl = jobMaskedImageUrl(jobId);
        capturedMergedUrl = jobMergedImageUrl(jobId);
        setInspectionState({ maskUrl: capturedMaskUrl, mergedUrl: capturedMergedUrl, jobId });
      },
      onLogUpdate: (lines) => setInspectionState({ logLines: lines }),
    });
    const report = unwrapReport(raw);
    const findings = mapReport(report);
    const boxes = refineBoxes(report);

    // If the job escalated to human review, expose the session for the ReviewPanel.
    const sessionId = getSessionId(raw);

    // Result is ready — stop the progress bar NOW, before the (slower)
    // background thumbnail + claim save below. Otherwise the bar keeps moving
    // even though detections are already on screen.
    clearInterval(ticker);
    setInspectionState({
      results: findings,
      detections: boxes,
      warnings: report.warnings ?? [],
      totalMin: report.total_min,
      totalMax: report.total_max,
      internalInferences: report.internal_damage_inferences ?? [],
      internalExpectedMin: report.internal_expected_min ?? 0,
      internalExpectedMax: report.internal_expected_max ?? 0,
      teardownRequired: report.physical_teardown_required ?? false,
      reviewSessionId: sessionId,
      reviewFindings: report.damage_part_map,
      approval: report.approval_decision,
      incidentAssessment: report.incident_assessment ?? null,
      view: report.view ?? "ambiguous",
      viewConfidence: report.view_confidence ?? 0,
      intakeFailed: report.intake_failed ?? false,
      intakeFailureReason: report.intake_failure_reason ?? null,
      progress: 100,
      analysisDone: true,
      analyzing: false,
      savedClaimId: thisClaimId,
    });

    toast(
      boxes.length
        ? `Analysis complete — ${boxes.length} ${boxes.length === 1 ? "region" : "regions"} detected`
        : "Analysis complete — no damage detected",
    );

    // Save claim in the background — never block the UI. Skip entirely on an
    // upload-integrity rejection (wrong/no vehicle): there's no valid damage
    // assessment to record, and persisting it would create a bogus claim row.
    if (report.intake_failed) return;
    try {
      const thumb = await makeThumbnail(file);
      const [maskThumb, mergedThumb] = boxes.length
        ? await Promise.all([
            capturedMaskUrl ? makeRemoteThumbnail(capturedMaskUrl) : Promise.resolve(null),
            capturedMergedUrl ? makeRemoteThumbnail(capturedMergedUrl) : Promise.resolve(null),
          ])
        : [null, null];
      saveClaim({
        id: thisClaimId,
        createdAt: new Date().toISOString(),
        vehicle: selectedVehicle
          ? `${selectedVehicle.year} ${selectedVehicle.make} ${selectedVehicle.model}`
          : "Unregistered vehicle",
        vehicleId: selectedVehicle?.id,
        thumbnail: thumb.dataUrl,
        maskThumbnail: maskThumb ?? undefined,
        mergedThumbnail: mergedThumb ?? undefined,
        imgW: thumb.w,
        imgH: thumb.h,
        detections: boxes.map((d) => ({
          index: d.index,
          bbox: d.bbox,
          damage: d.damage,
          part: d.part,
          severity: d.severity,
          confidence: d.confidence,
        })),
        findings,
        totalMin: report.total_min,
        totalMax: report.total_max,
        approval: report.approval_decision,
        status: statusFromApproval(report.approval_decision, boxes.length),
        inferenceS: report.total_inference_s,
        jobId: getInspectionState().jobId ?? undefined,
        internalInferences: report.internal_damage_inferences ?? [],
        internalExpectedMin: report.internal_expected_min ?? 0,
        internalExpectedMax: report.internal_expected_max ?? 0,
        teardownRequired: report.physical_teardown_required ?? false,
        warnings: report.warnings ?? [],
      });
    } catch (saveErr) {
      console.warn("Could not save claim:", saveErr);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Could not reach the AI backend. Is it running on the configured URL?";
    setInspectionState({ error: msg });
    toast("Analysis failed — " + msg, "error");
  } finally {
    clearInterval(ticker);
    setInspectionState({ analyzing: false });
  }
}
