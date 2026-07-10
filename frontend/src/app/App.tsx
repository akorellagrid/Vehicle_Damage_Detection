import { useEffect, useState } from "react";
import { LandingPage } from "./features/auth/LandingPage";
import { LoginPage } from "./features/auth/LoginPage";
import { SignupPage } from "./features/auth/SignupPage";
import { ForgotPasswordPage } from "./features/auth/ForgotPasswordPage";
import { ResetPasswordPage } from "./features/auth/ResetPasswordPage";
import { Sidebar } from "./layouts/Sidebar";
import { TopBar } from "./layouts/TopBar";
import { ToastHost } from "./layouts/ToastHost";
import { DashboardPage } from "./features/dashboard/DashboardPage";
import { VehicleListPage } from "./features/vehicles/VehicleListPage";
import { RegisterVehiclePage } from "./features/vehicles/RegisterVehiclePage";
import { VehicleDetailPage } from "./features/vehicles/VehicleDetailPage";
import { InspectionPage } from "./features/inspections/InspectionPage";
import { ClaimsPage } from "./features/claims/ClaimsPage";
import { ReportsPage } from "./features/reports/ReportsPage";
import { ComparativeAnalysisPage } from "./features/comparative/ComparativeAnalysisPage";
import { InsurancePage } from "./features/insurance/InsurancePage";
import { NotificationsPage } from "./features/notifications/NotificationsPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { getVehicles, subscribeVehicles, hydrateVehicles, resetVehicles } from "./lib/vehiclesStore";
import { hydrateClaims, resetClaims } from "./lib/claimsStore";
import { hydrateInsurance, resetInsurance } from "./lib/insuranceStore";
import { getCurrentUser, logout, verifySession, type AuthUser } from "./lib/authStore";
import { watchIdle } from "./lib/idleLogout";
import { getSettings, subscribeSettings, hydrateSettings, resetSettings, type AppSettings } from "./lib/settingsStore";
import { onForegroundPush, pushPermissionState } from "./lib/firebase";
import { toast } from "./lib/toast";
import { hydrateUiConfig } from "./lib/uiConfigStore";
import type { VehicleRegistration } from "./types/vehicle";

type Page = string;

const AUTH_PAGES = new Set(["landing", "login", "signup", "forgot-password", "reset-password"]);

const pageMeta: Record<string, { title: string; breadcrumb: string[] }> = {
  dashboard: { title: "Dashboard", breadcrumb: ["Home"] },
  vehicles: { title: "Vehicle Registry", breadcrumb: ["Home", "Vehicles"] },
  register: { title: "Register Vehicle", breadcrumb: ["Home", "Register"] },
  detail: { title: "Vehicle Detail", breadcrumb: ["Home", "Vehicles", "Detail"] },
  inspections: { title: "Inspections", breadcrumb: ["Home", "Inspections"] },
  claims: { title: "Claims", breadcrumb: ["Home", "Claims"] },
  reports: { title: "Reports", breadcrumb: ["Home", "Reports"] },
  comparative: { title: "Comparative Analysis", breadcrumb: ["Home", "Comparative Analysis"] },
  insurance: { title: "Insurance", breadcrumb: ["Home", "Insurance"] },
  notifications: { title: "Notifications", breadcrumb: ["Home", "Notifications"] },
  settings: { title: "Settings", breadcrumb: ["Home", "Settings"] },
};

const MAIN_PAGES = ["dashboard", "vehicles", "register", "detail", "inspections", "claims", "reports", "comparative", "insurance", "notifications", "settings"];

function PlaceholderPage({ title }: { title: string }) {
  return (
    <div style={{ padding: "24px", display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh" }}>
      <div style={{ textAlign: "center" }}>
        <div style={{ width: "52px", height: "52px", background: "var(--accent, #232323)", borderRadius: "14px", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 14px", fontSize: "20px" }}>📋</div>
        <h2 style={{ fontSize: "16px", fontWeight: 700, color: "#232323", marginBottom: "5px" }}>{title}</h2>
        <p style={{ fontSize: "12px", color: "#685D54" }}>This section is coming soon.</p>
      </div>
    </div>
  );
}

/** Determine which page to show based on the URL path at mount time.
 *  /reset-password?token=…  → reset-password page (must come from email link)
 *  /users?page=<main-page>  → that page if logged in (e.g. email deep links),
 *                             falling back to dashboard for an unknown/missing value
 *  /users                   → dashboard if logged in, login form if not
 *  /                        → landing page
 */
function _initPage(): Page {
  if (window.location.pathname === "/reset-password") {
    return "reset-password";
  }
  if (window.location.pathname.startsWith("/users")) {
    if (!getCurrentUser()) return "login";
    const requested = new URLSearchParams(window.location.search).get("page");
    return requested && MAIN_PAGES.includes(requested) ? requested : "dashboard";
  }
  return "landing";
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(getCurrentUser());
  const [currentPage, setCurrentPage] = useState<Page>(_initPage);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | undefined>();
  const [vehicles, setVehicles] = useState<VehicleRegistration[]>(getVehicles());
  const [activeVehicle, setActiveVehicle] = useState<VehicleRegistration | null>(getVehicles()[0] ?? null);
  const [settings, setSettings] = useState<AppSettings>(() => getSettings(getCurrentUser()?.phone ?? ""));

  // Fetch frontend feature flags once (e.g. ui.show_crop_view) — doesn't need auth.
  useEffect(() => {
    void hydrateUiConfig();
  }, []);

  // Keep vehicles + active selection in sync with the store.
  useEffect(() => {
    return subscribeVehicles(() => {
      const v = getVehicles();
      setVehicles(v);
      setActiveVehicle((prev) => {
        const match = prev ? v.find((x) => x.id === prev.id) : undefined;
        // If the active vehicle was deleted, fall back to the first remaining one (or none).
        return match ?? v[0] ?? null;
      });
    });
  }, []);

  // Hydrate the signed-in user's data (vehicles, claims, settings) from the
  // backend on load and whenever the account changes; clear it on logout.
  // hydrateSettings applies the appearance and emits a settings-change event,
  // which the subscription below mirrors into local state.
  useEffect(() => {
    const unsub = subscribeSettings((next) => setSettings(next));
    if (user) {
      hydrateVehicles();
      hydrateClaims();
      hydrateInsurance();
      hydrateSettings();
    } else {
      resetVehicles();
      resetClaims();
      resetInsurance();
      resetSettings();
    }
    return unsub;
  }, [user?.phone]);

  // Security: the cached localStorage user alone must not unlock the app —
  // re-verify the token with the server whenever a session starts (a revoked,
  // expired, or hand-crafted token gets kicked to the login page). While
  // signed in, auto-logout after 30 minutes of inactivity.
  useEffect(() => {
    if (!user) return;
    void verifySession().then((state) => {
      if (state === "invalid") handleLogout();
    });
    return watchIdle(30 * 60 * 1000, handleLogout);
  }, [user?.phone]);

  // Foreground push: if this browser already has push enabled (permission
  // granted via Settings → Notifications), surface pushes that arrive while
  // the tab is open as a toast. Pushes that arrive with the tab closed/
  // backgrounded are handled instead by public/firebase-messaging-sw.js.
  useEffect(() => {
    if (!user || pushPermissionState() !== "granted") return;
    let unsub = () => {};
    void onForegroundPush((payload) => {
      toast(payload.body ?? payload.title ?? "New notification", "info");
    }).then((u) => { unsub = u; });
    return () => unsub();
  }, [user?.phone]);

  // Per-section document title. MUST run on every render (before the auth early
  // return below) so the hook count stays stable when `user` flips on login —
  // a hook after a conditional return crashes the render on the first sign-in.
  useEffect(() => {
    const m = pageMeta[currentPage];
    document.title = m ? `${m.title} · CrashLens` : "CrashLens";
  }, [currentPage]);

  function handleNavigate(page: string, vehicleId?: string) {
    setCurrentPage(page);
    if (vehicleId) setSelectedVehicleId(vehicleId);
    // Keep browser URL in sync: auth/landing pages sit at /, app pages at /users.
    if (page === "landing") {
      history.pushState({}, "", "/");
    } else if (!AUTH_PAGES.has(page)) {
      history.pushState({}, "", "/users");
    }
  }

  function handleAuth(u: AuthUser) {
    setUser(u);
    setCurrentPage("dashboard");
    history.pushState({}, "", "/users");
  }

  function handleLogout() {
    logout();
    setUser(null);
    setCurrentPage("landing");
    history.pushState({}, "", "/");
  }

  // ── Not authenticated → auth pages only ────────────────────────────────────
  if (!user) {
    if (currentPage === "login")           return <LoginPage onNavigate={handleNavigate} onAuth={handleAuth} />;
    if (currentPage === "signup")          return <SignupPage onNavigate={handleNavigate} onAuth={handleAuth} />;
    if (currentPage === "forgot-password") return <ForgotPasswordPage onNavigate={handleNavigate} />;
    if (currentPage === "reset-password")  return <ResetPasswordPage onNavigate={handleNavigate} />;
    return <LandingPage onNavigate={handleNavigate} />;
  }

  // Reset-password page is accessible even when logged in (e.g. clicked link while already signed in)
  if (currentPage === "reset-password") return <ResetPasswordPage onNavigate={handleNavigate} />;

  // Authenticated but explicitly on the landing page (URL = /) — show it as-is.
  if (currentPage === "landing") {
    return <LandingPage onNavigate={handleNavigate} />;
  }

  // Authenticated: never show other auth pages (login/signup/forgot-password).
  const page = AUTH_PAGES.has(currentPage) ? "dashboard" : currentPage;
  const meta = pageMeta[page] ?? { title: page, breadcrumb: ["Home"] };

  // Uniform UI scale — bumps every page's font size + spacing together.
  // Compact mode (from Appearance settings) drops it to a denser 1.0.
  const UI_SCALE = settings.compactMode ? 1 : 1.12;

  return (
    <div style={{ display: "flex", height: `calc(100vh / ${UI_SCALE})`, overflow: "hidden", background: "#FBF7F4", fontFamily: "'Inter', system-ui, -apple-system, sans-serif", zoom: UI_SCALE as unknown as number }}>
      <Sidebar
        currentPage={page}
        onNavigate={handleNavigate}
        userVehicles={vehicles}
        activeVehicle={activeVehicle}
        onSelectVehicle={(v) => setActiveVehicle(v)}
        user={user}
        onLogout={handleLogout}
        initialCollapsed={settings.sidebarCollapsed}
      />

      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <TopBar title={meta.title} breadcrumb={meta.breadcrumb} onNavigate={handleNavigate} />

        <main style={{ flex: 1, overflowY: "auto", scrollbarGutter: "stable", background: "#FBF7F4" }}>
          {page === "dashboard" && <DashboardPage onNavigate={handleNavigate} activeVehicle={activeVehicle} onSelectVehicle={(v) => setActiveVehicle(v)} />}
          {page === "vehicles" && <VehicleListPage onNavigate={handleNavigate} />}
          {page === "register" && <RegisterVehiclePage onNavigate={handleNavigate} />}
          {page === "detail" && <VehicleDetailPage vehicleId={selectedVehicleId} onNavigate={handleNavigate} />}
          {page === "inspections" && <InspectionPage onNavigate={handleNavigate} activeVehicle={activeVehicle} />}
          {page === "claims" && <ClaimsPage onNavigate={handleNavigate} activeVehicle={activeVehicle} />}
          {page === "reports" && <ReportsPage activeVehicle={activeVehicle} onNavigate={handleNavigate} />}
          {page === "comparative" && <ComparativeAnalysisPage activeVehicle={activeVehicle} />}
          {page === "insurance" && <InsurancePage activeVehicle={activeVehicle} user={user} />}
          {page === "notifications" && <NotificationsPage onNavigate={handleNavigate} />}
          {page === "settings" && <SettingsPage />}
          {!MAIN_PAGES.includes(page) && <PlaceholderPage title={meta.title} />}
        </main>
      </div>

      <ToastHost />
    </div>
  );
}
