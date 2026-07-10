/**
 * frontend/src/app/lib/groupDetections.ts
 *
 * Groups raw per-instance damage detections by PART — same idea as how the
 * cost panel already groups damage into one line per part. A part with 3
 * separate damage instances (e.g. a dent AND a crack on the same bumper)
 * becomes ONE crop tile covering the union of their boxes, listing every
 * damage type found, instead of 3 near-identical/overlapping tiles.
 *
 * Shared by the Inspection, Claims, Reports, and Admin pages — anywhere a
 * DamageCropTile grid is rendered.
 */

const SEV_ORDER = ["minor", "moderate", "severe"];

export interface PartGroupInstance {
  bbox: number[];
  damage: string;
  severity: string;
  confidence: number;
}

export interface PartGroup {
  part: string;
  damages: string[];
  severity: string;
  confidence: number;
  bbox: number[];
  /** Grounding DINO's box for this part, if any detection in the group had one. */
  partRoi: number[] | null;
  /** Every raw damage instance that was merged into this part tile — click the
   *  tile to drill into these individually (e.g. 3 separate dents on one bumper). */
  instances: PartGroupInstance[];
}

export interface GroupableDetection {
  bbox: number[];
  damage: string;
  part: string;
  severity: string;
  confidence: number;
  part_roi?: number[] | null;
}

export function groupDetectionsByPart(dets: GroupableDetection[]): PartGroup[] {
  const byPart = new Map<string, GroupableDetection[]>();
  for (const d of dets) {
    const key = d.part || "unknown";
    const existing = byPart.get(key);
    if (existing) existing.push(d);
    else byPart.set(key, [d]);
  }
  return Array.from(byPart.entries()).map(([part, group]) => {
    const damages = Array.from(new Set(group.map((g) => g.damage).filter(Boolean)));
    const severity = group.reduce((worst, g) => {
      const s = (g.severity || "minor").toLowerCase();
      return SEV_ORDER.indexOf(s) > SEV_ORDER.indexOf(worst) ? s : worst;
    }, "minor");
    const confidence = Math.max(0, ...group.map((g) => g.confidence ?? 0));
    const bbox = group.reduce(
      (u, g) => (g.bbox?.length === 4 ? [Math.min(u[0], g.bbox[0]), Math.min(u[1], g.bbox[1]), Math.max(u[2], g.bbox[2]), Math.max(u[3], g.bbox[3])] : u),
      group[0]?.bbox?.length === 4 ? [...group[0].bbox] : [0, 0, 0, 0],
    );
    const partRoi = group.map((g) => g.part_roi).find((r) => r && r.length === 4) ?? null;
    const instances: PartGroupInstance[] = group.map((g) => ({
      bbox: g.bbox ?? [], damage: g.damage, severity: g.severity, confidence: g.confidence ?? 0,
    }));
    return { part, damages, severity, confidence, bbox, partRoi, instances };
  });
}
