import { useEffect, useMemo, useState } from "react";
import { Shield, Plus, FileText, Trash2, ArrowLeft, CheckCircle, Clock, AlertCircle, Pencil } from "lucide-react";
import type { VehicleRegistration } from "../../types/vehicle";
import type { AuthUser } from "../../lib/authStore";
import { getSettings } from "../../lib/settingsStore";
import {
  getInsuranceClaims,
  saveInsuranceClaim,
  deleteInsuranceClaim,
  subscribeInsurance,
  emptyInsuranceClaim,
  type InsuranceClaim,
} from "../../lib/insuranceStore";

interface InsurancePageProps {
  activeVehicle: VehicleRegistration | null;
  user?: AuthUser | null;
}

// ── Design tokens ──────────────────────────────────────────────────────────────

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "10px 14px",
  border: "1.5px solid #e5e7eb",
  borderRadius: "8px",
  fontSize: "13px",
  color: "#232323",
  background: "#ffffff",
  outline: "none",
  boxSizing: "border-box",
  fontFamily: "inherit",
  transition: "border-color 0.15s",
};

const labelStyle: React.CSSProperties = {
  fontSize: "11px",
  fontWeight: 700,
  color: "#6b7280",
  display: "block",
  marginBottom: "6px",
  letterSpacing: "0.03em",
  textTransform: "uppercase",
};

function focus(e: React.FocusEvent<HTMLElement>) {
  (e.currentTarget as HTMLElement).style.borderColor = "#232323";
  (e.currentTarget as HTMLElement).style.boxShadow = "0 0 0 3px rgba(20,20,20,0.12)";
}
function blur(e: React.FocusEvent<HTMLElement>) {
  (e.currentTarget as HTMLElement).style.borderColor = "#e5e7eb";
  (e.currentTarget as HTMLElement).style.boxShadow = "none";
}

// ── Primitives ─────────────────────────────────────────────────────────────────

function Field({ label, value, onChange, type = "text", placeholder, cols = 1 }: {
  label: string; value: string; onChange: (v: string) => void;
  type?: string; placeholder?: string; cols?: 1 | 2;
}) {
  return (
    <div style={{ gridColumn: `span ${cols}` }}>
      <label style={labelStyle}>{label}</label>
      <input
        type={type} value={value} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onFocus={focus} onBlur={blur}
        style={inputStyle}
      />
    </div>
  );
}

function Area({ label, value, onChange, cols = 2, rows = 3 }: {
  label: string; value: string; onChange: (v: string) => void; cols?: 1 | 2; rows?: number;
}) {
  return (
    <div style={{ gridColumn: `span ${cols}` }}>
      <label style={labelStyle}>{label}</label>
      <textarea
        value={value} rows={rows}
        onChange={(e) => onChange(e.target.value)}
        onFocus={focus} onBlur={blur}
        style={{ ...inputStyle, resize: "vertical" }}
      />
    </div>
  );
}

function FormSection({ n, title, accent = "#232323", children }: {
  n: number; title: string; accent?: string; children: React.ReactNode;
}) {
  return (
    <div style={{
      background: "#ffffff",
      borderRadius: "14px",
      border: "1px solid #EFE8DC",
      overflow: "hidden",
      boxShadow: "0 1px 4px rgba(0,0,0,0.04)",
    }}>
      {/* Section header */}
      <div style={{
        display: "flex", alignItems: "center", gap: "12px",
        padding: "16px 24px",
        background: "#EFE8DC",
        borderBottom: "1px solid #EFE8DC",
      }}>
        <div style={{
          width: "28px", height: "28px", borderRadius: "8px",
          background: accent, color: "#232323",
          fontSize: "13px", fontWeight: 800,
          display: "flex", alignItems: "center", justifyContent: "center",
          flexShrink: 0,
        }}>{n}</div>
        <h3 style={{ fontSize: "13px", fontWeight: 700, color: "#232323", letterSpacing: "0.01em" }}>{title}</h3>
      </div>
      {/* Grid body — 2 columns */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", padding: "20px 24px" }}>
        {children}
      </div>
    </div>
  );
}

function Chip({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} style={{
      padding: "8px 18px",
      borderRadius: "8px",
      fontSize: "12px",
      fontWeight: active ? 700 : 500,
      cursor: "pointer",
      border: `1.5px solid ${active ? "#232323" : "#e5e7eb"}`,
      background: active ? "#EFE8DC" : "#ffffff",
      color: active ? "#232323" : "#6b7280",
      transition: "all 0.15s",
      boxShadow: active ? "0 0 0 2px rgba(20,20,20,0.18)" : "none",
    }}>{label}</button>
  );
}

function YesNo({ value, onChange }: { value: "" | "yes" | "no"; onChange: (v: "" | "yes" | "no") => void }) {
  return (
    <div style={{ display: "flex", gap: "8px" }}>
      <Chip active={value === "yes"} label="Yes" onClick={() => onChange("yes")} />
      <Chip active={value === "no"}  label="No"  onClick={() => onChange("no")}  />
    </div>
  );
}

const STATUS_META: Record<string, { label: string; bg: string; fg: string; dot: string }> = {
  submitted: { label: "Submitted", bg: "#d1fae5", fg: "#065f46", dot: "#10b981" },
  draft:     { label: "Draft",     bg: "#fef9c3", fg: "#854d0e", dot: "#f59e0b" },
};

function lossTypeText(c: InsuranceClaim): string {
  const parts = [c.lossDamage && "Damage", c.lossTheft && "Theft", c.lossThirdParty && "Third Party"].filter(Boolean);
  return parts.length ? parts.join(", ") : "—";
}

// ── Main component ─────────────────────────────────────────────────────────────

export function InsurancePage({ activeVehicle, user }: InsurancePageProps) {
  const [claims, setClaims] = useState<InsuranceClaim[]>(getInsuranceClaims());
  const [mode,   setMode]   = useState<"list" | "form">("list");
  const [form,   setForm]   = useState<InsuranceClaim | null>(null);
  const [error,  setError]  = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    const load = () => setClaims(getInsuranceClaims());
    load();
    return subscribeInsurance(load);
  }, []);

  const stats = useMemo(() => ({
    total:     claims.length,
    submitted: claims.filter((c) => c.status === "submitted").length,
    draft:     claims.filter((c) => c.status === "draft").length,
  }), [claims]);

  function startNew() {
    setError(null);
    setForm(emptyInsuranceClaim({
      vehicleId: activeVehicle?.id,
      policyNo:  activeVehicle?.insurancePolicyNumber ?? "",
      vehicleNo: activeVehicle?.licenseplate ?? "",
      chassisNo: activeVehicle?.vin ?? "",
      name:      user?.name ?? activeVehicle?.ownerName ?? "",
      mobile:    user?.phone ?? activeVehicle?.ownerPhone ?? "",
      email:     getSettings().email || activeVehicle?.ownerEmail || "",
    }));
    setMode("form");
  }

  function edit(c: InsuranceClaim) {
    setError(null);
    setForm({ ...c });
    setMode("form");
  }

  function set<K extends keyof InsuranceClaim>(key: K, value: InsuranceClaim[K]) {
    setForm((f) => (f ? { ...f, [key]: value } : f));
  }

  function persist(status: InsuranceClaim["status"]) {
    if (!form) return;
    if (status === "submitted") {
      if (!form.name.trim() || !form.vehicleNo.trim()) {
        setError("Please fill at least the insured name and vehicle number before submitting.");
        return;
      }
      if (!form.agreed) {
        setError("Please accept the declaration to submit the claim.");
        return;
      }
    }
    saveInsuranceClaim({ ...form, status });
    setMode("list");
    setSavedMsg(status === "submitted" ? "Claim form submitted successfully." : "Draft saved.");
    setTimeout(() => setSavedMsg(null), 3000);
  }

  // ── List / dashboard ─────────────────────────────────────────────────────────

  if (mode === "list") {
    return (
      <div className="anim-page" style={{ padding: "24px", display: "flex", flexDirection: "column", gap: "20px" }}>

        {/* Page header */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <div style={{ width: "42px", height: "42px", background: "var(--accent, #232323)", borderRadius: "11px", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Shield size={20} color="var(--accent-foreground, #ffffff)" />
            </div>
            <div>
              <h1 style={{ fontSize: "18px", fontWeight: 800, color: "#232323" }}>Motor Insurance Claims</h1>
              <p style={{ fontSize: "12px", color: "#685D54", marginTop: "2px" }}>
                File and track motor insurance claim forms{activeVehicle ? ` · ${activeVehicle.year} ${activeVehicle.make} ${activeVehicle.model}` : ""}.
              </p>
            </div>
          </div>
          <button onClick={startNew} style={{
            display: "inline-flex", alignItems: "center", gap: "7px",
            padding: "11px 20px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)",
            border: "none", borderRadius: "10px", fontSize: "13px", fontWeight: 700, cursor: "pointer",
          }}>
            <Plus size={15} /> New Claim
          </button>
        </div>

        {savedMsg && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "11px 16px", background: "#d1fae5", border: "1px solid #6ee7b7", borderRadius: "10px", fontSize: "12px", color: "#065f46", fontWeight: 600 }}>
            <CheckCircle size={15} /> {savedMsg}
          </div>
        )}

        {/* Stats */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "14px" }}>
          {[
            { label: "Total Claims", value: stats.total, icon: <FileText size={16} /> },
            { label: "Submitted",    value: stats.submitted, icon: <CheckCircle size={16} /> },
            { label: "Drafts",       value: stats.draft, icon: <Clock size={16} /> },
          ].map((s) => (
            <div key={s.label} style={{
              background: "#ffffff", borderRadius: "12px",
              border: "1px solid #E5DED2",
              padding: "20px 22px",
              display: "flex", flexDirection: "column", gap: "10px",
              boxShadow: "0 1px 4px rgba(0,0,0,0.04)",
            }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: "11px", fontWeight: 600, color: "#685D54", textTransform: "uppercase", letterSpacing: "0.05em" }}>{s.label}</span>
                <div style={{ width: "32px", height: "32px", background: "#EFE8DC", borderRadius: "8px", display: "flex", alignItems: "center", justifyContent: "center", color: "#232323" }}>{s.icon}</div>
              </div>
              <div style={{ fontSize: "28px", fontWeight: 800, color: "#232323" }}>{s.value}</div>
            </div>
          ))}
        </div>

        {/* Claims table */}
        {claims.length === 0 ? (
          <div style={{ background: "#ffffff", borderRadius: "14px", border: "1.5px dashed #e5e7eb", padding: "60px 24px", textAlign: "center" }}>
            <div style={{ width: "56px", height: "56px", background: "var(--accent, #232323)", borderRadius: "16px", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px" }}>
              <Shield size={26} color="var(--accent-foreground, #ffffff)" />
            </div>
            <h3 style={{ fontSize: "15px", fontWeight: 700, color: "#232323", marginBottom: "6px" }}>No claim forms yet</h3>
            <p style={{ fontSize: "12px", color: "#685D54", marginBottom: "20px" }}>Start a motor insurance claim form — it's prefilled from your vehicle and profile.</p>
            <button onClick={startNew} style={{ display: "inline-flex", alignItems: "center", gap: "6px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", border: "none", borderRadius: "9px", padding: "11px 22px", fontSize: "13px", fontWeight: 700, cursor: "pointer" }}>
              <Plus size={15} /> New Claim Form
            </button>
          </div>
        ) : (
          <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #E5DED2", overflow: "hidden", boxShadow: "0 1px 4px rgba(0,0,0,0.04)" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ background: "#EFE8DC", borderBottom: "1px solid #EFE8DC" }}>
                  {["Claim ID", "Vehicle No", "Accident Date", "Type of Loss", "Est. Cost", "Status", ""].map((h) => (
                    <th key={h} style={{ textAlign: "left", padding: "12px 18px", fontSize: "10px", fontWeight: 700, color: "#685D54", letterSpacing: "0.06em", textTransform: "uppercase" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {claims.map((c, i) => {
                  const m = STATUS_META[c.status] ?? STATUS_META.draft;
                  return (
                    <tr key={c.id} style={{ borderTop: i === 0 ? "none" : "1px solid #EFE8DC" }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = "#EFE8DC")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}>
                      <td style={{ padding: "13px 18px" }}>
                        <code style={{ fontSize: "11px", fontWeight: 700, color: "#232323", background: "#EFE8DC", padding: "3px 8px", borderRadius: "5px" }}>{c.id}</code>
                      </td>
                      <td style={{ padding: "13px 18px", fontSize: "12px", color: "#232323", fontWeight: 600 }}>{c.vehicleNo || "—"}</td>
                      <td style={{ padding: "13px 18px", fontSize: "12px", color: "#685D54" }}>
                        {c.accidentDate ? new Date(c.accidentDate).toLocaleString("en-IN", { dateStyle: "medium" }) : "—"}
                      </td>
                      <td style={{ padding: "13px 18px", fontSize: "12px", color: "#685D54" }}>{lossTypeText(c)}</td>
                      <td style={{ padding: "13px 18px", fontSize: "12px", color: "#232323", fontWeight: 600 }}>
                        {c.estimatedRepairCost ? `₹ ${c.estimatedRepairCost}` : "—"}
                      </td>
                      <td style={{ padding: "13px 18px" }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "10px", fontWeight: 700, color: m.fg, background: m.bg, padding: "3px 10px", borderRadius: "20px" }}>
                          <span style={{ width: "5px", height: "5px", borderRadius: "50%", background: m.dot }} />
                          {m.label}
                        </span>
                      </td>
                      <td style={{ padding: "13px 18px", textAlign: "right", whiteSpace: "nowrap" }}>
                        <button onClick={() => edit(c)} title="Edit" style={{ background: "transparent", border: "none", cursor: "pointer", color: "#685D54", padding: "5px", borderRadius: "6px" }}
                          onMouseEnter={(e) => (e.currentTarget.style.color = "#232323")}
                          onMouseLeave={(e) => (e.currentTarget.style.color = "#685D54")}>
                          <Pencil size={15} />
                        </button>
                        <button onClick={() => { if (confirm(`Delete claim ${c.id}?`)) deleteInsuranceClaim(c.id); }} title="Delete"
                          style={{ background: "transparent", border: "none", cursor: "pointer", color: "#d1d5db", padding: "5px", borderRadius: "6px" }}
                          onMouseEnter={(e) => (e.currentTarget.style.color = "#dc2626")}
                          onMouseLeave={(e) => (e.currentTarget.style.color = "#d1d5db")}>
                          <Trash2 size={15} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  // ── Form view ────────────────────────────────────────────────────────────────

  if (!form) return null;
  const f = form;
  const statusMeta = STATUS_META[f.status] ?? STATUS_META.draft;

  return (
    <div style={{ padding: "24px 28px", display: "flex", flexDirection: "column", gap: "16px" }}>

      {/* ── Form header ── */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          <button onClick={() => setMode("list")} style={{
            display: "inline-flex", alignItems: "center", gap: "6px",
            padding: "8px 14px", background: "#EFE8DC", color: "#463d34",
            border: "1px solid #e5e7eb", borderRadius: "8px", fontSize: "12px", fontWeight: 600, cursor: "pointer",
          }}>
            <ArrowLeft size={14} /> Back
          </button>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <h1 style={{ fontSize: "16px", fontWeight: 800, color: "#232323" }}>Motor Insurance Claim Form</h1>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "10px", fontWeight: 700, color: statusMeta.fg, background: statusMeta.bg, padding: "3px 10px", borderRadius: "20px" }}>
                <span style={{ width: "5px", height: "5px", borderRadius: "50%", background: statusMeta.dot }} />
                {statusMeta.label}
              </span>
            </div>
            <p style={{ fontSize: "11px", color: "#685D54", marginTop: "2px" }}>
              {f.id} · Issue of this form does not imply acceptance of liability.
            </p>
          </div>
        </div>
        <div style={{ display: "flex", gap: "8px" }}>
          <button onClick={() => persist("draft")} style={{
            padding: "9px 20px", background: "#ffffff", color: "#232323",
            border: "1.5px solid #e5e7eb", borderRadius: "9px", fontSize: "12px", fontWeight: 700, cursor: "pointer",
          }}>Save Draft</button>
          <button onClick={() => persist("submitted")} style={{
            display: "inline-flex", alignItems: "center", gap: "6px",
            padding: "9px 20px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)",
            border: "none", borderRadius: "9px", fontSize: "12px", fontWeight: 700, cursor: "pointer",
          }}>
            <FileText size={14} /> Submit Claim
          </button>
        </div>
      </div>

      {/* Error banner */}
      {error && (
        <div style={{ display: "flex", alignItems: "center", gap: "9px", padding: "11px 16px", background: "#fef2f2", border: "1.5px solid #fca5a5", borderRadius: "10px", fontSize: "12px", color: "#b91c1c", fontWeight: 600 }}>
          <AlertCircle size={15} /> {error}
        </div>
      )}

      {/* ── Policy & Vehicle Information ── */}
      <div style={{ background: "#ffffff", borderRadius: "14px", border: "1px solid #EFE8DC", overflow: "hidden", boxShadow: "0 1px 4px rgba(0,0,0,0.04)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", padding: "16px 24px", background: "#EFE8DC", borderBottom: "1px solid #EFE8DC" }}>
          <div style={{ width: "28px", height: "28px", borderRadius: "8px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", fontSize: "13px", fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>0</div>
          <h3 style={{ fontSize: "13px", fontWeight: 700, color: "#232323" }}>Policy &amp; Vehicle Information</h3>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "16px", padding: "20px 24px" }}>
          {([
            { label: "Policy No",  key: "policyNo"  as const },
            { label: "Vehicle No", key: "vehicleNo" as const },
            { label: "Engine No",  key: "engineNo"  as const },
            { label: "Chassis No", key: "chassisNo" as const },
          ]).map((fld) => (
            <div key={fld.key}>
              <label style={labelStyle}>{fld.label}</label>
              <input
                value={f[fld.key]} onChange={(e) => set(fld.key, e.target.value)}
                style={inputStyle}
                onFocus={focus} onBlur={blur}
              />
            </div>
          ))}
        </div>
      </div>

      {/* ── Section 1: Insured Details ── */}
      <FormSection n={1} title="Insured Details">
        <Field label="Full Name" value={f.name}   onChange={(v) => set("name", v)}   cols={1} />
        <Field label="Mobile No." value={f.mobile} onChange={(v) => set("mobile", v)} type="tel" />
        <Area  label="Address"   value={f.address} onChange={(v) => set("address", v)} cols={1} rows={2} />
        <Field label="E-Mail Address" value={f.email} onChange={(v) => set("email", v)} type="email" />
        <Area  label="Other existing insurance policy(ies) for this accident" value={f.otherInsurance} onChange={(v) => set("otherInsurance", v)} cols={2} rows={2} />
      </FormSection>

      {/* ── Section 2: Loss Details ── */}
      <FormSection n={2} title="Loss Details">
        <Field label="Date &amp; Time of Accident" value={f.accidentDate}      onChange={(v) => set("accidentDate", v)}      type="datetime-local" />
        <Field label="Place of Loss"               value={f.placeOfLoss}       onChange={(v) => set("placeOfLoss", v)} />
        <Field label="Estimated Cost of Repairs (₹)" value={f.estimatedRepairCost} onChange={(v) => set("estimatedRepairCost", v)} />
        <div>
          <label style={labelStyle}>Type of Loss</label>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "2px" }}>
            <Chip active={f.lossDamage}     label="Damage"      onClick={() => set("lossDamage",     !f.lossDamage)} />
            <Chip active={f.lossTheft}      label="Theft"       onClick={() => set("lossTheft",      !f.lossTheft)} />
            <Chip active={f.lossThirdParty} label="Third Party" onClick={() => set("lossThirdParty", !f.lossThirdParty)} />
          </div>
        </div>
        <Area label="Short Description of Accident / Incident" value={f.accidentDescription} onChange={(v) => set("accidentDescription", v)} cols={2} rows={3} />
      </FormSection>

      {/* ── Section 3: Driver Details ── */}
      <FormSection n={3} title="Driver Details">
        <Field label="Driver Name" value={f.driverName} onChange={(v) => set("driverName", v)} cols={1} />
        <Field label="Age"         value={f.driverAge}  onChange={(v) => set("driverAge", v)} />
        <div style={{ gridColumn: "span 2" }}>
          <label style={labelStyle}>Driver is</label>
          <div style={{ display: "flex", gap: "8px", marginTop: "2px" }}>
            <Chip active={f.driverType === "owner"}    label="Owner"            onClick={() => set("driverType", "owner")} />
            <Chip active={f.driverType === "paid"}     label="Paid Driver"      onClick={() => set("driverType", "paid")} />
            <Chip active={f.driverType === "relative"} label="Relative / Friend" onClick={() => set("driverType", "relative")} />
          </div>
        </div>
        <Field label="Driving License No"    value={f.licenseNo}         onChange={(v) => set("licenseNo", v)} />
        <Field label="Valid Up To"           value={f.licenseValidUpto}  onChange={(v) => set("licenseValidUpto", v)}  type="date" />
        <Field label="Authorised to Drive"   value={f.authorisedToDrive} onChange={(v) => set("authorisedToDrive", v)} />
        <Field label="Issuing Authority"     value={f.issuingAuthority}  onChange={(v) => set("issuingAuthority", v)} />
      </FormSection>

      {/* ── Section 4: Commercial Vehicles ── */}
      <FormSection n={4} title="Additional Details (Commercial Vehicles)">
        <Field label="Permit No."                     value={f.permitNo}              onChange={(v) => set("permitNo", v)} />
        <Field label="Permit Valid Up To"             value={f.permitValidUpto}       onChange={(v) => set("permitValidUpto", v)}       type="date" />
        <Field label="Permit Issuing Authority"       value={f.permitIssuingAuthority} onChange={(v) => set("permitIssuingAuthority", v)} />
        <Field label="Fitness Certificate Valid Up To" value={f.fitnessValidUpto}     onChange={(v) => set("fitnessValidUpto", v)}      type="date" />
        <Field label="No. of Fare Paying Passengers"  value={f.passengersCarried}     onChange={(v) => set("passengersCarried", v)} />
        <Field label="GR / LR No."                    value={f.grLrNo}               onChange={(v) => set("grLrNo", v)} />
        <Area  label="Weight and Nature of Goods Carried" value={f.goodsWeightNature} onChange={(v) => set("goodsWeightNature", v)} cols={2} rows={2} />
      </FormSection>

      {/* ── Section 5: Police & Injury ── */}
      <FormSection n={5} title="Police Report &amp; Injury Details">
        <div>
          <label style={labelStyle}>Police Report Lodged?</label>
          <YesNo value={f.policeReportLodged} onChange={(v) => set("policeReportLodged", v)} />
        </div>
        <Field label="FIR / GD No."        value={f.firNo}        onChange={(v) => set("firNo", v)} />
        <Field label="Police Station Name"  value={f.policeStation} onChange={(v) => set("policeStation", v)} cols={1} />
        <div>
          <label style={labelStyle}>Death / Injury to Occupant or Third Party?</label>
          <YesNo value={f.injuryOrDeath} onChange={(v) => set("injuryOrDeath", v)} />
        </div>
        <Area label="Details (death / injury / third-party property damage)" value={f.injuryDetails} onChange={(v) => set("injuryDetails", v)} cols={2} rows={3} />
      </FormSection>

      {/* ── Section 6: Declaration ── */}
      <div style={{
        background: "#ffffff", borderRadius: "14px",
        border: "1px solid #EFE8DC", overflow: "hidden",
        boxShadow: "0 1px 4px rgba(0,0,0,0.04)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", padding: "16px 24px", background: "#EFE8DC", borderBottom: "1px solid #EFE8DC" }}>
          <div style={{ width: "28px", height: "28px", borderRadius: "8px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)", fontSize: "13px", fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>6</div>
          <h3 style={{ fontSize: "13px", fontWeight: 700, color: "#232323" }}>Declaration</h3>
        </div>
        <div style={{ padding: "20px 24px", display: "flex", flexDirection: "column", gap: "16px" }}>
          <div style={{ padding: "14px 16px", background: "#EFE8DC", borderRadius: "10px", border: "1px solid #EFE8DC" }}>
            <p style={{ fontSize: "12px", color: "#555550", lineHeight: 1.75, margin: 0 }}>
              I/We, to the best of my/our knowledge and belief, warrant the truth of the foregoing statements in every
              respect. I/We agree that any false or fraudulent statement, suppression or concealment shall render the
              policy void and forfeit all rights to recover thereunder. I understand the company reserves the right of
              verification of facts and documents relating to the policy and the claim.
            </p>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer", padding: "12px 16px", background: f.agreed ? "#f0fdf4" : "#EFE8DC", border: `1.5px solid ${f.agreed ? "#86efac" : "#e5e7eb"}`, borderRadius: "10px", transition: "all 0.15s" }}>
            <input type="checkbox" checked={f.agreed} onChange={(e) => set("agreed", e.target.checked)} style={{ width: "16px", height: "16px", accentColor: "#232323", flexShrink: 0 }} />
            <span style={{ fontSize: "12px", color: "#232323", fontWeight: 600 }}>I accept the declaration above.</span>
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "16px" }}>
            <Field label="Date"       value={f.declarationDate}  onChange={(v) => set("declarationDate", v)}  type="date" />
            <Field label="Place"      value={f.declarationPlace} onChange={(v) => set("declarationPlace", v)} />
            <Field label="Signature (type full name)" value={f.signature} onChange={(v) => set("signature", v)} />
          </div>
          <p style={{ fontSize: "11px", color: "#A39382", fontStyle: "italic", margin: 0 }}>
            N.B. Please attach a photocopy of your blank / cancelled cheque for NEFT purpose.
          </p>
        </div>
      </div>

      {/* ── Footer actions ── */}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", paddingBottom: "12px" }}>
        <button onClick={() => setMode("list")} style={{
          padding: "11px 22px", background: "#ffffff", color: "#6b7280",
          border: "1.5px solid #e5e7eb", borderRadius: "9px", fontSize: "13px", fontWeight: 600, cursor: "pointer",
        }}>Cancel</button>
        <button onClick={() => persist("draft")} style={{
          padding: "11px 22px", background: "#EFE8DC", color: "#232323",
          border: "1.5px solid #e5e7eb", borderRadius: "9px", fontSize: "13px", fontWeight: 700, cursor: "pointer",
        }}>Save Draft</button>
        <button onClick={() => persist("submitted")} style={{
          display: "inline-flex", alignItems: "center", gap: "7px",
          padding: "11px 26px", background: "var(--accent, #232323)", color: "var(--accent-foreground, #ffffff)",
          border: "none", borderRadius: "9px", fontSize: "13px", fontWeight: 700, cursor: "pointer",
        }}>
          <FileText size={15} /> Submit Claim
        </button>
      </div>
    </div>
  );
}
