/**
 * Ephemeral markers for map pick debugging (cyan = click, yellow = lng/lat round-trip, green = hit centroid).
 */

export interface PickDebugMarkers {
  clickClient: { x: number; y: number };
  roundTripScreen: { x: number; y: number } | null;
  hitCentroidScreen: { x: number; y: number } | null;
}

const TTL_MS = 5000;

let state: (PickDebugMarkers & { expiresAt: number }) | null = null;

export function setPickDebugMarkers(m: PickDebugMarkers): void {
  state = { ...m, expiresAt: Date.now() + TTL_MS };
}

export function clearPickDebugMarkers(): void {
  state = null;
}

export function getPickDebugMarkers(): PickDebugMarkers | null {
  if (!state || Date.now() > state.expiresAt) {
    state = null;
    return null;
  }
  const { clickClient, roundTripScreen, hitCentroidScreen } = state;
  return { clickClient, roundTripScreen, hitCentroidScreen };
}
