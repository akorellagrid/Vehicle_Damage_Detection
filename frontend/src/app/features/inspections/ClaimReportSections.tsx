import { useState } from "react";
import { prettifyLabel, jobMaskedImageUrl, jobMergedImageUrl } from "../../lib/api";
import type { Claim } from "../../lib/claimsStore";
import { AnnotatedImage } from "./AnnotatedImage";
import { SeverityHeatmap3D } from "./SeverityHeatmap3D";

const overlayLabel: React.CSSProperties = {
  fontSize: "10px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase",
  letterSpacing: "0.05em", marginTop: "12px", marginBottom: "6px",
};

// A backend-rendered overlay image (mask/union) that hides itself if it 404s —
// e.g. when the per-view image wasn't produced for that job.
function OverlayImage({ label, src, alt }: { label: string; src: string; alt: string }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <>
      <div style={overlayLabel}>{label}</div>
      <img src={src} alt={alt} onError={() => setHidden(true)}
        style={{ width: "100%", borderRadius: "10px", display: "block", border: "1px solid rgba(0,0,0,0.06)", background: "#0a0f14" }} />
    </>
  );
}

/**
 * Renders every uploaded photo for a claim. Multi-view claims (2-4 photos)
 * show one annotated image per view in a grid; single-photo claims fall back
 * to the original thumbnail/mask/merged layout.
 */
export function ClaimImages({ claim }: { claim: Claim }) {
  if (!claim.views || claim.views.length === 0) {
    return (
      <div>
        <AnnotatedImage src={claim.thumbnail} detections={claim.detections} naturalSize={{ w: claim.imgW, h: claim.imgH }} />
        {claim.maskThumbnail && (
          <div style={{ marginTop: "20px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "8px" }}>
              SAM2 Damage Mask
            </div>
            <img src={claim.maskThumbnail} alt="SAM2 damage mask" style={{ width: "100%", borderRadius: "10px", display: "block", border: "1px solid rgba(0,0,0,0.06)" }} />
          </div>
        )}
        {claim.mergedThumbnail && (
          <div style={{ marginTop: "20px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "8px" }}>
              Merged (VLM ∪ SAM2)
            </div>
            <img src={claim.mergedThumbnail} alt="Merged VLM and SAM2 overlay" style={{ width: "100%", borderRadius: "10px", display: "block", border: "1px solid rgba(0,0,0,0.06)" }} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
      {claim.views.map((v) => (
        <div key={v.name}>
          <div style={{ fontSize: "10px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "6px" }}>
            {v.name} view · {v.detections.length} region{v.detections.length === 1 ? "" : "s"}
          </div>
          <AnnotatedImage src={v.thumbnail} detections={v.detections} naturalSize={{ w: v.imgW, h: v.imgH }} />
          {claim.jobId && (
            <>
              <OverlayImage label="SAM2 Damage Mask" src={jobMaskedImageUrl(claim.jobId, v.name.toLowerCase())} alt={`${v.name} SAM2 mask`} />
              <OverlayImage label="Merged (VLM ∪ SAM2)" src={jobMergedImageUrl(claim.jobId, v.name.toLowerCase())} alt={`${v.name} merged overlay`} />
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Tabbed image viewer for the CLAIM DETAIL view — mirrors the post-inspection
 * experience: toggle between Boxes (annotated), Mask (SAM2), Union (VLM ∪ SAM2),
 * and a 3D severity heatmap. Handles both single-photo and multi-view claims.
 * (Reports keep the stacked `ClaimImages` layout so everything prints at once.)
 */
export type ClaimImageTab = "boxes" | "mask" | "union" | "3d";

export function ClaimImageViewer({ claim, tab, onTabChange }: { claim: Claim; tab: ClaimImageTab; onTabChange: (t: ClaimImageTab) => void }) {
  const views = claim.views && claim.views.length > 0 ? claim.views : null;
  // For the 3D heatmap, pool every view's detections into one set.
  const allDetections = views ? views.flatMap((v) => v.detections) : claim.detections;

  const hasMask = views ? !!claim.jobId : !!claim.maskThumbnail;
  const hasUnion = views ? !!claim.jobId : !!claim.mergedThumbnail;
  const has3d = allDetections.length > 0;

  const tabs = [
    { key: "boxes" as const, label: "Boxes", show: true },
    { key: "mask" as const, label: "Mask", show: hasMask },
    { key: "union" as const, label: "Union", show: hasUnion },
    { key: "3d" as const, label: "3D", show: has3d },
  ].filter((t) => t.show);

  const active = tabs.some((t) => t.key === tab) ? tab : "boxes";

  return (
    <div>
      {/* Tab chips */}
      {tabs.length > 1 && (
        <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
          {tabs.map((t) => {
            const on = active === t.key;
            return (
              <button key={t.key} onClick={() => onTabChange(t.key)}
                style={{
                  padding: "7px 16px", borderRadius: "999px", cursor: "pointer",
                  border: `1px solid ${on ? "#232323" : "#E5DED2"}`,
                  background: on ? "var(--accent, #232323)" : "#ffffff",
                  color: on ? "var(--accent-foreground, #ffffff)" : "#685D54",
                  fontSize: "12px", fontWeight: 700, transition: "all 0.14s ease",
                }}>
                {t.label}
              </button>
            );
          })}
        </div>
      )}

      {active === "3d" ? (
        // Full width so the car canvas and the affected-panels summary sit side
        // by side (the component lays them out horizontally when there's room).
        <SeverityHeatmap3D detections={allDetections} />
      ) : (
      // Cap the flat images so they fit tidily instead of stretching oversized.
      <div style={{ maxWidth: "640px" }}>
      {views ? (
        // Multi-view: a grid, one panel per uploaded photo.
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          {views.map((v) => (
            <div key={v.name}>
              <div style={{ fontSize: "10px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "6px" }}>
                {v.name} view · {v.detections.length} region{v.detections.length === 1 ? "" : "s"}
              </div>
              {active === "boxes" && <AnnotatedImage src={v.thumbnail} detections={v.detections} naturalSize={{ w: v.imgW, h: v.imgH }} />}
              {active === "mask" && claim.jobId && (
                <img src={jobMaskedImageUrl(claim.jobId, v.name.toLowerCase())} alt={`${v.name} SAM2 mask`}
                  style={{ width: "100%", borderRadius: "10px", display: "block", border: "1px solid rgba(0,0,0,0.06)", background: "#0a0f14" }} />
              )}
              {active === "union" && claim.jobId && (
                <img src={jobMergedImageUrl(claim.jobId, v.name.toLowerCase())} alt={`${v.name} merged overlay`}
                  style={{ width: "100%", borderRadius: "10px", display: "block", border: "1px solid rgba(0,0,0,0.06)", background: "#0a0f14" }} />
              )}
            </div>
          ))}
        </div>
      ) : (
        // Single photo.
        <div>
          {active === "boxes" && <AnnotatedImage src={claim.thumbnail} detections={claim.detections} naturalSize={{ w: claim.imgW, h: claim.imgH }} />}
          {active === "mask" && claim.maskThumbnail && (
            <img src={claim.maskThumbnail} alt="SAM2 damage mask" style={{ width: "100%", borderRadius: "10px", display: "block", border: "1px solid rgba(0,0,0,0.06)", background: "#0a0f14" }} />
          )}
          {active === "union" && claim.mergedThumbnail && (
            <img src={claim.mergedThumbnail} alt="Merged VLM and SAM2 overlay" style={{ width: "100%", borderRadius: "10px", display: "block", border: "1px solid rgba(0,0,0,0.06)", background: "#0a0f14" }} />
          )}
        </div>
      )}
      </div>
      )}
    </div>
  );
}

/**
 * Multi-view-specific analysis sections (Impact Zones, Severity Contradictions,
 * View Corroboration) plus Pipeline Notes (warnings) — present on both
 * single-photo and multi-view claims. Each section renders only when the claim
 * actually carries that data.
 */
export function ClaimAnalysisExtras({ claim }: { claim: Claim }) {
  return (
    <>
      {claim.impactZones && claim.impactZones.length > 0 && (
        <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "14px", marginTop: "14px" }}>
          <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>Impact Zones</h4>
          {claim.impactZones.map((z, i) => (
            <div key={i} style={{ display: "flex", gap: "10px", marginBottom: "8px", padding: "10px 12px", background: z.zoneSeverity === "structural" ? "#fff1f2" : "#fafafa", borderRadius: "8px", border: `1px solid ${z.zoneSeverity === "structural" ? "#fca5a5" : "rgba(0,0,0,0.05)"}` }}>
              <span style={{ fontSize: "11px", fontWeight: 700, color: z.zoneSeverity === "structural" ? "#b91c1c" : "#0a0a0a", minWidth: "100px" }}>{prettifyLabel(z.epicenter)}</span>
              <span style={{ fontSize: "11px", color: "#666660", flex: 1 }}>+ {z.connectedDamage.map(prettifyLabel).join(", ")}</span>
              <span style={{ fontSize: "10px", fontWeight: 700, color: z.zoneSeverity === "structural" ? "#b91c1c" : "#c2410c", textTransform: "uppercase" }}>{z.zoneSeverity}</span>
            </div>
          ))}
        </div>
      )}

      {claim.contradictions && claim.contradictions.length > 0 && (
        <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "14px", marginTop: "14px" }}>
          <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>Severity Contradictions</h4>
          <p style={{ fontSize: "10px", color: "#888882", marginBottom: "8px" }}>Same damage reported at conflicting severities from different views — human review recommended.</p>
          {claim.contradictions.map((c, i) => (
            <div key={i} style={{ marginBottom: "8px", padding: "10px 12px", background: "#fffbeb", borderRadius: "8px", border: "1px solid var(--accent)" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, color: "#0a0a0a", marginBottom: "4px" }}>{prettifyLabel(c.part)}</div>
              <div style={{ fontSize: "10px", color: "#666660" }}>{c.reason}</div>
            </div>
          ))}
        </div>
      )}

      {claim.corroborationMap && Object.keys(claim.corroborationMap).length > 0 && (
        <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: "14px", marginTop: "14px" }}>
          <h4 style={{ fontSize: "13px", fontWeight: 700, color: "#0a0a0a", marginBottom: "10px" }}>View Corroboration</h4>
          <p style={{ fontSize: "10px", color: "#888882", marginBottom: "8px" }}>How many views confirmed each damaged part (100% = all views agree).</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            {Object.entries(claim.corroborationMap).map(([part, score]) => (
              <div key={part} style={{ padding: "5px 10px", background: score >= 0.75 ? "#d1fae5" : score >= 0.5 ? "#fffbeb" : "#fafafa", borderRadius: "6px", border: `1px solid ${score >= 0.75 ? "#6ee7b7" : score >= 0.5 ? "var(--accent)" : "rgba(0,0,0,0.06)"}` }}>
                <span style={{ fontSize: "10px", fontWeight: 600, color: "#0a0a0a" }}>{prettifyLabel(part)}</span>
                <span style={{ fontSize: "10px", color: "#888882", marginLeft: "6px" }}>{Math.round(score * 100)}%</span>
              </div>
            ))}
          </div>
        </div>
      )}

    </>
  );
}
