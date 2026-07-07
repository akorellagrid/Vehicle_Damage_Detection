// Soft pastel palette — mirrors the accent swatches in the user Appearance
// settings (SettingsPage → "Accent Colour"). Used for admin dashboard graphs
// and card accents so the admin panel matches the app's editorial pastel look.
// Admin dashboard theme: soft neutral light palette.
export const ADMIN_BG = "#FBF7F4";          // matches the user dashboard background
export const ADMIN_SIDEBAR = "#FFFFFF";     // bright white sidebar — lifts the whole UI
export const ADMIN_TINT = "#F3EEE8";         // soft warm tint — subtle chip/hover
export const ADMIN_TEXT = "#232323";        // crisp near-black — readable body/heading text
export const ADMIN_ACCENT = "#5FA8E3";      // bright blue — accents, borders, active/success
export const ADMIN_ACCENT_DEEP = "#2C6FB0"; // readable deep blue for indicators/icons

// Light, soft pastels — colourful but gentle on the light background.
export const PASTEL = {
  blue:   "#9BCBEE",
  green:  "#AECBA0",
  purple: "#C9B4F1",
  pink:   "#F6B0C6",
  gold:   "#F8D189",
  ink:    "#232323",
} as const;

// Light tint versions (for card icon chips / badge backgrounds) — clearly coloured
// but light enough that dark text stays readable on top.
export const PASTEL_TINT = {
  blue:   "#E3F0FB",
  green:  "#ECF3E3",
  purple: "#EFE7FB",
  pink:   "#FCE6EC",
  gold:   "#FCF1DA",
} as const;

// Ordered series for charts (bars, pie slices) that need N distinct colours.
export const PASTEL_SERIES = [PASTEL.green, PASTEL.gold, PASTEL.blue, PASTEL.pink, PASTEL.purple];

// Badge/pill colour triplets: [background, text, dot]. Background is a soft tint
// and text is a darkened version of the same hue so it stays readable on the
// light background (never light pastel text on white). Use for status / decision
// pills across the admin panel.
export const PASTEL_BADGE: Record<string, [string, string, string]> = {
  green:   [PASTEL_TINT.green,  "#1E7D48", PASTEL.green],
  gold:    [PASTEL_TINT.gold,   "#8A6100", PASTEL.gold],
  blue:    [PASTEL_TINT.blue,   "#1E5A96", PASTEL.blue],
  pink:    [PASTEL_TINT.pink,   "#B23A5E", PASTEL.pink],
  purple:  [PASTEL_TINT.purple, "#6A44B0", PASTEL.purple],
  neutral: ["#EFEBE4",          "#5B5750", "#B7B0A6"],
};

// ── Admin accent (user-selectable in Settings) ──────────────────────────────────
// The chosen colour is persisted per-browser and applied as the --admin-accent CSS
// variable, which accent-driven UI (sidebar active indicator, etc.) reads.
const ADMIN_ACCENT_KEY = "vda_admin_accent";
export const ADMIN_ACCENT_SWATCHES = ["#232323", "#5FA8E3", "#8FBFB4", "#C9B4F1", "#F6B0C6", "#F8D189"];
export const ADMIN_ACCENT_DEFAULT = "#5FA8E3";

export function getAdminAccent(): string {
  try { return localStorage.getItem(ADMIN_ACCENT_KEY) || ADMIN_ACCENT_DEFAULT; }
  catch { return ADMIN_ACCENT_DEFAULT; }
}

export function applyAdminAccent(hex: string = getAdminAccent()): void {
  const root = document.documentElement;
  root.style.setProperty("--admin-accent", hex);
  root.style.setProperty("--admin-accent-fg", textOnAccent(hex));   // readable text on the accent
}

export function setAdminAccent(hex: string): void {
  try { localStorage.setItem(ADMIN_ACCENT_KEY, hex); } catch { /* ignore */ }
  applyAdminAccent(hex);
}

// Readable text colour on an accent background (light swatches → dark ink).
export function textOnAccent(hex: string): string {
  const h = hex.replace("#", "");
  if (h.length < 6) return "#ffffff";
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? "#232323" : "#ffffff";
}
