import { Car, ClipboardList, Home, LogOut, Users, BarChart2, Bell, Settings, MessageSquare, GitCompare, Cpu } from "lucide-react";
import { ADMIN_SIDEBAR, ADMIN_ACCENT_DEEP } from "./adminTheme";

// Active nav item surface: a light tint of the chosen accent.
const SIDEBAR_ACTIVE = "color-mix(in srgb, var(--admin-accent, #5FA8E3) 15%, #ffffff)";

export interface AdminSidebarProps {
  adminName: string;
  activePage: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
}

const NAV = [
  { page: "overview",  icon: <Home size={18} />,          label: "Overview" },
  { page: "jobs",      icon: <ClipboardList size={18} />, label: "Assessment Jobs" },
  { page: "chats",     icon: <MessageSquare size={18} />, label: "Live Chats" },
  { page: "users",     icon: <Users size={18} />,         label: "User Management" },
  { page: "analytics", icon: <BarChart2 size={18} />,     label: "Analytics" },
  { page: "pipeline",  icon: <Cpu size={18} />,           label: "Pipeline Performance" },
  { page: "comparative", icon: <GitCompare size={18} />,  label: "Comparative Analysis" },
];

const SYSTEM_NAV = [
  { page: "notifications", icon: <Bell size={18} />,     label: "Notifications" },
  { page: "settings",      icon: <Settings size={18} />, label: "Settings" },
];

function NavButton({ item, active, onNavigate }: { item: { page: string; icon: React.ReactNode; label: string }; active: boolean; onNavigate: (p: string) => void }) {
  return (
    <button onClick={() => onNavigate(item.page)}
      style={{ width: "100%", display: "flex", alignItems: "center", gap: "12px", padding: "10px 20px", background: active ? SIDEBAR_ACTIVE : "transparent", border: "none", cursor: "pointer", color: active ? "#232323" : "#4a463f", borderLeft: active ? `3px solid var(--admin-accent, ${ADMIN_ACCENT_DEEP})` : "3px solid transparent", fontSize: "13.5px", fontWeight: active ? 600 : 400, textAlign: "left", transition: "all 0.12s" }}
      onMouseEnter={(e) => { if (!active) { (e.currentTarget as HTMLElement).style.color = "#232323"; (e.currentTarget as HTMLElement).style.background = "rgba(255,255,255,0.5)"; } }}
      onMouseLeave={(e) => { if (!active) { (e.currentTarget as HTMLElement).style.color = "#4a463f"; (e.currentTarget as HTMLElement).style.background = "transparent"; } }}>
      <span style={{ flexShrink: 0 }}>{item.icon}</span>
      <span>{item.label}</span>
    </button>
  );
}

export function AdminSidebar({ adminName, activePage, onNavigate, onLogout }: AdminSidebarProps) {
  return (
    <aside style={{
      width: "240px", minWidth: "240px", background: ADMIN_SIDEBAR,
      display: "flex", flexDirection: "column", height: "100vh",
      borderRight: "1px solid rgba(0,0,0,0.12)", position: "sticky", top: 0,
    }}>
      {/* Logo */}
      <div style={{ padding: "18px 20px", borderBottom: "1px solid rgba(0,0,0,0.1)", display: "flex", alignItems: "center", gap: "12px", minHeight: "64px" }}>
        <img src="/logo.png" alt="CrashLens" style={{ width: "52px", height: "52px", objectFit: "contain", flexShrink: 0 }} />
        <div>
          <div style={{ color: "#232323", fontSize: "14px", fontWeight: 700, lineHeight: 1.2 }}>CrashLens</div>
          <div style={{ color: "#57534b", fontSize: "10px", letterSpacing: "0.06em" }}>ADMIN PANEL</div>
        </div>
      </div>

      {/* Nav */}
      <nav style={{ padding: "16px 0 8px", flex: 1, overflowY: "auto" }}>
        <div style={{ padding: "0 22px 8px", color: "#57534b", fontSize: "10px", letterSpacing: "0.08em", fontWeight: 700 }}>MAIN MENU</div>
        {NAV.map((item) => <NavButton key={item.page} item={item} active={activePage === item.page} onNavigate={onNavigate} />)}
        <div style={{ padding: "18px 22px 8px", color: "#57534b", fontSize: "10px", letterSpacing: "0.08em", fontWeight: 700 }}>SYSTEM</div>
        {SYSTEM_NAV.map((item) => <NavButton key={item.page} item={item} active={activePage === item.page} onNavigate={onNavigate} />)}
      </nav>

      {/* Admin profile */}
      <div style={{ borderTop: "1px solid rgba(0,0,0,0.1)", padding: "14px 18px", display: "flex", alignItems: "center", gap: "12px" }}>
        <div style={{ width: "34px", height: "34px", borderRadius: "50%", background: "var(--admin-accent, #232323)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--admin-accent-fg, #ffffff)", fontSize: "12px", fontWeight: 800, flexShrink: 0 }}>
          {adminName.slice(0, 2).toUpperCase()}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: "#232323", fontSize: "13px", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{adminName}</div>
          <div style={{ color: "#57534b", fontSize: "11px" }}>Administrator</div>
        </div>
        <button onClick={onLogout} title="Sign out"
          style={{ background: "transparent", border: "none", cursor: "pointer", color: "#57534b", padding: "4px", display: "flex", alignItems: "center" }}
          onMouseEnter={(e) => (e.currentTarget.style.color = "#232323")}
          onMouseLeave={(e) => (e.currentTarget.style.color = "#57534b")}>
          <LogOut size={15} />
        </button>
      </div>
    </aside>
  );
}
