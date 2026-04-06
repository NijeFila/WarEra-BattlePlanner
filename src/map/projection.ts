/**
 * Map projection: geographic coordinates ↔ overlay space in viewport CSS pixels (`clientX` / `clientY`).
 *
 * Primary path: the page-world bridge (`warera-map-bridge.js`) posts a live viewport; the content script batches
 * `project`/`unproject` through it so rendering matches map picking. MapLibre and deck.gl discovery live in the bridge.
 *
 * Fallback: `mapViewState` cookie plus `#main-window` bounds and a WebMercatorViewport when the bridge is absent or stale.
 */

import type { MapViewStateCookie, ViewState } from '@/model/types';
import type { ProjectionRenderMode, WareraViewportPayload } from '@/model/wareraLiveViewport';
import { projectionRenderModeFromViewportPayload } from '@/model/wareraLiveViewport';
import type { BridgeProjectionClient } from '@/map/bridgeProjectionClient';
import { lngLatCacheKey } from '@/map/collectPrefetchLngLats';
import { parseMapViewStateCookie } from '@/map/mapViewStateCookie';
import { buildDomLiveViewportPayload } from '@/map/domLiveViewport';
import { deckBufferZoomAdjustmentLog2, webMercatorViewportFromPayload } from '@/map/webMercatorFromPayload';
import { WebMercatorViewport } from '@math.gl/web-mercator';
import {
  WBP_LIVE_REDRAW_DEBUG,
  WBP_OVERLAY_DEV_DEBUG,
  WBP_PROJECTION_INSTRUMENT_DEBUG,
} from '@/config/overlayDebug';

export interface MapProjectionAdapter {
  lngLatToScreen(lng: number, lat: number): { x: number; y: number };
  screenToLngLat(x: number, y: number): { lng: number; lat: number };
  subscribe(cb: () => void): () => void;
  getViewState(): ViewState;
}

const MAIN_WINDOW_ID = 'main-window';

function readMapViewStateFromDocumentCookie(): MapViewStateCookie | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  return parseMapViewStateCookie(document.cookie);
}

function getMainWindowRect(): { left: number; top: number; width: number; height: number } {
  const el = document.getElementById(MAIN_WINDOW_ID);
  if (!el) {
    return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  }
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function buildViewport(
  cookie: MapViewStateCookie | null,
  rect: { width: number; height: number },
): WebMercatorViewport {
  const c = cookie ?? {
    longitude: 0,
    latitude: 20,
    zoom: 2,
    pitch: 0,
    bearing: 0,
  };
  return new WebMercatorViewport({
    width: Math.max(1, rect.width),
    height: Math.max(1, rect.height),
    longitude: c.longitude,
    latitude: c.latitude,
    zoom: c.zoom,
    pitch: c.pitch,
    bearing: c.bearing,
  });
}

/**
 * Prefer live deck.gl viewport when the injected bridge supplies a fresh snapshot; otherwise WebMercatorViewport
 * from `mapViewState` cookie + `#main-window` bounds. Coordinates are always CSS pixels in the **browser viewport**
 * (matching `clientX` / `clientY` vs `getBoundingClientRect()`), so the full-screen SVG overlay aligns with hit tests.
 */
export class WarEraMapProjection implements MapProjectionAdapter {
  private subs = new Set<() => void>();
  private unsubPoll: (() => void) | null = null;
  private rafCoalesce = false;
  /** Latest snapshot from page-world bridge (`warera-map-bridge.js`). */
  private live: WareraViewportPayload | null = null;
  private liveUpdatedAt = 0;
  /** Dedupe console noise when the bridge posts identical dimensions every frame. */
  private lastLoggedBridgeKey = '';
  private loggedFallbackOnce = false;

  private bridgeClient: BridgeProjectionClient | null = null;
  /** Per render pass: bridge `projectBatch` results; cleared at next {@link beginRenderFrame}. */
  private bridgeRenderCache: ReadonlyMap<string, { x: number; y: number }> | null = null;
  /** How {@link lngLatToScreen} is satisfying coordinates for the current frame. */
  private renderFrameMode: ProjectionRenderMode = 'cookie-fallback';
  /** Last frame's {@link renderFrameMode} for throttled transition logs. */
  private lastInstrumentedRenderMode: ProjectionRenderMode | null = null;
  /** Map-root DOM+cookie reconstruction for this frame when bridge snapshot is absent (content-side safety net). */
  private domLiveFramePayload: WareraViewportPayload | null = null;
  /** Last successful bridge batch keyed by {@link viewportIdentityKey} (invalidated on camera/canvas change). */
  private bridgeBatchStash:
    | { viewportIdentityKey: string; cache: ReadonlyMap<string, { x: number; y: number }> }
    | null = null;
  /** Bumps when camera/canvas identity changes (deduped); for debug logs only. */
  private liveViewportSeq = 0;
  private viewportIdentityKey = '';
  private lastStaleLiveLogAt = 0;
  private lastNullPayloadLogAt = 0;
  private lastModeTransitionLogAt = 0;
  /** Wall time when we last applied a non-null viewport payload (for hard expiry / retain-on-null). */
  private lastNonNullViewportWallMs = 0;
  /** True after `setLiveViewport(null)` while we still hold {@link live} inside the hard-expiry window. */
  private liveSourceMarkedUnavailable = false;
  /** True after at least one successful non-null viewport in this projection instance (debug classification). */
  private everHadLiveViewportFromBridge = false;
  private lastRetainNullLogAt = 0;
  private lastHardExpireClearLogAt = 0;
  private lastFallbackCookieReasonLogAt = 0;
  private lastImmediateRetainedRenderLogAt = 0;
  private lastPickDomLogAt = 0;
  /** Debug only: whether this frame’s reconstructed path used a retained snapshot during bridge nulls. */
  private renderFrameLiveSubkind: 'fresh' | 'retained' | 'none' = 'none';
  /**
   * Picking: last `unproject` path. Reconstructed paths are not the same as in-process `map.project` when the
   * instance is hidden from the bridge.
   */
  private lastUnprojectMode:
    | 'bridge-unproject'
    | 'dom-math-reconstructed'
    | 'payload-webmercator-reconstructed'
    | 'cookie-fallback' = 'cookie-fallback';

  debugViewportMessages = 0;
  debugViewportSeqBumps = 0;

  constructor(private pollMs: number) {}

  /** Content script ↔ page-world `project` / `unproject` bridge (optional). */
  setBridgeClient(client: BridgeProjectionClient | null): void {
    this.bridgeClient = client;
  }

  /** Call at the start of each overlay redraw before bridge `projectBatch` (may complete asynchronously). */
  beginRenderFrame(): void {
    this.bridgeRenderCache = null;
    this.domLiveFramePayload = null;
    const now = Date.now();
    const snap = this.liveSnapshotForGeographicMath();
    if (snap) {
      this.renderFrameLiveSubkind = this.liveSourceMarkedUnavailable ? 'retained' : 'fresh';
      this.renderFrameMode = projectionRenderModeFromViewportPayload(snap);
      if (
        WBP_PROJECTION_INSTRUMENT_DEBUG &&
        this.renderFrameLiveSubkind === 'retained' &&
        now - this.lastImmediateRetainedRenderLogAt > 750
      ) {
        this.lastImmediateRetainedRenderLogAt = now;
        console.log('[WBP projection immediate-render]', {
          projectionMode: this.renderFrameMode,
          usedRetainedLiveSnapshot: true,
          ageOfLastGoodLiveMs: now - this.lastNonNullViewportWallMs,
          hardExpiryMs: WarEraMapProjection.LIVE_SNAPSHOT_HARD_EXPIRY_MS,
        });
      }
    } else {
      this.renderFrameLiveSubkind = 'none';
      const { payload } =
        typeof document !== 'undefined'
          ? buildDomLiveViewportPayload(document)
          : { payload: null as WareraViewportPayload | null };
      this.domLiveFramePayload = payload;
      if (payload) {
        this.renderFrameMode = 'dom-live-reconstructed';
      } else {
        this.renderFrameMode = 'cookie-fallback';
        this.maybeLogFallbackCookieReason(now);
      }
    }
    this.maybeLogRenderModeTransition('beginRenderFrame');
  }

  /** After a successful bridge batch for this frame; {@link lngLatToScreen} prefers this map. */
  setBridgeRenderProjectionResult(cache: Map<string, { x: number; y: number }>): void {
    this.bridgeRenderCache = cache;
    this.renderFrameMode = 'bridge-live-project';
    this.bridgeBatchStash = {
      viewportIdentityKey: this.viewportIdentityKey,
      cache: new Map(cache),
    };
    this.maybeLogRenderModeTransition('setBridgeRenderProjectionResult');
  }

  private maybeLogRenderModeTransition(_reason: string): void {
    if (!WBP_PROJECTION_INSTRUMENT_DEBUG) return;
    if (this.lastInstrumentedRenderMode === this.renderFrameMode) return;
    const prev = this.lastInstrumentedRenderMode;
    this.lastInstrumentedRenderMode = this.renderFrameMode;
    const now = Date.now();
    if (now - this.lastModeTransitionLogAt < 200) return;
    this.lastModeTransitionLogAt = now;
    console.log('[WBP projection mode]', {
      from: prev,
      to: this.renderFrameMode,
      liveSubkind: this.renderFrameLiveSubkind,
      reason: _reason,
    });
  }

  private maybeLogFallbackCookieReason(now: number): void {
    if (!WBP_PROJECTION_INSTRUMENT_DEBUG) return;
    if (now - this.lastFallbackCookieReasonLogAt < 750) return;
    this.lastFallbackCookieReasonLogAt = now;
    let why: string;
    if (!this.live) {
      why = this.everHadLiveViewportFromBridge
        ? 'no-live-after-hard-expiry-or-explicit-clear'
        : 'no-live-ever';
    } else if (this.liveSourceMarkedUnavailable) {
      why = 'unexpected-fallback-with-retained-live';
    } else {
      why = 'live-present-but-stale-beyond-LIVE_MATH_TTL_MS';
    }
    console.log('[WBP projection fallback-cookie]', {
      why,
      liveSourceMarkedUnavailable: this.liveSourceMarkedUnavailable,
      ageOfLastGoodLiveMs:
        this.lastNonNullViewportWallMs > 0 ? now - this.lastNonNullViewportWallMs : null,
      liveUpdatedAgeMs: this.live ? now - this.liveUpdatedAt : null,
    });
  }

  getLastUnprojectMode():
    | 'bridge-unproject'
    | 'dom-math-reconstructed'
    | 'payload-webmercator-reconstructed'
    | 'cookie-fallback' {
    return this.lastUnprojectMode;
  }

  /** Counters for `WBP_LIVE_REDRAW_DEBUG` (throttled logs in bootstrap). */
  peekLiveRedrawDebugState(): {
    viewportMessages: number;
    viewportSeqBumps: number;
    liveViewportSeq: number;
  } {
    return {
      viewportMessages: this.debugViewportMessages,
      viewportSeqBumps: this.debugViewportSeqBumps,
      liveViewportSeq: this.liveViewportSeq,
    };
  }

  /** Picking / round-trip: unproject viewport CSS pixels via live deck when possible. */
  async unprojectScreenCss(x: number, y: number): Promise<{ lng: number; lat: number }> {
    if (this.bridgeClient && this.liveSnapshotForGeographicMath()) {
      try {
        const r = await this.bridgeClient.unproject(x, y);
        this.lastUnprojectMode = 'bridge-unproject';
        return r;
      } catch (e) {
        console.warn('[WBP] bridge unproject failed', e);
      }
    }
    const p = this.geographicMathPayload();
    if (p) {
      const vp = webMercatorViewportFromPayload(p);
      const px = x - p.canvasLeft;
      const py = y - p.canvasTop;
      const [lng, lat] = vp.unproject([px, py]);
      if (p.liveProjectionSource === 'dom-math') {
        this.lastUnprojectMode = 'dom-math-reconstructed';
      } else if (p.liveProjectionSource === 'maplibre' || p.liveProjectionSource === 'deck') {
        this.lastUnprojectMode = 'payload-webmercator-reconstructed';
      } else {
        this.lastUnprojectMode = 'cookie-fallback';
      }
      if (
        WBP_PROJECTION_INSTRUMENT_DEBUG &&
        (this.lastUnprojectMode === 'dom-math-reconstructed' ||
          this.lastUnprojectMode === 'payload-webmercator-reconstructed')
      ) {
        const t = Date.now();
        if (t - this.lastPickDomLogAt > 1200) {
          this.lastPickDomLogAt = t;
          console.log('[WBP pick unproject]', {
            mode: this.lastUnprojectMode,
            notAuthoritativeVsNativeProject: true,
            sourceStrategy: p.sourceStrategy,
            liveProjectionSource: p.liveProjectionSource,
          });
        }
      }
      return { lng, lat };
    }
    this.lastUnprojectMode = 'cookie-fallback';
    return this.screenToLngLat(x, y);
  }

  /** Single-point project via live bridge (for round-trip / pick diagnostics only; not used for overlay render). */
  async projectLngLatBridgeCss(
    lng: number,
    lat: number,
  ): Promise<{ x: number; y: number; mode: 'bridge-project' | 'fallback-cookie' }> {
    if (this.bridgeClient && this.liveSnapshotForGeographicMath()) {
      try {
        const b = await this.bridgeClient.projectBatch([[lng, lat]]);
        const p = b[0];
        return { x: p.x, y: p.y, mode: 'bridge-project' };
      } catch {
        /* fall through */
      }
    }
    const p = this.lngLatToScreen(lng, lat);
    return { x: p.x, y: p.y, mode: 'fallback-cookie' };
  }

  private logFallbackOnce(): void {
    if (this.loggedFallbackOnce) return;
    this.loggedFallbackOnce = true;
    const rect = getMainWindowRect();
    const c = readMapViewStateFromDocumentCookie();
    if (WBP_OVERLAY_DEV_DEBUG) {
      console.log('[WBP projection fallback]', {
        cookie: c,
        mainWindowRect: rect,
      });
    }
  }

  /** Called from the content script `window` `message` listener (same-window messages only). */
  setLiveViewport(p: WareraViewportPayload | null, t: number): void {
    const now = Date.now();
    this.hardExpireLiveIfNeeded(now);

    if (p === null) {
      const withinHard =
        this.live !== null &&
        this.lastNonNullViewportWallMs > 0 &&
        now - this.lastNonNullViewportWallMs < WarEraMapProjection.LIVE_SNAPSHOT_HARD_EXPIRY_MS;

      if (withinHard) {
        this.liveSourceMarkedUnavailable = true;
        if (WBP_PROJECTION_INSTRUMENT_DEBUG && now - this.lastRetainNullLogAt > 750) {
          this.lastRetainNullLogAt = now;
          console.log('[WBP projection viewport]', {
            action: 'null-payload-retained-last-good-live',
            ignoredAndRetainedLastGoodLive: true,
            ageOfLastGoodLiveMs: now - this.lastNonNullViewportWallMs,
            hardExpiryMs: WarEraMapProjection.LIVE_SNAPSHOT_HARD_EXPIRY_MS,
          });
        }
        this.scheduleNotify();
        return;
      }

      if (WBP_PROJECTION_INSTRUMENT_DEBUG && now - this.lastNullPayloadLogAt > 800) {
        this.lastNullPayloadLogAt = now;
        console.log('[WBP projection viewport]', {
          action: 'live-snapshot-cleared',
          reason:
            this.live !== null && this.lastNonNullViewportWallMs > 0
              ? 'hard-expiry-exceeded-or-null-after-expiry-window'
              : 'no-prior-live-to-retain',
        });
      }
      this.clearLiveProjectionState(t);
      this.scheduleNotify();
      return;
    }

    this.liveSourceMarkedUnavailable = false;

    if (WBP_PROJECTION_INSTRUMENT_DEBUG && this.live === null && p) {
      if (now - this.lastNullPayloadLogAt > 800) {
        this.lastNullPayloadLogAt = now;
        console.log('[WBP projection viewport]', { action: 'live snapshot restored from bridge' });
      }
    }

    this.everHadLiveViewportFromBridge = true;
    this.lastNonNullViewportWallMs = now;
    this.live = p;
    this.liveUpdatedAt = t;
    if (p) {
      if (WBP_LIVE_REDRAW_DEBUG) this.debugViewportMessages++;
      const idKey = `${p.longitude},${p.latitude},${p.zoom},${p.pitch},${p.bearing},${p.canvasLeft},${p.canvasTop},${p.canvasWidth},${p.canvasHeight},${p.width},${p.height}`;
      if (idKey !== this.viewportIdentityKey) {
        this.viewportIdentityKey = idKey;
        this.bridgeBatchStash = null;
        this.liveViewportSeq++;
        if (WBP_LIVE_REDRAW_DEBUG) this.debugViewportSeqBumps++;
      }
      const key = `${p.width},${p.height},${p.canvasWidth},${p.canvasHeight},${p.bufferWidth ?? ''},${p.bufferHeight ?? ''}`;
      if (key !== this.lastLoggedBridgeKey) {
        this.lastLoggedBridgeKey = key;
        if (WBP_OVERLAY_DEV_DEBUG) {
          const zoomAdj = deckBufferZoomAdjustmentLog2(p);
          console.log('[WBP bridge viewport]', {
            liveProjectionSource: p.liveProjectionSource,
            sourceStrategy: p.sourceStrategy,
            deckWidth: p.width,
            deckHeight: p.height,
            canvasCss: { w: p.canvasWidth, h: p.canvasHeight },
            buffer: { w: p.bufferWidth, h: p.bufferHeight },
            canvasOrigin: { left: p.canvasLeft, top: p.canvasTop },
            camera: {
              longitude: p.longitude,
              latitude: p.latitude,
              zoom: p.zoom,
              pitch: p.pitch,
              bearing: p.bearing,
            },
            deckBufferZoomAdjustmentLog2: zoomAdj,
            finalZoomUsedInWebMercator: p.zoom + zoomAdj,
          });
        }
      }
    }
    this.scheduleNotify();
  }

  /**
   * Render path: `bridge-live-project` after batch; else hook/discovered map/deck, DOM+cookie reconstruction, or
   * cookie+main-window. Picking uses {@link unprojectScreenCss}.
   */
  getProjectionMode(): ProjectionRenderMode {
    return this.renderFrameMode;
  }

  /** Latest bridge payload (even if older than pick TTL); null until first viewport message. */
  getLiveViewportPayload(): WareraViewportPayload | null {
    return this.live;
  }

  /**
   * Map center in **viewport CSS pixels** (for a debug dot). Uses same convention as `lngLatToScreen`.
   */
  debugMapCenterScreen(): { x: number; y: number } | null {
    const live = this.geographicMathPayload();
    if (!live) return null;
    return this.lngLatToScreen(live.longitude, live.latitude);
  }

  private scheduleNotify(): void {
    if (this.rafCoalesce) return;
    this.rafCoalesce = true;
    requestAnimationFrame(() => {
      this.rafCoalesce = false;
      this.subs.forEach((s) => s());
    });
  }

  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    if (this.subs.size === 1) this.startPoll();
    return () => {
      this.subs.delete(cb);
      if (this.subs.size === 0) this.stopPoll();
    };
  }

  private startPoll(): void {
    if (this.unsubPoll) return;
    const id = setInterval(() => {
      this.scheduleNotify();
    }, this.pollMs);
    this.unsubPoll = () => clearInterval(id);
  }

  private stopPoll(): void {
    if (this.unsubPoll) {
      this.unsubPoll();
      this.unsubPoll = null;
    }
  }

  getViewState(): ViewState {
    const c = readMapViewStateFromDocumentCookie();
    const live = this.geographicMathPayload();
    if (live) {
      return {
        longitude: live.longitude,
        latitude: live.latitude,
        zoom: live.zoom,
        pitch: live.pitch,
        bearing: live.bearing,
        padding: undefined,
        width: live.canvasWidth,
        height: live.canvasHeight,
      };
    }
    return {
      longitude: c?.longitude ?? 0,
      latitude: c?.latitude ?? 20,
      zoom: c?.zoom ?? 2,
      pitch: c?.pitch ?? 0,
      bearing: c?.bearing ?? 0,
      padding: c?.padding,
      width: window.innerWidth,
      height: window.innerHeight,
    };
  }

  /**
   * Max age for treating the bridge viewport snapshot as authoritative for **both** pick and render geographic math
   * (reconstructed WebMercator path) while the bridge is still sending non-null payloads.
   */
  private static readonly LIVE_MATH_TTL_MS = 500;

  /**
   * After this long without a **non-null** viewport message, drop {@link live} and batch stash even if the bridge
   * keeps posting null (or goes silent).
   */
  private static readonly LIVE_SNAPSHOT_HARD_EXPIRY_MS = 5000;

  /**
   * Clears retained live geometry, stash, and identity. Does not reset {@link everHadLiveViewportFromBridge}.
   */
  private clearLiveProjectionState(t: number): void {
    this.live = null;
    this.liveUpdatedAt = t;
    this.liveSourceMarkedUnavailable = false;
    this.lastNonNullViewportWallMs = 0;
    this.bridgeBatchStash = null;
    this.viewportIdentityKey = '';
  }

  /** If the last good non-null sample is older than hard expiry, clear live state. */
  private hardExpireLiveIfNeeded(now: number): boolean {
    if (!this.live || this.lastNonNullViewportWallMs <= 0) return false;
    if (now - this.lastNonNullViewportWallMs <= WarEraMapProjection.LIVE_SNAPSHOT_HARD_EXPIRY_MS) return false;
    if (WBP_PROJECTION_INSTRUMENT_DEBUG && now - this.lastHardExpireClearLogAt > 750) {
      this.lastHardExpireClearLogAt = now;
      console.log('[WBP projection viewport]', {
        action: 'live-snapshot-cleared',
        reason: 'hard-expiry-exceeded',
        ageOfLastGoodLiveMs: now - this.lastNonNullViewportWallMs,
        hardExpiryMs: WarEraMapProjection.LIVE_SNAPSHOT_HARD_EXPIRY_MS,
      });
    }
    this.clearLiveProjectionState(now);
    return true;
  }

  /**
   * Fresh-enough live payload for {@link lngLatToScreen}, {@link screenToLngLat}, {@link getViewState}, and bridge
   * project/unproject gating. While the bridge posts `null` inside the hard-expiry window, the last non-null
   * snapshot is still used (marked {@link liveSourceMarkedUnavailable}).
   */
  private liveSnapshotForGeographicMath(): WareraViewportPayload | null {
    const now = Date.now();
    this.hardExpireLiveIfNeeded(now);
    if (!this.live) return null;
    if (this.liveSourceMarkedUnavailable) {
      return this.live;
    }
    if (now - this.liveUpdatedAt > WarEraMapProjection.LIVE_MATH_TTL_MS) {
      if (WBP_PROJECTION_INSTRUMENT_DEBUG) {
        if (now - this.lastStaleLiveLogAt > 600) {
          this.lastStaleLiveLogAt = now;
          console.log('[WBP projection live]', {
            rejectedAsStale: true,
            ageMs: now - this.liveUpdatedAt,
            ttlMs: WarEraMapProjection.LIVE_MATH_TTL_MS,
          });
        }
      }
      return null;
    }
    return this.live;
  }

  /**
   * Bridge snapshot when fresh enough, else this frame’s map-root DOM reconstruction (if any), else a one-off DOM
   * probe (e.g. {@link getViewState} outside a render pass).
   */
  private geographicMathPayload(): WareraViewportPayload | null {
    const bridge = this.liveSnapshotForGeographicMath();
    if (bridge) return bridge;
    if (this.domLiveFramePayload) return this.domLiveFramePayload;
    if (typeof document !== 'undefined') {
      const { payload } = buildDomLiveViewportPayload(document);
      return payload;
    }
    return null;
  }

  /**
   * Overlay render: prefers this frame’s bridge `projectBatch` map (same `vp.project` as pick); on miss, bridge
   * snapshot or map-root DOM+cookie reconstruction; last resort cookie + `#main-window`.
   */
  lngLatToScreen(lng: number, lat: number): { x: number; y: number } {
    const k = lngLatCacheKey(lng, lat);
    const hit = this.bridgeRenderCache?.get(k);
    if (hit) return { x: hit.x, y: hit.y };

    const stash = this.bridgeBatchStash;
    if (stash && stash.viewportIdentityKey === this.viewportIdentityKey) {
      const sh = stash.cache.get(k);
      if (sh) {
        this.renderFrameMode = 'bridge-live-project';
        return { x: sh.x, y: sh.y };
      }
    }

    const live = this.geographicMathPayload();
    if (live) {
      const vp = webMercatorViewportFromPayload(live);
      const [px, py] = vp.project([lng, lat, 0]);
      return { x: live.canvasLeft + px, y: live.canvasTop + py };
    }

    this.logFallbackOnce();
    this.renderFrameMode = 'cookie-fallback';
    const rect = getMainWindowRect();
    const cookie = readMapViewStateFromDocumentCookie();
    const vp = buildViewport(cookie, rect);
    const [px, py] = vp.project([lng, lat, 0]);
    return { x: rect.left + px, y: rect.top + py };
  }

  screenToLngLat(x: number, y: number): { lng: number; lat: number } {
    const live = this.geographicMathPayload();
    if (live) {
      const vp = webMercatorViewportFromPayload(live);
      const px = x - live.canvasLeft;
      const py = y - live.canvasTop;
      const [lng, lat] = vp.unproject([px, py]);
      return { lng, lat };
    }

    this.logFallbackOnce();
    this.renderFrameMode = 'cookie-fallback';
    const rect = getMainWindowRect();
    const cookie = readMapViewStateFromDocumentCookie();
    const vp = buildViewport(cookie, rect);
    const px = x - rect.left;
    const py = y - rect.top;
    const [lng, lat] = vp.unproject([px, py]);
    return { lng, lat };
  }
}

/** @deprecated Use {@link WarEraMapProjection}. */
export const CookieViewStateProjection = WarEraMapProjection;

export type LiveMapProjectionFactory = () => MapProjectionAdapter | null;
