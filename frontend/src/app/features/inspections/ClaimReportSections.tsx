import { useState } from "react";
import { prettifyLabel, jobMaskedImageUrl, jobMergedImageUrl } from "../../lib/api";
import type { Claim } from "../../lib/claimsStore";
import { AnnotatedImage } from "./AnnotatedImage";
import { DamageCropTile } from "./DamageCropTile";
import { groupDetectionsByPart } from "../../lib/groupDetections";

// Cropped-damage tiles for one photo — same grouping/drill-down-free display as
// the live Inspection page's "Crops" tab, reused here for a saved claim/report.
// `sourceSize` is the ORIGINAL (bbox) coordinate space; `src` is the (possibly
// downscaled) stored thumbnail — DamageCropTile rescales internally.
function CropTiles({ src, detections, sourceSize }: { src: string; detections: Claim["detections"]; sourceSize: { w: number; h: number } }) {
  const groups = groupDetectionsByPart(detections);
  if (!groups.length) return null;
  return (
    <div style={{ marginTop: "12px" }}>
      <div style={overlayLabel}>Cropped Damage</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: "10px" }}>
        {groups.map((g, i) => (
          <div key={i} style={{ minWidth: 0 }}>
            <DamageCropTile src={src} bbox={g.partRoi ?? g.bbox} sourceSize={sourceSize} damages={g.damages} confidence={g.confidence} fill />
            <div style={{ marginTop: "4px", fontSize: "10px", fontWeight: 700, color: "#0a0a0a" }}>{prettifyLabel(g.part)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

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
        <CropTiles src={claim.thumbnail} detections={claim.detections} sourceSize={{ w: claim.imgW, h: claim.imgH }} />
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
      {claim.views.map((v) => {
        const label = v.classifiedView ? prettifyLabel(v.classifiedView) : v.name;
        return (
          <div key={v.name}>
            <div style={{ fontSize: "10px", fontWeight: 700, color: "#0a0a0a", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: "6px" }}>
              {label} view · {v.detections.length} region{v.detections.length === 1 ? "" : "s"}
            </div>
            <AnnotatedImage src={v.thumbnail} detections={v.detections} naturalSize={{ w: v.imgW, h: v.imgH }} />
            <CropTiles src={v.thumbnail} detections={v.detections} sourceSize={{ w: v.imgW, h: v.imgH }} />
            {claim.jobId && (
              <>
                <OverlayImage label="SAM2 Damage Mask" src={jobMaskedImageUrl(claim.jobId, v.name.toLowerCase())} alt={`${label} SAM2 mask`} />
                <OverlayImage label="Merged (VLM ∪ SAM2)" src={jobMergedImageUrl(claim.jobId, v.name.toLowerCase())} alt={`${label} merged overlay`} />
              </>
            )}
          </div>
        );
      })}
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
              <div key={part} style={{ padding: "5px 10px", background: score >= 0.75 ? "#eaf3ec" : score >= 0.5 ? "#fffbeb" : "#fafafa", borderRadius: "6px", border: `1px solid ${score >= 0.75 ? "#c3ddca" : score >= 0.5 ? "var(--accent)" : "rgba(0,0,0,0.06)"}` }}>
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
