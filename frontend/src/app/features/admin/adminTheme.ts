// Soft pastel palette — mirrors the accent swatches in the user Appearance
// settings (SettingsPage → "Accent Colour"). Used for admin dashboard graphs
// and card accents so the admin panel matches the app's editorial pastel look.
// Admin dashboard theme: soft neutral light palette.
export const ADMIN_BG = "#FBF8F3";          // soft off-white — airy page background
export const ADMIN_SIDEBAR = "#F4EDE3";     // light nude — sidebar surface
export const ADMIN_TINT = "#EDE3D6";         // soft nude — subtle chip/hover tint
export const ADMIN_TEXT = "#2F4F4F";        // dark slate gray — readable body/heading text
export const ADMIN_ACCENT = "#B6C0C1";      // dusty blue — accents, borders, active/success
export const ADMIN_ACCENT_DEEP = "#6E7C7E"; // readable dusty blue for indicators/icons

// Muted, cool-neutral pastels tuned to sit within the greige/slate/dusty-blue scheme.
export const PASTEL = {
  blue:   "#A7B8C4",
  green:  "#A7C2B0",
  purple: "#B7ADC2",
  pink:   "#CBAFB4",
  gold:   "#CFC3A0",
  ink:    "#2F4F4F",
} as const;

// Softer tint versions (for card icon chips / badge backgrounds) — muted pastels
// lightened toward the neutral background so dark slate text stays readable on top.
export const PASTEL_TINT = {
  blue:   "#E6EBEF",
  green:  "#E6EEE9",
  purple: "#EBE7F0",
  pink:   "#F0E7E9",
  gold:   "#F0ECDF",
} as const;

// Ordered series for charts (bars, pie slices) that need N distinct colours.
export const PASTEL_SERIES = [PASTEL.green, PASTEL.gold, PASTEL.blue, PASTEL.pink, PASTEL.purple];

// Badge/pill colour triplets: [background, text, dot]. Background is a soft tint
// and text is a darkened version of the same hue so it stays readable on the
// light background (never light pastel text on white). Use for status / decision
// pills across the admin panel.
export const PASTEL_BADGE: Record<string, [string, string, string]> = {
  green:   [PASTEL_TINT.green,  "#41604F", PASTEL.green],
  gold:    [PASTEL_TINT.gold,   "#6B6142", PASTEL.gold],
  blue:    [PASTEL_TINT.blue,   "#455968", PASTEL.blue],
  pink:    [PASTEL_TINT.pink,   "#6E5257", PASTEL.pink],
  purple:  [PASTEL_TINT.purple, "#554E68", PASTEL.purple],
  neutral: ["#E1DED6",          "#5B5750", "#B7B0A6"],
};
