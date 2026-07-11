/**
 * Admin API client — typed fetch helpers for /admin/* endpoints.
 * Reads admin token from localStorage key "admin_token".
 */

const API_BASE: string =
  (import.meta as any).env?.VITE_API_URL?.replace(/\/$/, "") || "http://localhost:8000";

function adminToken(): string {
  return localStorage.getItem("admin_token") ?? "";
}

function authHeaders(): HeadersInit {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${adminToken()}`,
  };
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    let detail = text;
    try {
      detail = JSON.parse(text)?.detail ?? text;
    } catch {}
    throw new Error(detail || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// ── Auth ─────────────────────────────────────────────────────────────────────

export interface AdminAuthOut {
  token: string;
  name: string;
  phone: string;
}

export async function adminLogin(phone: string, password: string): Promise<AdminAuthOut> {
  const res = await fetch(`${API_BASE}/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, password }),
  });
  return handleResponse<AdminAuthOut>(res);
}

export async function adminSignup(name: string, phone: string, password: string): Promise<AdminAuthOut> {
  const res = await fetch(`${API_BASE}/admin/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, phone, password }),
  });
  return handleResponse<AdminAuthOut>(res);
}

export async function adminLogout(): Promise<void> {
  await fetch(`${API_BASE}/admin/logout`, {
    method: "POST",
    headers: authHeaders(),
  });
}

export async function adminMe(): Promise<{ name: string; phone: string; id: number }> {
  const res = await fetch(`${API_BASE}/admin/me`, { headers: authHeaders() });
  return handleResponse(res);
}

// ── Jobs ─────────────────────────────────────────────────────────────────────

export interface JobSummary {
  job_id: string;
  status: string;
  created_at: string | null;
  completed_at: string | null;
  claim_id: string | null;
  parent_job_id: string | null;
  detection_count: number;
  damage_count: number;
  approval_decision: string | null;
  total_min: number | null;
  total_max: number | null;
  corrected: boolean;
  session_id: string | null;
}

export async function listJobs(uncorrectedOnly = false): Promise<{ jobs: JobSummary[]; total: number }> {
  const params = uncorrectedOnly ? "?uncorrected_only=true" : "";
  const res = await fetch(`${API_BASE}/admin/jobs${params}`, { headers: authHeaders() });
  return handleResponse(res);
}

export interface DetectionWithBBox {
  index: number;
  bbox: number[];
  damage: string;
  part: string;
  severity: string;
  confidence: number;
  source: string;
  cost_min: number;
  cost_max: number;
  needs_review: boolean;
}

export interface ImpactZone {
  epicenter: string;
  connected_damage: string[];
  zone_severity: string;
}

export interface Contradiction {
  part: string;
  reason: string;
}

export interface JobDetail {
  job_id: string;
  status: string;
  claim_id: string | null;
  vehicle_id: string | null;
  parent_job_id: string | null;
  approval_decision: string | null;
  total_min: number | null;
  total_max: number | null;
  is_multi_view: boolean;
  views_processed: string[] | null;
  report: {
    damage_part_map: Array<{ damage: string; part: string; severity: string; cost_min: number; cost_max: number; decision?: string; confidence?: number }>;
    detections_with_bbox: DetectionWithBBox[];
    merged_detections: unknown[];
    total_min: number;
    total_max: number;
    approval_decision: string;
    warnings: string[];
    // Multi-view only (present when is_multi_view is true)
    unified_damage_map?: Array<{ damage: string; part: string; severity: string; cost_min: number; cost_max: number; decision?: string; confidence?: number }>;
    per_view_detections?: Record<string, DetectionWithBBox[]>;
    views_processed?: string[];
    impact_zones?: ImpactZone[];
    contradictions?: Contradiction[];
    corroboration_map?: Record<string, number>;
    [key: string]: unknown;
  } | null;
  session_id: string | null;
  error: string | null;
  created_at: string | null;
  completed_at: string | null;
  available_images: string[];
  existing_correction: AdminCorrectionRecord | null;
}

export async function getJobDetail(jobId: string): Promise<JobDetail> {
  const res = await fetch(`${API_BASE}/admin/jobs/${jobId}`, { headers: authHeaders() });
  return handleResponse(res);
}

export interface SimilarClaimComponent {
  part: string | null;
  damage: string | null;
  severity: string | null;
  decision: string | null; // "repair" | "replace" | null
  confidence: number | null; // 0-1
  cost_min: number | null;
  cost_max: number | null;
}

export interface SimilarClaim {
  job_id: string;
  claim_id: string | null;
  vehicle_make: string | null;
  vehicle_model: string | null;
  damage_types: string[];
  parts: string[];
  components: SimilarClaimComponent[];
  avg_confidence: number | null; // 0-1
  total_min: number | null;
  total_max: number | null;
  summary_text: string;
  created_at: string | null;
  similarity: number; // 0-1, higher = closer
}

export async function getSimilarClaims(jobId: string): Promise<SimilarClaim[]> {
  const res = await fetch(`${API_BASE}/admin/jobs/${jobId}/similar`, { headers: authHeaders() });
  const data = await handleResponse<{ similar: SimilarClaim[] }>(res);
  return data.similar;
}

/**
 * imageType is one of original/annotated/masked/merged, optionally suffixed
 * with "__<view>" for multi-view jobs (e.g. "original__front").
 */
export function getJobImageUrl(jobId: string, imageType: string): string {
  return `${API_BASE}/admin/jobs/${jobId}/image/${imageType}?token=${encodeURIComponent(adminToken())}`;
}

// NOTE: Image endpoints require auth header; we pass token as query param workaround for <img> tags
export async function fetchJobImage(jobId: string, imageType: string): Promise<string> {
  const res = await fetch(`${API_BASE}/admin/jobs/${jobId}/image/${imageType}`, { headers: authHeaders() });
  if (!res.ok) throw new Error(`Image not available: ${imageType}`);
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

// ── Corrections ───────────────────────────────────────────────────────────────

export type CorrectionType = 1 | 2 | 3 | 4 | 5;

export const CORRECTION_LABELS: Record<CorrectionType, string> = {
  1: "No Error",
  2: "Correct Classification, Wrong BBox",
  3: "Correct BBox, Wrong Classification",
  4: "Wrong BBox + Wrong Classification",
  5: "Not Detected (Missed)",
};

export const CORRECTION_COLORS: Record<CorrectionType, string> = {
  1: "#22c55e",   // green  — correct
  2: "#f59e0b",   // amber  — bbox issue
  3: "#3b82f6",   // blue   — classification issue
  4: "#ef4444",   // red    — both wrong
  5: "#a855f7",   // purple — missed
};

export interface DetectionCorrection {
  detection_index: number;
  correction_type: CorrectionType;
  correction_label: string;
  original: Record<string, unknown> | null;
  corrected_bbox: number[] | null;
  corrected_damage: string | null;
  corrected_part: string | null;
  corrected_severity: string | null;
  /** Multi-view jobs only: which uploaded photo this detection belongs to. */
  view?: string | null;
}

export interface AdminCorrectionIn {
  corrections: DetectionCorrection[];
  notes?: string;
  annotated_by?: string;
}

export interface AdminCorrectionRecord {
  job_id: string;
  admin_name: string;
  timestamp: string;
  corrections: DetectionCorrection[];
  notes: string | null;
  summary: Record<string, number>;
}

export async function saveAdminCorrection(
  jobId: string,
  body: AdminCorrectionIn
): Promise<{ status: string; job_id: string; summary: Record<string, number> }> {
  const res = await fetch(`${API_BASE}/admin/jobs/${jobId}/correct`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  return handleResponse(res);
}

export interface RerunResult {
  new_job_id: string;
  status: string;
  parent_job_id: string;
}

/** Starts a new pipeline run seeded with this job's saved admin corrections. */
export async function rerunWithCorrections(jobId: string): Promise<RerunResult> {
  const res = await fetch(`${API_BASE}/admin/jobs/${jobId}/rerun`, {
    method: "POST",
    headers: authHeaders(),
  });
  return handleResponse(res);
}

/**
 * Deterministically price a set of (damage, part, severity) triples via the
 * backend's COST_DB lookup (POST /recalculate — pure math, no model inference).
 * Used to show the estimated cost the instant an admin adds or edits a detection.
 * Returns per-item costs in the SAME order as the input, plus the totals.
 */
export async function recalcCosts(
  items: { damage: string; part: string; severity: string }[]
): Promise<{
  damage_part_map: { cost_min: number; cost_max: number }[];
  total_min: number;
  total_max: number;
}> {
  const res = await fetch(`${API_BASE}/recalculate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      damage_part_map: items.map((i) => ({
        damage: i.damage, part: i.part, severity: i.severity, cost_min: 0, cost_max: 0,
      })),
    }),
  });
  return handleResponse(res);
}

export async function overrideDecision(
  jobId: string,
  decision: "ADMIN_APPROVED" | "ADMIN_REJECTED" | "AUTO_APPROVED" | "ESCALATE_TO_HUMAN",
  notes?: string
): Promise<{ status: string; decision: string; job_id: string }> {
  const res = await fetch(`${API_BASE}/admin/jobs/${jobId}/decision`, {
    method: "PATCH",
    headers: authHeaders(),
    body: JSON.stringify({ decision, notes }),
  });
  return handleResponse(res);
}

export async function listCorrections(): Promise<{ corrections: unknown[]; total: number }> {
  const res = await fetch(`${API_BASE}/admin/corrections`, { headers: authHeaders() });
  return handleResponse(res);
}

export function getExportUrl(): string {
  return `${API_BASE}/admin/corrections/export?token=${encodeURIComponent(adminToken())}`;
}

// ── VLM Reasoning ─────────────────────────────────────────────────────────────

export interface ToolCallIteration {
  turn: number;
  tool: string;
  reason: string;
  summary: string;
  elapsed_s: number;
  ok: boolean;
}

export interface DetectionReasoning {
  detection_index: number;
  part: string;
  damage: string;
  severity: string;
  confidence: number;
  description: string;  // VLM's textual description for this detection
  needs_review: boolean;
}

export interface VlmReasoning {
  final_thought: string;
  final_uncertainty: string[];
  final_actions_summary: Array<{ action: string; summary: string; damage_count?: number }>;
  tool_call_iterations: ToolCallIteration[];
  detection_reasoning: DetectionReasoning[];
  warnings: string[];
  raw_vlm_response_snippet: string | null;
  admin_comments?: ReasoningComment[];
}

export type ReasoningLayer = "vlm_thought" | "tool_call" | "detection_description" | "overall";
export type ReasoningQuality = "correct" | "misleading" | "wrong" | "incomplete";

export interface ReasoningCommentIn {
  detection_index?: number | null;
  reasoning_layer: ReasoningLayer;
  vlm_reasoning_text?: string | null;
  admin_comment: string;
  reasoning_quality?: ReasoningQuality | null;
}

export interface ReasoningComment {
  id: number;
  detection_index: number | null;
  reasoning_layer: string;
  vlm_reasoning_text: string | null;
  admin_comment: string;
  reasoning_quality: string | null;
  created_at: string;
}

export async function getJobReasoning(jobId: string): Promise<VlmReasoning> {
  const res = await fetch(`${API_BASE}/admin/jobs/${jobId}/reasoning`, { headers: authHeaders() });
  return handleResponse(res);
}

export async function saveReasoningComments(
  jobId: string,
  comments: ReasoningCommentIn[]
): Promise<{ status: string; job_id: string; comment_count: number }> {
  const res = await fetch(`${API_BASE}/admin/jobs/${jobId}/reasoning_comments`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ comments }),
  });
  return handleResponse(res);
}

export async function getReasoningComments(jobId: string): Promise<{ comments: ReasoningComment[]; total: number }> {
  const res = await fetch(`${API_BASE}/admin/jobs/${jobId}/reasoning_comments`, { headers: authHeaders() });
  return handleResponse(res);
}

// ── System stats ──────────────────────────────────────────────────────────────

export interface AdminStats {
  users: { total: number; active: number };
  claims: { total: number };
  jobs: {
    total: number;
    by_status: Record<string, number>;
    complete: number;
    this_week: number;
    last_week: number;
    overdue?: number;
  };
  approvals: { auto_approved: number; escalated: number; rate_pct: number };
  corrections: {
    total: number;
    coverage_pct: number;
    type_breakdown: Record<string, number>;
    reasoning_comments: number;
  };
  costs: { total_min: number; total_max: number; avg_min: number; avg_max: number };
  recent_jobs: Array<{
    job_id: string;
    status: string;
    claim_id: string | null;
    approval_decision: string | null;
    total_min: number | null;
    total_max: number | null;
    corrected: boolean;
    created_at: string | null;
  }>;
}

export async function getAdminStats(): Promise<AdminStats> {
  const res = await fetch(`${API_BASE}/admin/stats`, { headers: authHeaders() });
  return handleResponse(res);
}

// ── Model performance stats (latency, iterations, tool usage) ─────────────────

export interface PerformanceStats {
  jobs_analyzed: number;
  avg_inference_s: number | null;
  max_inference_s: number | null;
  avg_iterations: number | null;
  inference_trend: Array<{ date: string; avg_inference_s: number; job_count: number }>;
  iteration_distribution: Array<{ iterations: string; job_count: number }>;
  tool_usage: Array<{
    tool: string;
    calls: number;
    avg_calls_per_job: number;
    success_rate: number; // 0-100
    avg_elapsed_s: number;
  }>;
}

export async function getPerformanceStats(): Promise<PerformanceStats> {
  const res = await fetch(`${API_BASE}/admin/stats/performance`, { headers: authHeaders() });
  return handleResponse(res);
}

// ── Dismissed notifications (server-persisted "clear all") ─────────────────────
export async function getDismissedNotifs(): Promise<string[]> {
  const res = await fetch(`${API_BASE}/admin/notifications/dismissed`, { headers: authHeaders() });
  const data = await handleResponse<{ ids: string[] }>(res);
  return data.ids ?? [];
}

export async function dismissNotifs(ids: string[]): Promise<void> {
  await fetch(`${API_BASE}/admin/notifications/dismiss`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ ids }),
  });
}

// ── Fraud flags (RC / plate mismatch) ─────────────────────────────────────────
export interface FraudFlag {
  id: number;
  user_id: string;
  flag_type: string;   // RC_MISMATCH | PLATE_MISMATCH
  confidence: number;
  status: string;      // OPEN | REVIEWED | CLEARED | CONFIRMED
  admin_note: string | null;
  mismatch_detail: Record<string, unknown>;
  rc_ocr_id: number | null;
  created_at: string | null;
  reviewed_at: string | null;
}

export async function listFraudFlags(opts: { status?: string; type?: string } = {}): Promise<{ total: number; flags: FraudFlag[] }> {
  const qs = new URLSearchParams();
  if (opts.status) qs.set("flag_status", opts.status);
  if (opts.type) qs.set("flag_type", opts.type);
  const res = await fetch(`${API_BASE}/ocr/admin/fraud-flags${qs.toString() ? `?${qs}` : ""}`, { headers: authHeaders() });
  return handleResponse(res);
}

// ── User management ───────────────────────────────────────────────────────────

export interface UserSummary {
  id: string;
  name: string;
  phone: string;
  created_at: string;
  claim_count: number;
  vehicle_count: number;
  total_min: number;
  total_max: number;
}

export interface UserDetail {
  id: string;
  name: string;
  phone: string;
  created_at: string;
  claims: Array<{
    client_id: string;
    created_at: string;
    status: string | null;
    vehicle: string | null;
    total_min: number | null;
    total_max: number | null;
    approval: string | null;
    findings_count: number;
  }>;
  vehicles: Array<{
    client_id: string;
    created_at: string;
    make: string | null;
    model: string | null;
    year: string | null;
    license: string | null;
  }>;
  jobs: Array<{
    job_id: string;
    status: string;
    claim_id: string | null;
    approval_decision: string | null;
    total_min: number | null;
    total_max: number | null;
    corrected: boolean;
    created_at: string | null;
    completed_at: string | null;
  }>;
}

export async function listAdminUsers(): Promise<{ users: UserSummary[]; total: number }> {
  const res = await fetch(`${API_BASE}/admin/users`, { headers: authHeaders() });
  return handleResponse(res);
}

export async function getAdminUser(userId: string): Promise<UserDetail> {
  const res = await fetch(`${API_BASE}/admin/users/${userId}`, { headers: authHeaders() });
  return handleResponse(res);
}

export function getReasoningExportUrl(): string {
  return `${API_BASE}/admin/reasoning_comments/export?token=${encodeURIComponent(adminToken())}`;
}

// ── Live group chat — operator side ─────────────────────────────────────────────

export interface ChatRoomMessage {
  id: number;
  role: "user" | "assistant" | "operator" | "system";
  content: string;
  ts: string;
  name?: string | null;
}
export interface ChatRoomSnapshot {
  room_id: string;
  claim_id: string | null;
  status: "bot" | "escalated";
  operator_joined: boolean;
  operator_name: string | null;
  summary: string | null;
  /** True while the AI is actively generating a turn for this room — polled
   *  live, so this reflects work happening on someone else's request too
   *  (e.g. the customer's), not just this browser's own pending action. */
  ai_thinking: boolean;
  messages: ChatRoomMessage[];
}
export interface OperatorInboxRoom {
  room_id: string;
  claim_id: string | null;
  status: string;
  operator_joined: boolean;
  operator_name: string | null;
  summary: string | null;
  updated_at: string;
  message_count: number;
  last_message: string;
  ai_thinking: boolean;
}

/** Rooms currently escalated to a human — the operator's work queue. */
export async function listChatInbox(): Promise<OperatorInboxRoom[]> {
  const res = await fetch(`${API_BASE}/chat/operator/inbox`, { headers: authHeaders() });
  return handleResponse(res);
}

export async function pollChatRoom(roomId: string, after = 0): Promise<ChatRoomSnapshot> {
  const res = await fetch(`${API_BASE}/chat/${encodeURIComponent(roomId)}?after=${after}`, { headers: authHeaders() });
  return handleResponse(res);
}

export async function joinChatRoom(roomId: string): Promise<ChatRoomSnapshot> {
  const res = await fetch(`${API_BASE}/chat/${encodeURIComponent(roomId)}/operator/join`, {
    method: "POST",
    headers: authHeaders(),
  });
  return handleResponse(res);
}

export async function sendOperatorMessage(roomId: string, content: string): Promise<ChatRoomSnapshot> {
  const res = await fetch(`${API_BASE}/chat/${encodeURIComponent(roomId)}/operator/message`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ content }),
  });
  return handleResponse(res);
}
