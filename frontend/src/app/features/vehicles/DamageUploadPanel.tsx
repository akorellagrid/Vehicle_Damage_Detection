import { useRef, useState } from "react";
import { Upload, X, Camera, AlertCircle, CheckCircle, AlertTriangle, Loader } from "lucide-react";
import { apiUploadPlateCheck, type PlateCheckResult } from "../../lib/dataApi";

type CarSide = "front" | "left" | "right" | "back";

interface SideDamage {
  file: File | null;
  preview: string | null;
  notes: string;
}

type DamageMap = Record<CarSide, SideDamage>;

type PlateCheckState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "done"; result: PlateCheckResult }
  | { status: "error"; message: string };

type PlateCheckMap = Partial<Record<CarSide, PlateCheckState>>;

const sideLabels: Record<CarSide, { label: string; icon: string; desc: string }> = {
  front: { label: "Front View", icon: "⬆", desc: "Bumper, hood, headlights" },
  left:  { label: "Left Side",  icon: "⬅", desc: "Driver side panel, doors" },
  right: { label: "Right Side", icon: "➡", desc: "Passenger side panel, doors" },
  back:  { label: "Rear View",  icon: "⬇", desc: "Trunk, taillights, bumper" },
};

const sides: CarSide[] = ["front", "left", "right", "back"];

export interface DamageUploadPanelProps {
  /** Vehicle client ID — used as job_id for the plate OCR API call. */
  vehicleId?: string;
  /** User-entered license plate to cross-check detected plates against. */
  expectedPlate?: string;
}

export function DamageUploadPanel({ vehicleId, expectedPlate }: DamageUploadPanelProps = {}) {
  const [damages, setDamages] = useState<DamageMap>({
    front: { file: null, preview: null, notes: "" },
    left:  { file: null, preview: null, notes: "" },
    right: { file: null, preview: null, notes: "" },
    back:  { file: null, preview: null, notes: "" },
  });
  const [activeNote, setActiveNote] = useState<CarSide | null>(null);
  const [plateChecks, setPlateChecks] = useState<PlateCheckMap>({});

  const fileInputRefs = useRef<Record<CarSide, HTMLInputElement | null>>({
    front: null,
    left:  null,
    right: null,
    back:  null,
  });

  async function handleFileChange(side: CarSide, e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const preview = URL.createObjectURL(file);
    setDamages((prev) => ({ ...prev, [side]: { ...prev[side], file, preview } }));

    // Auto-run plate OCR when vehicleId is provided
    if (vehicleId) {
      setPlateChecks((prev) => ({ ...prev, [side]: { status: "checking" } }));
      try {
        const result = await apiUploadPlateCheck(vehicleId, file, expectedPlate);
        setPlateChecks((prev) => ({ ...prev, [side]: { status: "done", result } }));
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Plate check failed";
        setPlateChecks((prev) => ({ ...prev, [side]: { status: "error", message: msg } }));
      }
    }
  }

  function handleRemove(side: CarSide) {
    if (damages[side].preview) URL.revokeObjectURL(damages[side].preview!);
    setDamages((prev) => ({ ...prev, [side]: { file: null, preview: null, notes: prev[side].notes } }));
    setPlateChecks((prev) => ({ ...prev, [side]: { status: "idle" } }));
    if (fileInputRefs.current[side]) fileInputRefs.current[side]!.value = "";
  }

  function handleNotesChange(side: CarSide, value: string) {
    setDamages((prev) => ({ ...prev, [side]: { ...prev[side], notes: value } }));
  }

  const uploadedCount = sides.filter((s) => damages[s].file !== null).length;

  function PlateBadge({ side }: { side: CarSide }) {
    const check = plateChecks[side];
    if (!check || check.status === "idle") return null;

    if (check.status === "checking") {
      return (
        <div style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "10px", color: "#1d4ed8", marginTop: "6px" }}>
          <Loader size={10} style={{ animation: "spin 1s linear infinite" }} />
          Checking plate…
        </div>
      );
    }

    if (check.status === "error") {
      return (
        <div style={{ fontSize: "10px", color: "#685D54", marginTop: "6px" }}>
          Plate check unavailable
        </div>
      );
    }

    const { cross_check, best_plate } = check.result;
    const ccStatus = cross_check?.status;

    if (ccStatus === "MATCH") {
      return (
        <div style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "10px", color: "#065f46", marginTop: "6px", background: "#d1fae5", borderRadius: "4px", padding: "2px 6px" }}>
          <CheckCircle size={10} />
          Plate matched: <strong>{best_plate}</strong>
        </div>
      );
    }

    if (ccStatus === "MISMATCH") {
      return (
        <div style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "10px", color: "#991b1b", marginTop: "6px", background: "#fef2f2", borderRadius: "4px", padding: "2px 6px" }}>
          <AlertTriangle size={10} />
          Mismatch: detected <strong>{best_plate || "—"}</strong>, expected <strong>{cross_check.expected || "—"}</strong>
        </div>
      );
    }

    if (ccStatus === "SKIPPED" && !best_plate) {
      return (
        <div style={{ fontSize: "10px", color: "#685D54", marginTop: "6px" }}>
          No plate detected in this image
        </div>
      );
    }

    // NO_RC or any other: show detected plate only
    return best_plate ? (
      <div style={{ fontSize: "10px", color: "#685D54", marginTop: "6px" }}>
        Detected plate: <strong>{best_plate}</strong>
      </div>
    ) : null;
  }

  return (
    <div>
      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>

      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px" }}>
        <div>
          <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#232323" }}>Vehicle Damage Documentation</h3>
          <p style={{ fontSize: "11px", color: "#685D54", marginTop: "2px" }}>
            Upload photos for all 4 sides. Supported: JPG, PNG, WEBP (max 10MB)
            {vehicleId && " — plate number will be verified automatically on upload."}
          </p>
        </div>
        <div style={{ background: uploadedCount === 4 ? "#d1fae5" : "#EFE8DC", color: uploadedCount === 4 ? "#065f46" : "#685D54", fontSize: "11px", fontWeight: 600, padding: "4px 10px", borderRadius: "20px" }}>
          {uploadedCount}/4 uploaded
        </div>
      </div>

      {/* Upload zones */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gridTemplateRows: "auto auto", gap: "12px" }}>
        {sides.map((side) => {
          const info    = sideLabels[side];
          const dmg     = damages[side];
          const hasImage = dmg.preview !== null;

          return (
            <div
              key={side}
              style={{ background: "#EFE8DC", border: `2px dashed ${hasImage ? "#232323" : "rgba(0,0,0,0.12)"}`, borderRadius: "12px", padding: "16px", position: "relative", transition: "border-color 0.2s" }}
            >
              {/* Side label */}
              <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "10px" }}>
                <div style={{ width: "28px", height: "28px", background: hasImage ? "#232323" : "#E5DED2", borderRadius: "6px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "13px" }}>
                  {info.icon}
                </div>
                <div>
                  <div style={{ fontSize: "12px", fontWeight: 600, color: "#232323" }}>{info.label}</div>
                  <div style={{ fontSize: "10px", color: "#685D54" }}>{info.desc}</div>
                </div>
              </div>

              {/* Image area */}
              {hasImage ? (
                <div style={{ position: "relative", marginBottom: "10px" }}>
                  <img
                    src={dmg.preview!}
                    alt={`${side} damage`}
                    style={{ width: "100%", height: "120px", objectFit: "cover", borderRadius: "8px", display: "block" }}
                  />
                  <button
                    onClick={() => handleRemove(side)}
                    style={{ position: "absolute", top: "6px", right: "6px", width: "22px", height: "22px", background: "var(--accent, #232323)", border: "none", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "var(--accent-foreground, #ffffff)" }}
                  >
                    <X size={11} />
                  </button>
                  <PlateBadge side={side} />
                </div>
              ) : (
                <button
                  onClick={() => fileInputRefs.current[side]?.click()}
                  style={{ width: "100%", height: "100px", background: "transparent", border: "none", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "6px", color: "#685D54", marginBottom: "10px", borderRadius: "8px", transition: "background 0.15s" }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = "#EFE8DC")}
                  onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                >
                  <div style={{ width: "40px", height: "40px", background: "#E5DED2", borderRadius: "10px", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Camera size={18} color="#685D54" />
                  </div>
                  <span style={{ fontSize: "11px", fontWeight: 500 }}>Click to upload</span>
                  <span style={{ fontSize: "10px", color: "#aaaaaa" }}>or drag & drop</span>
                </button>
              )}

              {/* Notes toggle */}
              <button
                onClick={() => setActiveNote(activeNote === side ? null : side)}
                style={{ background: "transparent", border: "none", cursor: "pointer", fontSize: "11px", color: "#685D54", display: "flex", alignItems: "center", gap: "4px", padding: "0" }}
              >
                <AlertCircle size={11} />
                {dmg.notes ? "Edit damage notes" : "Add damage notes"}
              </button>

              {activeNote === side && (
                <textarea
                  autoFocus
                  placeholder={`Describe ${info.label.toLowerCase()} damage…`}
                  value={dmg.notes}
                  onChange={(e) => handleNotesChange(side, e.target.value)}
                  style={{ width: "100%", marginTop: "8px", padding: "8px", fontSize: "11px", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "6px", resize: "vertical", outline: "none", background: "#ffffff", color: "#232323", minHeight: "60px", boxSizing: "border-box" }}
                />
              )}

              {/* Hidden file input */}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                style={{ display: "none" }}
                ref={(el) => { fileInputRefs.current[side] = el; }}
                onChange={(e) => handleFileChange(side, e)}
              />

              {/* Upload button (when no image yet) */}
              {!hasImage && (
                <button
                  onClick={() => fileInputRefs.current[side]?.click()}
                  style={{ marginTop: "8px", width: "100%", padding: "7px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "6px", fontSize: "11px", fontWeight: 600, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: "5px" }}
                >
                  <Upload size={11} />
                  Upload {info.label}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
