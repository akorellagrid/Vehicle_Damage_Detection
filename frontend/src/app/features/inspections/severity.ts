import type { DetectionWithBBox } from "../../lib/api";

export type SevLevel = "none" | "minor" | "moderate" | "severe";

export const SEV_SCORE: Record<string, number> = { minor: 1, moderate: 2, severe: 3 };

export const SEV = {
  none:     { fill: "transparent", stroke: "transparent", dot: "#d1d5db", label: "No Damage", textColor: "#6b7280", bg: "#f9fafb",  border: "#e5e7eb" },
  minor:    { fill: "#cfe4d5",     stroke: "#5c9e70",     dot: "#5c9e70", label: "Minor",     textColor: "#3d7a52", bg: "#eaf3ec",  border: "#c3ddca" },
  moderate: { fill: "#fdba74",     stroke: "#c2410c",     dot: "#f97316", label: "Moderate",  textColor: "#c2410c", bg: "#fff7ed",  border: "#fdba74" },
  severe:   { fill: "#fca5a5",     stroke: "#b91c1c",     dot: "#ef4444", label: "Severe",    textColor: "#991b1b", bg: "#fef2f2",  border: "#fca5a5" },
} as const;

// Every part in the model — drives the full affected-panels list regardless of angle/view.
export const ALL_PARTS = [
  "front_bumper", "rear_bumper", "hood", "windshield", "rear_windshield",
  "front_left_door", "front_right_door", "rear_left_door", "rear_right_door",
  "left_fender", "right_fender", "trunk_lid", "roof_panel",
  "left_headlight", "right_headlight", "tire",
];

export function sevForPart(dets: DetectionWithBBox[], partKey: string): SevLevel {
  const m = dets.filter((d) => d.part === partKey);
  if (!m.length) return "none";
  const max = Math.max(...m.map((d) => SEV_SCORE[d.severity?.toLowerCase()] ?? 0));
  return max >= 3 ? "severe" : max === 2 ? "moderate" : max === 1 ? "minor" : "none";
}
