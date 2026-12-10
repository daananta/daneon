/**
 * Lightweight localStorage key constants shared across workbench shells
 * without pulling heavy client bundles (e.g. Dockview) into static imports.
 */
export const DOCK_LAYOUT_V3_STORAGE_KEY = "daneon_dock_layout_v3";
// Alias kept for backwards-compatible reset callers so resetting wipes v3 cleanly
export const DOCK_LAYOUT_V2_STORAGE_KEY = DOCK_LAYOUT_V3_STORAGE_KEY;
export const LEGACY_DOCK_LAYOUT_V2_KEY = "daneon_dock_layout_v2";
