import { WebMercatorViewport } from '@math.gl/web-mercator';
import type { WareraViewportPayload } from '@/model/wareraLiveViewport';
import { WBP_OVERLAY_DEV_DEBUG, WBP_PROJECTION_INSTRUMENT_DEBUG } from '@/config/overlayDebug';

/**
 * Buffer→CSS zoom correction applies only to true deck viewport payloads: deck reports geographic math in
 * buffer-sized space while we draw in CSS pixels. Cookie / MapLibre / dom-math cameras are already expressed for
 * the visible map in CSS space; applying log2(√(css/buffer)) there wrongly shrinks zoom (worse when zoomed out).
 */
export function shouldApplyDeckBufferZoomAdjustment(p: WareraViewportPayload): boolean {
  return (
    p.liveProjectionSource === 'deck' &&
    p.sourceStrategy !== 'map-root-dom-live-reconstruction'
  );
}

/** log2 scale factor added to `p.zoom` when {@link shouldApplyDeckBufferZoomAdjustment} is true; otherwise 0. */
export function deckBufferZoomAdjustmentLog2(p: WareraViewportPayload): number {
  if (!shouldApplyDeckBufferZoomAdjustment(p)) return 0;
  const wCss = Math.max(1, p.canvasWidth);
  const hCss = Math.max(1, p.canvasHeight);
  const wBuf = Math.max(1, p.width || p.bufferWidth || wCss);
  const hBuf = Math.max(1, p.height || p.bufferHeight || hCss);
  const r = Math.sqrt((wCss / wBuf) * (hCss / hBuf));
  return Math.log2(r);
}

let lastWebMercatorDbgAt = 0;
let lastWebMercatorDbgSig = '';

function maybeLogWebMercatorFromPayload(
  p: WareraViewportPayload,
  zoomAdj: number,
  finalZoom: number,
): void {
  if (!WBP_PROJECTION_INSTRUMENT_DEBUG && !WBP_OVERLAY_DEV_DEBUG) return;
  const now = Date.now();
  const sig = `${p.liveProjectionSource}|${p.sourceStrategy ?? ''}|${zoomAdj}|${p.zoom}`;
  if (now - lastWebMercatorDbgAt < 1400 && sig === lastWebMercatorDbgSig) return;
  lastWebMercatorDbgAt = now;
  lastWebMercatorDbgSig = sig;
  console.log('[WBP webMercatorFromPayload]', {
    liveProjectionSource: p.liveProjectionSource,
    sourceStrategy: p.sourceStrategy ?? null,
    canvasCss: { w: p.canvasWidth, h: p.canvasHeight },
    viewportSize: { w: Math.max(1, p.canvasWidth), h: Math.max(1, p.canvasHeight) },
    bufferHint: { w: p.width ?? p.bufferWidth, h: p.height ?? p.bufferHeight },
    rawZoom: p.zoom,
    deckBufferZoomAdjustmentLog2: zoomAdj,
    finalZoom,
    domMathNoZoomAdjustment: p.liveProjectionSource === 'dom-math' && zoomAdj === 0,
  });
}

export function webMercatorViewportFromPayload(p: WareraViewportPayload): WebMercatorViewport {
  const width = Math.max(1, p.canvasWidth);
  const height = Math.max(1, p.canvasHeight);
  const zoomAdj = deckBufferZoomAdjustmentLog2(p);
  const zoom = p.zoom + zoomAdj;
  maybeLogWebMercatorFromPayload(p, zoomAdj, zoom);
  return new WebMercatorViewport({
    width,
    height,
    longitude: p.longitude,
    latitude: p.latitude,
    zoom,
    pitch: p.pitch,
    bearing: p.bearing,
  });
}
