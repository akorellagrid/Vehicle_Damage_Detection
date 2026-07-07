// Auth backed by the PostgreSQL API. Accounts and password hashes live on the
// server; this module keeps a bearer token + a cached copy of the public user
// (name/phone) in localStorage so `getCurrentUser()` can stay synchronous for
// initial render. Sign in/up and profile changes are async (they hit the API).

import {
  apiSignup,
  apiLogin,
  apiLogout,
  apiMe,
  apiUpdateProfile,
  apiChangePassword,
  apiForgotPassword,
  apiResetPassword,
  setToken,
  clearToken,
  getToken,
} from "./dataApi";

export interface AuthUser {
  name: string;
  phone: string;
  email?: string | null;
}

const CURRENT_KEY = "vda_current_user";
const EXPIRY_KEY = "vda_session_expiry";

// How long a signed-in session stays valid without re-authenticating.
// Mirrors the server-side TTL (backend/app/auth.py USER_SESSION_TTL) — the
// server is the enforcer; this local copy just avoids a doomed API call.
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface AuthResult {
  ok: boolean;
  error?: string;
  user?: AuthUser;
}

function cacheUser(user: AuthUser): void {
  localStorage.setItem(CURRENT_KEY, JSON.stringify(user));
}

// The /users and /admin portals must never hold two live identities in the
// same browser at once — otherwise editing the URL silently rides on
// whichever token happens to still be cached, instead of forcing a fresh
// login for the portal you're switching to. Every time the server confirms
// THIS session is genuinely valid (fresh login/signup, or a re-verify), wipe
// any leftover admin session so /admin always shows its login form until the
// user deliberately signs in there again.
function purgeAdminSession(): void {
  localStorage.removeItem("admin_token");
  localStorage.removeItem("admin_name");
}

// Start (or restart) the 30-day clock — called on a fresh sign in / sign up.
function startSession(): void {
  localStorage.setItem(EXPIRY_KEY, String(Date.now() + SESSION_TTL_MS));
}

function clearSession(): void {
  clearToken();
  localStorage.removeItem(CURRENT_KEY);
  localStorage.removeItem(EXPIRY_KEY);
}

export async function signup(
  name: string,
  phone: string,
  password: string,
  email?: string,
): Promise<AuthResult> {
  try {
    const { token, user } = await apiSignup(name, phone, password, email);
    setToken(token);
    cacheUser(user);
    startSession();
    purgeAdminSession();
    return { ok: true, user };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Sign up failed." };
  }
}

export async function login(phone: string, password: string): Promise<AuthResult> {
  try {
    const { token, user } = await apiLogin(phone, password);
    setToken(token);
    cacheUser(user);
    startSession();
    purgeAdminSession();
    return { ok: true, user };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Login failed." };
  }
}

export function logout(): void {
  // Clear local state immediately; revoke the server session best-effort.
  void apiLogout();
  clearSession();
}

export function getCurrentUser(): AuthUser | null {
  // A session requires both a token and a cached user record.
  if (!getToken()) return null;

  // Enforce the 30-day expiry. A session created before this feature existed
  // has no expiry stored — lazily start the clock so it isn't dropped abruptly.
  const expiryRaw = localStorage.getItem(EXPIRY_KEY);
  if (!expiryRaw) {
    startSession();
  } else if (Date.now() > Number(expiryRaw)) {
    clearSession();
    return null;
  }

  try {
    const raw = localStorage.getItem(CURRENT_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

/**
 * Check the cached token against the server. "invalid" means the server
 * rejected it (session revoked/expired) — local state is cleared and the
 * caller should force re-login. "unreachable" means the check itself failed
 * (backend down); the session is left alone.
 */
export async function verifySession(): Promise<"valid" | "invalid" | "unreachable"> {
  if (!getToken()) return "invalid";
  try {
    const user = await apiMe();
    if (!user) {
      clearSession();
      return "invalid";
    }
    cacheUser(user);
    purgeAdminSession();
    return "valid";
  } catch {
    return "unreachable";
  }
}

export async function updateProfile(updates: Partial<AuthUser>): Promise<AuthResult> {
  try {
    const user = await apiUpdateProfile(updates);
    cacheUser(user);
    return { ok: true, user };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not update profile." };
  }
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<AuthResult> {
  try {
    await apiChangePassword(currentPassword, newPassword);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not change password." };
  }
}

/** Send a password-reset link to the email address associated with this phone number. */
export async function forgotPassword(phone: string): Promise<AuthResult> {
  try {
    await apiForgotPassword(phone);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Request failed. Please try again." };
  }
}

/** Consume a reset token and set a new password. */
export async function resetPassword(token: string, newPassword: string): Promise<AuthResult> {
  try {
    await apiResetPassword(token, newPassword);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Password reset failed." };
  }
}

export function initials(name: string): string {
  return (
    name
      .split(" ")
      .map((p) => p[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "U"
  );
}
