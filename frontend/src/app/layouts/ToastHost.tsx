import { useEffect, useState } from "react";
import { Check, AlertTriangle, Info, X } from "lucide-react";
import { getToasts, subscribeToasts, dismissToast, type Toast } from "../lib/toast";

const TONE: Record<Toast["tone"], { bg: string; icon: React.ReactNode }> = {
  success: { bg: "#16a34a", icon: <Check size={13} color="#fff" strokeWidth={3} /> },
  error: { bg: "#dc2626", icon: <AlertTriangle size={13} color="#fff" /> },
  info: { bg: "#685D54", icon: <Info size={13} color="#fff" /> },
};

export function ToastHost() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    const sync = () => setItems([...getToasts()]);
    sync();
    return subscribeToasts(sync);
  }, []);

  return (
    <div style={{ position: "fixed", bottom: "24px", right: "24px", zIndex: 9999, display: "flex", flexDirection: "column", gap: "10px", pointerEvents: "none" }}>
      <style>{`@keyframes toastIn { from { opacity: 0; transform: translateY(14px) scale(0.97); } to { opacity: 1; transform: none; } }`}</style>
      {items.map((t) => {
        const tone = TONE[t.tone];
        return (
          <div key={t.id} style={{
            pointerEvents: "auto", display: "flex", alignItems: "center", gap: "12px",
            minWidth: "240px", maxWidth: "360px", background: "#232323", color: "#fff",
            borderRadius: "12px", padding: "13px 14px 13px 16px",
            boxShadow: "0 14px 38px rgba(20,20,20,0.30)",
            animation: "toastIn 0.32s cubic-bezier(0.16,1,0.3,1) both",
          }}>
            <span style={{ width: "22px", height: "22px", borderRadius: "50%", background: tone.bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{tone.icon}</span>
            <span style={{ fontSize: "13px", fontWeight: 600, flex: 1 }}>{t.message}</span>
            <button onClick={() => dismissToast(t.id)} aria-label="Dismiss"
              style={{ background: "transparent", border: "none", color: "rgba(255,255,255,0.55)", cursor: "pointer", display: "flex", padding: "2px" }}
              onMouseEnter={(e) => (e.currentTarget.style.color = "#fff")} onMouseLeave={(e) => (e.currentTarget.style.color = "rgba(255,255,255,0.55)")}>
              <X size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
