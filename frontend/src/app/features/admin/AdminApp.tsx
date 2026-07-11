/**
 * AdminApp — root component for the admin portal at /admin.
 * Completely isolated from the regular user App.
 *
 * Pages:
 *   login        — auth gate (only entry point for unauthenticated visitors)
 *   overview     — system-wide analytics dashboard (default after login)
 *   jobs         — assessment job list + HITL correction queue
 *   users        — all registered users with details
 *   claim-detail — enterprise claim inspection workspace (replaces correction)
 *   correction   — legacy canvas correction workspace (kept for deep links)
 *
 * NOTE: There is intentionally no public signup page. New admin accounts can
 * only be created by an existing authenticated admin via the User Management
 * page. Visiting /admin without a valid session shows only the login form.
 */

import { useState, useEffect, useRef } from "react";
import { watchIdle } from "../../lib/idleLogout";
import { AdminAuthOut, adminLogout, adminMe, listChatInbox } from "./adminApi";
import { applyAdminAccent } from "./adminTheme";
import { toast } from "../../lib/toast";
import { ToastHost } from "../../layouts/ToastHost";
import { AdminErrorBoundary } from "./AdminErrorBoundary";
import { AdminLoginPage }         from "./AdminLoginPage";
import { AdminOverviewPage }      from "./AdminOverviewPage";
import { AdminJobsPage }          from "./AdminJobsPage";
import { AdminUsersPage }         from "./AdminUsersPage";
import { AdminCorrectionPage }    from "./AdminCorrectionPage";
import { AdminClaimDetailPage }   from "./AdminClaimDetailPage";
import { AdminAnalyticsPage }     from "./AdminAnalyticsPage";
import { AdminPipelinePage }      from "./AdminPipelinePage";
import { AdminExportPage }        from "./AdminExportPage";
import { AdminNotificationsPage } from "./AdminNotificationsPage";
import { AdminSettingsPage }      from "./AdminSettingsPage";
import { AdminChatPage }          from "./AdminChatPage";

type AdminPage = "login" | "overview" | "jobs" | "users" | "correction" | "claim-detail" | "analytics" | "pipeline" | "export" | "notifications" | "settings" | "chats";

// The /admin and /users portals must never hold two live identities in the
// same browser at once — otherwise editing the URL silently rides on
// whichever token happens to still be cached. Every time the server confirms
// an admin session is genuinely valid (fresh login, or a re-verify), wipe any
// leftover user session so /users always shows its login form until someone
// deliberately signs in there again.
function purgeUserSession(): void {
  localStorage.removeItem("vda_token");
  localStorage.removeItem("vda_current_user");
  localStorage.removeItem("vda_session_expiry");
}

export function AdminApp() {
  // "verifying" = token check in-flight; prevents flash of admin content
  const [verifying, setVerifying]   = useState<boolean>(() => !!localStorage.getItem("admin_token"));
  const [page,          setPage]    = useState<AdminPage>(() =>
    localStorage.getItem("admin_token") ? "overview" : "login"
  );
  const [adminName,     setAdminName]     = useState(() => localStorage.getItem("admin_name") ?? "Admin");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [returnPage,    setReturnPage]    = useState<AdminPage>("jobs");

  // Apply the admin's chosen accent colour (--admin-accent) on load.
  useEffect(() => { applyAdminAccent(); }, []);

  // ── Server-side token verification on every mount ──────────────────────────
  // Prevents a regular user (or anyone who manually types /admin) from accessing
  // the admin panel without a valid admin session token.
  useEffect(() => {
    const token = localStorage.getItem("admin_token");
    if (!token) {
      // No token at all — just show login
      setVerifying(false);
      setPage("login");
      return;
    }

    adminMe()
      .then((me) => {
        // Token is valid — restore name in case it changed
        setAdminName(me.name ?? localStorage.getItem("admin_name") ?? "Admin");
        setPage("overview");
        purgeUserSession();
      })
      .catch(() => {
        // Token is invalid / expired / not an admin — boot them out
        localStorage.removeItem("admin_token");
        localStorage.removeItem("admin_name");
        // Redirect non-admin users back to the main app
        window.location.href = "/";
      })
      .finally(() => setVerifying(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-logout after 15 minutes of inactivity — admin sessions are sensitive,
  // so the idle window is tighter than the user app's 30 minutes.
  useEffect(() => {
    if (verifying || page === "login") return;
    return watchIdle(15 * 60 * 1000, () => { void handleLogout(); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verifying, page === "login"]);

  // App-wide toast the moment a customer clicks "Connect with adjuster" (or is
  // otherwise escalated) — polls regardless of which admin page is open, so the
  // admin doesn't have to be sitting on the Live Chats tab to notice a customer
  // is waiting. `seenChatIds` is seeded (not toasted) on the first successful
  // fetch so reopening the admin panel doesn't replay every already-waiting chat.
  const seenChatIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (verifying || page === "login") return;
    let cancelled = false;
    async function tick() {
      try {
        const rooms = await listChatInbox();
        if (cancelled) return;
        const waiting = rooms.filter((r) => r.status === "escalated" && !r.operator_joined);
        if (seenChatIds.current === null) {
          seenChatIds.current = new Set(waiting.map((r) => r.room_id));
          return;
        }
        for (const r of waiting) {
          if (!seenChatIds.current.has(r.room_id)) {
            seenChatIds.current.add(r.room_id);
            toast(`${r.claim_id ?? "A customer"} wants to connect with a human adjuster`, "info");
          }
        }
      } catch {
        // transient poll failure — try again next tick
      }
    }
    tick();
    const id = setInterval(tick, 6000);
    return () => { cancelled = true; clearInterval(id); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verifying, page === "login"]);

  function handleAuth(auth: AdminAuthOut) {
    setAdminName(auth.name);
    setPage("overview");
    purgeUserSession();
  }

  async function handleLogout() {
    try { await adminLogout(); } catch { /* expired token — ignore */ }
    localStorage.removeItem("admin_token");
    localStorage.removeItem("admin_name");
    window.location.href = "/";
  }

  function handleNavigate(dest: string) {
    setPage(dest as AdminPage);
  }

  /** Primary job click handler — opens enterprise claim detail workspace. */
  function handleSelectJob(jobId: string, from?: AdminPage) {
    setSelectedJobId(jobId);
    setReturnPage(from ?? "jobs");
    setPage("claim-detail");
  }

  function handleBack() {
    setPage(returnPage);
    setSelectedJobId(null);
  }

  // ── Auth gates ──────────────────────────────────────────────────────────────

  function renderPage() {

  // While verifying the stored token with the server, show a minimal spinner
  // so no admin UI flashes before the check completes.
  if (verifying) {
    return (
      <div style={{
        minHeight: "100vh", background: "#0a0a0a",
        display: "flex", alignItems: "center", justifyContent: "center",
        flexDirection: "column", gap: "14px",
        fontFamily: "'Inter', system-ui, sans-serif",
      }}>
        <div style={{
          width: "36px", height: "36px", borderRadius: "50%",
          border: "3px solid #2a2a2a", borderTopColor: "#d4a843",
          animation: "adminSpin 0.7s linear infinite",
        }} />
        <span style={{ fontSize: "13px", color: "#555", letterSpacing: "0.04em" }}>Verifying session…</span>
        <style>{`@keyframes adminSpin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (page === "login") {
    return <AdminLoginPage onAuth={handleAuth} />;
  }

  // ── Enterprise claim detail workspace (full-screen, no sidebar) ─────────────
  if (page === "claim-detail" && selectedJobId) {
    return (
      <AdminClaimDetailPage
        jobId={selectedJobId}
        adminName={adminName}
        onBack={handleBack}
      />
    );
  }

  // ── Legacy correction workspace (full-screen, no sidebar) ──────────────────
  if (page === "correction" && selectedJobId) {
    return (
      <AdminCorrectionPage
        jobId={selectedJobId}
        adminName={adminName}
        onBack={handleBack}
      />
    );
  }

  // ── Main pages (all share sidebar) ─────────────────────────────────────────
  if (page === "users") {
    return (
      <AdminUsersPage
        adminName={adminName}
        onNavigate={handleNavigate}
        onLogout={handleLogout}
        onSelectJob={(id) => handleSelectJob(id, "users")}
      />
    );
  }

  if (page === "jobs") {
    return (
      <AdminJobsPage
        adminName={adminName}
        onNavigate={handleNavigate}
        onLogout={handleLogout}
        onSelectJob={(id) => handleSelectJob(id, "jobs")}
      />
    );
  }

  if (page === "export") {
    return <AdminExportPage adminName={adminName} onNavigate={handleNavigate} onLogout={handleLogout} />;
  }

  if (page === "analytics") {
    return <AdminAnalyticsPage adminName={adminName} onNavigate={handleNavigate} onLogout={handleLogout} />;
  }

  if (page === "pipeline") {
    return <AdminPipelinePage adminName={adminName} onNavigate={handleNavigate} onLogout={handleLogout} />;
  }

  if (page === "notifications") {
    return (
      <AdminNotificationsPage
        adminName={adminName}
        onNavigate={handleNavigate}
        onLogout={handleLogout}
        onSelectJob={(id) => handleSelectJob(id, "notifications")}
      />
    );
  }

  if (page === "settings") {
    return <AdminSettingsPage adminName={adminName} onNavigate={handleNavigate} onLogout={handleLogout} />;
  }

  if (page === "chats") {
    return <AdminChatPage adminName={adminName} onNavigate={handleNavigate} onLogout={handleLogout} />;
  }


  // Default: overview
  return (
    <AdminOverviewPage
      adminName={adminName}
      onNavigate={handleNavigate}
      onLogout={handleLogout}
      onSelectJob={(id) => handleSelectJob(id, "overview")}
    />
  );
  }

  return (
    <>
      <AdminErrorBoundary
        resetKey={`${page}:${selectedJobId ?? ""}`}
        onReset={() => { setSelectedJobId(null); setPage("overview"); }}
      >
        {renderPage()}
      </AdminErrorBoundary>
      <ToastHost />
    </>
  );
}
