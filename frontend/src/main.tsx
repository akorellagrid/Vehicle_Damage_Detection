
import { createRoot } from "react-dom/client";
import App from "./app/App.tsx";
import { AdminApp } from "./app/features/admin/AdminApp.tsx";
import { getCurrentUser } from "./app/lib/authStore";
import "./styles/index.css";

// ── Portal guard ──────────────────────────────────────────────────────────────
// /users and /admin are separate portals with separate sessions. Someone signed
// in to one must not reach the other by editing the URL — bounce them back to
// their own portal for the common case where only one session is cached. This
// redirect is UX only; the real enforcement is layered:
//   1. Server-side: user tokens are rejected on /admin/* endpoints and admin
//      tokens on user endpoints (see backend/app/auth.py, auth_admin.py).
//   2. Each app re-verifies its token with the server on mount, so a hand-
//      crafted or forged localStorage entry gets kicked out.
//   3. Mutual exclusivity: the moment either portal's session is confirmed
//      valid by the server, it purges the OTHER portal's cached token (see
//      purgeAdminSession in authStore.ts / purgeUserSession in AdminApp.tsx).
//      So even if a browser once held two legitimately-issued tokens (e.g.
//      from testing both logins), the first successful visit to either portal
//      collapses it back to one live session — switching back requires a
//      fresh login, it never silently rides on a leftover token.
const path = window.location.pathname;
const hasAdminSession = !!localStorage.getItem("admin_token");
const hasUserSession = !!getCurrentUser();

let isAdmin = path.startsWith("/admin");
if (isAdmin && !hasAdminSession) {
  // The standalone /admin login page is disabled as an entry point. Hitting
  // /admin without a valid admin session sends you to the main page (/), where
  // the "Admin Login" tab is the single place to sign in as an admin. An
  // already-authenticated admin (has admin_token) still falls through and
  // lands straight on the admin console below.
  window.location.replace("/");
} else {
  if (path.startsWith("/users") && !hasUserSession && hasAdminSession) {
    // Signed-in admin typed /users — back to the admin portal.
    window.history.replaceState({}, "", "/admin");
    isAdmin = true;
  }

  createRoot(document.getElementById("root")!).render(
    isAdmin ? <AdminApp /> : <App />
  );
}
