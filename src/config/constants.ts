/**
 * Centralized magic numbers and storage keys for the extension.
 */

export const EXTENSION_NAMESPACE = 'wbp';

/** Current persisted document schema; bump when storage shape changes. */
export const STORAGE_SCHEMA_VERSION = 1;

export const STORAGE_KEYS = {
  schemaVersion: `${EXTENSION_NAMESPACE}:schemaVersion`,
  plansBlob: `${EXTENSION_NAMESPACE}:plans`,
  activePlanId: `${EXTENSION_NAMESPACE}:activePlanId`,
  uiPrefs: `${EXTENSION_NAMESPACE}:uiPrefs`,
  hotkeys: `${EXTENSION_NAMESPACE}:hotkeys`,
} as const;

/** Default suggested layer names for new plans. */
export const DEFAULT_LAYER_NAMES = [
  'Primary Attacks',
  'Support',
  'Defense',
  'Revolts',
  'Logistics / Notes',
] as const;

/** How often to poll `mapViewState` cookie when no live map adapter is wired (ms). */
export const MAP_VIEW_POLL_MS = 250;

/** Max undo/redo steps per session. */
export const HISTORY_LIMIT = 200;

/** Export format version embedded in JSON / share payloads. */
export const PLAN_EXPORT_VERSION = 1;

/** `postMessage` source marker from `warera-map-bridge.js` (page world) → content script. */
export const WARERA_MAP_BRIDGE_MSG_SOURCE = 'wbp-warera-map';

/** Page world ← content: request deck `project` / `unproject`. */
export const WBP_PROJ_REQ_SOURCE = 'wbp-proj-req';

/** Page world → content: projection response. */
export const WBP_PROJ_RES_SOURCE = 'wbp-proj-res';
