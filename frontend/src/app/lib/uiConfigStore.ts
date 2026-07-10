/**
 * frontend/src/app/lib/uiConfigStore.ts
 *
 * Frontend-facing feature flags served from the backend's GET /health response
 * (configs/global_config.yaml → `ui:` section — single source of truth, same
 * convention as every other on/off switch in this codebase).
 *
 * Fails safe: if the fetch never happens or fails, every flag defaults to its
 * "original pipeline, nothing new" value — so a broken flag fetch never turns
 * on unproven behavior.
 */

import { API_BASE_URL } from "./api";

export interface UiConfig {
  showCropView: boolean;
}

const DEFAULT: UiConfig = {
  showCropView: false,
};

let _config: UiConfig = { ...DEFAULT };

export function getUiConfig(): UiConfig {
  return _config;
}

/** Fetch once (e.g. on app mount). Safe to call multiple times; never throws. */
export async function hydrateUiConfig(): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/health`);
    if (!res.ok) return;
    const body = await res.json();
    _config = {
      showCropView: Boolean(body?.ui?.show_crop_view ?? DEFAULT.showCropView),
    };
  } catch {
    // Network error, backend not up yet, etc. — keep defaults.
  }
}
