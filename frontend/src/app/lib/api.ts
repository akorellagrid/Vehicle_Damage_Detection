// API client for the vehicle damage assessment backend (backend/app.py).
// Base URL is configurable via VITE_API_URL; defaults to the local FastAPI port.
// The backend enables permissive CORS, so the browser can call it directly.

import { formatMoney } from "./currency";
import { getToken } from "./dataApi";

export const API_BASE_URL: string =
  (import.meta as any).env?.VITE_API_URL?.replace(/\/$/, "") || "http://localhost:8000";

// ── Response contracts — mirror pipeline/schema.py ────────────────────────────

export interface CostBreakdown {
  parts_price: number;
  body_labor_hours: number;
  body_labor_cost: number;
  refinish_hours: number;
  paint_labor_cost: number;
  paint_material: number;
  labor_type: string; // body | mechanical | frame | glass | electrical
  difficulty_mult: number;
}

export interface DamagePartEntry {
  damage: string; // summary of damage classes on the part (e.g. "crumpled + dent")
  part: string; // front_bumper, hood, left_headlight, …
  severity: string; // max severity across the part's damages
  damages?: string[]; // all distinct damage classes on this part
  cost_min: number; // INR
  cost_max: number; // INR
  decision?: string; // repair | replace
  decision_reason?: string;
  breakdown?: CostBreakdown | null;
  confidence?: number; // 0–1: max detection confidence for this part (multi-view)
}

export interface DetectionWithBBox {
  index: number;
  bbox: number[]; // [x1, y1, x2, y2] pixels
  damage: string;
  part: string;
  severity: string;
  confidence: number; // 0.0–1.0
  // Grounding DINO's text-prompted box for this item's PART (pixel coords),
  // when available — the crop-tile UI prefers this over `bbox` since it's the
  // part's actual geometric location, not the VLM's own (looser) damage box.
  part_roi?: number[] | null;
}

export interface InternalComponentEntry {
  component: string;
  damage_type: string;
  severity: string;
  confidence: number; // 0.0–1.0 — P(damaged); internal is inferred, never confirmed
  cost_min: number; // full cost if damaged
  cost_max: number;
  expected_cost_min: number; // confidence × cost_min (risk-adjusted)
  expected_cost_max: number;
  decision?: string; // repair | replace
  decision_reason?: string;
  breakdown?: CostBreakdown | null;
}

export interface InternalDamageInference {
  exterior_part: string;
  exterior_severity: string;
  impact_score: number; // 0–1: severity × damage-energy × detection-confidence
  likely_internal: string[];
  costed_components: InternalComponentEntry[];
  subtotal_min: number; // raw worst-case sum
  subtotal_max: number;
  expected_min: number; // probability-weighted sum
  expected_max: number;
}

// Only surface inferred internal components whose probability clears this bar — low-
// probability guesses clutter the report and inflate perceived risk. Applied at DISPLAY
// time (PDF + in-app) so old and new claims behave the same.
export const INTERNAL_PROB_MIN = 0.5;

/** Internal components of an inference that clear INTERNAL_PROB_MIN. */
export function significantComponents(inf: InternalDamageInference): InternalComponentEntry[] {
  return (inf.costed_components ?? []).filter((c) => (c.confidence ?? 0) >= INTERNAL_PROB_MIN);
}

/** Risk-adjusted internal totals summed from the ABOVE-THRESHOLD components only. */
export function internalExpectedTotals(
  inferences: InternalDamageInference[],
): { min: number; max: number; count: number } {
  let min = 0, max = 0, count = 0;
  for (const inf of inferences ?? []) {
    for (const c of significantComponents(inf)) {
      min += c.expected_cost_min ?? 0;
      max += c.expected_cost_max ?? 0;
      count += 1;
    }
  }
  return { min, max, count };
}

export interface IncidentAssessment {
  provided: boolean;
  match_score: number;       // 0-100
  verdict: string;           // pass | minor_mismatch | fail
  feasibility: string;       // plausible | implausible | uncertain
  reasoning: string;
  discrepancies: string[];
  user_flag: boolean;
  escalated: boolean;
}

export interface FinalDamageReport {
  image_path: string;
  damage_part_map: DamagePartEntry[];
  internal_damage_inferences: InternalDamageInference[];
  internal_expected_min: number; // risk-adjusted internal total (kept separate from total_*)
  internal_expected_max: number;
  physical_teardown_required: boolean;
  detections_with_bbox: DetectionWithBBox[];
  merged_detections: Record<string, unknown>[];
  total_min: number;
  total_max: number;
  currency: string;
  approval_decision: string; // AUTO_APPROVED | ESCALATE_TO_HUMAN | UNKNOWN
  tool_call_log: unknown[];
  iterations: Record<string, unknown>[];
  total_inference_s: number;
  warnings: string[];
  raw_vlm_response: string | null;
  annotated_image_path: string | null;
  merged_image_path: string | null;
  masked_image_path: string | null;
  view?: string;                 // front_left|front_right|back_left|back_right|ambiguous
  view_confidence?: number;
  incident_assessment?: IncidentAssessment | null;
  // Upload-integrity hard-stop (not a vehicle / wrong vehicle / duplicate views).
  // When true, show ONLY intake_failure_reason + a re-upload prompt.
  intake_failed?: boolean;
  intake_failure_reason?: string | null;
}

// A completed job's `result` is the report directly, OR wraps it when escalated.
export interface PendingReviewResult {
  session_id: string;
  report: FinalDamageReport;
  status: "pending_review";
}

export type AssessResult = FinalDamageReport | PendingReviewResult;

function isPendingReview(r: AssessResult): r is PendingReviewResult {
  return (r as PendingReviewResult).status === "pending_review";
}

/** Normalises either job-result shape into the underlying report. */
export function unwrapReport(r: AssessResult): FinalDamageReport {
  return isPendingReview(r) ? r.report : r;
}

/** Session id when the job escalated to human review, else null. */
export function getSessionId(r: AssessResult): string | null {
  return isPendingReview(r) ? r.session_id : null;
}

// ── Human review / correction (temporary ground-truth collection for GEPA) ─────

export interface CorrectionAction {
  action: "keep" | "edit" | "remove" | "add";
  original: DamagePartEntry | null; // null for "add"
  corrected: DamagePartEntry | null; // null for "remove"
  reason?: string;
}

export interface SaveCorrectionPayload {
  correction_actions: CorrectionAction[];
  bbox_annotations?: unknown[];
  final_damage_map: DamagePartEntry[];
  annotated_by?: string;
  notes?: string;
}

/**
 * Submit a human-verified correction for an escalated session. Writes a line to
 * data/feedback/corrections_log.jsonl on the backend — the ground-truth source the
 * GEPA optimizer and the temporal few-shot prompt both read.
 */
export async function saveCorrection(
  sessionId: string,
  payload: SaveCorrectionPayload,
): Promise<{ status: string; quality_score: number }> {
  const res = await fetch(`${API_BASE_URL}/session/${encodeURIComponent(sessionId)}/save_correction`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res, "Saving correction failed"));
  return res.json();
}

// Valid vocabulary — MUST match VALID_DAMAGE_CLASSES / VALID_PARTS in pi_agent.py.
export const VALID_DAMAGE_CLASSES = [
  "dent", "scratch", "crack", "glass_shatter", "lamp_broken", "tire_flat",
  "mirror_broken", "paint_damage", "scuff", "bent", "crumpled",
  "missing_part", "detached_part", "wheel_damage", "structural_damage",
];
export const VALID_PARTS = [
  "front_bumper", "rear_bumper", "hood", "grill", "windshield", "rear_windshield",
  "left_fender", "right_fender",
  "front_left_door", "front_right_door", "rear_left_door", "rear_right_door",
  "front_left_window", "front_right_window", "rear_left_window", "rear_right_window",
  "roof_panel", "trunk_lid", "tailgate", "quarter_panel",
  "headlight", "taillight", "fog_lamp", "side_mirror",
  "wheel", "tire", "rocker_panel", "radiator_support",
];
export const VALID_SEVERITIES = ["minor", "moderate", "severe"];

// POST /assess is async: it returns a job id you poll via GET /job/{id}.
interface AssessJobHandle {
  job_id: string;
  status: string;
}

interface JobStatus {
  status: "queued" | "processing" | "complete" | "failed";
  elapsed_s?: number;
  result?: AssessResult;
  error?: string;
  log_lines?: string[];
}

export interface HealthStatus {
  status: "ready" | "warming_up";
  vlm_loaded: boolean;
}

// ── Calls ─────────────────────────────────────────────────────────────────────

export async function checkHealth(): Promise<HealthStatus> {
  const res = await fetch(`${API_BASE_URL}/health`);
  if (!res.ok) throw new Error(`Health check failed (${res.status})`);
  return res.json();
}

async function parseError(res: Response, fallback: string): Promise<string> {
  let detail = `${fallback} (${res.status})`;
  try {
    const body = await res.json();
    if (body?.detail) detail = body.detail;
  } catch {
    /* non-JSON error body — keep the status message */
  }
  return detail;
}

/**
 * Submit a single vehicle image to the AI pipeline and wait for the result.
 *
 * The backend processes one image per call. `/assess` is asynchronous: it
 * returns a job id immediately and the pipeline runs in a threadpool, so this
 * helper polls `GET /job/{id}` until the job completes or fails.
 *
 * @param onProgress optional callback receiving elapsed seconds while polling.
 */
export async function assessDamage(
  image: File,
  opts: { claimId?: string; vehicleId?: string; incidentDescription?: string; onJobStart?: (jobId: string) => void; onLogUpdate?: (lines: string[]) => void } = {},
  onProgress?: (elapsedS: number) => void,
  signal?: AbortSignal,
): Promise<AssessResult> {
  const form = new FormData();
  form.append("image", image);
  if (opts.claimId) form.append("claim_id", opts.claimId);
  if (opts.vehicleId) form.append("vehicle_id", opts.vehicleId);
  if (opts.incidentDescription?.trim())
    form.append("incident_description", opts.incidentDescription.trim());

  // 1. Kick off the job — include the auth token so the backend records user_id.
  const token = getToken();
  const start = await fetch(`${API_BASE_URL}/assess`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
    signal,
  });
  if (!start.ok) throw new Error(await parseError(start, "Assessment failed"));
  const handle: AssessJobHandle = await start.json();
  // Expose the job id so callers can fetch job-scoped images (e.g. SAM2 masks).
  opts.onJobStart?.(handle.job_id);

  // 2. Poll until the job is done. VLM inference can take 30–90s.
  const POLL_MS = 2000;
  const MAX_WAIT_MS = 12 * 60 * 1000; // 12 min ceiling client-side
  const began = Date.now();

  while (Date.now() - began < MAX_WAIT_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (signal?.aborted) throw new Error("Assessment cancelled.");

    const poll = await fetch(`${API_BASE_URL}/job/${handle.job_id}`, { signal });
    if (!poll.ok) throw new Error(await parseError(poll, "Job lookup failed"));
    const job: JobStatus = await poll.json();

    if (job.log_lines?.length) opts.onLogUpdate?.(job.log_lines);
    if (job.status === "complete" && job.result) return job.result;
    if (job.status === "failed") throw new Error(job.error || "Assessment failed.");
    if (onProgress && typeof job.elapsed_s === "number") onProgress(job.elapsed_s);
  }

  throw new Error("Assessment timed out waiting for the AI pipeline.");
}

// ── Multi-view contracts ──────────────────────────────────────────────────────

export interface ViewObservation {
  view: string;       // front | left | right | rear
  damage_type: string;
  severity: string;
  confidence: number;
}

export interface ImpactZone {
  epicenter: string;           // most-damaged part at the centre
  connected_damage: string[];  // adjacent damaged parts
  zone_severity: string;       // "structural" | "localized"
}

export interface Contradiction {
  part: string;
  observations: ViewObservation[];
  reason: string;
}

export interface MultiViewDamageReport {
  claim_id: string | null;
  views_processed: string[];
  part_observations: Record<string, ViewObservation[]>;
  impact_zones: ImpactZone[];
  contradictions: Contradiction[];
  corroboration_map: Record<string, number>; // part → 0.0–1.0
  unified_damage_map: DamagePartEntry[];
  internal_damage_inferences: InternalDamageInference[];
  per_view_detections: Record<string, DetectionWithBBox[]>; // view → bbox list
  per_view_views?: Record<string, string>; // slot → classified corner view (UI label)
  total_min: number;
  total_max: number;
  currency: string;
  approval_decision: string;
  total_inference_s: number;
  warnings: string[];
  incident_assessment?: IncidentAssessment | null;
  intake_failed?: boolean;
  intake_failure_reason?: string | null;
}

/**
 * Submit 2–4 view images for multi-view damage assessment and wait for the result.
 * At least 2 of the 4 named views (front/left/right/rear) must be provided.
 * Polls GET /job/{id} until complete — total latency ≈ n_views × single-view time.
 */
export async function assessDamageMulti(
  views: { front?: File; left?: File; right?: File; rear?: File },
  opts: { claimId?: string; vehicleId?: string; incidentDescription?: string; onJobStart?: (jobId: string) => void; onLogUpdate?: (lines: string[]) => void } = {},
  onProgress?: (elapsedS: number) => void,
  signal?: AbortSignal,
): Promise<MultiViewDamageReport> {
  const form = new FormData();
  if (views.front) form.append("front", views.front);
  if (views.left)  form.append("left",  views.left);
  if (views.right) form.append("right", views.right);
  if (views.rear)  form.append("rear",  views.rear);
  if (opts.claimId) form.append("claim_id", opts.claimId);
  if (opts.vehicleId) form.append("vehicle_id", opts.vehicleId);
  if (opts.incidentDescription?.trim())
    form.append("incident_description", opts.incidentDescription.trim());

  const token2 = getToken();
  const start = await fetch(`${API_BASE_URL}/assess/multi-view`, {
    method: "POST",
    headers: token2 ? { Authorization: `Bearer ${token2}` } : {},
    body: form,
    signal,
  });
  if (!start.ok) throw new Error(await parseError(start, "Multi-view assessment failed"));
  const handle: AssessJobHandle = await start.json();
  opts.onJobStart?.(handle.job_id);

  const POLL_MS = 2000;
  const MAX_WAIT_MS = 20 * 60 * 1000; // 20 min — 4 views × ~35s + margin
  const began = Date.now();

  while (Date.now() - began < MAX_WAIT_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (signal?.aborted) throw new Error("Assessment cancelled.");

    const poll = await fetch(`${API_BASE_URL}/job/${handle.job_id}`, { signal });
    if (!poll.ok) throw new Error(await parseError(poll, "Job lookup failed"));
    const job: JobStatus = await poll.json();

    if (job.log_lines?.length) opts.onLogUpdate?.(job.log_lines);
    if (job.status === "complete" && job.result)
      return job.result as unknown as MultiViewDamageReport;
    if (job.status === "failed") throw new Error(job.error || "Multi-view assessment failed.");
    if (onProgress && typeof job.elapsed_s === "number") onProgress(job.elapsed_s);
  }

  throw new Error("Multi-view assessment timed out.");
}

/** URL of the SAM2 damage-mask overlay for a completed job.
 *  Pass `view` (e.g. "front") to fetch a multi-view job's per-view mask. */
export function jobMaskedImageUrl(jobId: string, view?: string): string {
  const q = view ? `?view=${encodeURIComponent(view)}` : "";
  return `${API_BASE_URL}/job/${encodeURIComponent(jobId)}/masked_image${q}`;
}

/** URL of the merged-union (VLM ∪ SAM2) box overlay for a completed job.
 *  Pass `view` (e.g. "front") to fetch a multi-view job's per-view union. */
export function jobMergedImageUrl(jobId: string, view?: string): string {
  const q = view ? `?view=${encodeURIComponent(view)}` : "";
  return `${API_BASE_URL}/job/${encodeURIComponent(jobId)}/merged_image${q}`;
}

// ── Display helpers ─────────────────────────────────────────────────────────

/** "front_bumper" → "Front Bumper". */
export function prettifyLabel(snake: string): string {
  return snake
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** "minor" → "Minor". */
export function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * User-friendly repair decision from the backend's technical decision_reason.
 * Strips the internal scoring, e.g.
 *   "replace (score 1.1 ≥ 0.8; driven by severe crumpled)" → "Replace"
 *   "repairable (score 0.3 < 0.8)"                         → "Repairable"
 *   "replace-only part (glass/lamp)"                       → "Replace-only part"
 */
export function prettyDecisionReason(reason?: string | null): string {
  if (!reason) return "";
  const head = reason.split("(")[0].trim();
  return head ? head.charAt(0).toUpperCase() + head.slice(1) : "";
}

/**
 * Format a repair-cost range in the user's chosen display currency.
 * Costs are stored in INR; `formatMoney` converts + formats per the active
 * currency preference (Settings → Regional). e.g. "₹12,000 – ₹18,000".
 */
export function formatCostRange(min: number, max: number): string {
  if (min === max) return formatMoney(min);
  return `${formatMoney(min)} – ${formatMoney(max)}`;
}
