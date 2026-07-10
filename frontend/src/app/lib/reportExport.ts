// Builds a self-contained, printable report document from a Claim and exports it
// as PDF (via the browser print pipeline) or as a Word .doc (HTML blob). The
// claim's photo is a data URL, so it embeds directly — no network needed.

import { formatCostRange, prettifyLabel, capitalize, significantComponents, internalExpectedTotals } from "./api";
import { CLASS_COLORS } from "../features/inspections/AnnotatedImage";
import { LOGO_DATA_URI } from "./logoDataUri";
import { groupDetectionsByPart } from "./groupDetections";
import { cropToDataUrl } from "./cropMath";
import type { Claim, ClaimDetection, ClaimView } from "./claimsStore";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

function avgConfidence(c: Claim): number {
  const scored = c.findings.filter((f) => f.confidence > 0);
  if (!scored.length) return 0;
  return Math.round(scored.reduce((s, f) => s + f.confidence, 0) / scored.length);
}

const STATUS_TEXT: Record<string, string> = {
  "auto-approved": "Auto-approved",
  "pending-review": "Pending human review",
  "no-damage": "No visible damage",
};

const SEV_COLOR: Record<string, string> = { Severe: "#b91c1c", Moderate: "#c2410c", Minor: "#854d0e" };
const SEV_RANK: Record<string, number> = { severe: 3, moderate: 2, minor: 1 };

/** "a, b, c" → "a, b and c" (Oxford-less, matches the rest of this report's tone). */
function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Annotated photo: the image with percent-positioned boxes over it. */
function annotatedImg(thumbnail: string, detections: ClaimDetection[], imgW: number, imgH: number): string {
  if (!thumbnail) return "";
  const boxes = (detections ?? [])
    .map((d) => {
      if (!Array.isArray(d.bbox) || imgW <= 0 || imgH <= 0) return "";
      const [x1, y1, x2, y2] = d.bbox;
      const left = (x1 / imgW) * 100;
      const top = (y1 / imgH) * 100;
      const w = ((x2 - x1) / imgW) * 100;
      const h = ((y2 - y1) / imgH) * 100;
      const color = CLASS_COLORS[d.damage] ?? "#ef4444";
      return (
        `<div style="position:absolute;left:${left}%;top:${top}%;width:${w}%;height:${h}%;` +
        `border:2px solid ${color};box-sizing:border-box;">` +
        `<span style="position:absolute;top:-16px;left:-2px;background:${color};color:#fff;` +
        `font-size:10px;font-weight:700;padding:0 4px;border-radius:3px;">${d.index}</span></div>`
      );
    })
    .join("");
  return (
    `<div style="position:relative;display:inline-block;max-width:100%;">` +
    `<img src="${thumbnail}" style="max-width:100%;display:block;border-radius:8px;" />` +
    boxes +
    `</div>`
  );
}

/** Damage photo section: a 2-column grid of every view for multi-view claims, or the single photo otherwise. */
function photoBlock(c: Claim): string {
  if (c.views && c.views.length > 0) {
    const cells = c.views
      .map(
        (v: ClaimView) =>
          `<div>` +
          `<div style="font-size:10px;font-weight:700;color:#0a0a0a;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:6px;">${esc(v.classifiedView ? prettifyLabel(v.classifiedView) : v.name)} view · ${v.detections.length} region${v.detections.length === 1 ? "" : "s"}</div>` +
          annotatedImg(v.thumbnail, v.detections, v.imgW, v.imgH) +
          `</div>`,
      )
      .join("");
    return `<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;">${cells}</div>`;
  }
  return annotatedImg(c.thumbnail, c.detections, c.imgW, c.imgH) || '<p class="muted">No photo attached.</p>';
}

/**
 * Zoomed-in crop tile per damaged part — same grouping/crop-math as the live
 * app's Crops view, baked here as static <img> data URLs (not <canvas>) since
 * Word documents don't execute JS or render canvas, and a PDF opened later
 * shouldn't depend on script re-running).
 */
async function cropsSection(
  detections: ClaimDetection[],
  thumbnail: string,
  imgW: number,
  imgH: number,
): Promise<string> {
  if (!thumbnail || !detections?.length) return "";
  const groups = groupDetectionsByPart(detections);
  const tiles = await Promise.all(
    groups.map(async (g) => {
      const url = await cropToDataUrl(thumbnail, g.partRoi ?? g.bbox, { w: imgW, h: imgH }, 200);
      if (!url) return "";
      return (
        `<div style="display:inline-block;vertical-align:top;margin:0 10px 10px 0;">` +
        `<img src="${url}" style="display:block;border-radius:8px;border:1px solid rgba(0,0,0,0.08);" />` +
        `<div style="font-size:10px;font-weight:700;color:#0a0a0a;margin-top:4px;">${esc(prettifyLabel(g.part))}</div>` +
        `<div style="font-size:9px;color:#888;text-transform:capitalize;">${esc(g.damages.map((d) => d.replace(/_/g, " ")).join(" + "))}</div>` +
        `</div>`
      );
    }),
  );
  const rendered = tiles.filter(Boolean).join("");
  if (!rendered) return "";
  return `<div style="margin-top:14px;">` +
    `<div style="font-size:10px;font-weight:700;color:#0a0a0a;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px;">Cropped Damage</div>` +
    rendered +
    `</div>`;
}

/** Crop tiles for every view (multi-view) or the single photo, mirroring photoBlock's structure. */
async function cropsBlock(c: Claim): Promise<string> {
  if (c.views && c.views.length > 0) {
    const sections = await Promise.all(
      c.views.map(async (v: ClaimView) => {
        const inner = await cropsSection(v.detections, v.thumbnail, v.imgW, v.imgH);
        if (!inner) return "";
        return `<div style="margin-top:10px;"><div style="font-size:10px;font-weight:700;color:#0a0a0a;text-transform:uppercase;letter-spacing:0.06em;">${esc(v.name)} view</div>${inner}</div>`;
      }),
    );
    return sections.join("");
  }
  return cropsSection(c.detections, c.thumbnail, c.imgW, c.imgH);
}

/** Impact Zones / Severity Contradictions / View Corroboration — multi-view-specific analysis. */
function multiViewAnalysisBlock(c: Claim): string {
  let html = "";

  if (c.impactZones && c.impactZones.length > 0) {
    html += `<h2>Impact Zones</h2><table>${c.impactZones
      .map(
        (z) =>
          `<tr style="background:${z.zoneSeverity === "structural" ? "#fff1f2" : "#fafafa"};">` +
          `<td style="padding:8px 10px;font-weight:700;${z.zoneSeverity === "structural" ? "color:#b91c1c;" : ""}">${esc(prettifyLabel(z.epicenter))}</td>` +
          `<td style="padding:8px 10px;color:#666;">+ ${esc(z.connectedDamage.map(prettifyLabel).join(", "))}</td>` +
          `<td style="padding:8px 10px;font-weight:700;text-transform:uppercase;font-size:11px;${z.zoneSeverity === "structural" ? "color:#b91c1c;" : "color:#c2410c;"}">${esc(z.zoneSeverity)}</td>` +
          `</tr>`,
      )
      .join("")}</table>`;
  }

  if (c.contradictions && c.contradictions.length > 0) {
    html += `<h2>Severity Contradictions</h2><p class="muted">Same damage reported at conflicting severities from different views — human review recommended.</p>` +
      c.contradictions
        .map(
          (ct) =>
            `<div style="background:#fffbeb;border:1px solid #f5c518;border-radius:8px;padding:10px 12px;margin-bottom:8px;">` +
            `<div style="font-weight:700;font-size:12px;">${esc(prettifyLabel(ct.part))}</div>` +
            `<div style="font-size:11px;color:#666;">${esc(ct.reason)}</div></div>`,
        )
        .join("");
  }

  if (c.corroborationMap && Object.keys(c.corroborationMap).length > 0) {
    html += `<h2>View Corroboration</h2><p class="muted">How many views confirmed each damaged part (100% = all views agree).</p><div>` +
      Object.entries(c.corroborationMap)
        .map(([part, score]) => {
          const bg = score >= 0.75 ? "#d1fae5" : score >= 0.5 ? "#fffbeb" : "#fafafa";
          return `<span style="display:inline-block;background:${bg};border-radius:6px;padding:5px 10px;margin:0 6px 6px 0;font-size:11px;">` +
            `<strong>${esc(prettifyLabel(part))}</strong> ${Math.round(score * 100)}%</span>`;
        })
        .join("") + `</div>`;
  }

  // Pipeline Notes (raw warnings) are intentionally OMITTED from the customer-facing
  // downloadable report — internal diagnostics, not for the claimant.

  return html;
}

function findingsRows(c: Claim): string {
  if (!c.findings.length) return `<tr><td colspan="4" style="padding:10px;color:#888;">No damage detected.</td></tr>`;
  const rows = c.findings
    .map(
      (r) =>
        `<tr>` +
        `<td style="padding:8px 10px;border-bottom:1px solid #eee;">${esc(r.area)}` +
        `${r.adminEdited ? `<span style="display:inline-block;margin-left:6px;font-size:8px;font-weight:800;text-transform:uppercase;letter-spacing:0.3px;color:#6d28d9;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:4px;padding:1px 5px;">Admin assessment${r.editKind ? ` · ${esc(r.editKind)}` : ""}</span>` : ""}` +
        `${r.decisionReason ? `<div style="font-size:10px;color:#888;margin-top:2px;">${esc(r.decisionReason)}</div>` : ""}</td>` +
        `<td style="padding:8px 10px;border-bottom:1px solid #eee;">${esc(r.damage)}${r.confidence > 0 ? `<div style="font-size:10px;color:#888;">${r.confidence}% conf.</div>` : ""}</td>` +
        `<td style="padding:8px 10px;border-bottom:1px solid #eee;color:${SEV_COLOR[r.severity] ?? "#444"};font-weight:700;">${esc(r.severity)}</td>` +
        `<td style="padding:8px 10px;border-bottom:1px solid #eee;font-weight:700;">${esc(formatCostRange(r.costMin, r.costMax))}</td>` +
        `</tr>`,
    )
    .join("");
  const total =
    `<tr style="background:#fffbeb;">` +
    `<td colspan="3" style="padding:10px;font-weight:700;border-top:2px solid #f5c518;">TOTAL ESTIMATE</td>` +
    `<td style="padding:10px;font-weight:800;border-top:2px solid #f5c518;">${esc(formatCostRange(c.totalMin, c.totalMax))}</td>` +
    `</tr>`;
  return rows + total;
}

const LABOR_TYPE_TEXT: Record<string, string> = {
  body: "body panel work",
  mechanical: "mechanical work",
  frame: "structural / frame work",
  glass: "glass replacement",
  electrical: "electrical work",
};

/** Money line item: label + value, with optional sub-note. */
function costLine(label: string, value: string, note = ""): string {
  return (
    `<tr>` +
    `<td style="padding:6px 10px;color:#444;">${esc(label)}${note ? `<div style="font-size:10px;color:#999;">${esc(note)}</div>` : ""}</td>` +
    `<td style="padding:6px 10px;text-align:right;font-weight:600;white-space:nowrap;">${esc(value)}</td>` +
    `</tr>`
  );
}

/**
 * Cost Justification & Repair Strategy — the "why this much money" section.
 * For each damaged part: the repair-vs-replace decision in plain language, then
 * an itemised breakdown (OEM parts, body labour hours, paint/refinish, difficulty)
 * so every rupee is accounted for. This is what turns a bare total into a
 * defensible estimate.
 */
function costJustificationBlock(c: Claim): string {
  if (!c.findings.length) return "";

  const cards = c.findings
    .map((r) => {
      const isReplace = r.decision === "replace";
      const verbBadge = isReplace
        ? `<span style="display:inline-block;background:#fee2e2;color:#b91c1c;font-size:11px;font-weight:700;padding:3px 10px;border-radius:20px;">REPLACE</span>`
        : `<span style="display:inline-block;background:#dcfce7;color:#166534;font-size:11px;font-weight:700;padding:3px 10px;border-radius:20px;">REPAIR</span>`;

      // Plain-language justification of the decision.
      const decisionProse = isReplace
        ? `The <strong>${esc(r.area)}</strong> is being <strong>replaced</strong> rather than repaired. ` +
          `At ${esc(r.severity.toLowerCase())} severity, the damage exceeds the point where reshaping and refilling would restore structural integrity and finish quality, so a new OEM part is fitted and refinished to match.` +
          (r.decisionReason ? ` <span style="color:#888;">(${esc(r.decisionReason)})</span>` : "")
        : `The <strong>${esc(r.area)}</strong> can be <strong>repaired</strong> — no new panel is required. ` +
          `The damaged area is reshaped/pulled, filled, and refinished, which keeps the cost well below a full replacement.` +
          (r.decisionReason ? ` <span style="color:#888;">(${esc(r.decisionReason)})</span>` : "");

      // Itemised money breakdown when we have the structured data.
      const b = r.breakdown;
      let lines = "";
      if (b) {
        if (isReplace && b.parts_price > 0) {
          lines += costLine("OEM replacement part", formatCostRange(b.parts_price, b.parts_price), "Genuine part, sourced new");
        } else if (!isReplace && b.parts_price > 0) {
          lines += costLine("Repair materials / consumables", formatCostRange(b.parts_price, b.parts_price), "Filler, fixings, sundries");
        }
        if (b.body_labor_hours > 0) {
          lines += costLine(
            `${LABOR_TYPE_TEXT[b.labor_type] ?? "labour"} — ${b.body_labor_hours.toFixed(1)} hr`,
            formatCostRange(b.body_labor_cost, b.body_labor_cost),
            "Remove, fit/repair, align",
          );
        }
        if (b.refinish_hours > 0 || b.paint_labor_cost > 0) {
          lines += costLine(
            `Paint & refinish — ${b.refinish_hours.toFixed(1)} hr`,
            formatCostRange(b.paint_labor_cost + b.paint_material, b.paint_labor_cost + b.paint_material),
            "Prep, colour match, clear coat + materials",
          );
        }
        if (b.difficulty_mult && b.difficulty_mult !== 1) {
          lines += costLine(
            `Difficulty factor ×${b.difficulty_mult}`,
            "applied above",
            b.difficulty_mult > 1 ? "Harder access / structural or specialist work" : "Simpler than baseline",
          );
        }
      }

      const lineTable = lines
        ? `<table style="width:100%;margin-top:8px;border-top:1px solid #eee;">${lines}` +
          `<tr style="background:#fafafa;"><td style="padding:8px 10px;font-weight:700;">Part subtotal</td>` +
          `<td style="padding:8px 10px;text-align:right;font-weight:800;white-space:nowrap;">${esc(formatCostRange(r.costMin, r.costMax))}</td></tr></table>`
        : `<div style="margin-top:6px;font-weight:700;">Estimated: ${esc(formatCostRange(r.costMin, r.costMax))}</div>`;

      return (
        `<div style="border:1px solid #eee;border-radius:10px;padding:14px 16px;margin-bottom:12px;page-break-inside:avoid;">` +
        `<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">` +
        `<div style="font-size:14px;font-weight:700;color:#0a0a0a;">${esc(r.area)} <span style="font-weight:400;color:#888;font-size:12px;">· ${esc(r.damage)}</span></div>` +
        `${verbBadge}</div>` +
        `<p style="font-size:12px;color:#444;line-height:1.6;margin:0;">${decisionProse}</p>` +
        lineTable +
        `</div>`
      );
    })
    .join("");

  return (
    `<h2>Cost Justification &amp; Repair Strategy</h2>` +
    `<p class="muted">Why the estimate is what it is — each damaged part's repair-vs-replace decision and a line-by-line account of parts, labour, and refinishing. Costs are forward-computed from native labour hours and OEM parts pricing.</p>` +
    cards +
    `<div style="background:#fffbeb;border:1px solid #f5c518;border-radius:8px;padding:12px 16px;margin-top:6px;">` +
    `<div style="display:flex;justify-content:space-between;align-items:center;">` +
    `<span style="font-weight:700;">TOTAL REPAIR ESTIMATE</span>` +
    `<span style="font-weight:800;font-size:16px;">${esc(formatCostRange(c.totalMin, c.totalMax))}</span></div></div>`
  );
}

/** Repair/replace verb for narrative prose. */
function decisionVerb(d?: string): string {
  if (d === "replace") return "requires replacement";
  if (d === "repair") return "can be repaired";
  return "needs assessment";
}

/**
 * Detailed damage narrative — the "why" behind the report. Explains each
 * exterior finding (severity → repair/replace decision) and, crucially, the
 * internal cascade: why a severely-damaged exterior panel implies hidden
 * component damage behind it. This is the human-readable explanation the
 * cost table alone doesn't convey.
 */
function damageNarrativeBlock(c: Claim): string {
  const sevRank: Record<string, number> = { Severe: 3, Moderate: 2, Minor: 1 };
  const exterior = [...c.findings].sort((a, b) => (sevRank[b.severity] ?? 0) - (sevRank[a.severity] ?? 0));
  const internal = c.internalInferences ?? [];

  if (exterior.length === 0 && internal.length === 0) return "";

  let html = `<h2>Damage Assessment & Reasoning</h2>`;

  // ── Exterior findings ──
  if (exterior.length > 0) {
    html += `<h3 style="font-size:13px;margin:14px 0 6px;color:#0a0a0a;">Exterior Damage</h3><ul style="margin:0;padding-left:20px;">`;
    html += exterior
      .map((r) => {
        const dmg = r.damage.replace(new RegExp(`^${r.severity}\\s+`, "i"), "");
        return (
          `<li style="margin-bottom:6px;line-height:1.6;">` +
          `The <strong>${esc(r.area)}</strong> shows ${esc(r.severity.toLowerCase())} ${esc(dmg.toLowerCase())} ` +
          `and <strong>${esc(decisionVerb(r.decision))}</strong> (est. ${esc(formatCostRange(r.costMin, r.costMax))}).` +
          (r.decisionReason ? ` ${esc(r.decisionReason)}` : "") +
          `</li>`
        );
      })
      .join("");
    html += `</ul>`;
  }

  // ── Internal cascade (the causal "why") ──
  if (internal.length > 0) {
    html += `<h3 style="font-size:13px;margin:16px 0 6px;color:#0a0a0a;">Likely Internal Damage &amp; Why</h3><ul style="margin:0;padding-left:20px;">`;
    html += internal
      .map((inf) => {
        // Only above-threshold components are narrated (matches the internal table).
        const comps = significantComponents(inf);
        if (comps.length === 0) return "";
        const compNames = comps.map((cc) => prettifyLabel(cc.component));
        const replaceComps = comps.filter((cc) => cc.decision === "replace").map((cc) => prettifyLabel(cc.component));
        const expMin = comps.reduce((s, cc) => s + (cc.expected_cost_min ?? 0), 0);
        const expMax = comps.reduce((s, cc) => s + (cc.expected_cost_max ?? 0), 0);
        let li =
          `<li style="margin-bottom:8px;line-height:1.6;">` +
          `Because the <strong>${esc(prettifyLabel(inf.exterior_part))}</strong> sustained ${esc(inf.exterior_severity)} impact ` +
          `(impact score ${Math.round(inf.impact_score * 100)}%), the force likely carried through to the hidden components behind it: ` +
          `<strong>${esc(compNames.join(", "))}</strong>.`;
        if (replaceComps.length > 0) {
          li += ` ${replaceComps.length === 1 ? "This part" : "These parts"} (${esc(replaceComps.join(", "))}) would most likely need <strong>replacement</strong>.`;
        }
        if (expMax > 0) {
          li += ` Risk-adjusted internal cost: ${esc(formatCostRange(expMin, expMax))}.`;
        }
        return li + `</li>`;
      })
      .join("");
    html += `</ul>`;
    html += `<p class="muted" style="margin-top:8px;">Internal damage cannot be confirmed from photos (it is a 3D force-propagation problem) — these are probability-weighted estimates, not asserted costs.`;
    if (c.teardownRequired) {
      html += ` <strong style="color:#b91c1c;">A physical teardown is required to confirm the structural components above.</strong>`;
    }
    html += `</p>`;
  }

  return html;
}

/** Risk-adjusted internal component table — every inferred hidden component with its probability and expected cost. */
function internalDamageTable(c: Claim): string {
  const internal = c.internalInferences ?? [];
  const rows: string[] = [];
  for (const inf of internal) {
    // Only components above the probability threshold (§significantComponents).
    for (const cc of significantComponents(inf)) {
      rows.push(
        `<tr>` +
        `<td style="padding:8px 10px;border-bottom:1px solid #eee;">${esc(prettifyLabel(cc.component))}` +
        `<div style="font-size:10px;color:#888;">behind ${esc(prettifyLabel(inf.exterior_part))}</div></td>` +
        `<td style="padding:8px 10px;border-bottom:1px solid #eee;">${esc(prettifyLabel(cc.damage_type))}</td>` +
        `<td style="padding:8px 10px;border-bottom:1px solid #eee;">${Math.round((cc.confidence ?? 0) * 100)}%</td>` +
        `<td style="padding:8px 10px;border-bottom:1px solid #eee;">${cc.decision ? esc(capitalize(cc.decision)) : "—"}</td>` +
        `<td style="padding:8px 10px;border-bottom:1px solid #eee;font-weight:700;">${esc(formatCostRange(cc.expected_cost_min, cc.expected_cost_max))}</td>` +
        `</tr>`,
      );
    }
  }
  if (rows.length === 0) return "";

  // Total is summed from the SHOWN (above-threshold) components so it always matches
  // the rows — the persisted claim.internalExpected* can be 0/stale, which showed ₹0.
  const totals = internalExpectedTotals(internal);
  const total =
    `<tr style="background:#fff7ed;">` +
    `<td colspan="4" style="padding:10px;font-weight:700;border-top:2px solid #fdba74;">RISK-ADJUSTED INTERNAL ESTIMATE</td>` +
    `<td style="padding:10px;font-weight:800;border-top:2px solid #fdba74;">${esc(formatCostRange(totals.min, totals.max))}</td>` +
    `</tr>`;

  return (
    `<h2>Internal (Hidden) Damage — Risk-Adjusted</h2>` +
    `<p class="muted">Probability-weighted estimate of components behind the damaged panels. Not part of the firm total above; surfaced for adjuster review.</p>` +
    `<table><thead><tr style="background:#f5f5f0;">` +
    `<th style="text-align:left;padding:8px 10px;font-size:11px;color:#666;">Component</th>` +
    `<th style="text-align:left;padding:8px 10px;font-size:11px;color:#666;">Likely Damage</th>` +
    `<th style="text-align:left;padding:8px 10px;font-size:11px;color:#666;">Probability</th>` +
    `<th style="text-align:left;padding:8px 10px;font-size:11px;color:#666;">Action</th>` +
    `<th style="text-align:left;padding:8px 10px;font-size:11px;color:#666;">Expected Cost</th>` +
    `</tr></thead><tbody>${rows.join("")}${total}</tbody></table>`
  );
}

/**
 * Executive Summary paragraph (HTML string) — the SINGLE source of truth for both the
 * exported PDF/Word report (buildReportHtml below) and the in-app Reports preview
 * (ReportsPage.tsx). Written from the claim's actual data — named findings, the real
 * analyzed angles, structural/contradiction flags — not a fill-in-the-blank template.
 */
export function buildExecutiveSummary(c: Claim): string {
  const statusText = STATUS_TEXT[c.status] ?? c.status;
  const internalTotals = internalExpectedTotals(c.internalInferences ?? []);
  const internalCount = internalTotals.count;
  const internalSentence =
    internalCount > 0
      ? ` Beyond the visible exterior damage, the severity of impact suggests ${internalCount} hidden internal component${internalCount === 1 ? "" : "s"} may also be affected, with a risk-adjusted estimate of <strong>${esc(formatCostRange(internalTotals.min, internalTotals.max))}</strong>${c.teardownRequired ? ", and a physical teardown is recommended to confirm structural damage" : ""}.`
      : "";
  // Human review verdict, if an admin has reviewed this claim. ADMIN_APPROVED /
  // ADMIN_REJECTED come from the admin dashboard's decision override; humanRevised
  // marks any claim an admin has touched.
  const rejected = c.adminDecision === "ADMIN_REJECTED";
  const reviewedByText = c.reviewedBy ? ` by ${esc(c.reviewedBy)}` : "";
  const decisionSentence = c.humanRevised
    ? rejected
      ? ` This assessment was reviewed and <strong>rejected${reviewedByText}</strong>; please contact your agent for next steps.`
      : ` This assessment was reviewed and <strong>approved${reviewedByText}</strong> after human inspection.`
    : ` The claim was ${esc(statusText.toLowerCase())} by the assessment pipeline.`;

  // Multi-view claims: name the actual analyzed angles (front_left, back_right, …),
  // not the upload slot — this is the same per_view_views data the photo captions use.
  const viewsPhrase = c.viewsProcessed?.length
    ? `, assessed from ${c.viewsProcessed.length} angle${c.viewsProcessed.length === 1 ? "" : "s"} (${c.viewsProcessed.map(prettifyLabel).join(", ")})`
    : "";

  // Name the actual damage instead of just a count — the 3 most severe/costly findings,
  // by part and damage type, so the summary reads as THIS claim, not a template.
  const ranked = [...c.findings].sort((a, b) =>
    (SEV_RANK[b.severity.toLowerCase()] ?? 0) - (SEV_RANK[a.severity.toLowerCase()] ?? 0) || b.costMax - a.costMax,
  );
  const named = ranked.slice(0, 3).map((f) => `${esc(f.area)} (${esc(f.damage.toLowerCase())})`);
  const remainder = ranked.length - named.length;
  const damageList = named.length
    ? joinList(named) + (remainder > 0 ? `, plus ${remainder} more item${remainder === 1 ? "" : "s"}` : "")
    : "";

  const findingsSentence = c.findings.length
    ? `${c.findings.length} damaged component${c.findings.length === 1 ? " was" : "s were"} identified — ${damageList} — with an estimated total repair cost of <strong>${esc(formatCostRange(c.totalMin, c.totalMax))}</strong>.`
    : `No damage was identified in this inspection.`;

  // Structural risk callout — the highest-severity impact zone flagged as structural.
  const structuralZone = (c.impactZones ?? []).find((z) => z.zoneSeverity === "structural");
  const structuralSentence = structuralZone
    ? ` Damage centred on the <strong>${esc(prettifyLabel(structuralZone.epicenter))}</strong> shows signs of structural involvement` +
      (structuralZone.connectedDamage.length
        ? `, extending to ${esc(joinList(structuralZone.connectedDamage.map(prettifyLabel)))}`
        : "") +
      `.`
    : "";

  // Cross-view corroboration flag — only surfaces for multi-view claims with a genuine
  // disagreement between angles (e.g. one view shows damage another view contradicts).
  const contradictionSentence = c.contradictions?.length
    ? ` ${c.contradictions.length} cross-view inconsistenc${c.contradictions.length === 1 ? "y was" : "ies were"} flagged for review, involving ${esc(joinList(c.contradictions.slice(0, 3).map((ct) => prettifyLabel(ct.part))))}.`
    : "";

  return (
    `This report presents an AI-assisted damage assessment for a ${esc(c.vehicle)}${viewsPhrase}. ` +
    findingsSentence +
    structuralSentence +
    contradictionSentence +
    decisionSentence +
    internalSentence
  );
}

/** Build the full report as a standalone HTML document. */
export async function buildReportHtml(c: Claim, forPrint = false): Promise<string> {
  const cropsHtml = await cropsBlock(c);
  const conf = avgConfidence(c);
  const summary = buildExecutiveSummary(c);
  const rejected = c.adminDecision === "ADMIN_REJECTED";
  const reviewedByText = c.reviewedBy ? ` by ${esc(c.reviewedBy)}` : "";

  // Prominent verdict banner placed at the top of the report body.
  const verdictBanner = (() => {
    let label: string, bg: string, border: string, fg: string;
    if (c.humanRevised && rejected) {
      label = `Rejected after human review${reviewedByText}`;
      bg = "#fef2f2"; border = "#fca5a5"; fg = "#991b1b";
    } else if (c.humanRevised) {
      label = `Approved after human review${reviewedByText}`;
      bg = "#ecfdf5"; border = "#6ee7b7"; fg = "#065f46";
    } else if (c.status === "pending-review") {
      label = "Pending human review";
      bg = "#fffbeb"; border = "#f5c518"; fg = "#854d0e";
    } else {
      label = "Auto-approved by AI pipeline";
      bg = "#ecfdf5"; border = "#6ee7b7"; fg = "#065f46";
    }
    const notes = c.humanRevised && c.adminNotes
      ? `<div style="font-size:11px;color:${fg};margin-top:4px;">Reviewer note: ${esc(c.adminNotes)}</div>`
      : "";
    const stamp = c.humanRevised && c.adminRevisionAt
      ? `<div style="font-size:10px;color:${fg};opacity:0.8;margin-top:2px;">Reviewed ${esc(fmtDate(c.adminRevisionAt))}</div>`
      : "";
    return `<div style="background:${bg};border:1px solid ${border};border-radius:8px;padding:12px 16px;margin-bottom:18px;">` +
      `<div style="font-size:13px;font-weight:700;color:${fg};">${label}</div>${notes}${stamp}</div>`;
  })();

  const stat = (value: string, label: string) =>
    `<td style="text-align:center;padding:14px;background:#f5f5f0;border-radius:8px;">` +
    `<div style="font-size:16px;font-weight:800;color:#0a0a0a;">${esc(value)}</div>` +
    `<div style="font-size:10px;color:#888;margin-top:2px;">${esc(label)}</div></td>`;

  const printScript = forPrint
    ? `<script>window.onload=function(){setTimeout(function(){window.print();},250);};window.onafterprint=function(){window.close();};</script>`
    : "";

  return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8" />
<title>Report ${esc(c.id)}</title>
<style>
  @page { size: A4; margin: 18mm; }
  body { font-family: 'Calibri','Inter',Arial,sans-serif; color:#1a1a1a; font-size:13px; line-height:1.6; }
  h1 { font-size:20px; margin:0 0 4px; }
  h2 { font-size:15px; margin:24px 0 10px; border-bottom:1px solid #ddd; padding-bottom:4px; }
  table { width:100%; border-collapse:collapse; }
  .muted { color:#888; font-size:11px; }
</style>
${printScript}
</head>
<body>
  <div style="text-align:center;border-bottom:2px solid #f5c518;padding-bottom:14px;margin-bottom:18px;">
    <div style="display:flex;align-items:center;justify-content:center;gap:10px;margin-bottom:6px;">
      <img src="${LOGO_DATA_URI}" alt="CrashLens" style="width:34px;height:34px;object-fit:contain;" />
      <div style="font-size:20px;font-weight:800;letter-spacing:-0.01em;color:#1a1a1a;">CrashLens</div>
    </div>
    <div style="font-size:10px;font-weight:700;letter-spacing:0.12em;color:#caa000;">DAMAGE ASSESSMENT REPORT</div>
    <h1>${esc(c.id)} &nbsp;|&nbsp; ${esc(c.vehicle)}</h1>
    <div class="muted">Generated ${esc(fmtDate(c.createdAt))}${conf > 0 ? ` &nbsp;|&nbsp; AI Confidence: ${conf}%` : ""}</div>
  </div>

  ${verdictBanner}

  <h2>Executive Summary</h2>
  <p>${summary}</p>
  <table style="margin-top:12px;"><tr>
    ${stat(formatCostRange(c.totalMin, c.totalMax), "Total Repair Cost")}
    <td style="width:10px;"></td>
    ${stat(conf > 0 ? `${conf}%` : "—", "AI Confidence")}
    <td style="width:10px;"></td>
    ${stat(String(c.detections.length), "Damage Regions")}
    ${c.viewsProcessed?.length ? `<td style="width:10px;"></td>${stat(c.viewsProcessed.map(prettifyLabel).join(", "), "Views Processed")}` : ""}
    ${c.inferenceS ? `<td style="width:10px;"></td>${stat(`${c.inferenceS.toFixed(1)}s`, "Inference Time")}` : ""}
  </tr></table>

  ${damageNarrativeBlock(c)}

  <h2>${c.views?.length ? `Damage Photos (${c.views.length} views)` : "Damage Photo"}</h2>
  ${photoBlock(c)}
  ${cropsHtml}

  ${
    c.maskThumbnail
      ? `<h2>SAM2 Damage Mask</h2>
  <img src="${c.maskThumbnail}" style="max-width:100%;display:block;border-radius:8px;" />
  <p class="muted" style="margin-top:6px;">Pixel-level segmentation of each damaged region, produced by SAM2.</p>`
      : ""
  }

  ${
    c.mergedThumbnail
      ? `<h2>Merged Detection (VLM &cup; SAM2)</h2>
  <img src="${c.mergedThumbnail}" style="max-width:100%;display:block;border-radius:8px;" />
  <p class="muted" style="margin-top:6px;">Union of the VLM damage boxes and SAM2 regions, source-coloured.</p>`
      : ""
  }

  ${multiViewAnalysisBlock(c)}

  <h2>Cost Breakdown</h2>
  <table>
    <thead>
      <tr style="background:#f5f5f0;">
        <th style="text-align:left;padding:8px 10px;font-size:11px;color:#666;">Component</th>
        <th style="text-align:left;padding:8px 10px;font-size:11px;color:#666;">Damage</th>
        <th style="text-align:left;padding:8px 10px;font-size:11px;color:#666;">Severity</th>
        <th style="text-align:left;padding:8px 10px;font-size:11px;color:#666;">Estimated Cost</th>
      </tr>
    </thead>
    <tbody>${findingsRows(c)}</tbody>
  </table>

  ${costJustificationBlock(c)}

  ${internalDamageTable(c)}

  <p class="muted" style="margin-top:28px;border-top:1px solid #eee;padding-top:10px;">
    Generated by CrashLens — AI-assisted assessment. Cost figures computed from the COST_DB reference table.
  </p>
</body>
</html>`;
}

/** Export the report as a PDF via the browser print dialog ("Save as PDF"). */
export async function exportReportPdf(c: Claim): Promise<void> {
  // window.open() must happen synchronously in the click handler — browsers
  // block popups opened after an `await`, since it's no longer considered
  // user-initiated by the time the (crop-generating) promise resolves.
  const w = window.open("", "_blank", "width=900,height=1000");
  if (!w) {
    alert("Please allow pop-ups to export the PDF.");
    return;
  }
  w.document.write("<p style=\"font-family:sans-serif;padding:40px;color:#666;\">Generating report…</p>");
  const html = await buildReportHtml(c, true);
  w.document.open();
  w.document.write(html);
  w.document.close();
}

/** Export the report as a downloadable Word .doc document. */
export async function exportReportWord(c: Claim): Promise<void> {
  const html = await buildReportHtml(c, false);
  // Leading BOM forces Word to read the file as UTF-8 (so ₹ renders correctly).
  const blob = new Blob(["﻿", html], { type: "application/msword" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${c.id}-damage-report.doc`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
