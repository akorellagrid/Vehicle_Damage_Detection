import { useRef, useState } from "react";
import { CheckCircle, Car, User, Shield, FileText, Upload, AlertTriangle, Info, RefreshCw, Loader } from "lucide-react";
import { saveVehicle, newVehicleId, newRegistrationNumber } from "../../lib/vehiclesStore";
import { makeThumbnail } from "../../lib/claimsStore";
import { apiUploadRcImage, apiValidateVehicleFields, type RcOcrResult } from "../../lib/dataApi";
import { toast } from "../../lib/toast";
import type { VehicleRegistration } from "../../types/vehicle";

type Step = "vehicle" | "rc_verify" | "owner" | "insurance" | "review";

const steps: { key: Step; label: string; icon: React.ReactNode }[] = [
  { key: "vehicle",    label: "Vehicle Details",  icon: <Car size={14} /> },
  { key: "owner",      label: "Owner Info",        icon: <User size={14} /> },
  { key: "rc_verify",  label: "RC Verification",  icon: <FileText size={14} /> },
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

function FieldGroup({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
      <label style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em" }}>{label}</label>
      {children}
      {error && <span style={{ fontSize: "10px", color: "#dc2626", fontWeight: 500 }}>{error}</span>}
    </div>
  );
}

function TextInput({ placeholder, value, onChange, type = "text", error = false }: { placeholder: string; value: string; onChange: (v: string) => void; type?: string; error?: boolean }) {
  const idle = error ? "#dc2626" : "rgba(0,0,0,0.1)";
  return (
    <input
      type={type}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{ padding: "9px 12px", border: `1px solid ${idle}`, borderRadius: "8px", fontSize: "13px", color: "#232323", background: "#ffffff", outline: "none", width: "100%", boxSizing: "border-box" }}
      onFocus={(e) => (e.currentTarget.style.borderColor = "#232323")}
      onBlur={(e) => (e.currentTarget.style.borderColor = idle)}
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
  const [errors, setErrors] = useState<Partial<Record<keyof FormData, string>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [regNumber, setRegNumber] = useState("");

  // Backend validation state for VIN and plate
  const [vinValidating,   setVinValidating]   = useState(false);
  const [plateValidating, setPlateValidating] = useState(false);
  // Track whether backend has confirmed each field is valid
  const [vinServerOk,   setVinServerOk]   = useState<boolean | null>(null); // null = not yet checked
  const [plateServerOk, setPlateServerOk] = useState<boolean | null>(null);

  // Generate the vehicle client ID once so RC upload can reference it
  const [vehicleClientId] = useState(() => newVehicleId());

  // RC verification state
  const [rcFile, setRcFile] = useState<File | null>(null);
  const [rcPreview, setRcPreview] = useState<string | null>(null);
  const [rcScanState, setRcScanState] = useState<RcScanState>("idle");
  const [rcResult, setRcResult] = useState<RcOcrResult | null>(null);
  const [rcError, setRcError] = useState<string>("");
  const rcInputRef = useRef<HTMLInputElement | null>(null);

  // Vehicle photo (undamaged) — shown on the dashboard
  const [carPreview, setCarPreview] = useState<string | null>(null);
  const [carImageData, setCarImageData] = useState<string | null>(null);
  const carInputRef = useRef<HTMLInputElement | null>(null);

  async function handleCarFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (carPreview) URL.revokeObjectURL(carPreview);
    setCarPreview(URL.createObjectURL(file));
    try { const { dataUrl } = await makeThumbnail(file, 1000); setCarImageData(dataUrl); }
    catch { /* keep preview even if downscale fails */ }
  }
  function handleCarRemove() {
    if (carPreview) URL.revokeObjectURL(carPreview);
    setCarPreview(null);
    setCarImageData(null);
    if (carInputRef.current) carInputRef.current.value = "";
  }

  const stepOrder = steps.map((s) => s.key);
  const currentIndex = stepOrder.indexOf(currentStep);

  function setField(key: keyof FormData, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
    // Clear error as user types
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    // Reset server-side ok flags so blur will re-validate
    if (key === "vin")         { setVinServerOk(null); }
    if (key === "licenseplate") { setPlateServerOk(null); }
  }

  // ── Backend blur validators ───────────────────────────────────────────────

  async function validateVinOnBlur(raw: string) {
    if (!raw.trim()) { setVinServerOk(null); return; }
    setVinValidating(true);
    try {
      const res = await apiValidateVehicleFields({ vin: raw.trim() });
      const result = res.vin;
      if (!result) { setVinServerOk(null); return; }
      setVinServerOk(result.valid);
      if (!result.valid) {
        setErrors((prev) => ({ ...prev, vin: result.error ?? "Invalid VIN" }));
      } else {
        setErrors((prev) => { const n = { ...prev }; delete n.vin; return n; });
      }
    } catch {
      // Network error — don't block the user, just skip server check
      setVinServerOk(null);
    } finally {
      setVinValidating(false);
    }
  }

  async function validatePlateOnBlur(raw: string) {
    if (!raw.trim()) { setPlateServerOk(null); return; }
    setPlateValidating(true);
    try {
      const res = await apiValidateVehicleFields({ licenseplate: raw.trim() });
      const result = res.licenseplate;
      if (!result) { setPlateServerOk(null); return; }
      setPlateServerOk(result.valid);
      if (!result.valid) {
        setErrors((prev) => ({ ...prev, licenseplate: result.error ?? "Invalid registration number" }));
      } else {
        setErrors((prev) => { const n = { ...prev }; delete n.licenseplate; return n; });
      }
    } catch {
      setPlateServerOk(null);
    } finally {
      setPlateValidating(false);
    }
  }

  // Required-field + format validation for a single step. Returns a map of
  // field → error message (empty map means the step is valid).
  const STEP_FIELDS: Record<string, (keyof FormData)[]> = {
    vehicle: ["make", "model", "year", "color", "vin", "licenseplate"],
    owner: ["ownerName", "ownerPhone", "ownerEmail"],
    insurance: ["insuranceProvider", "policyNumber", "insuranceExpiry"],
  };
  const FIELD_LABELS: Partial<Record<keyof FormData, string>> = {
    make: "Make", model: "Model", year: "Year", color: "Color", vin: "VIN", licenseplate: "License plate",
    ownerName: "Full name", ownerPhone: "Phone", ownerEmail: "Email",
    insuranceProvider: "Provider", policyNumber: "Policy number", insuranceExpiry: "Expiry date",
  };

  function validateStep(step: Step): Partial<Record<keyof FormData, string>> {
    const e: Partial<Record<keyof FormData, string>> = {};
    for (const k of STEP_FIELDS[step] ?? []) {
      if (!form[k].trim()) e[k] = `${FIELD_LABELS[k]} is required`;
    }
    if (step === "vehicle") {
      if (form.year.trim()) {
        const y = parseInt(form.year, 10);
        if (isNaN(y) || y < 1900 || y > new Date().getFullYear() + 1) e.year = "Enter a valid year";
      }
      // VIN format check — server checksum runs on blur; this catches the empty/wrong-length case
      if (form.vin.trim() && vinServerOk === false && errors.vin) {
        e.vin = errors.vin; // propagate the server error
      }
      // Plate format check — propagate server error if present
      if (form.licenseplate.trim() && plateServerOk === false && errors.licenseplate) {
        e.licenseplate = errors.licenseplate;
      }
    }
    if (step === "owner") {
      if (form.ownerEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.ownerEmail.trim())) {
        e.ownerEmail = "Enter a valid email address";
      }
      // Phone: optional leading +, then 7–15 digits (separators allowed).
      if (form.ownerPhone.trim()) {
        const digits = form.ownerPhone.replace(/\D/g, "");
        if (!/^\+?[\d\s()-]+$/.test(form.ownerPhone.trim()) || digits.length < 7 || digits.length > 15) {
          e.ownerPhone = "Enter a valid phone number (7–15 digits)";
        }
      }
    }
    return e;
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
      carImage: carImageData ?? undefined,
      notes: form.notes.trim(),
    };
    saveVehicle(vehicle);
    setRegNumber(registrationNumber);
    setSubmitted(true);
    toast(`${vehicle.make} ${vehicle.model} registered`);
  }

  function canContinueFromRc(): boolean {
    // Must have scanned at least once (any result except scanning/idle)
    return rcScanState === "done" || rcScanState === "error";
  }

  // Stepper navigation. Going back to an earlier/current step is always allowed;
  // jumping FORWARD validates every step in between (and the RC scan gate) so the
  // user can't skip required fields by clicking ahead on the stepper.
  function goToStep(targetKey: Step) {
    const targetIndex = stepOrder.indexOf(targetKey);
    if (targetIndex <= currentIndex) { setCurrentStep(targetKey); return; }
    for (let i = currentIndex; i < targetIndex; i++) {
      const stepKey = stepOrder[i];
      if (stepKey === "rc_verify") {
        if (!canContinueFromRc()) { setCurrentStep("rc_verify"); toast("Scan the RC certificate first"); return; }
        continue;
      }
      const e = validateStep(stepKey);
      if (Object.keys(e).length > 0) {
        setErrors(e);
        setCurrentStep(stepKey);
        toast("Please fill the required fields");
        return;
      }
    }
    setErrors({});
    setCurrentStep(targetKey);
  }

  function handleNext() {
    // Final submit: re-validate every data-entry step so a stepper jump can't
    // skip required fields. Land the user on the first step that has an error.
    if (currentStep === "review") {
      const allErr = { ...validateStep("vehicle"), ...validateStep("owner"), ...validateStep("insurance") };
      if (Object.keys(allErr).length > 0) {
        setErrors(allErr);
        const firstBad: Step = STEP_FIELDS.vehicle.some((k) => allErr[k])
          ? "vehicle"
          : STEP_FIELDS.owner.some((k) => allErr[k])
            ? "owner"
            : "insurance";
        setCurrentStep(firstBad);
        toast("Please complete the required fields");
        return;
      }
      handleRegister();
      return;
    }

    // rc_verify has no text fields — it's gated by the disabled Continue button.
    const stepErr = validateStep(currentStep);
    if (Object.keys(stepErr).length > 0) {
      setErrors(stepErr);
      toast("Please fill the required fields");
      return;
    }
    setErrors({});
    setCurrentStep(stepOrder[currentIndex + 1]);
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
        <div className="anim-page" style={{ background: "#ffffff", borderRadius: "16px", padding: "48px", textAlign: "center", maxWidth: "480px", border: "1px solid #E5DED2" }}>
          <div style={{ width: "60px", height: "60px", background: "var(--accent, #232323)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 18px" }}>
            <CheckCircle size={26} color="var(--accent-foreground, #ffffff)" />
          </div>
          <h2 style={{ fontSize: "18px", fontWeight: 700, color: "#232323", marginBottom: "6px" }}>Vehicle Registered!</h2>
          <p style={{ fontSize: "12px", color: "#685D54", marginBottom: "6px" }}>
            Registration ID: <strong style={{ color: "#232323" }}>{regNumber}</strong>
          </p>
          <p style={{ fontSize: "12px", color: "#685D54", marginBottom: "6px" }}>
            {form.year} {form.make} {form.model} successfully registered.
          </p>
          {rcResult && (
            <p style={{ fontSize: "11px", color: "#685D54", marginBottom: "24px" }}>
              RC Status: <strong style={{ color: rcResult.match_result === "VERIFIED" ? "#065f46" : rcResult.match_result === "MISMATCH" ? "#991b1b" : "#1d4ed8" }}>
                {rcResult.match_result}
              </strong>
            </p>
          )}
          <div style={{ display: "flex", gap: "10px", justifyContent: "center" }}>
            <button
              onClick={() => onNavigate("inspections")}
              style={{ padding: "10px 18px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer" }}
            >
              Start Inspection
            </button>
            <button
              onClick={() => { setSubmitted(false); setForm(initialForm); setCurrentStep("vehicle"); setRcFile(null); setRcPreview(null); setRcScanState("idle"); setRcResult(null); handleCarRemove(); }}
              style={{ padding: "10px 18px", background: "#EFE8DC", color: "#232323", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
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
      <div className="anim-in" style={{ background: "#ffffff", borderRadius: "12px", border: "1px solid #E5DED2", padding: "18px 24px", display: "flex", alignItems: "center", overflowX: "auto" }}>
        {steps.map((step, i) => {
          const done   = i < currentIndex;
          const active = step.key === currentStep;
          return (
            <div key={step.key} style={{ display: "flex", alignItems: "center", flex: i < steps.length - 1 ? "1" : "none" }}>
              <button
                onClick={() => goToStep(step.key)}
                style={{ display: "flex", alignItems: "center", gap: "8px", background: "transparent", border: "none", cursor: "pointer", padding: "0", whiteSpace: "nowrap" }}
              >
                <div style={{ width: "30px", height: "30px", borderRadius: "50%", background: done ? "var(--accent, #232323)" : active ? "var(--accent, #232323)" : "#EFE8DC", display: "flex", alignItems: "center", justifyContent: "center", color: done ? "var(--accent-foreground, #ffffff)" : active ? "var(--accent-foreground, #ffffff)" : "#685D54", flexShrink: 0, transition: "all 0.2s" }}>
                  {done ? <CheckCircle size={14} /> : step.icon}
                </div>
                <div style={{ textAlign: "left" }}>
                  <div style={{ fontSize: "9px", color: "#685D54" }}>Step {i + 1}</div>
                  <div style={{ fontSize: "11px", fontWeight: active ? 600 : 400, color: active ? "#232323" : done ? "#232323" : "#685D54" }}>{step.label}</div>
                </div>
              </button>
              {i < steps.length - 1 && (
                <div style={{ flex: 1, height: "2px", background: done ? "var(--accent, #232323)" : "#EFE8DC", margin: "0 12px", minWidth: "20px" }} />
              )}
            </div>
          );
        })}
      </div>

      {/* Form card — animates in once on open; step changes swap content in place
          (no per-step remount) so the card doesn't jump/slide on every click. */}
      <div className="anim-page" style={{ background: "#ffffff", borderRadius: "12px", border: "1px solid #E5DED2", padding: "28px" }}>

        {/* ── Step 1: Vehicle Details ── */}
        {currentStep === "vehicle" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#232323", marginBottom: "4px" }}>Vehicle Details</h3>
            <p style={{ fontSize: "11px", color: "#685D54", marginBottom: "20px" }}>Enter the vehicle's basic information</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              <FieldGroup label="MAKE *" error={errors.make}><TextInput placeholder="e.g. Toyota" value={form.make} onChange={(v) => setField("make", v)} error={!!errors.make} /></FieldGroup>
              <FieldGroup label="MODEL *" error={errors.model}><TextInput placeholder="e.g. Camry" value={form.model} onChange={(v) => setField("model", v)} error={!!errors.model} /></FieldGroup>
              <FieldGroup label="YEAR *" error={errors.year}><TextInput placeholder="e.g. 2023" value={form.year} onChange={(v) => setField("year", v)} type="number" error={!!errors.year} /></FieldGroup>
              <FieldGroup label="COLOR *" error={errors.color}><TextInput placeholder="e.g. Silver" value={form.color} onChange={(v) => setField("color", v)} error={!!errors.color} /></FieldGroup>
              {/* VIN — with blur validation */}
              <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                <label style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em" }}>VIN NUMBER *</label>
                <div style={{ position: "relative" }}>
                  <input
                    type="text"
                    placeholder="17-character VIN"
                    value={form.vin}
                    onChange={(e) => setField("vin", e.target.value)}
                    onBlur={() => validateVinOnBlur(form.vin)}
                    style={{
                      padding: "9px 34px 9px 12px",
                      border: `1px solid ${errors.vin ? "#dc2626" : vinServerOk === true ? "#10b981" : "rgba(0,0,0,0.1)"}`,
                      borderRadius: "8px", fontSize: "13px", color: "#232323",
                      background: "#ffffff", outline: "none", width: "100%", boxSizing: "border-box",
                    }}
                    onFocus={(e) => (e.currentTarget.style.borderColor = "#232323")}
                    onBlurCapture={(e) => (e.currentTarget.style.borderColor = errors.vin ? "#dc2626" : vinServerOk === true ? "#10b981" : "rgba(0,0,0,0.1)")}
                  />
                  {/* Status icon */}
                  <div style={{ position: "absolute", right: "10px", top: "50%", transform: "translateY(-50%)", display: "flex", alignItems: "center" }}>
                    {vinValidating && <Loader size={13} color="#888" style={{ animation: "spin 0.8s linear infinite" }} />}
                    {!vinValidating && vinServerOk === true  && <CheckCircle size={13} color="#10b981" />}
                    {!vinValidating && vinServerOk === false && <AlertTriangle size={13} color="#dc2626" />}
                  </div>
                </div>
                {errors.vin && <span style={{ fontSize: "10px", color: "#dc2626", fontWeight: 500 }}>{errors.vin}</span>}
              </div>

              {/* License Plate — with blur validation */}
              <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
                <label style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em" }}>LICENSE PLATE *</label>
                <div style={{ position: "relative" }}>
                  <input
                    type="text"
                    placeholder="e.g. MH12AB1234"
                    value={form.licenseplate}
                    onChange={(e) => setField("licenseplate", e.target.value)}
                    onBlur={() => validatePlateOnBlur(form.licenseplate)}
                    style={{
                      padding: "9px 34px 9px 12px",
                      border: `1px solid ${errors.licenseplate ? "#dc2626" : plateServerOk === true ? "#10b981" : "rgba(0,0,0,0.1)"}`,
                      borderRadius: "8px", fontSize: "13px", color: "#232323",
                      background: "#ffffff", outline: "none", width: "100%", boxSizing: "border-box",
                    }}
                    onFocus={(e) => (e.currentTarget.style.borderColor = "#232323")}
                    onBlurCapture={(e) => (e.currentTarget.style.borderColor = errors.licenseplate ? "#dc2626" : plateServerOk === true ? "#10b981" : "rgba(0,0,0,0.1)")}
                  />
                  <div style={{ position: "absolute", right: "10px", top: "50%", transform: "translateY(-50%)", display: "flex", alignItems: "center" }}>
                    {plateValidating && <Loader size={13} color="#888" style={{ animation: "spin 0.8s linear infinite" }} />}
                    {!plateValidating && plateServerOk === true  && <CheckCircle size={13} color="#10b981" />}
                    {!plateValidating && plateServerOk === false && <AlertTriangle size={13} color="#dc2626" />}
                  </div>
                </div>
                {errors.licenseplate && <span style={{ fontSize: "10px", color: "#dc2626", fontWeight: 500 }}>{errors.licenseplate}</span>}
              </div>
              <FieldGroup label="MILEAGE"><TextInput placeholder="Miles" value={form.mileage} onChange={(v) => setField("mileage", v)} type="number" /></FieldGroup>
              <FieldGroup label="NOTES"><TextInput placeholder="Additional info" value={form.notes} onChange={(v) => setField("notes", v)} /></FieldGroup>
            </div>

            {/* Vehicle photo (no damage) */}
            <div style={{ marginTop: "20px" }}>
              <label style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em", display: "block", marginBottom: "8px" }}>VEHICLE PHOTO (NO DAMAGE)</label>
              {carPreview ? (
                <div style={{ position: "relative", maxWidth: "420px" }}>
                  <img src={carPreview} alt="Vehicle" style={{ width: "100%", height: "220px", objectFit: "cover", borderRadius: "12px", display: "block", border: "1px solid #E5DED2" }} />
                  <button onClick={handleCarRemove} style={{ position: "absolute", top: "10px", right: "10px", width: "30px", height: "30px", background: "var(--accent, #232323)", border: "none", borderRadius: "50%", color: "var(--accent-foreground, #ffffff)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "15px" }}>×</button>
                </div>
              ) : (
                <button onClick={() => carInputRef.current?.click()}
                  style={{ width: "100%", maxWidth: "420px", minHeight: "160px", border: "2px dashed rgba(0,0,0,0.12)", borderRadius: "12px", background: "#EFE8DC", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "10px" }}
                  onMouseEnter={(e) => (e.currentTarget.style.borderColor = "#232323")}
                  onMouseLeave={(e) => (e.currentTarget.style.borderColor = "rgba(0,0,0,0.12)")}>
                  <div style={{ width: "48px", height: "48px", background: "#E5DED2", borderRadius: "12px", display: "flex", alignItems: "center", justifyContent: "center" }}><Car size={22} color="#685D54" /></div>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: "#232323" }}>Upload a clear photo of the car</div>
                  <div style={{ fontSize: "11px", color: "#685D54" }}>Undamaged · used on the dashboard · JPG/PNG</div>
                </button>
              )}
              <input type="file" accept="image/jpeg,image/png,image/webp" style={{ display: "none" }} ref={carInputRef} onChange={handleCarFileChange} />
            </div>
          </div>
        )}

        {/* ── Step 3: RC Verification ── */}
        {currentStep === "rc_verify" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#232323", marginBottom: "4px" }}>RC Verification</h3>
            <p style={{ fontSize: "11px", color: "#685D54", marginBottom: "20px" }}>
              Upload your Registration Certificate (RC) so our system can verify the vehicle details before you proceed.
            </p>

            {/* Entered plate reminder */}
            {form.licenseplate && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", background: "#EFE8DC", borderRadius: "8px", padding: "10px 12px", marginBottom: "16px" }}>
                <FileText size={14} color="#685D54" />
                <span style={{ fontSize: "11px", color: "#685D54" }}>Registering plate:</span>
                <span style={{ fontSize: "13px", fontWeight: 700, color: "#232323", letterSpacing: "0.04em" }}>{form.licenseplate.toUpperCase()}</span>
              </div>
            )}

            {/* Upload area */}
            <div
              style={{ border: `2px dashed ${rcFile ? "#232323" : "rgba(0,0,0,0.12)"}`, borderRadius: "12px", padding: "20px", display: "flex", flexDirection: "column", alignItems: "center", gap: "10px", background: "#EFE8DC", cursor: rcFile ? "default" : "pointer", transition: "border-color 0.2s" }}
              onClick={() => !rcFile && rcInputRef.current?.click()}
            >
              {rcPreview ? (
                <div style={{ width: "100%", position: "relative" }}>
                  <img src={rcPreview} alt="RC preview" style={{ width: "100%", maxHeight: "200px", objectFit: "contain", borderRadius: "8px", display: "block" }} />
                  <button
                    onClick={(e) => { e.stopPropagation(); handleRcRemove(); }}
                    style={{ position: "absolute", top: "6px", right: "6px", width: "24px", height: "24px", background: "var(--accent, #232323)", border: "none", borderRadius: "50%", color: "var(--accent-foreground, #ffffff)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "13px" }}
                  >×</button>
                </div>
              ) : (
                <>
                  <div style={{ width: "48px", height: "48px", background: "#E5DED2", borderRadius: "12px", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <Upload size={20} color="#685D54" />
                  </div>
                  <div style={{ textAlign: "center" }}>
                    <div style={{ fontSize: "13px", fontWeight: 600, color: "#232323" }}>Upload RC Certificate</div>
                    <div style={{ fontSize: "11px", color: "#685D54", marginTop: "2px" }}>JPG, PNG or PDF — clear, well-lit photo</div>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); rcInputRef.current?.click(); }}
                    style={{ padding: "8px 18px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "7px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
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
                style={{ marginTop: "12px", width: "100%", padding: "10px", background: rcScanState === "scanning" ? "#E5DED2" : "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "8px", fontSize: "13px", fontWeight: 700, cursor: rcScanState === "scanning" ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: "7px" }}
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
                style={{ marginTop: "12px", background: "transparent", border: "none", cursor: "pointer", fontSize: "11px", color: "#685D54", display: "flex", alignItems: "center", gap: "5px", padding: "0" }}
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
              <div style={{ marginTop: "14px", padding: "10px 12px", background: "#fffbeb", border: "1px solid #232323", borderRadius: "8px", fontSize: "11px", color: "#854d0e" }}>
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

        {/* ── Step 2: Owner Info ── */}
        {currentStep === "owner" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#232323", marginBottom: "4px" }}>Owner Information</h3>
            <p style={{ fontSize: "11px", color: "#685D54", marginBottom: "20px" }}>Details of the registered vehicle owner</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              <FieldGroup label="FULL NAME *" error={errors.ownerName}><TextInput placeholder="e.g. James Whitfield" value={form.ownerName} onChange={(v) => setField("ownerName", v)} error={!!errors.ownerName} /></FieldGroup>
              <FieldGroup label="PHONE *" error={errors.ownerPhone}><TextInput placeholder="+1 555 000 0000" value={form.ownerPhone} onChange={(v) => setField("ownerPhone", v)} type="tel" error={!!errors.ownerPhone} /></FieldGroup>
              <FieldGroup label="EMAIL *" error={errors.ownerEmail}><TextInput placeholder="owner@email.com" value={form.ownerEmail} onChange={(v) => setField("ownerEmail", v)} type="email" error={!!errors.ownerEmail} /></FieldGroup>
              <FieldGroup label="ADDRESS"><TextInput placeholder="123 Main St, City, State" value={form.ownerAddress} onChange={(v) => setField("ownerAddress", v)} /></FieldGroup>
            </div>
          </div>
        )}

        {/* ── Step 4: Insurance ── */}
        {currentStep === "insurance" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#232323", marginBottom: "4px" }}>Insurance Details</h3>
            <p style={{ fontSize: "11px", color: "#685D54", marginBottom: "20px" }}>Provide valid insurance information</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              <FieldGroup label="PROVIDER *" error={errors.insuranceProvider}><TextInput placeholder="e.g. SafeGuard Insurance" value={form.insuranceProvider} onChange={(v) => setField("insuranceProvider", v)} error={!!errors.insuranceProvider} /></FieldGroup>
              <FieldGroup label="POLICY NUMBER *" error={errors.policyNumber}><TextInput placeholder="e.g. SGI-2024-88231" value={form.policyNumber} onChange={(v) => setField("policyNumber", v)} error={!!errors.policyNumber} /></FieldGroup>
              <FieldGroup label="EXPIRY DATE *" error={errors.insuranceExpiry}><TextInput placeholder="YYYY-MM-DD" value={form.insuranceExpiry} onChange={(v) => setField("insuranceExpiry", v)} type="date" error={!!errors.insuranceExpiry} /></FieldGroup>
            </div>
          </div>
        )}

        {/* ── Step 5: Review & Submit ── */}
        {currentStep === "review" && (
          <div>
            <h3 style={{ fontSize: "14px", fontWeight: 600, color: "#232323", marginBottom: "4px" }}>Review & Submit</h3>
            <p style={{ fontSize: "11px", color: "#685D54", marginBottom: "20px" }}>Verify all information before final submission</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px" }}>
              {[
                { section: "Vehicle", fields: [["Make", form.make], ["Model", form.model], ["Year", form.year], ["Color", form.color], ["VIN", form.vin], ["Plate", form.licenseplate]] as [string,string][] },
                { section: "Owner",   fields: [["Name", form.ownerName], ["Phone", form.ownerPhone], ["Email", form.ownerEmail], ["Address", form.ownerAddress]] as [string,string][] },
              ].map(({ section, fields }) => (
                <div key={section} style={{ background: "#EFE8DC", borderRadius: "10px", padding: "16px" }}>
                  <div style={{ fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em", marginBottom: "10px" }}>{section.toUpperCase()}</div>
                  {fields.map(([k, v]) => (
                    <div key={k} style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                      <span style={{ fontSize: "11px", color: "#685D54" }}>{k}</span>
                      <span style={{ fontSize: "11px", color: "#232323", fontWeight: 500 }}>{v || "—"}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>

            {/* RC verification summary */}
            {rcResult && (
              <div style={{ marginTop: "12px", background: "#EFE8DC", borderRadius: "10px", padding: "12px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "11px", color: "#685D54" }}>RC Verification</span>
                <span style={{ fontSize: "11px", fontWeight: 700, color: rcResult.match_result === "VERIFIED" ? "#065f46" : rcResult.match_result === "MISMATCH" ? "#991b1b" : "#1d4ed8" }}>
                  {rcResult.match_result}
                </span>
              </div>
            )}

            <div style={{ marginTop: "14px", padding: "12px 14px", background: "#fffbeb", border: "1px solid #232323", borderRadius: "8px", fontSize: "11px", color: "#854d0e" }}>
              <strong>Review carefully.</strong> Contact an administrator to modify a submitted registration.
            </div>
          </div>
        )}
      </div>

      {/* Navigation buttons */}
      <div className="anim-in anim-d2" style={{ display: "flex", justifyContent: "space-between" }}>
        <button
          onClick={currentIndex === 0 ? () => onNavigate("dashboard") : () => setCurrentStep(stepOrder[currentIndex - 1])}
          style={{ padding: "10px 20px", background: "#EFE8DC", color: "#463d34", border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 500, cursor: "pointer" }}
        >
          {currentIndex === 0 ? "Cancel" : "Back"}
        </button>

        <button
          onClick={handleNext}
          disabled={
            (currentStep === "rc_verify" && !canContinueFromRc()) ||
            vinValidating || plateValidating ||
            (currentStep === "vehicle" && (vinServerOk === false || plateServerOk === false))
          }
          title={
            vinValidating || plateValidating ? "Validating…" :
            currentStep === "vehicle" && vinServerOk === false ? "Fix the invalid VIN before continuing" :
            currentStep === "vehicle" && plateServerOk === false ? "Fix the invalid registration number before continuing" :
            currentStep === "rc_verify" && !canContinueFromRc() ? "Scan the RC certificate first" : undefined
          }
          style={{
            padding: "10px 22px",
            background:
              currentStep === "review" ? "#10b981" :
              ((currentStep === "rc_verify" && !canContinueFromRc()) || vinValidating || plateValidating || (currentStep === "vehicle" && (vinServerOk === false || plateServerOk === false))) ? "#E5DED2" :
              "var(--accent, #232323)",
            color:
              currentStep === "review" ? "#ffffff" :
              ((currentStep === "rc_verify" && !canContinueFromRc()) || vinValidating || plateValidating || (currentStep === "vehicle" && (vinServerOk === false || plateServerOk === false))) ? "#aaaaaa" :
              "var(--accent-foreground, #ffffff)",
            border: "none", borderRadius: "8px", fontSize: "12px", fontWeight: 700,
            cursor: ((currentStep === "rc_verify" && !canContinueFromRc()) || vinValidating || plateValidating || (currentStep === "vehicle" && (vinServerOk === false || plateServerOk === false))) ? "not-allowed" : "pointer",
            display: "flex", alignItems: "center", gap: "6px",
          }}
        >
          {vinValidating || plateValidating
            ? <><Loader size={12} style={{ animation: "spin 0.8s linear infinite" }} /> Validating…</>
            : currentStep === "review"
              ? <><CheckCircle size={13} /> Submit Registration</>
              : "Continue →"
          }
        </button>
      </div>
    </div>
  );
}
