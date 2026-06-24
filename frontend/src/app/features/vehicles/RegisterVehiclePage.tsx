import { useRef, useState } from "react";
import { CheckCircle, Car, User, Shield, FileText, Upload, AlertTriangle, Info, RefreshCw } from "lucide-react";
import { saveVehicle, newVehicleId, newRegistrationNumber } from "../../lib/vehiclesStore";
import { apiUploadRcImage, type RcOcrResult } from "../../lib/dataApi";
import type { VehicleRegistration } from "../../types/vehicle";

type Step = "vehicle" | "rc_verify" | "owner" | "insurance" | "review";

const steps: { key: Step; label: string; icon: React.ReactNode }[] = [
  { key: "vehicle",    label: "Vehicle Details",  icon: <Car size={14} /> },
  { key: "rc_verify",  label: "RC Verification",  icon: <FileText size={14} /> },
  { key: "owner",      label: "Owner Info",        icon: <User size={14} /> },
  { key: "insurance",  label: "Insurance",         icon: <Shield size={14} /> },
  { key: "review",     label: "Review & Submit",   icon: <CheckCircle size={14} /> },
];

interface FormData {
  make: string; model: string; year: string; color: string;
  vin: string; licenseplate: string; mileage: string; notes: string;
  ownerName: string; ownerPhone: string; ownerEmail: string; ownerAddress: string;
  insuranceProvider: string; policyNumber: string; insuranceExpiry: string;
}

const initialForm: FormData = {
  make: "", model: "", year: "", color: "",
  vin: "", licenseplate: "", mileage: "", notes: "",
  ownerName: "", ownerPhone: "", ownerEmail: "", ownerAddress: "",
  insuranceProvider: "", policyNumber: "", insuranceExpiry: "",
};

function FieldGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
      <label style={{ fontSize: "10px", fontWeight: 700, color: "#666660", letterSpacing: "0.06em" }}>{label}</label>
      {children}
    </div>
  );
}

function TextInput({ placeholder, value, onChange, type = "text" }: { placeholder: string; value: string; onChange: (v: string) => void; type?: string }) {
  return (
    <input
      type={type}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{ padding: "9px 12px", border: "1px solid rgba(0,0,0,0.1)", borderRadius: "8px", fontSize: "13px", color: "#0a0a0a", background: "#ffffff", outline: "none", width: "100%", boxSizing: "border-box" }}
      onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
      onBlur={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.1)")}
    />
  );
}

type RcScanState = "idle" | "scanning" | "done" | "error";

interface RegisterVehiclePageProps {
  onNavigate: (page: string) => void;
}

export function RegisterVehiclePage({ onNavigate }: RegisterVehiclePageProps) {
  const [currentStep, setCurrentStep] = useState<Step>("vehicle");
  const [form, setForm] = useState<FormData>(initialForm);
  const [submitted, setSubmitted] = useState(false);
  const [regNumber, setRegNumber] = useState("");

  // Generate the vehicle client ID once so RC upload can reference it
  const [vehicleClientId] = useState(() => newVehicleId());

  // RC verification state
  const [rcFile, setRcFile] = useState<File | null>(null);
  const [rcPreview, setRcPreview] = useState<string | null>(null);
  const [rcScanState, setRcScanState] = useState<RcScanState>("idle");
  const [rcResult, setRcResult] = useState<RcOcrResult | null>(null);
  const [rcError, setRcError] = useState<string>("");
  const rcInputRef = useRef<HTMLInputElement | null>(null);

  const stepOrder = steps.map((s) => s.key);
  const currentIndex = stepOrder.indexOf(currentStep);

  function setField(key: keyof FormData, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function handleRcFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (rcPreview) URL.revokeObjectURL(rcPreview);
    setRcFile(file);
    setRcPreview(URL.createObjectURL(file));
    setRcScanState("idle");
    setRcResult(null);
    setRcError("");
  }

  function handleRcRemove() {
    if (rcPreview) URL.revokeObjectURL(rcPreview);
    setRcFile(null);
    setRcPreview(null);
    setRcScanState("idle");
    setRcResult(null);
    setRcError("");
    if (rcInputRef.current) rcInputRef.current.value = "";
  }

  async function handleScanRc() {
    if (!rcFile) return;
    setRcScanState("scanning");
    setRcError("");
    try {
      const result = await apiUploadRcImage(vehicleClientId, rcFile);
      setRcResult(result);
      setRcScanState("done");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "RC scan failed. Please try again.";
      setRcError(msg);
      setRcScanState("error");
    }
  }

  function handleRegister() {
    const registrationNumber = newRegistrationNumber();
    const vehicle: VehicleRegistration = {
      id: vehicleClientId,
      registrationNumber,
      make: form.make.trim() || "Unknown",
      model: form.model.trim() || "Unknown",
      year: parseInt(form.year, 10) || new Date().getFullYear(),
      color: form.color.trim(),
      vin: form.vin.trim(),
      ownerName: form.ownerName.trim(),
      ownerPhone: form.ownerPhone.trim(),
      ownerEmail: form.ownerEmail.trim(),
      licenseplate: form.licenseplate.trim(),
      status: "active",
      registrationDate: new Date().toISOString().slice(0, 10),
      expiryDate: form.insuranceExpiry || "",
      insuranceProvider: form.insuranceProvider.trim(),
      insurancePolicyNumber: form.policyNumber.trim(),
      mileage: parseInt(form.mileage, 10) || 0,
      damageImages: [],
      notes: form.notes.trim(),
    };
    saveVehicle(vehicle);
    setRegNumber(registrationNumber);
    setSubmitted(true);
  }

  function canContinueFromRc(): boolean {
    // Must have scanned at least once (any result except scanning/idle)
    return rcScanState === "done" || rcScanState === "error";
  }

  function handleNext() {
    if (currentStep === "review") {
      handleRegister();
    } else {
      setCurrentStep(stepOrder[currentIndex + 1]);
    }
  }

  // ── RC result display helpers ─────────────────────────────────────────────

  function RcResultBanner() {
    if (!rcResult) return null;
    const cfg: Record<string, { bg: string; border: string; icon: React.ReactNode; color: string }> = {
      VERIFIED:       { bg: "#d1fae5", border: "#6ee7b7", icon: <CheckCircle size={15} />, color: "#065f46" },
      PENDING_API:    { bg: "#eff6ff", border: "#93c5fd", icon: <Info size={15} />,        color: "#1d4ed8" },
      LOW_CONFIDENCE: { bg: "#fffbeb", border: "#fcd34d", icon: <AlertTriangle size={15} />, color: "#92400e" },
      MISMATCH:       { bg: "#fef2f2", border: "#fca5a5", icon: <AlertTriangle size={15} />, color: "#991b1b" },
    };
    const c = cfg[rcResult.match_result] ?? cfg.PENDING_API;
    return (
      <div style={{ marginTop: "14px", padding: "12px 14px", background: c.bg, border: `1px solid ${c.border}`, borderRadius: "8px", display: "flex", gap: "10px", alignItems: "flex-start" }}>
        <span style={{ color: c.color, flexShrink: 0, marginTop: "1px" }}>{c.icon}</span>
        <div>
          <div style={{ fontSize: "12px", fontWeight: 700, color: c.color, marginBottom: "2px" }}>
            {rcResult.match_result === "VERIFIED" && "RC Verified"}
            {rcResult.match_result === "PENDING_API" && "RC Scanned — API Verification Pending"}
            {rcResult.match_result === "LOW_CONFIDENCE" && "Low Confidence Scan"}
            {rcResult.match_result === "MISMATCH" && "Field Mismatch Detected"}
          </div>
          <div style={{ fontSize: "11px", color: c.color, opacity: 0.85 }}>{rcResult.message}</div>
          {rcResult.ocr_fields && Object.keys(rcResult.ocr_fields).length > 0 && (
            <div style={{ marginTop: "8px", display: "flex", flexWrap: "wrap", gap: "6px" }}>
              {Object.entries(rcResult.ocr_fields).slice(0, 6).map(([k, v]) => (
                <span key={k} style={{ fontSize: "10px", background: "rgba(0,0,0,0.06)", borderRadius: "4px", padding: "2px 6px", color: c.color }}>
                  <strong>{k}:</strong> {String(v)}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Success screen ─────────────────────────────────────────────────────────

  if (submitted) {
    return (
      <div style={{ padding: "24px", display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh" }}>
        <div style={{ background: "#ffffff", borderRadius: "16px", padding: "48px", textAlign: "center", maxWidth: "480px", border: "1px solid rgba(0,0,0,0.06)" }}>
          <div style={{ width: "60px", height: "60px", background: "var(--accent)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 18px" }}>
            <CheckCircle size={26} color="#0a0a0a" />
          </div>
          <h2 style={{ fontSize: "18px", fontWeight: 700, color: "#0a0a0a", marginBottom: "6px" }}>Vehicle Registered!</h2>
          <p style={{ fontSize: "12px", color: "#888882", marginBottom: "6px" }}>
            Registration ID: <strong style={{ color: "#0a0a0a" }}>{regNumber}</strong>
          </p>
          <p style={{ fontSize: "12px", color: "#888882", marginBottom: "6px" }}>
            {form.year} {form.make} {form.model} successfully registered.
          </p>
          {rcResult && (
            <p style={{ fontSize: "11px", color: "#888882", marginBottom: "24px" }}>
              RC Status: <strong style={{ color: rcResult.match_result === "VERIFIED" ? "#065f46" : rcResult.match_result === "MISMATCH" ? "#991b1b" : "#1d4ed8" }}>
                {rcResult.match_result}
              </strong>
            </p>
          )}
          <div style={{ display: "flex", gap: "10px", justifyContent: "center" }}>
            <button
              onClick={() => onNavigate("inspections")}
              style={{ padding: "10px 18px", background: "var(--accent)", color: "#0a0a0a", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer" }}
            >
              Start Inspection
            </button>
            <button
              onClick={() => { setSubmitted(false); setForm(initialForm); setCurrentStep("vehicle"); setRcFile(null); setRcPreview(null); setRcScanState("idle"); setRcResult(null); }}
              style={{ padding: "10px 18px", background: "#f5f5f0", color: "#0a0a0a", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
            >
              Register Another
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: "24px", display: "flex", flexDirection: "column", gap: "18px" }}>
      {/* Stepper */}
      <div style={{ background: "#ffffff", borderRadius: "12px", border: "1px solid rgba(0,0,0,0.06)", padding: "18px 24px", display: "flex", alignItems: "center", overflowX: "auto" }}>
        {steps.map((step, i) => {
          const done   = i < currentIndex;
          const active = step.key === currentStep;
          return (
            <div key={step.key} style={{ display: "flex", alignItems: "center", flex: i < steps.length - 1 ? "1" : "none" }}>
              <button
                onClick={() => setCurrentStep(step.key)}
                style={{ display: "flex", alignItems: "center", gap: "8px", background: "transparent", border: "none", cursor: "pointer", padding: "0", whiteSpace: "nowrap" }}
              >
                <div style={{ width: "30px", height: "30px", borderRadius: "50%", background: done ? "#0a0a0a" : active ? "var(--accent)" : "#f0f0eb", display: "flex", alignItems: "center", justifyContent: "center", color: done ? "var(--accent)" : active ? "#0a0a0a" : "#888882", flexShrink: 0, transition: "all 0.2s" }}>
                  {done ? <CheckCircle size={14} /> : step.icon}
                </div>
                <div style={{ textAlign: "left" }}>
                  <div style={{ fontSize: "9px", color: "#888882" }}>Step {i + 1}</div>
                  <div style={{ fontSize: "11px", fontWeight: active ? 600 : 400, color: active ? "#0a0a0a" : done ? "#0a0a0a" : "#888882" }}>{step.label}</div>
                </div>
              </button>
              {i < steps.length - 1 && (
                <div style={{ flex: 1, height: "2px", background: done ? "var(--accent)" : "#f0f0eb", margin: "0 12px", minWidth: "20px" }} />
              )}
            </div>
          );
        })}
      </div>

      {/* Form card */}
      <div style={{ background: "#ffffff", borderRadius: "12px", border: "1px solid rgba(0,0,0,0.06)", padding: "28px" }}>

        {/* ── Step 1: Vehicle Details ── */}
        {currentStep === "vehicle" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#0a0a0a", marginBottom: "4px" }}>Vehicle Details</h3>
            <p style={{ fontSize: "11px", color: "#888882", marginBottom: "20px" }}>Enter the vehicle's basic information</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              <FieldGroup label="MAKE *"><TextInput placeholder="e.g. Toyota" value={form.make} onChange={(v) => setField("make", v)} /></FieldGroup>
              <FieldGroup label="MODEL *"><TextInput placeholder="e.g. Camry" value={form.model} onChange={(v) => setField("model", v)} /></FieldGroup>
              <FieldGroup label="YEAR *"><TextInput placeholder="e.g. 2023" value={form.year} onChange={(v) => setField("year", v)} type="number" /></FieldGroup>
              <FieldGroup label="COLOR *"><TextInput placeholder="e.g. Silver" value={form.color} onChange={(v) => setField("color", v)} /></FieldGroup>
              <FieldGroup label="VIN NUMBER *"><TextInput placeholder="17-character VIN" value={form.vin} onChange={(v) => setField("vin", v)} /></FieldGroup>
              <FieldGroup label="LICENSE PLATE *"><TextInput placeholder="e.g. MH12AB1234" value={form.licenseplate} onChange={(v) => setField("licenseplate", v)} /></FieldGroup>
              <FieldGroup label="MILEAGE"><TextInput placeholder="Miles" value={form.mileage} onChange={(v) => setField("mileage", v)} type="number" /></FieldGroup>
              <FieldGroup label="NOTES"><TextInput placeholder="Additional info" value={form.notes} onChange={(v) => setField("notes", v)} /></FieldGroup>
            </div>
          </div>
        )}

        {/* ── Step 2: RC Verification ── */}
        {currentStep === "rc_verify" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#0a0a0a", marginBottom: "4px" }}>RC Verification</h3>
            <p style={{ fontSize: "11px", color: "#888882", marginBottom: "20px" }}>
              Upload your Registration Certificate (RC) so our system can verify the vehicle details before you proceed.
            </p>

            {/* Entered plate reminder */}
            {form.licenseplate && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", background: "#f5f5f0", borderRadius: "8px", padding: "10px 12px", marginBottom: "16px" }}>
                <FileText size={14} color="#888882" />
                <span style={{ fontSize: "11px", color: "#888882" }}>Registering plate:</span>
                <span style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", letterSpacing: "0.04em" }}>{form.licenseplate.toUpperCase()}</span>
              </div>
            )}

            {/* Upload area */}
            <div
              style={{ border: `2px dashed ${rcFile ? "var(--accent)" : "rgba(0,0,0,0.12)"}`, borderRadius: "12px", padding: "20px", display: "flex", flexDirection: "column", alignItems: "center", gap: "10px", background: "#fafafa", cursor: rcFile ? "default" : "pointer", transition: "border-color 0.2s" }}
              onClick={() => !rcFile && rcInputRef.current?.click()}
            >
              {rcPreview ? (
                <div style={{ width: "100%", position: "relative" }}>
                  <img src={rcPreview} alt="RC preview" style={{ width: "100%", maxHeight: "200px", objectFit: "contain", borderRadius: "8px", display: "block" }} />
                  <button
                    onClick={(e) => { e.stopPropagation(); handleRcRemove(); }}
                    style={{ position: "absolute", top: "6px", right: "6px", width: "24px", height: "24px", background: "#0a0a0a", border: "none", borderRadius: "50%", color: "#fff", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "13px" }}
                  >×</button>
                </div>
              ) : (
                <>
                  <div style={{ width: "48px", height: "48px", background: "#e8e8e3", borderRadius: "12px", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Upload size={20} color="#888882" />
                  </div>
                  <div style={{ textAlign: "center" }}>
                    <div style={{ fontSize: "13px", fontWeight: 600, color: "#0a0a0a" }}>Upload RC Certificate</div>
                    <div style={{ fontSize: "11px", color: "#888882", marginTop: "2px" }}>JPG, PNG or PDF — clear, well-lit photo</div>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); rcInputRef.current?.click(); }}
                    style={{ padding: "8px 18px", background: "#0a0a0a", color: "var(--accent)", border: "none", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
                  >
                    Choose File
                  </button>
                </>
              )}
            </div>

            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic,application/pdf"
              style={{ display: "none" }}
              ref={rcInputRef}
              onChange={handleRcFileChange}
            />

            {/* Scan button */}
            {rcFile && rcScanState !== "done" && (
              <button
                onClick={handleScanRc}
                disabled={rcScanState === "scanning"}
                style={{ marginTop: "12px", width: "100%", padding: "10px", background: rcScanState === "scanning" ? "#e8e8e3" : "var(--accent)", color: "#0a0a0a", border: "none", borderRadius: "8px", fontSize: "13px", fontWeight: 700, cursor: rcScanState === "scanning" ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: "7px" }}
              >
                {rcScanState === "scanning" ? (
                  <>
                    <RefreshCw size={14} style={{ animation: "spin 1s linear infinite" }} />
                    Scanning RC…
                  </>
                ) : (
                  <>
                    <FileText size={14} />
                    Scan RC & Verify
                  </>
                )}
              </button>
            )}

            {/* Re-scan button when done */}
            {rcScanState === "done" && (
              <button
                onClick={() => { setRcScanState("idle"); setRcResult(null); }}
                style={{ marginTop: "12px", background: "transparent", border: "none", cursor: "pointer", fontSize: "11px", color: "#888882", display: "flex", alignItems: "center", gap: "5px", padding: "0" }}
              >
                <RefreshCw size={11} /> Re-upload RC
              </button>
            )}

            {/* Error */}
            {rcScanState === "error" && (
              <div style={{ marginTop: "12px", padding: "10px 14px", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", fontSize: "12px", color: "#991b1b" }}>
                <strong>Scan failed:</strong> {rcError}
                <div style={{ fontSize: "11px", marginTop: "4px", opacity: 0.85 }}>You can still continue — the RC check can be retried later.</div>
              </div>
            )}

            {/* Result banner */}
            <RcResultBanner />

            {/* Gate notice */}
            {rcScanState === "idle" && !rcFile && (
              <div style={{ marginTop: "14px", padding: "10px 12px", background: "#fffbeb", border: "1px solid var(--accent)", borderRadius: "8px", fontSize: "11px", color: "#854d0e" }}>
                <strong>Required:</strong> Upload and scan the RC certificate to proceed. This step verifies vehicle ownership before registration.
              </div>
            )}
            {rcScanState === "idle" && rcFile && (
              <div style={{ marginTop: "14px", padding: "10px 12px", background: "#eff6ff", border: "1px solid #93c5fd", borderRadius: "8px", fontSize: "11px", color: "#1d4ed8" }}>
                RC image selected. Click <strong>Scan RC &amp; Verify</strong> to run OCR verification.
              </div>
            )}

            <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
          </div>
        )}

        {/* ── Step 3: Owner Info ── */}
        {currentStep === "owner" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#0a0a0a", marginBottom: "4px" }}>Owner Information</h3>
            <p style={{ fontSize: "11px", color: "#888882", marginBottom: "20px" }}>Details of the registered vehicle owner</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              <FieldGroup label="FULL NAME *"><TextInput placeholder="e.g. James Whitfield" value={form.ownerName} onChange={(v) => setField("ownerName", v)} /></FieldGroup>
              <FieldGroup label="PHONE *"><TextInput placeholder="+1 555 000 0000" value={form.ownerPhone} onChange={(v) => setField("ownerPhone", v)} type="tel" /></FieldGroup>
              <FieldGroup label="EMAIL *"><TextInput placeholder="owner@email.com" value={form.ownerEmail} onChange={(v) => setField("ownerEmail", v)} type="email" /></FieldGroup>
              <FieldGroup label="ADDRESS"><TextInput placeholder="123 Main St, City, State" value={form.ownerAddress} onChange={(v) => setField("ownerAddress", v)} /></FieldGroup>
            </div>
          </div>
        )}

        {/* ── Step 4: Insurance ── */}
        {currentStep === "insurance" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#0a0a0a", marginBottom: "4px" }}>Insurance Details</h3>
            <p style={{ fontSize: "11px", color: "#888882", marginBottom: "20px" }}>Provide valid insurance information</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              <FieldGroup label="PROVIDER *"><TextInput placeholder="e.g. SafeGuard Insurance" value={form.insuranceProvider} onChange={(v) => setField("insuranceProvider", v)} /></FieldGroup>
              <FieldGroup label="POLICY NUMBER *"><TextInput placeholder="e.g. SGI-2024-88231" value={form.policyNumber} onChange={(v) => setField("policyNumber", v)} /></FieldGroup>
              <FieldGroup label="EXPIRY DATE *"><TextInput placeholder="YYYY-MM-DD" value={form.insuranceExpiry} onChange={(v) => setField("insuranceExpiry", v)} type="date" /></FieldGroup>
            </div>
          </div>
        )}

        {/* ── Step 5: Review & Submit ── */}
        {currentStep === "review" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#0a0a0a", marginBottom: "4px" }}>Review & Submit</h3>
            <p style={{ fontSize: "11px", color: "#888882", marginBottom: "20px" }}>Verify all information before final submission</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              {[
                { section: "Vehicle", fields: [["Make", form.make], ["Model", form.model], ["Year", form.year], ["Color", form.color], ["VIN", form.vin], ["Plate", form.licenseplate]] as [string,string][] },
                { section: "Owner",   fields: [["Name", form.ownerName], ["Phone", form.ownerPhone], ["Email", form.ownerEmail], ["Address", form.ownerAddress]] as [string,string][] },
              ].map(({ section, fields }) => (
                <div key={section} style={{ background: "#fafafa", borderRadius: "10px", padding: "16px" }}>
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "#888882", letterSpacing: "0.06em", marginBottom: "10px" }}>{section.toUpperCase()}</div>
                  {fields.map(([k, v]) => (
                    <div key={k} style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                      <span style={{ fontSize: "11px", color: "#888882" }}>{k}</span>
                      <span style={{ fontSize: "11px", color: "#0a0a0a", fontWeight: 500 }}>{v || "—"}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>

            {/* RC verification summary */}
            {rcResult && (
              <div style={{ marginTop: "12px", background: "#fafafa", borderRadius: "10px", padding: "12px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "11px", color: "#888882" }}>RC Verification</span>
                <span style={{ fontSize: "11px", fontWeight: 700, color: rcResult.match_result === "VERIFIED" ? "#065f46" : rcResult.match_result === "MISMATCH" ? "#991b1b" : "#1d4ed8" }}>
                  {rcResult.match_result}
                </span>
              </div>
            )}

            <div style={{ marginTop: "14px", padding: "12px 14px", background: "#fffbeb", border: "1px solid var(--accent)", borderRadius: "8px", fontSize: "11px", color: "#854d0e" }}>
              <strong>Review carefully.</strong> Contact an administrator to modify a submitted registration.
            </div>
          </div>
        )}
      </div>

      {/* Navigation buttons */}
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <button
          onClick={currentIndex === 0 ? () => onNavigate("dashboard") : () => setCurrentStep(stepOrder[currentIndex - 1])}
          style={{ padding: "10px 20px", background: "#f5f5f0", color: "#444440", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 500, cursor: "pointer" }}
        >
          {currentIndex === 0 ? "Cancel" : "Back"}
        </button>

        <button
          onClick={handleNext}
          disabled={currentStep === "rc_verify" && !canContinueFromRc()}
          title={currentStep === "rc_verify" && !canContinueFromRc() ? "Scan the RC certificate first" : undefined}
          style={{
            padding: "10px 22px",
            background: currentStep === "review" ? "#10b981" : (currentStep === "rc_verify" && !canContinueFromRc() ? "#e8e8e3" : "var(--accent)"),
            color: currentStep === "review" ? "#ffffff" : (currentStep === "rc_verify" && !canContinueFromRc() ? "#aaaaaa" : "#0a0a0a"),
            border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700,
            cursor: currentStep === "rc_verify" && !canContinueFromRc() ? "not-allowed" : "pointer",
            display: "flex", alignItems: "center", gap: "6px",
          }}
        >
          {currentStep === "review" ? <><CheckCircle size={13} /> Submit Registration</> : "Continue →"}
        </button>
      </div>
    </div>
  );
}
