/**
 * AdminApp — root component for the admin portal at /admin.
 * Completely isolated from the regular user App.
 *
 * Pages:
 *   login        — auth gate
 *   signup       — registration
 *   overview     — system-wide analytics dashboard (default after login)
 *   jobs         — assessment job list + HITL correction queue
 *   users        — all registered users with details
 *   claim-detail — enterprise claim inspection workspace (replaces correction)
 *   correction   — legacy canvas correction workspace (kept for deep links)
 */

import { useState } from "react";
import { AdminAuthOut, adminLogout } from "./adminApi";
import { AdminLoginPage }         from "./AdminLoginPage";
import { AdminSignupPage }        from "./AdminSignupPage";
import { AdminOverviewPage }      from "./AdminOverviewPage";
import { AdminJobsPage }          from "./AdminJobsPage";
import { AdminUsersPage }         from "./AdminUsersPage";
import { AdminCorrectionPage }    from "./AdminCorrectionPage";
import { AdminClaimDetailPage }   from "./AdminClaimDetailPage";
import { AdminAnalyticsPage }     from "./AdminAnalyticsPage";
import { AdminExportPage }        from "./AdminExportPage";
import { AdminNotificationsPage } from "./AdminNotificationsPage";
import { AdminSettingsPage }      from "./AdminSettingsPage";

type AdminPage = "login" | "signup" | "overview" | "jobs" | "users" | "correction" | "claim-detail" | "analytics" | "export" | "notifications" | "settings";

export function AdminApp() {
  const [page,          setPage]          = useState<AdminPage>(() =>
    localStorage.getItem("admin_token") ? "overview" : "login"
  );
  const [adminName,     setAdminName]     = useState(() => localStorage.getItem("admin_name") ?? "Admin");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [returnPage,    setReturnPage]    = useState<AdminPage>("jobs");

  function handleAuth(auth: AdminAuthOut) {
    setAdminName(auth.name);
    setPage("overview");
  }

  async function handleLogout() {
    try { await adminLogout(); } catch { /* expired token — ignore */ }
    localStorage.removeItem("admin_token");
    localStorage.removeItem("admin_name");
    setPage("login");
    setSelectedJobId(null);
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
  if (page === "login") {
    return <AdminLoginPage onAuth={handleAuth} onSignup={() => setPage("signup")} />;
  }
  if (page === "signup") {
    return <AdminSignupPage onAuth={handleAuth} onBackToLogin={() => setPage("login")} />;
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
