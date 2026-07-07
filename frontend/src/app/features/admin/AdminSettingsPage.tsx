import { useState } from "react";
import { Settings, LogOut, Bell, Gauge, Info, Palette } from "lucide-react";
import { AdminSidebar } from "./AdminSidebar";
import { ADMIN_ACCENT_SWATCHES, getAdminAccent, setAdminAccent, textOnAccent } from "./adminTheme";

const INK = "#232323", SUB = "#685D54", FAINT = "#9a978f", LINE = "#EAE0D2", SOFT = "#EFE8DC";

interface Props {
  adminName: string;
  onNavigate: (p: string) => void;
  onLogout: () => void;
}

interface Prefs {
  emailOnEscalation: boolean;
  emailOnFraud: boolean;
  compactTables: boolean;
}
const PREFS_KEY = "vda_admin_prefs";
function loadPrefs(): Prefs {
  try { return { emailOnEscalation: true, emailOnFraud: true, compactTables: false, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") }; }
  catch { return { emailOnEscalation: true, emailOnFraud: true, compactTables: false }; }
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button onClick={() => onChange(!on)} aria-pressed={on}
      style={{ width: "42px", height: "24px", borderRadius: "999px", background: on ? INK : "#cfc9bd", border: "none", cursor: "pointer", position: "relative", transition: "background 0.2s", flexShrink: 0 }}>
      <span style={{ position: "absolute", top: "3px", left: on ? "21px" : "3px", width: "18px", height: "18px", borderRadius: "50%", background: "#fff", transition: "left 0.2s", boxShadow: "0 1px 3px rgba(0,0,0,0.25)" }} />
    </button>
  );
}

const card: React.CSSProperties = { background: "#fff", border: `1px solid ${LINE}`, borderRadius: "16px", padding: "22px 24px", boxShadow: "0 1px 2px rgba(130,110,88,0.06)" };

export function AdminSettingsPage({ adminName, onNavigate, onLogout }: Props) {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  function setPref<K extends keyof Prefs>(k: K, v: Prefs[K]) {
    const next = { ...prefs, [k]: v };
    setPrefs(next);
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  }

  const [accent, setAccentState] = useState<string>(getAdminAccent);
  function pickAccent(col: string) { setAccentState(col); setAdminAccent(col); }

  const prefRows: { icon: React.ReactNode; label: string; desc: string; key: keyof Prefs }[] = [
    { icon: <Bell size={16} />, label: "Notify on escalations", desc: "Surface a notification when a claim is escalated for human review.", key: "emailOnEscalation" },
    { icon: <Bell size={16} />, label: "Notify on fraud flags", desc: "Surface a notification when an RC or plate mismatch is flagged.", key: "emailOnFraud" },
    { icon: <Gauge size={16} />, label: "Compact tables", desc: "Denser rows in the jobs and users tables.", key: "compactTables" },
  ];

  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Inter', system-ui, sans-serif", background: "#FBF7F4" }}>
      <AdminSidebar adminName={adminName} activePage="settings" onNavigate={onNavigate} onLogout={onLogout} />

      <div className="anim-page" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <div style={{ height: "60px", background: "#fff", borderBottom: `1px solid ${LINE}`, display: "flex", alignItems: "center", padding: "0 28px", gap: "12px", flexShrink: 0 }}>
          <Settings size={17} color={INK} />
          <span style={{ fontSize: "15px", fontWeight: 700, color: INK }}>Settings</span>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "28px" }}>
          <div style={{ marginBottom: "24px" }}>
            <div style={{ fontSize: "22px", fontWeight: 700, color: INK, letterSpacing: "-0.02em" }}>Admin settings</div>
            <div style={{ fontSize: "13px", color: SUB, marginTop: "5px" }}>Your account and operator preferences.</div>
          </div>

          {/* Profile */}
          <div style={{ ...card, marginBottom: "16px", display: "flex", alignItems: "center", gap: "16px" }}>
            <div style={{ width: "52px", height: "52px", borderRadius: "14px", background: accent, color: textOnAccent(accent), display: "flex", alignItems: "center", justifyContent: "center", fontSize: "16px", fontWeight: 800, flexShrink: 0, transition: "background 0.2s" }}>
              {adminName.slice(0, 2).toUpperCase()}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: "16px", fontWeight: 700, color: INK }}>{adminName}</div>
              <div style={{ fontSize: "12px", color: SUB, marginTop: "2px" }}>Administrator · full pipeline access</div>
            </div>
            <button onClick={onLogout} style={{ display: "inline-flex", alignItems: "center", gap: "7px", background: "#fff", color: "#b91c1c", border: "1px solid #f5b5b5", borderRadius: "10px", padding: "9px 16px", fontSize: "13px", fontWeight: 600, cursor: "pointer" }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "#fdecec")} onMouseLeave={(e) => (e.currentTarget.style.background = "#fff")}>
              <LogOut size={14} /> Sign out
            </button>
          </div>

          {/* Appearance */}
          <div style={{ ...card, marginBottom: "16px" }}>
            <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: FAINT, marginBottom: "16px" }}>Appearance</div>
            <div style={{ display: "flex", alignItems: "center", gap: "14px", flexWrap: "wrap" }}>
              <span style={{ width: "36px", height: "36px", borderRadius: "10px", background: SOFT, color: INK, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Palette size={16} /></span>
              <div style={{ flex: 1, minWidth: "160px" }}>
                <div style={{ fontSize: "14px", fontWeight: 600, color: INK }}>Accent colour</div>
                <div style={{ fontSize: "12px", color: SUB, marginTop: "2px", lineHeight: 1.5 }}>Highlights the active menu item and interactive elements.</div>
              </div>
              <div style={{ display: "flex", gap: "10px" }}>
                {ADMIN_ACCENT_SWATCHES.map((col) => (
                  <button key={col} onClick={() => pickAccent(col)} title={col} aria-label={`Accent ${col}`}
                    style={{ width: "30px", height: "30px", borderRadius: "50%", background: col, cursor: "pointer", padding: 0,
                      border: accent === col ? "3px solid #232323" : "2px solid #EAE0D2", transition: "border-color 0.15s" }} />
                ))}
              </div>
            </div>
          </div>

          {/* Preferences */}
          <div style={{ ...card, marginBottom: "16px", padding: "8px 24px" }}>
            <div style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: FAINT, padding: "16px 0 6px" }}>Preferences</div>
            {prefRows.map((r, i) => (
              <div key={r.key} style={{ display: "flex", alignItems: "center", gap: "14px", padding: "16px 0", borderTop: i === 0 ? "none" : `1px solid ${LINE}` }}>
                <span style={{ width: "36px", height: "36px", borderRadius: "10px", background: SOFT, color: INK, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{r.icon}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: "14px", fontWeight: 600, color: INK }}>{r.label}</div>
                  <div style={{ fontSize: "12px", color: SUB, marginTop: "2px", lineHeight: 1.5 }}>{r.desc}</div>
                </div>
                <Toggle on={prefs[r.key]} onChange={(v) => setPref(r.key, v)} />
              </div>
            ))}
          </div>

          {/* About */}
          <div style={{ ...card, display: "flex", gap: "14px", alignItems: "flex-start" }}>
            <span style={{ width: "36px", height: "36px", borderRadius: "10px", background: SOFT, color: INK, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Info size={16} /></span>
            <div>
              <div style={{ fontSize: "14px", fontWeight: 600, color: INK }}>VehicleDamage AI · Admin</div>
              <div style={{ fontSize: "12px", color: SUB, marginTop: "3px", lineHeight: 1.6 }}>
                Operations console for the AI vehicle-damage assessment pipeline — review escalations, correct detections, monitor jobs and fraud signals.
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
