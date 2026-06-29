import { useEffect, useReducer, useState } from "react";
import {
  LayoutDashboard,
  Car,
  PlusCircle,
  Settings,
  Bell,
  FileText,
  ChevronLeft,
  ChevronRight,
  LogOut,
  ClipboardList,
  ClipboardCheck,
  ChevronUp,
  Check,
  Zap,
  Shield,
} from "lucide-react";
import type { VehicleRegistration } from "../types/vehicle";
import { initials, type AuthUser } from "../lib/authStore";
import { getUnseenCount, subscribeClaims } from "../lib/claimsStore";
import { getInspectionState, subscribeInspection } from "../lib/inspectionStore";

interface NavItem {
  icon: React.ReactNode;
  label: string;
  page: string;
  badge?: number;
}

interface SidebarProps {
  currentPage: string;
  onNavigate: (page: string) => void;
  userVehicles: VehicleRegistration[];
  activeVehicle: VehicleRegistration | null;
  onSelectVehicle: (v: VehicleRegistration) => void;
  user?: AuthUser | null;
  onLogout?: () => void;
  initialCollapsed?: boolean;
}

const navItems: NavItem[] = [
  { icon: <LayoutDashboard size={20} />, label: "Dashboard", page: "dashboard" },
  { icon: <PlusCircle size={20} />, label: "Register Vehicle", page: "register" },
  { icon: <ClipboardList size={20} />, label: "Inspections", page: "inspections" },
  { icon: <ClipboardCheck size={20} />, label: "Claims", page: "claims" },
  { icon: <FileText size={20} />, label: "Reports", page: "reports" },
  { icon: <Shield size={20} />, label: "Insurance", page: "insurance" },
];

const bottomItems: NavItem[] = [
  { icon: <Bell size={20} />, label: "Notifications", page: "notifications" },
  { icon: <Settings size={20} />, label: "Settings", page: "settings" },
];

const statusDot: Record<string, string> = {
  active: "#10b981",
  inactive: "#A39382",
  maintenance: "#f97316",
  pending: "#232323",
};

export function Sidebar({ currentPage, onNavigate, userVehicles, activeVehicle, onSelectVehicle, user, onLogout, initialCollapsed = false }: SidebarProps) {
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [unseen, setUnseen] = useState(getUnseenCount());

  useEffect(() => {
    const refresh = () => setUnseen(getUnseenCount());
    refresh();
    return subscribeClaims(refresh);
  }, []);

  const [, forceUpdate] = useReducer((n) => n + 1, 0);
  useEffect(() => subscribeInspection(forceUpdate), []);
  const { analyzing, progress } = getInspectionState();

  return (
    <aside
      style={{
        width: collapsed ? "68px" : "260px",
        minWidth: collapsed ? "68px" : "260px",
        background: "#ffffff",
        transition: "width 0.2s ease, min-width 0.2s ease",
        display: "flex",
        flexDirection: "column",
        height: "100%",
        position: "relative",
        borderRight: "1px solid #E5DED2",
      }}
    >
      <style>{`
        @keyframes sbIn { from { opacity: 0; transform: translateX(-10px); } to { opacity: 1; transform: none; } }
      `}</style>
      {/* Logo */}
      <div
        style={{
          padding: collapsed ? "18px 0" : "18px 20px",
          borderBottom: "1px solid #E5DED2",
          display: "flex",
          alignItems: "center",
          gap: "12px",
          justifyContent: collapsed ? "center" : "flex-start",
          minHeight: "64px",
        }}
      >
        <div
          style={{
            width: "34px",
            height: "34px",
            background: "var(--accent, #232323)",
            borderRadius: "8px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Car size={20} color="var(--accent-foreground, #ffffff)" />
        </div>
        {!collapsed && (
          <div>
            <div style={{ color: "#232323", fontSize: "15px", fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1.2 }}>VehicleDamage&thinsp;AI</div>
            <div style={{ color: "#A39382", fontSize: "10px", letterSpacing: "0.14em", fontWeight: 600 }}>VEHICLE REGISTRY</div>
          </div>
        )}
      </div>

      {/* Collapse toggle */}
      <button
        onClick={() => setCollapsed(!collapsed)}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        style={{
          position: "absolute",
          right: "-12px",
          top: "76px",
          width: "24px",
          height: "24px",
          background: "var(--accent, #232323)",
          border: "2px solid #ffffff",
          borderRadius: "50%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          zIndex: 10,
          color: "var(--accent-foreground, #ffffff)",
          boxShadow: "0 2px 6px rgba(15,23,42,0.18)",
        }}
      >
        {collapsed ? <ChevronRight size={12} /> : <ChevronLeft size={12} />}
      </button>

      {/* AI analysis in-progress banner */}
      {analyzing && (
        <button
          onClick={() => onNavigate("inspections")}
          title="AI analysis running — click to view"
          style={{
            width: "100%", border: "none", cursor: "pointer", textAlign: "left",
            background: "rgba(20,20,20,0.07)",
            borderBottom: "1px solid rgba(20,20,20,0.15)",
            padding: collapsed ? "10px 0" : "10px 14px",
            display: "flex", alignItems: "center",
            gap: collapsed ? 0 : "10px",
            justifyContent: collapsed ? "center" : "flex-start",
          }}
        >
          <div style={{ width: "26px", height: "26px", background: "var(--accent, #232323)", borderRadius: "6px", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, animation: "pulse 1.2s infinite" }}>
            <Zap size={14} color="var(--accent-foreground, #ffffff)" />
          </div>
          {!collapsed && (
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: "11px", fontWeight: 700, color: "#232323" }}>AI Analysing…</div>
              <div style={{ fontSize: "10px", color: "#A39382" }}>{Math.round(Math.min(progress, 99))}% — tap to view</div>
            </div>
          )}
        </button>
      )}

      {/* Section label */}
      {!collapsed && (
        <div style={{ padding: "20px 22px 10px", color: "#A39382", fontSize: "10px", letterSpacing: "0.16em", fontWeight: 700 }}>
          MAIN MENU
        </div>
      )}

      {/* Nav */}
      <nav style={{ flex: 1, padding: collapsed ? "10px 0" : "0", overflowY: "auto" }}>
        {navItems.map((item, i) => {
          const active = currentPage === item.page;
          return (
            <NavButton key={item.page} item={item} active={active} collapsed={collapsed} onNavigate={onNavigate} index={i} />
          );
        })}

        {!collapsed && (
          <div style={{ padding: "20px 22px 10px", color: "#A39382", fontSize: "10px", letterSpacing: "0.16em", fontWeight: 700, marginTop: "6px" }}>
            SYSTEM
          </div>
        )}

        {bottomItems.map((item, i) => {
          const active = currentPage === item.page;
          const withBadge = item.page === "notifications" && unseen > 0 ? { ...item, badge: unseen } : item;
          return (
            <NavButton key={item.page} item={withBadge} active={active} collapsed={collapsed} onNavigate={onNavigate} index={navItems.length + i} />
          );
        })}
      </nav>

      {/* Vehicle Switcher */}
      <div style={{ borderTop: "1px solid #E5DED2", position: "relative" }}>
        {/* Switcher popup */}
        {switcherOpen && !collapsed && (
          <div
            style={{
              position: "absolute",
              bottom: "calc(100% + 8px)",
              left: "12px",
              right: "12px",
              background: "#ffffff",
              border: "1px solid #E5DED2",
              borderRadius: "12px",
              overflow: "hidden",
              boxShadow: "0 -12px 40px rgba(15,23,42,0.15)",
              zIndex: 20,
            }}
          >
            <div style={{ padding: "12px 16px 8px", fontSize: "11px", fontWeight: 700, color: "#A39382", letterSpacing: "0.08em" }}>
              YOUR VEHICLES
            </div>
            {userVehicles.map((v) => {
              const isActive = activeVehicle?.id === v.id;
              return (
                <button
                  key={v.id}
                  onClick={() => { onSelectVehicle(v); setSwitcherOpen(false); }}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    gap: "12px",
                    padding: "11px 16px",
                    background: isActive ? "#EFE8DC" : "transparent",
                    border: "none",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                  onMouseEnter={(e) => !isActive && (e.currentTarget.style.background = "#EFE8DC")}
                  onMouseLeave={(e) => !isActive && (e.currentTarget.style.background = "transparent")}
                >
                  <div
                    style={{
                      width: "32px",
                      height: "32px",
                      background: isActive ? "#232323" : "#EFE8DC",
                      borderRadius: "6px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: "11px",
                      fontWeight: 800,
                      color: isActive ? "#ffffff" : "#685D54",
                      flexShrink: 0,
                    }}
                  >
                    {v.make.slice(0, 2).toUpperCase()}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "14px", fontWeight: 500, color: isActive ? "#232323" : "#232323", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {v.year} {v.make} {v.model}
                    </div>
                    <div style={{ fontSize: "11px", color: "#A39382", marginTop: "2px" }}>{v.licenseplate}</div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <span style={{ width: "7px", height: "7px", borderRadius: "50%", background: statusDot[v.status] ?? "#A39382", flexShrink: 0 }} />
                    {isActive && <Check size={14} color="#232323" />}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Active vehicle button */}
        <button
          onClick={() => setSwitcherOpen(!switcherOpen)}
          title={collapsed ? activeVehicle ? `${activeVehicle.make} ${activeVehicle.model}` : "Select Vehicle" : undefined}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            gap: "12px",
            padding: collapsed ? "16px 0" : "14px 18px",
            justifyContent: collapsed ? "center" : "flex-start",
            background: "transparent",
            border: "none",
            cursor: "pointer",
            borderBottom: "1px solid #E5DED2",
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "#EFE8DC")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
        >
          {activeVehicle ? (
            <>
              <div
                style={{
                  width: "34px",
                  height: "34px",
                  background: "var(--accent, #232323)",
                  borderRadius: "7px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "11px",
                  fontWeight: 800,
                  color: "var(--accent-foreground, #ffffff)",
                  flexShrink: 0,
                }}
              >
                {activeVehicle.make.slice(0, 2).toUpperCase()}
              </div>
              {!collapsed && (
                <>
                  <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                    <div style={{ fontSize: "13px", color: "#232323", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {activeVehicle.make} {activeVehicle.model}
                    </div>
                    <div style={{ fontSize: "11px", color: "#A39382", marginTop: "1px" }}>{activeVehicle.licenseplate}</div>
                  </div>
                  <ChevronUp size={15} color={switcherOpen ? "#232323" : "#A39382"} style={{ transform: switcherOpen ? "none" : "rotate(180deg)", transition: "transform 0.2s" }} />
                </>
              )}
            </>
          ) : (
            <>
              <div
                style={{
                  width: "34px",
                  height: "34px",
                  background: "#EFE8DC",
                  borderRadius: "7px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  border: "1px dashed #D8CFBF",
                }}
              >
                <Car size={15} color="#A39382" />
              </div>
              {!collapsed && (
                <span style={{ fontSize: "13px", color: "#A39382", fontWeight: 500 }}>Select vehicle…</span>
              )}
            </>
          )}
        </button>
      </div>

      {/* User profile */}
      <div
        style={{
          padding: collapsed ? "14px 0" : "14px 18px",
          display: "flex",
          alignItems: "center",
          gap: "12px",
          justifyContent: collapsed ? "center" : "flex-start",
        }}
      >
        <div
          style={{
            width: "34px",
            height: "34px",
            borderRadius: "50%",
            background: "var(--accent, #232323)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--accent-foreground, #ffffff)",
            fontSize: "12px",
            fontWeight: 800,
            flexShrink: 0,
          }}
        >
          {user ? initials(user.name) : "U"}
        </div>
        {!collapsed && (
          <>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ color: "#232323", fontSize: "13px", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {user?.name ?? "Guest"}
              </div>
              <div style={{ color: "#A39382", fontSize: "11px", marginTop: "1px" }}>{user?.phone ?? ""}</div>
            </div>
            <button
              onClick={onLogout}
              style={{ background: "transparent", border: "none", cursor: "pointer", color: "#A39382", padding: "4px", display: "flex", alignItems: "center" }}
              title="Logout"
              onMouseEnter={(e) => (e.currentTarget.style.color = "#232323")}
              onMouseLeave={(e) => (e.currentTarget.style.color = "#A39382")}
            >
              <LogOut size={15} />
            </button>
          </>
        )}
      </div>
    </aside>
  );
}

function NavButton({ item, active, collapsed, onNavigate, index = 0 }: { item: NavItem; active: boolean; collapsed: boolean; onNavigate: (p: string) => void; index?: number }) {
  return (
    <button
      onClick={() => onNavigate(item.page)}
      title={collapsed ? item.label : undefined}
      style={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: "12px",
        padding: collapsed ? "12px 0" : "11px 20px",
        justifyContent: collapsed ? "center" : "flex-start",
        background: active ? "#EFE8DC" : "transparent",
        border: "none",
        cursor: "pointer",
        color: active ? "#232323" : "#685D54",
        borderLeft: active ? "3px solid var(--accent, #232323)" : "3px solid transparent",
        transition: "color 0.12s ease, background 0.12s ease",
        fontSize: "14px",
        fontWeight: active ? 600 : 400,
        textAlign: "left",
        animation: "sbIn 0.5s cubic-bezier(0.16,1,0.3,1) both",
        animationDelay: `${0.04 + index * 0.045}s`,
      }}
      onMouseEnter={(e) => {
        if (!active) {
          (e.currentTarget as HTMLButtonElement).style.color = "#232323";
          (e.currentTarget as HTMLButtonElement).style.background = "#EFE8DC";
        }
      }}
      onMouseLeave={(e) => {
        if (!active) {
          (e.currentTarget as HTMLButtonElement).style.color = "#685D54";
          (e.currentTarget as HTMLButtonElement).style.background = "transparent";
        }
      }}
    >
      <span style={{ flexShrink: 0 }}>{item.icon}</span>
      {!collapsed && <span>{item.label}</span>}
      {!collapsed && item.badge && (
        <span style={{ marginLeft: "auto", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", fontSize: "10px", fontWeight: 700, borderRadius: "10px", padding: "2px 7px" }}>
          {item.badge}
        </span>
      )}
    </button>
  );
}
