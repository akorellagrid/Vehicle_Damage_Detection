// Client for the PostgreSQL-backed persistence API (accounts, vehicles, claims,
// settings). All calls except signup/login require a bearer token, which is
// issued on signup/login and kept in localStorage for this device.

import { API_BASE_URL } from "./api";

const TOKEN_KEY = "vda_token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}
export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

function authHeaders(json = true): HeadersInit {
  const h: Record<string, string> = {};
  const t = getToken();
  if (t) h["Authorization"] = `Bearer ${t}`;
  if (json) h["Content-Type"] = "application/json";
  return h;
}

async function detail(res: Response, fallback: string): Promise<string> {
  try {
    const b = await res.json();
    if (b?.detail) return typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail);
  } catch {
    /* keep fallback */
  }
  return `${fallback} (${res.status})`;
}

// ── Auth ──────────────────────────────────────────────────────────────────────

export interface PublicUser {
  name: string;
  phone: string;
  email?: string | null;
}
export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export async function apiSignup(
  name: string,
  phone: string,
  password: string,
  email?: string,
): Promise<AuthResponse> {
  const res = await fetch(`${API_BASE_URL}/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, phone, password, email: email || null }),
  });
  if (!res.ok) throw new Error(await detail(res, "Sign up failed"));
  return res.json();
}

/** Request a password-reset link via phone number.
 *  The backend looks up the email linked to that phone and sends the link there. */
export async function apiForgotPassword(phone: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone }),
  });
  if (!res.ok) throw new Error(await detail(res, "Request failed"));
}

/** Consume a reset token and set a new password. */
export async function apiResetPassword(token: string, newPassword: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, new_password: newPassword }),
  });
  if (!res.ok) throw new Error(await detail(res, "Password reset failed"));
}

export async function apiLogin(phone: string, password: string): Promise<AuthResponse> {
  const res = await fetch(`${API_BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, password }),
  });
  if (!res.ok) throw new Error(await detail(res, "Login failed"));
  return res.json();
}

/**
 * Verify the stored token against the server. Returns the user if the token
 * is valid, null if the server rejected it (401/403 — stale, revoked, or
 * forged). Throws on network/server errors so callers don't log someone out
 * just because the backend is briefly unreachable.
 */
export async function apiMe(): Promise<PublicUser | null> {
  const res = await fetch(`${API_BASE_URL}/auth/me`, { headers: authHeaders(false) });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(await detail(res, "Session check failed"));
  return res.json();
}

export async function apiLogout(): Promise<void> {
  try {
    await fetch(`${API_BASE_URL}/auth/logout`, { method: "POST", headers: authHeaders() });
  } catch {
    /* best-effort; clearing the local token is what matters */
  }
}

export async function apiUpdateProfile(updates: Partial<PublicUser>): Promise<PublicUser> {
  const res = await fetch(`${API_BASE_URL}/auth/me`, {
    method: "PATCH",
    headers: authHeaders(),
    body: JSON.stringify(updates),
  });
  if (!res.ok) throw new Error(await detail(res, "Could not update profile"));
  return res.json();
}

export async function apiChangePassword(currentPassword: string, newPassword: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/auth/change-password`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  if (!res.ok) throw new Error(await detail(res, "Could not change password"));
}

// ── Damage-assessment chat assistant ───────────────────────────────────────────

/** Inline assessment summary used to ground the assistant when no job_id is on hand. */
export interface AssistantClaimContext {
  vehicle?: string;
  findings?: { area: string; damage: string; severity: string; confidence: number; costMin: number; costMax: number; adminEdited?: boolean; editKind?: string }[];
  total_min?: number;
  total_max?: number;
  approval?: string;
  status?: string;
}

// ── Live group chat (user ↔ AI ↔ operator) ─────────────────────────────────────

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
  /** True while the AI is actively generating a turn for this room. */
  ai_thinking: boolean;
  messages: ChatRoomMessage[];
}

/** Send a message in a live chat room, creating the room on first contact. */
export async function postChatMessage(
  roomId: string,
  content: string,
  opts?: { claimId?: string; context?: AssistantClaimContext },
): Promise<ChatRoomSnapshot> {
  const res = await fetch(`${API_BASE_URL}/chat/${encodeURIComponent(roomId)}/message`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content, claim_id: opts?.claimId, context: opts?.context }),
  });
  if (!res.ok) throw new Error(await detail(res, "Could not send your message"));
  return res.json();
}

/** Poll a chat room for new messages (and current status) since message id `after`. */
export async function pollChatRoom(roomId: string, after = 0): Promise<ChatRoomSnapshot> {
  const res = await fetch(`${API_BASE_URL}/chat/${encodeURIComponent(roomId)}?after=${after}`);
  if (!res.ok) throw new Error(await detail(res, "Could not load the chat"));
  return res.json();
}

// ── Generic collection helpers (vehicles / claims share the same shape) ────────

async function listResource<T>(path: string): Promise<T[]> {
  const res = await fetch(`${API_BASE_URL}/${path}`, { headers: authHeaders(false) });
  if (!res.ok) throw new Error(await detail(res, `Could not load ${path}`));
  return res.json();
}

async function putResource<T extends { id: string }>(path: string, item: T): Promise<T> {
  const res = await fetch(`${API_BASE_URL}/${path}/${encodeURIComponent(item.id)}`, {
    method: "PUT",
    headers: authHeaders(),
    body: JSON.stringify(item),
  });
  if (!res.ok) throw new Error(await detail(res, `Could not save ${path}`));
  return res.json();
}

async function deleteResource(path: string, id: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/${path}/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: authHeaders(false),
  });
  if (!res.ok) throw new Error(await detail(res, `Could not delete from ${path}`));
}

export const apiListVehicles = <T>() => listResource<T>("vehicles");
export const apiPutVehicle = <T extends { id: string }>(v: T) => putResource("vehicles", v);
export const apiDeleteVehicle = (id: string) => deleteResource("vehicles", id);

/** Validate VIN (checksum) and/or Indian licence plate (regex) against the backend. */
export async function apiValidateVehicleFields(fields: {
  vin?: string;
  licenseplate?: string;
}): Promise<{
  vin?: { valid: boolean; error: string | null };
  licenseplate?: { valid: boolean; error: string | null };
}> {
  const res = await fetch(`${API_BASE_URL}/vehicles/validate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ vin: fields.vin ?? "", licenseplate: fields.licenseplate ?? "" }),
  });
  if (!res.ok) throw new Error("Validation service unavailable");
  return res.json();
}

export const apiListClaims = <T>() => listResource<T>("claims");
export const apiPutClaim = <T extends { id: string }>(c: T) => putResource("claims", c);
export const apiDeleteClaim = (id: string) => deleteResource("claims", id);

export const apiListInsurance = <T>() => listResource<T>("insurance");
export const apiPutInsurance = <T extends { id: string }>(c: T) => putResource("insurance", c);
export const apiDeleteInsurance = (id: string) => deleteResource("insurance", id);

// ── Settings ──────────────────────────────────────────────────────────────────

export async function apiGetSettings<T>(): Promise<Partial<T>> {
  const res = await fetch(`${API_BASE_URL}/settings`, { headers: authHeaders(false) });
  if (!res.ok) throw new Error(await detail(res, "Could not load settings"));
  return res.json();
}

export async function apiPutSettings<T>(settings: T): Promise<T> {
  const res = await fetch(`${API_BASE_URL}/settings`, {
    method: "PUT",
    headers: authHeaders(),
    body: JSON.stringify(settings),
  });
  if (!res.ok) throw new Error(await detail(res, "Could not save settings"));
  return res.json();
}

// ── OCR ───────────────────────────────────────────────────────────────────────

export interface RcOcrResult {
  rc_ocr_id: number;
  job_id: string;
  ocr_fields: Record<string, string>;
  confidence: number;
  ocr_method: string;
  match_result: "VERIFIED" | "MISMATCH" | "LOW_CONFIDENCE" | "PENDING_API";
  matched_fields: string[];
  mismatched_fields: string[];
  fraud_flagged: boolean;
  message: string;
}

export interface PlateCheckResult {
  plate_ocr_id: number;
  job_id: string;
  best_plate: string;
  best_confidence: number;
  valid_format: boolean;
  num_detections: number;
  cross_check: {
    status: "MATCH" | "MISMATCH" | "NO_RC" | "SKIPPED";
    detected: string;
    expected: string;
    similarity: number;
  };
  message: string;
}

/** Upload an RC certificate image and run OCR + fraud check. */
export async function apiUploadRcImage(
  vehicleClientId: string,
  file: File,
): Promise<RcOcrResult> {
  const form = new FormData();
  form.append("rc_image", file);
  form.append("vehicle_client_id", vehicleClientId);
  const res = await fetch(`${API_BASE_URL}/ocr/rc`, {
    method: "POST",
    headers: { Authorization: `Bearer ${getToken() ?? ""}` },
    body: form,
  });
  if (!res.ok) throw new Error(await detail(res, "RC scan failed"));
  return res.json();
}

/** Upload a vehicle photo and run plate OCR + cross-check against expectedPlate. */
export async function apiUploadPlateCheck(
  vehicleId: string,
  file: File,
  expectedPlate?: string,
): Promise<PlateCheckResult> {
  const form = new FormData();
  form.append("vehicle_image", file);
  let url = `${API_BASE_URL}/ocr/plate?job_id=${encodeURIComponent(vehicleId)}`;
  if (expectedPlate) url += `&expected_plate=${encodeURIComponent(expectedPlate)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${getToken() ?? ""}` },
    body: form,
  });
  if (!res.ok) throw new Error(await detail(res, "Plate check failed"));
  return res.json();
}

// ── Comparative Analysis (pgvector similarity, self-scoped) ────────────────────

export interface SimilarClaimComponent {
  part: string | null;
  damage: string | null;
  severity: string | null;
  decision: string | null; // "repair" | "replace" | null
  confidence: number | null; // 0-1
  cost_min: number | null;
  cost_max: number | null;
}

export interface SimilarClaimResult {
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

/**
 * Comparable past claims for this user's own claim — restricted server-side
 * to the current account (see backend/app/routers/claims.py::get_similar_claims).
 * Returns [] if this claim has no indexed vector yet, not an error.
 */
export async function getSimilarClaimsForClaim(clientId: string): Promise<SimilarClaimResult[]> {
  const res = await fetch(`${API_BASE_URL}/claims/${encodeURIComponent(clientId)}/similar`, {
    headers: authHeaders(false),
  });
  if (!res.ok) throw new Error(await detail(res, "Could not load comparable claims"));
  const data = await res.json();
  return data.similar ?? [];
}

// ── Push notification token registration ────────────────────────────────────

export async function registerPushToken(token: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/push/register`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ token }),
  });
  if (!res.ok) throw new Error(await detail(res, "Could not register for push notifications"));
}

export async function unregisterPushToken(token: string): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/push/register`, {
    method: "DELETE",
    headers: authHeaders(),
    body: JSON.stringify({ token }),
  });
  if (!res.ok) throw new Error(await detail(res, "Could not unregister push notifications"));
}
