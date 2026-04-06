/**
 * When true: verbose console logs, pick debug markers, topology outline, anchor-distance skip, yellow map-center dot.
 * Production default: false (normal user mode).
 */
export const WBP_OVERLAY_DEV_DEBUG = false;

/** When true: log `[WBP capture hide]` with container elements right before briefing marks are applied. */
export const WBP_BRIEFING_CAPTURE_DEBUG = false;

/** When true: counters/logs for live viewport vs immediate render vs bridge prefetch completion. */
export const WBP_LIVE_REDRAW_DEBUG = false;

/** When true: log deck `getViewports()` candidates and selection in page-world bridge. */
export const WBP_BRIDGE_VIEWPORT_DEBUG = false;

/**
 * When true: log per render bridge batch size, projection mode, selected viewport index, sample screen point.
 */
export const WBP_BRIDGE_RENDER_DEBUG = false;

/** When true: page-world logs on live projection source changes only (maplibre vs deck vs none). */
export const WBP_BRIDGE_SOURCE_DEBUG = false;

/**
 * When true: projection.ts logs mode transitions, stale live snapshot drops, null viewport handling (throttled).
 */
export const WBP_PROJECTION_INSTRUMENT_DEBUG = false;

/**
 * When `WBP_OVERLAY_DEV_DEBUG` is true and this is non-empty, that region’s rings are outlined on the map
 * and included in bridge prefetch. Leave empty for normal dev builds.
 */
export const WBP_DEBUG_TOPOLOGY_OUTLINE_REGION_ID = '';
