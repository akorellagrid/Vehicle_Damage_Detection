// Soft pastel palette — mirrors the accent swatches in the user Appearance
// settings (SettingsPage → "Accent Colour"). Used for admin dashboard graphs
// and card accents so the admin panel matches the app's editorial pastel look.
// Page background shared across the entire admin dashboard (Pale Gray).
export const ADMIN_BG = "#EBEFF0";
// Sidebar surface (Stone) — pairs with the Pale Gray background.
export const ADMIN_SIDEBAR = "#C6C7BD";

export const PASTEL = {
  blue:   "#A9C9E8",
  green:  "#A8DCC0",
  purple: "#C9B8E8",
  pink:   "#F2B8C6",
  gold:   "#F5D7A1",
  ink:    "#232323",
} as const;

// Even softer tint versions (for card icon chips / backgrounds) — the pastels
// lightened toward the cream background so dark ink text stays readable on top.
export const PASTEL_TINT = {
  blue:   "#E4EEF8",
  green:  "#E3F2EA",
  purple: "#EFE8F8",
  pink:   "#FBE6EC",
  gold:   "#FBF0DA",
} as const;

// Ordered series for charts (bars, pie slices) that need N distinct colours.
export const PASTEL_SERIES = [PASTEL.green, PASTEL.gold, PASTEL.blue, PASTEL.pink, PASTEL.purple];

// Badge/pill colour triplets: [background, text, dot]. Background is a soft tint
// and text is a darkened version of the same hue so it stays readable on the
// light background (never light pastel text on white). Use for status / decision
// pills across the admin panel.
export const PASTEL_BADGE: Record<string, [string, string, string]> = {
  green:   [PASTEL_TINT.green,  "#2f6b4f", PASTEL.green],
  gold:    [PASTEL_TINT.gold,   "#8a6a1e", PASTEL.gold],
  blue:    [PASTEL_TINT.blue,   "#3a5f86", PASTEL.blue],
  pink:    [PASTEL_TINT.pink,   "#9c4a5f", PASTEL.pink],
  purple:  [PASTEL_TINT.purple, "#5f4a86", PASTEL.purple],
  neutral: ["#EFE8DC",          "#685D54", "#A39382"],
};
