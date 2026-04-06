/**
 * Serializable deck.gl viewport snapshot posted from `warera-map-bridge.js` (page MAIN world) to the content script.
 */

/** Page-world acquisition order (bridge) and content render ladder (see `WarEraMapProjection`). */
export type WbpViewportSourceStrategy =
  | 'hooked-live-map-instance'
  | 'discovered-live-map-instance'
  | 'hooked-live-deck-viewport'
  | 'discovered-live-deck-viewport'
  | 'map-root-dom-live-reconstruction'
  | 'cookie-fallback';

/** Overlay render / diagnostics: how geographic ↔ screen is satisfied this frame. */
export type ProjectionRenderMode =
  | 'bridge-live-project'
  | 'hook-live-map'
  | 'discovered-live-map'
  | 'hook-live-deck'
  | 'discovered-live-deck'
  | 'dom-live-reconstructed'
  | 'cookie-fallback';

export interface WareraViewportPayload {
  /** Viewport width deck uses for WebMercator math (often canvas backing-store / buffer pixels). */
  width: number;
  /** Viewport height deck uses for WebMercator math. */
  height: number;
  longitude: number;
  latitude: number;
  zoom: number;
  pitch: number;
  bearing: number;
  canvasLeft: number;
  canvasTop: number;
  /** Canvas CSS pixel width (`getBoundingClientRect`). */
  canvasWidth: number;
  /** Canvas CSS pixel height. */
  canvasHeight: number;
  /** Canvas drawing buffer width (`HTMLCanvasElement.width`) — when ≠ CSS, deck `width` usually matches this. */
  bufferWidth?: number;
  bufferHeight?: number;
  /** Index into `viewManager.getViewports()` used for project/unproject and snapshots (diagnostics). */
  activeViewportIndex?: number;
  /** Which page-world path supplies live project/unproject (`maplibre` uses index -1). */
  liveProjectionSource?: 'maplibre' | 'deck' | 'dom-math';
  /** How the bridge obtained this snapshot (object hook, DOM scan, cookie+canvas reconstruction, …). */
  sourceStrategy?: WbpViewportSourceStrategy;
  /** When `sourceStrategy` is map-root reconstruction: what camera inputs were used (debug). */
  domReconstructionDiag?: DomReconstructionDiag;
}

export interface DomReconstructionDiag {
  cameraFieldsAvailable: string[];
  cameraFieldsMissing: string[];
}

/** Maps bridge payload metadata to overlay render mode (non-batch paths). */
export function projectionRenderModeFromViewportPayload(p: WareraViewportPayload): Exclude<
  ProjectionRenderMode,
  'bridge-live-project' | 'cookie-fallback'
> {
  switch (p.sourceStrategy) {
    case 'hooked-live-map-instance':
      return 'hook-live-map';
    case 'discovered-live-map-instance':
      return 'discovered-live-map';
    case 'hooked-live-deck-viewport':
      return 'hook-live-deck';
    case 'discovered-live-deck-viewport':
      return 'discovered-live-deck';
    case 'map-root-dom-live-reconstruction':
      return 'dom-live-reconstructed';
    default:
      break;
  }
  if (p.liveProjectionSource === 'dom-math') return 'dom-live-reconstructed';
  if (p.liveProjectionSource === 'deck') return 'discovered-live-deck';
  return 'discovered-live-map';
}
