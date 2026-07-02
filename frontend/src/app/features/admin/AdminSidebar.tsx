import { Car, ClipboardList, Home, LogOut, Users, BarChart2, Bell, Settings } from "lucide-react";
import { ADMIN_SIDEBAR } from "./adminTheme";

// Selected/hover surface that reads clearly against the Stone sidebar.
const SIDEBAR_ACTIVE = "#EBEFF0";

export interface AdminSidebarProps {
  adminName: string;
  activePage: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
}

const NAV = [
  { page: "overview",  icon: <Home size={18} />,          label: "Overview" },
  { page: "jobs",      icon: <ClipboardList size={18} />, label: "Assessment Jobs" },
  { page: "users",     icon: <Users size={18} />,         label: "User Management" },
  { page: "analytics", icon: <BarChart2 size={18} />,     label: "Analytics" },
];

const SYSTEM_NAV = [
  { page: "notifications", icon: <Bell size={18} />,     label: "Notifications" },
  { page: "settings",      icon: <Settings size={18} />, label: "Settings" },
];

function NavButton({ item, active, onNavigate }: { item: { page: string; icon: React.ReactNode; label: string }; active: boolean; onNavigate: (p: string) => void }) {
  return (
    <button onClick={() => onNavigate(item.page)}
      style={{ width: "100%", display: "flex", alignItems: "center", gap: "12px", padding: "10px 20px", background: active ? SIDEBAR_ACTIVE : "transparent", border: "none", cursor: "pointer", color: active ? "#232323" : "#4a463f", borderLeft: active ? "2px solid #232323" : "2px solid transparent", fontSize: "13.5px", fontWeight: active ? 600 : 400, textAlign: "left", transition: "all 0.12s" }}
      onMouseEnter={(e) => { if (!active) { (e.currentTarget as HTMLElement).style.color = "#232323"; (e.currentTarget as HTMLElement).style.background = "rgba(255,255,255,0.45)"; } }}
      onMouseLeave={(e) => { if (!active) { (e.currentTarget as HTMLElement).style.color = "#4a463f"; (e.currentTarget as HTMLElement).style.background = "transparent"; } }}>
      <span style={{ flexShrink: 0 }}>{item.icon}</span>
      <span>{item.label}</span>
    </button>
  );
}

export function AdminSidebar({ adminName, activePage, onNavigate, onLogout }: AdminSidebarProps) {
  return (
    <aside style={{
      width: "240px", minWidth: "240px", background: "#ffffff",
      display: "flex", flexDirection: "column", height: "100vh",
      borderRight: "1px solid #E5DED2", position: "sticky", top: 0,
    }}>
      {/* Logo */}
      <div style={{ padding: "18px 20px", borderBottom: "1px solid #E5DED2", display: "flex", alignItems: "center", gap: "12px", minHeight: "64px" }}>
        <div style={{ width: "34px", height: "34px", background: "#232323", borderRadius: "8px", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Car size={20} color="#ffffff" />
        </div>
        <div>
          <div style={{ color: "#232323", fontSize: "14px", fontWeight: 700, lineHeight: 1.2 }}>VehicleDamageAI</div>
          <div style={{ color: "#A39382", fontSize: "10px", letterSpacing: "0.06em" }}>ADMIN PANEL</div>
        </div>
      </div>

      {/* Nav */}
      <nav style={{ padding: "16px 0 8px", flex: 1, overflowY: "auto" }}>
        <div style={{ padding: "0 22px 8px", color: "#A39382", fontSize: "10px", letterSpacing: "0.08em", fontWeight: 700 }}>MAIN MENU</div>
        {NAV.map((item) => <NavButton key={item.page} item={item} active={activePage === item.page} onNavigate={onNavigate} />)}
        <div style={{ padding: "18px 22px 8px", color: "#A39382", fontSize: "10px", letterSpacing: "0.08em", fontWeight: 700 }}>SYSTEM</div>
        {SYSTEM_NAV.map((item) => <NavButton key={item.page} item={item} active={activePage === item.page} onNavigate={onNavigate} />)}
      </nav>

      {/* Admin profile */}
      <div style={{ borderTop: "1px solid #E5DED2", padding: "14px 18px", display: "flex", alignItems: "center", gap: "12px" }}>
        <div style={{ width: "34px", height: "34px", borderRadius: "50%", background: "#232323", display: "flex", alignItems: "center", justifyContent: "center", color: "#ffffff", fontSize: "12px", fontWeight: 800, flexShrink: 0 }}>
          {adminName.slice(0, 2).toUpperCase()}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: "#232323", fontSize: "13px", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{adminName}</div>
          <div style={{ color: "#A39382", fontSize: "11px" }}>Administrator</div>
        </div>
        <button onClick={onLogout} title="Sign out"
          style={{ background: "transparent", border: "none", cursor: "pointer", color: "#A39382", padding: "4px", display: "flex", alignItems: "center" }}
          onMouseEnter={(e) => (e.currentTarget.style.color = "#232323")}
          onMouseLeave={(e) => (e.currentTarget.style.color = "#A39382")}>
          <LogOut size={15} />
        </button>
      </div>
    </aside>
  );
}
