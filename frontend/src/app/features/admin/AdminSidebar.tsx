import { Car, ClipboardList, Home, LogOut, Shield, Users } from "lucide-react";

export interface AdminSidebarProps {
  adminName: string;
  activePage: string;
  onNavigate: (page: string) => void;
  onLogout: () => void;
}

const NAV = [
  { page: "overview", icon: <Home size={18} />,          label: "Overview" },
  { page: "jobs",     icon: <ClipboardList size={18} />, label: "Assessment Jobs" },
  { page: "users",    icon: <Users size={18} />,         label: "User Management" },
];

export function AdminSidebar({ adminName, activePage, onNavigate, onLogout }: AdminSidebarProps) {
  return (
    <aside style={{
      width: "240px", minWidth: "240px", background: "#0a0a0a",
      display: "flex", flexDirection: "column", height: "100vh",
      borderRight: "1px solid #1e1e1e", position: "sticky", top: 0,
    }}>
      {/* Logo */}
      <div style={{ padding: "18px 20px", borderBottom: "1px solid #1e1e1e", display: "flex", alignItems: "center", gap: "12px", minHeight: "64px" }}>
        <div style={{ width: "34px", height: "34px", background: "var(--accent)", borderRadius: "8px", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Car size={20} color="#0a0a0a" />
        </div>
        <div>
          <div style={{ color: "#ffffff", fontSize: "14px", fontWeight: 700, lineHeight: 1.2 }}>VehicleDamageAI</div>
          <div style={{ color: "#444440", fontSize: "10px", letterSpacing: "0.06em" }}>ADMIN PANEL</div>
        </div>
      </div>

      {/* HITL badge */}
      <div style={{ padding: "12px 20px", borderBottom: "1px solid #1e1e1e" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", background: "rgba(245,197,24,0.08)", border: "1px solid rgba(245,197,24,0.2)", borderRadius: "8px", padding: "8px 12px" }}>
          <Shield size={14} color="var(--accent)" />
          <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--accent)" }}>HITL Reviewer</span>
        </div>
      </div>

      {/* Nav */}
      <nav style={{ padding: "16px 0 8px", flex: 1 }}>
        <div style={{ padding: "0 22px 8px", color: "#333330", fontSize: "10px", letterSpacing: "0.08em", fontWeight: 700 }}>MAIN MENU</div>
        {NAV.map((item) => {
          const active = activePage === item.page;
          return (
            <button key={item.page} onClick={() => onNavigate(item.page)}
              style={{ width: "100%", display: "flex", alignItems: "center", gap: "12px", padding: "11px 20px", background: active ? "#1a1a1a" : "transparent", border: "none", cursor: "pointer", color: active ? "var(--accent)" : "#666660", borderLeft: active ? "2px solid var(--accent)" : "2px solid transparent", fontSize: "14px", fontWeight: active ? 600 : 400, textAlign: "left", transition: "all 0.12s" }}
              onMouseEnter={(e) => { if (!active) { (e.currentTarget as HTMLElement).style.color = "#cccccc"; (e.currentTarget as HTMLElement).style.background = "#111111"; } }}
              onMouseLeave={(e) => { if (!active) { (e.currentTarget as HTMLElement).style.color = "#666660"; (e.currentTarget as HTMLElement).style.background = "transparent"; } }}>
              <span style={{ flexShrink: 0 }}>{item.icon}</span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Admin profile */}
      <div style={{ borderTop: "1px solid #1e1e1e", padding: "14px 18px", display: "flex", alignItems: "center", gap: "12px" }}>
        <div style={{ width: "34px", height: "34px", borderRadius: "50%", background: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center", color: "#0a0a0a", fontSize: "12px", fontWeight: 800, flexShrink: 0 }}>
          {adminName.slice(0, 2).toUpperCase()}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: "#ffffff", fontSize: "13px", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{adminName}</div>
          <div style={{ color: "#444440", fontSize: "11px" }}>Administrator</div>
        </div>
        <button onClick={onLogout} title="Sign out"
          style={{ background: "transparent", border: "none", cursor: "pointer", color: "#444440", padding: "4px", display: "flex", alignItems: "center" }}
          onMouseEnter={(e) => (e.currentTarget.style.color = "var(--accent)")}
          onMouseLeave={(e) => (e.currentTarget.style.color = "#444440")}>
          <LogOut size={15} />
        </button>
      </div>
    </aside>
  );
}
