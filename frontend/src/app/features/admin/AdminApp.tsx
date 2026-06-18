/**
 * AdminApp — root component for the admin portal at /admin.
 * Completely isolated from the regular user App.
 * Manages: login state, page routing between Jobs and Correction.
 */

import { useState } from "react";
import { AdminAuthOut, adminLogout } from "./adminApi";
import { AdminLoginPage } from "./AdminLoginPage";
import { AdminSignupPage } from "./AdminSignupPage";
import { AdminJobsPage } from "./AdminJobsPage";
import { AdminCorrectionPage } from "./AdminCorrectionPage";

type AdminPage = "login" | "signup" | "jobs" | "correction";

export function AdminApp() {
  const [page, setPage] = useState<AdminPage>(() => {
    return localStorage.getItem("admin_token") ? "jobs" : "login";
  });
  const [adminName, setAdminName] = useState(() => localStorage.getItem("admin_name") ?? "Admin");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  function handleAuth(auth: AdminAuthOut) {
    setAdminName(auth.name);
    setPage("jobs");
  }

  async function handleLogout() {
    try {
      await adminLogout();
    } catch {
      // ignore — token may already be expired
    }
    localStorage.removeItem("admin_token");
    localStorage.removeItem("admin_name");
    setPage("login");
    setSelectedJobId(null);
  }

  function handleSelectJob(jobId: string) {
    setSelectedJobId(jobId);
    setPage("correction");
  }

  function handleBack() {
    setPage("jobs");
    setSelectedJobId(null);
  }

  if (page === "login") {
    return <AdminLoginPage onAuth={handleAuth} onSignup={() => setPage("signup")} />;
  }

  if (page === "signup") {
    return <AdminSignupPage onAuth={handleAuth} onBackToLogin={() => setPage("login")} />;
  }

  if (page === "correction" && selectedJobId) {
    return (
      <AdminCorrectionPage
        jobId={selectedJobId}
        adminName={adminName}
        onBack={handleBack}
      />
    );
  }

  return (
    <AdminJobsPage
      adminName={adminName}
      onSelectJob={handleSelectJob}
      onLogout={handleLogout}
    />
  );
}
