/**
 * Page main-world bridge: finds MapLibre or deck.gl on the live map DOM, posts viewport snapshots to the
 * content script, and answers geographic ↔ screen projection requests. Discovery prefers `#map` and MapLibre
 * roots before falling back to `#main-window`.
 */

import type { WbpViewportSourceStrategy, WareraViewportPayload } from '@/model/wareraLiveViewport';
import {
  WBP_BRIDGE_SOURCE_DEBUG,
  WBP_BRIDGE_VIEWPORT_DEBUG,
  WBP_OVERLAY_DEV_DEBUG,
} from '@/config/overlayDebug';
import { WBP_PROJ_REQ_SOURCE, WBP_PROJ_RES_SOURCE } from '@/config/constants';
import { buildDomLiveViewportPayload, tryReadCameraFromWindow } from '@/map/domLiveViewport';
import { webMercatorViewportFromPayload } from '@/map/webMercatorFromPayload';

declare global {
  interface Window {
    __WBP_MAP_BRIDGE_ACTIVE?: boolean;
  }
}

const MSG_SOURCE = 'wbp-warera-map';

/** After this long without a successful read, emit `payload: null` (source likely gone). Align with content `LIVE_SNAPSHOT_HARD_EXPIRY_MS`. */
const SOURCE_LOST_EXPIRY_MS = 5000;

let lastGoodViewportPayload: WareraViewportPayload | null = null;
let lastSuccessfulPayloadReadAt = 0;

let lastEmitReuseLogAt = 0;
let lastEmitReadOkLogAt = 0;
let lastEmitNullLogAt = 0;
let lastResolveFailureDiagAt = 0;
let lastResolveFailureSig = '';

let lastStructuredBridgeLogAt = 0;
let lastStructuredBridgeLogSig = '';

let projReadyLogged = false;

let lastSelectedViewportIndex = -1;
let lastViewportDebugLoggedIndex = -2;

type DiscoveryRootLabel =
  | '#map'
  | '.maplibregl-map'
  | '.maplibregl-canvas-container'
  | '#main-window';

type Acquisition = 'hook' | 'discover';

type CachedProjectionSource =
  | {
      kind: 'maplibre';
      map: MapLibreLike;
      mapRoot: Element;
      discoveryRootLabel: DiscoveryRootLabel;
      acquisition: Acquisition;
    }
  | {
      kind: 'deck';
      deck: unknown;
      canvas: HTMLCanvasElement;
      mapRoot: Element;
      discoveryRootLabel: DiscoveryRootLabel;
      acquisition: Acquisition;
    };

let cachedProjectionSource: CachedProjectionSource | null = null;

/** Primary map canvas under current discovery roots — replacement invalidates cache. */
let lastTrackedMapCanvas: HTMLCanvasElement | null = null;

let lastProjectionDbgSig = '';

/** Constructor hooks: first Map/Deck instances seen (page may not expose them on DOM). */
let hookedMapRef: MapLibreLike | null = null;
let hookedDeckRef: unknown | null = null;
let mapLibreCtorWrapped = false;
let deckCtorWrapped = false;

let lastWindowCameraProbeAt = 0;
let cachedWindowCameraHint: ReturnType<typeof tryReadCameraFromWindow> = null;

let lastRuntimeLadderLogAt = 0;
let lastDomLiveEmitLogAt = 0;

function getThrottledWindowCameraHint(): ReturnType<typeof tryReadCameraFromWindow> {
  const now = Date.now();
  if (now - lastWindowCameraProbeAt < 2500) return cachedWindowCameraHint;
  lastWindowCameraProbeAt = now;
  cachedWindowCameraHint = tryReadCameraFromWindow(window);
  return cachedWindowCameraHint;
}

function maybeLogRuntimeLadderState(): void {
  if (!WBP_BRIDGE_SOURCE_DEBUG && !WBP_OVERLAY_DEV_DEBUG) return;
  const now = Date.now();
  if (now - lastRuntimeLadderLogAt < 4000) return;
  lastRuntimeLadderLogAt = now;
  const w = window as unknown as Record<string, unknown>;
  const deck = w.deck as { Deck?: unknown } | undefined;
  console.log('[WBP bridge runtime ladder]', {
    maplibreglPresent: !!w.maplibregl,
    mapboxglPresent: !!w.mapboxgl,
    deckNamespacePresent: !!w.deck,
    deckDeckConstructorPresent: typeof deck?.Deck === 'function',
    mapConstructorHookInstalled: mapLibreCtorWrapped,
    deckConstructorHookInstalled: deckCtorWrapped,
    hookedMapInstanceHeld: !!hookedMapRef,
    hookedDeckInstanceHeld: !!(hookedDeckRef && isDeckLikeWithViewports(hookedDeckRef)),
  });
}

function tryPatchMapLibreMapConstructor(): void {
  const w = window as unknown as Record<string, unknown>;
  for (const nsName of ['maplibregl', 'mapboxgl'] as const) {
    const ns = w[nsName] as Record<string, unknown> | undefined;
    if (!ns || typeof ns.Map !== 'function') continue;
    const Ctor = ns.Map as new (...args: unknown[]) => unknown;
    if ((Ctor as { __wbpWrapped?: boolean }).__wbpWrapped) continue;
    const Wrapped = function (this: unknown, ...args: unknown[]) {
      const inst = Reflect.construct(Ctor, args, new.target ?? Wrapped);
      try {
        if (isMapLibreLike(inst)) hookedMapRef = inst;
      } catch {
        /* ignore */
      }
      return inst;
    } as unknown as typeof Ctor;
    Wrapped.prototype = Ctor.prototype;
    (Wrapped as { __wbpWrapped?: boolean }).__wbpWrapped = true;
    ns.Map = Wrapped;
    mapLibreCtorWrapped = true;
    logThrottled('constructor-hook', { installed: 'Map', namespace: nsName }, 4000);
  }
}

function tryPatchDeckConstructor(): void {
  const w = window as unknown as Record<string, unknown>;
  const deckNs = w.deck as Record<string, unknown> | undefined;
  if (!deckNs || typeof deckNs.Deck !== 'function') return;
  const Ctor = deckNs.Deck as new (...args: unknown[]) => unknown;
  if ((Ctor as { __wbpWrapped?: boolean }).__wbpWrapped) return;
  const Wrapped = function (this: unknown, ...args: unknown[]) {
    const inst = Reflect.construct(Ctor, args, new.target ?? Wrapped);
    try {
      if (isDeckLikeWithViewports(inst)) hookedDeckRef = inst;
    } catch {
      /* ignore */
    }
    return inst;
  } as unknown as typeof Ctor;
  Wrapped.prototype = Ctor.prototype;
  (Wrapped as { __wbpWrapped?: boolean }).__wbpWrapped = true;
  deckNs.Deck = Wrapped;
  deckCtorWrapped = true;
  logThrottled('constructor-hook', { installed: 'Deck', namespace: 'deck' }, 4000);
}

/** Cheap no-op once constructors are wrapped; safe to call every frame until `maplibregl` / `deck` appear. */
function patchConstructorsLazy(): void {
  tryPatchMapLibreMapConstructor();
  tryPatchDeckConstructor();
}

function tryHookedMapLive(): LiveProjection | null {
  if (!hookedMapRef || !isMapLibreLike(hookedMapRef)) return null;
  let canvas: HTMLCanvasElement;
  try {
    canvas = hookedMapRef.getCanvas();
  } catch {
    return null;
  }
  if (!document.documentElement.contains(canvas)) return null;
  const rootPick = pickMapRootForCanvas(canvas);
  if (!rootPick || !isMapCanvasUnderDiscoveryHierarchy(rootPick.el, canvas)) return null;
  if (!validateCachedMapLibre(hookedMapRef, rootPick.el)) return null;
  const br = canvas.getBoundingClientRect();
  return {
    kind: 'maplibre',
    map: hookedMapRef,
    canvas,
    br,
    mapRoot: rootPick.el,
    discoveryRootLabel: rootPick.label,
  };
}

function tryHookedDeckResolved(): DeckResolved | null {
  if (!hookedDeckRef || !isDeckLikeWithViewports(hookedDeckRef)) return null;
  for (const { el, label } of getOrderedDiscoveryRoots()) {
    for (const c of el.querySelectorAll('canvas')) {
      if (!(c instanceof HTMLCanvasElement)) continue;
      if (findDeckOnCanvas(c) !== hookedDeckRef) continue;
      const got = tryResolveDeckFromCanvas(c, el, label);
      if (got) return got;
    }
  }
  return null;
}

function mapStrategyFromAcquisition(kind: 'maplibre' | 'deck', acq: Acquisition): WbpViewportSourceStrategy {
  if (kind === 'maplibre') {
    return acq === 'hook' ? 'hooked-live-map-instance' : 'discovered-live-map-instance';
  }
  return acq === 'hook' ? 'hooked-live-deck-viewport' : 'discovered-live-deck-viewport';
}

function dbgProjectionSource(payload: {
  root: DiscoveryRootLabel;
  source: 'maplibre-live' | 'deck-live' | 'none';
  cached: boolean;
  canvasFound: boolean;
  reason: string;
}): void {
  if (!WBP_BRIDGE_SOURCE_DEBUG) return;
  const sig =
    payload.source === 'none'
      ? `none|${payload.root}|${payload.canvasFound}|${payload.reason}`
      : `${payload.source}|${payload.root}|${payload.cached}|${payload.reason}`;
  if (sig === lastProjectionDbgSig) return;
  lastProjectionDbgSig = sig;
  console.log('[WBP projection source]', payload);
}

function invalidateProjectionCache(reason: string, rootHint: DiscoveryRootLabel = '#main-window'): void {
  const canvasFound = findPrimaryMapCanvas() !== null;
  if (cachedProjectionSource) {
    dbgProjectionSource({
      root: rootHint,
      source: 'none',
      cached: false,
      canvasFound,
      reason: `cache invalidated: ${reason}`,
    });
  }
  cachedProjectionSource = null;
  lastSelectedViewportIndex = -1;
}

/**
 * Ordered discovery roots: real map first, `#main-window` only if none of the map roots exist.
 */
function getOrderedDiscoveryRoots(): { el: Element; label: DiscoveryRootLabel }[] {
  const out: { el: Element; label: DiscoveryRootLabel }[] = [];
  const mapById = document.getElementById('map');
  if (mapById) out.push({ el: mapById, label: '#map' });
  const mlMap = document.querySelector('.maplibregl-map');
  if (mlMap) out.push({ el: mlMap, label: '.maplibregl-map' });
  const mlCc = document.querySelector('.maplibregl-canvas-container');
  if (mlCc) out.push({ el: mlCc, label: '.maplibregl-canvas-container' });
  if (out.length === 0) {
    const mw = document.getElementById('main-window');
    if (mw) out.push({ el: mw, label: '#main-window' });
  }
  return out;
}

function findPrimaryMapCanvas(): HTMLCanvasElement | null {
  for (const { el } of getOrderedDiscoveryRoots()) {
    const prefer = el.querySelector('canvas.maplibregl-canvas');
    if (prefer instanceof HTMLCanvasElement) return prefer;
    const mapbox = el.querySelector('.mapboxgl-canvas');
    if (mapbox instanceof HTMLCanvasElement) return mapbox;
    const any = el.querySelector('canvas');
    if (any instanceof HTMLCanvasElement) return any;
  }
  return null;
}

/**
 * MapLibre canvas may sit under `.maplibregl-canvas-container` while `mapRoot` is `#map`, or React may
 * reorder wrappers briefly. Prefer strict `contains`, then same map subtree heuristics (not arbitrary DOM).
 */
function isMapCanvasUnderDiscoveryHierarchy(mapRoot: Element, canvas: HTMLCanvasElement | null): boolean {
  if (!canvas || !document.documentElement.contains(canvas)) return false;
  if (mapRoot.contains(canvas)) return true;
  const ml = canvas.closest('.maplibregl-map');
  if (ml && (mapRoot === ml || mapRoot.contains(ml) || ml.contains(mapRoot))) return true;
  const cc = canvas.closest('.maplibregl-canvas-container');
  if (cc && (mapRoot === cc || mapRoot.contains(cc) || cc.contains(mapRoot))) return true;
  const mapHost = document.getElementById('map');
  if (mapHost?.contains(canvas) && mapHost.contains(mapRoot)) return true;
  for (const { el } of getOrderedDiscoveryRoots()) {
    if (el.contains(canvas) && el.contains(mapRoot)) return true;
  }
  return false;
}

function pickMapRootForCanvas(canvas: HTMLCanvasElement): { el: Element; label: DiscoveryRootLabel } | null {
  for (const pair of getOrderedDiscoveryRoots()) {
    if (pair.el.contains(canvas)) return pair;
  }
  const ml = canvas.closest('.maplibregl-map');
  if (ml) return { el: ml, label: '.maplibregl-map' };
  const mw = document.getElementById('main-window');
  if (mw?.contains(canvas)) return { el: mw, label: '#main-window' };
  return null;
}

function logThrottled(kind: string, detail: Record<string, unknown>, minMs: number): void {
  if (!WBP_BRIDGE_SOURCE_DEBUG && !WBP_OVERLAY_DEV_DEBUG) return;
  const sig = `${kind}|${JSON.stringify(detail)}`;
  const now = Date.now();
  if (now - lastStructuredBridgeLogAt < minMs && sig === lastStructuredBridgeLogSig) return;
  lastStructuredBridgeLogAt = now;
  lastStructuredBridgeLogSig = sig.slice(0, 280);
  console.log(`[WBP bridge ${kind}]`, detail);
}

function noteMapCanvasMaybeChanged(): void {
  const el = findPrimaryMapCanvas();
  if (el === lastTrackedMapCanvas) return;

  if (cachedProjectionSource?.kind === 'maplibre') {
    try {
      const c = cachedProjectionSource.map.getCanvas();
      if (el != null && c === el) {
        lastTrackedMapCanvas = el;
        return;
      }
    } catch {
      /* fall through to invalidate */
    }
  } else if (cachedProjectionSource?.kind === 'deck') {
    if (el != null && cachedProjectionSource.canvas === el) {
      lastTrackedMapCanvas = el;
      return;
    }
  }

  lastTrackedMapCanvas = el;
  const roots = getOrderedDiscoveryRoots();
  const hint = roots[0]?.label ?? '#main-window';
  invalidateProjectionCache('primary map canvas node replaced or removed', hint);
}

interface MapLibreLike {
  project: (lnglat: [number, number] | { lng: number; lat: number }) => { x: number; y: number };
  unproject: (pt: [number, number]) => { lng: number; lat: number };
  getContainer: () => HTMLElement;
  getCanvas: () => HTMLCanvasElement;
  getCenter: () => { lng: number; lat: number };
  getZoom: () => number;
  getPitch?: () => number;
  getBearing?: () => number;
}

function isMapLibreLike(o: unknown): o is MapLibreLike {
  if (!o || typeof o !== 'object') return false;
  const m = o as Record<string, unknown>;
  return (
    typeof m.project === 'function' &&
    typeof m.unproject === 'function' &&
    typeof m.getContainer === 'function' &&
    typeof m.getCanvas === 'function' &&
    typeof m.getCenter === 'function' &&
    typeof m.getZoom === 'function'
  );
}

/**
 * Common mount-point keys for Mapbox GL / MapLibre on DOM nodes (duck-type only when methods match).
 */
const MAPLIBRE_EXTRA_KEYS = [
  '_map',
  'map',
  '__map',
  '__MAP',
  '_mapboxMap',
  'mapboxMap',
  'glMap',
  '_glMap',
  'mapInstance',
  'maplibreglMap',
  'mapbox',
  '_mapbox',
  'maplibreMap',
  'instance',
] as const;

const MAX_SYMBOL_PROPS_PER_ELEMENT = 28;

function probeElementForMapLibreInstance(el: Element): MapLibreLike | null {
  for (const key of MAPLIBRE_EXTRA_KEYS) {
    try {
      const v = (el as unknown as Record<string, unknown>)[key];
      if (isMapLibreLike(v)) return v;
    } catch {
      /* ignore */
    }
  }
  try {
    for (const k of Object.keys(el as unknown as object)) {
      if (k.startsWith('__react') || k.startsWith('_react')) continue;
      const v = (el as unknown as Record<string, unknown>)[k];
      if (isMapLibreLike(v)) return v;
    }
  } catch {
    /* ignore */
  }
  try {
    const syms = Object.getOwnPropertySymbols(el);
    const n = Math.min(syms.length, MAX_SYMBOL_PROPS_PER_ELEMENT);
    const rec = el as unknown as Record<PropertyKey, unknown>;
    for (let i = 0; i < n; i++) {
      try {
        const v = rec[syms[i]!];
        if (isMapLibreLike(v)) return v;
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

function extractMapLibreFromElement(el: Element): MapLibreLike | null {
  return probeElementForMapLibreInstance(el);
}

/** Walk from the map canvas up; WarEra sometimes only exposes the map on an ancestor. */
function extractMapLibreAlongCanvasAncestors(start: HTMLCanvasElement): MapLibreLike | null {
  let cur: Element | null = start;
  for (let d = 0; d < 16 && cur; d++, cur = cur.parentElement) {
    const hit = probeElementForMapLibreInstance(cur);
    if (hit) return hit;
  }
  return null;
}

function discoverMapLibreFromPrimaryCanvas(): {
  map: MapLibreLike;
  mapRoot: Element;
  discoveryRootLabel: DiscoveryRootLabel;
} | null {
  const primary = findPrimaryMapCanvas();
  if (!primary) return null;
  const m = extractMapLibreAlongCanvasAncestors(primary);
  if (!m) return null;
  let c: HTMLCanvasElement;
  try {
    c = m.getCanvas();
  } catch {
    return null;
  }
  if (!document.documentElement.contains(c)) return null;
  const rootPick = pickMapRootForCanvas(c);
  if (!rootPick) return null;
  if (!isMapCanvasUnderDiscoveryHierarchy(rootPick.el, c)) return null;
  return { map: m, mapRoot: rootPick.el, discoveryRootLabel: rootPick.label };
}

function findMapLibreUnderRoot(
  root: Element,
  label: DiscoveryRootLabel,
): { map: MapLibreLike; mapRoot: Element; discoveryRootLabel: DiscoveryRootLabel } | null {
  const candidates = new Set<Element>();
  candidates.add(root);
  try {
    const primaryCanvas = root.querySelector('canvas.maplibregl-canvas');
    if (primaryCanvas) {
      const wrap = primaryCanvas.closest('.maplibregl-map');
      if (wrap && root.contains(wrap)) candidates.add(wrap);
    }
    root
      .querySelectorAll(
        '.maplibregl-map, .maplibregl-canvas-container, canvas.maplibregl-canvas, .mapboxgl-map, .mapboxgl-canvas-container, canvas',
      )
      .forEach((n) => candidates.add(n));
  } catch {
    /* ignore */
  }
  for (let d = 0, cur: Element | null = root; d < 8 && cur; d++, cur = cur.parentElement) {
    candidates.add(cur);
  }

  for (const el of candidates) {
    const m = extractMapLibreFromElement(el);
    if (!m) continue;
    try {
      const c = m.getCanvas();
      if (!document.documentElement.contains(c)) continue;
      if (!isMapCanvasUnderDiscoveryHierarchy(root, c)) continue;
      return { map: m, mapRoot: root, discoveryRootLabel: label };
    } catch {
      /* ignore */
    }
  }

  const queue: Element[] = [root];
  for (let i = 0; i < queue.length && i < 120; i++) {
    const el = queue[i]!;
    const m = extractMapLibreFromElement(el);
    if (m) {
      try {
        const c = m.getCanvas();
        if (document.documentElement.contains(c) && isMapCanvasUnderDiscoveryHierarchy(root, c)) {
          return { map: m, mapRoot: root, discoveryRootLabel: label };
        }
      } catch {
        /* ignore */
      }
    }
    for (const ch of el.children) {
      if (queue.length < 120) queue.push(ch);
    }
  }

  return null;
}

function discoverMapLibreOrdered(): { map: MapLibreLike; mapRoot: Element; discoveryRootLabel: DiscoveryRootLabel } | null {
  for (const { el, label } of getOrderedDiscoveryRoots()) {
    const got = findMapLibreUnderRoot(el, label);
    if (got) return got;
  }
  return discoverMapLibreFromPrimaryCanvas();
}

function isDeckLikeWithViewports(v: unknown): boolean {
  if (!v || typeof v !== 'object') return false;
  const vm = (v as { viewManager?: { getViewports?: () => unknown[] } }).viewManager;
  return !!(vm && typeof vm.getViewports === 'function');
}

function findDeckOnCanvas(canvas: HTMLCanvasElement): unknown {
  const rec = canvas as unknown as Record<PropertyKey, unknown>;
  for (const k of Object.keys(canvas) as string[]) {
    try {
      const v = rec[k];
      if (isDeckLikeWithViewports(v)) return v;
    } catch {
      /* ignore */
    }
  }
  try {
    const syms = Object.getOwnPropertySymbols(canvas);
    const n = Math.min(syms.length, MAX_SYMBOL_PROPS_PER_ELEMENT);
    for (let i = 0; i < n; i++) {
      try {
        const v = rec[syms[i]!];
        if (isDeckLikeWithViewports(v)) return v;
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

type DeckViewport = {
  width: number;
  height: number;
  longitude: number;
  latitude: number;
  zoom: number;
  pitch?: number;
  bearing?: number;
  id?: string;
  project: (pt: number[]) => number[];
  unproject: (pt: number[]) => number[];
};

function scoreViewport(vp: DeckViewport, canvas: HTMLCanvasElement, br: DOMRect): number {
  let score = 0;
  const cw = Math.max(1, canvas.width);
  const ch = Math.max(1, canvas.height);
  const vw = Number(vp.width);
  const vh = Number(vp.height);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw < 1 || vh < 1) return -Infinity;

  const dw = Math.abs(vw - cw);
  const dh = Math.abs(vh - ch);
  if (dw <= 2 && dh <= 2) score += 120;
  else if (dw <= cw * 0.08 && dh <= ch * 0.08) score += 70;
  else if (dw <= cw * 0.2 && dh <= ch * 0.2) score += 35;

  const arVp = vw / vh;
  const arCss = br.width / Math.max(br.height, 1e-6);
  const arDiff = Math.abs(arVp - arCss);
  score += Math.max(0, 25 - arDiff * 20);

  score += Math.log1p(vw * vh) * 0.02;

  const id = vp.id != null ? String(vp.id).toLowerCase() : '';
  if (id === 'mapbox' || id === 'map' || id.includes('map')) score += 40;

  return score;
}

function selectActiveViewport(
  vps: unknown[],
  canvas: HTMLCanvasElement,
  br: DOMRect,
): { vp: DeckViewport; index: number } | null {
  const candidates: {
    index: number;
    vp: DeckViewport;
    score: number;
    summary: Record<string, unknown>;
  }[] = [];

  for (let i = 0; i < vps.length; i++) {
    const raw = vps[i] as DeckViewport | null;
    if (!raw || typeof raw.project !== 'function' || typeof raw.unproject !== 'function') continue;
    const vp = raw as DeckViewport;
    const score = scoreViewport(vp, canvas, br);
    if (!Number.isFinite(score)) continue;
    candidates.push({
      index: i,
      vp,
      score,
      summary: {
        index: i,
        id: vp.id ?? null,
        width: vp.width,
        height: vp.height,
        score,
        longitude: vp.longitude,
        latitude: vp.latitude,
        zoom: vp.zoom,
      },
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => b.score - a.score);
  let best = candidates[0]!;
  const prev = candidates.find((c) => c.index === lastSelectedViewportIndex);
  if (prev && prev.score >= best.score - 18) {
    best = prev;
  } else {
    lastSelectedViewportIndex = best.index;
  }

  if (WBP_BRIDGE_VIEWPORT_DEBUG && best.index !== lastViewportDebugLoggedIndex) {
    lastViewportDebugLoggedIndex = best.index;
    console.log('[WBP viewport candidates]', candidates.map((c) => c.summary));
    console.log('[WBP viewport selected]', { index: best.index, id: best.vp.id ?? null, score: best.score });
  }

  return { vp: best.vp, index: best.index };
}

type DeckResolved = {
  deck: unknown;
  canvas: HTMLCanvasElement;
  vp: DeckViewport;
  br: DOMRect;
  activeViewportIndex: number;
  mapRoot: Element;
  discoveryRootLabel: DiscoveryRootLabel;
};

function tryResolveDeckFromCanvas(
  canvas: HTMLCanvasElement,
  mapRoot: Element,
  label: DiscoveryRootLabel,
): DeckResolved | null {
  const deck = findDeckOnCanvas(canvas);
  if (!deck) return null;
  const vm = (deck as { viewManager: { getViewports: () => unknown[] } }).viewManager;
  const vps = vm.getViewports();
  if (!vps || vps.length === 0) return null;
  const br = canvas.getBoundingClientRect();
  const sel = selectActiveViewport(vps, canvas, br);
  if (!sel) return null;
  return {
    deck,
    canvas,
    vp: sel.vp,
    br,
    activeViewportIndex: sel.index,
    mapRoot,
    discoveryRootLabel: label,
  };
}

function discoverDeckOrdered(): DeckResolved | null {
  for (const { el, label } of getOrderedDiscoveryRoots()) {
    const canvases = el.querySelectorAll('canvas');
    for (const c of canvases) {
      if (!(c instanceof HTMLCanvasElement)) continue;
      const got = tryResolveDeckFromCanvas(c, el, label);
      if (got) return got;
    }
  }
  return null;
}

function validateCachedMapLibre(map: MapLibreLike, mapRoot: Element): boolean {
  try {
    if (!mapRoot.isConnected) return false;
    const canvas = map.getCanvas();
    if (!canvas || !document.documentElement.contains(canvas)) return false;
    if (!isMapCanvasUnderDiscoveryHierarchy(mapRoot, canvas)) return false;
    if (typeof map.project !== 'function' || typeof map.unproject !== 'function') return false;
    return true;
  } catch {
    return false;
  }
}

function validateCachedDeck(
  deck: unknown,
  canvas: HTMLCanvasElement,
  mapRoot: Element,
  discoveryRootLabel: DiscoveryRootLabel,
): DeckResolved | null {
  if (!mapRoot.isConnected) return null;
  if (!document.documentElement.contains(canvas)) return null;
  if (!isMapCanvasUnderDiscoveryHierarchy(mapRoot, canvas)) return null;
  const still = findDeckOnCanvas(canvas);
  if (still !== deck) return null;
  return tryResolveDeckFromCanvas(canvas, mapRoot, discoveryRootLabel);
}

type LiveProjection =
  | {
      kind: 'maplibre';
      map: MapLibreLike;
      canvas: HTMLCanvasElement;
      br: DOMRect;
      mapRoot: Element;
      discoveryRootLabel: DiscoveryRootLabel;
    }
  | {
      kind: 'deck';
      deck: unknown;
      canvas: HTMLCanvasElement;
      vp: DeckViewport;
      br: DOMRect;
      activeViewportIndex: number;
      mapRoot: Element;
      discoveryRootLabel: DiscoveryRootLabel;
    };

function anyDeckLikeUnderDiscoveryRoots(): boolean {
  for (const { el } of getOrderedDiscoveryRoots()) {
    for (const c of el.querySelectorAll('canvas')) {
      if (c instanceof HTMLCanvasElement && findDeckOnCanvas(c)) return true;
    }
  }
  return false;
}

function countMapLibreProbeHitsPerRoot(): { label: DiscoveryRootLabel; probeHits: number; nodesScanned: number }[] {
  const rows: { label: DiscoveryRootLabel; probeHits: number; nodesScanned: number }[] = [];
  for (const { el, label } of getOrderedDiscoveryRoots()) {
    let probeHits = 0;
    let nodesScanned = 0;
    try {
      const nodes = el.querySelectorAll(
        '.maplibregl-map, .maplibregl-canvas-container, canvas.maplibregl-canvas, .mapboxgl-map, canvas',
      );
      const max = Math.min(nodes.length, 48);
      nodesScanned = max;
      for (let i = 0; i < max; i++) {
        if (probeElementForMapLibreInstance(nodes[i]!)) probeHits++;
      }
    } catch {
      /* ignore */
    }
    rows.push({ label, probeHits, nodesScanned });
  }
  return rows;
}

function explainCachedMapLibreInvalid(map: MapLibreLike, mapRoot: Element): Record<string, unknown> {
  try {
    if (!mapRoot.isConnected) return { why: 'mapRoot disconnected' };
    const canvas = map.getCanvas();
    if (!canvas) return { why: 'getCanvas() null' };
    if (!document.documentElement.contains(canvas)) return { why: 'canvas not in document' };
    const strict = mapRoot.contains(canvas);
    const relaxed = isMapCanvasUnderDiscoveryHierarchy(mapRoot, canvas);
    if (!relaxed) return { why: 'canvas outside discovery hierarchy', strictContains: strict, relaxedOk: relaxed };
    if (typeof map.project !== 'function') return { why: 'missing project' };
    return { why: 'unknown validate path' };
  } catch (e) {
    return { why: 'exception', error: String(e) };
  }
}

function explainCachedDeckInvalid(
  deck: unknown,
  canvas: HTMLCanvasElement,
  mapRoot: Element,
): Record<string, unknown> {
  try {
    if (!mapRoot.isConnected) return { why: 'mapRoot disconnected' };
    if (!document.documentElement.contains(canvas)) return { why: 'canvas not in document' };
    const relaxed = isMapCanvasUnderDiscoveryHierarchy(mapRoot, canvas);
    if (!relaxed) return { why: 'canvas outside hierarchy', strictContains: mapRoot.contains(canvas) };
    const still = findDeckOnCanvas(canvas);
    if (still !== deck) return { why: 'deck instance on canvas changed', stillFound: !!still };
    return { why: 'tryResolveDeckFromCanvas returned null (viewport?)' };
  } catch (e) {
    return { why: 'exception', error: String(e) };
  }
}

/** Throttled structured diagnostics when discovery finds no MapLibre and no deck viewport. */
function logResolveLiveFailureStructured(reason: string): void {
  if (!WBP_BRIDGE_SOURCE_DEBUG && !WBP_OVERLAY_DEV_DEBUG) return;
  const primary = findPrimaryMapCanvas();
  const deckAny = anyDeckLikeUnderDiscoveryRoots();
  const sig = `${reason}|${primary ? '1' : '0'}|${deckAny ? 'd' : 'n'}`;
  const now = Date.now();
  if (sig === lastResolveFailureSig && now - lastResolveFailureDiagAt < 2000) return;
  lastResolveFailureSig = sig;
  lastResolveFailureDiagAt = now;
  const maplibreCanvas = document.querySelector('canvas.maplibregl-canvas');
  const w = window as unknown as Record<string, unknown>;
  const deck = w.deck as { Deck?: unknown } | undefined;
  console.log('[WBP resolveLiveProjection failed]', {
    reason,
    discoveryRootLabels: getOrderedDiscoveryRoots().map((r) => r.label),
    hasMapId: !!document.getElementById('map'),
    hasMaplibreMapClass: !!document.querySelector('.maplibregl-map'),
    hasMaplibreglCanvasContainer: !!document.querySelector('.maplibregl-canvas-container'),
    hasMaplibreglCanvasSelector: !!maplibreCanvas,
    primaryCanvasFound: !!primary,
    deckLikeObjectOnSomeCanvas: deckAny,
    cachedProjectionSourceKind: cachedProjectionSource?.kind ?? null,
    mapLibreProbeHitsPerRoot: countMapLibreProbeHitsPerRoot(),
    maplibreglOnWindow: !!w.maplibregl,
    mapboxglOnWindow: !!w.mapboxgl,
    deckNamespaceOnWindow: !!w.deck,
    deckDeckCtor: typeof deck?.Deck === 'function',
    willTryDomLiveReconstructionNext: true,
  });
}

function buildPayloadFromLiveProjection(
  live: LiveProjection,
  strategy: WbpViewportSourceStrategy,
): WareraViewportPayload {
  if (live.kind === 'maplibre') {
    const { map, canvas, br } = live;
    const c = map.getCenter();
    const zoom = map.getZoom();
    const pitch = typeof map.getPitch === 'function' ? map.getPitch() : 0;
    const bearing = typeof map.getBearing === 'function' ? map.getBearing() : 0;
    return {
      width: canvas.width,
      height: canvas.height,
      longitude: c.lng,
      latitude: c.lat,
      zoom,
      pitch: Number.isFinite(pitch) ? pitch : 0,
      bearing: Number.isFinite(bearing) ? bearing : 0,
      canvasLeft: br.left,
      canvasTop: br.top,
      canvasWidth: br.width,
      canvasHeight: br.height,
      bufferWidth: canvas.width,
      bufferHeight: canvas.height,
      activeViewportIndex: -1,
      liveProjectionSource: 'maplibre',
      sourceStrategy: strategy,
    };
  }

  const { vp, canvas, br, activeViewportIndex } = live;
  return {
    width: vp.width,
    height: vp.height,
    longitude: vp.longitude,
    latitude: vp.latitude,
    zoom: vp.zoom,
    pitch: Number.isFinite(vp.pitch) ? (vp.pitch as number) : 0,
    bearing: Number.isFinite(vp.bearing) ? (vp.bearing as number) : 0,
    canvasLeft: br.left,
    canvasTop: br.top,
    canvasWidth: br.width,
    canvasHeight: br.height,
    bufferWidth: canvas.width,
    bufferHeight: canvas.height,
    activeViewportIndex,
    liveProjectionSource: 'deck',
    sourceStrategy: strategy,
  };
}

/**
 * Source ladder: hooked map → cached/discovered map → hooked deck → cached/discovered deck → (readPayload adds DOM).
 */
function resolveLiveProjectionWithStrategy(): { live: LiveProjection; strategy: WbpViewportSourceStrategy } | null {
  patchConstructorsLazy();

  const hookedMap = tryHookedMapLive();
  if (hookedMap && hookedMapRef) {
    cachedProjectionSource = {
      kind: 'maplibre',
      map: hookedMapRef,
      mapRoot: hookedMap.mapRoot,
      discoveryRootLabel: hookedMap.discoveryRootLabel,
      acquisition: 'hook',
    };
    return { live: hookedMap, strategy: 'hooked-live-map-instance' };
  }

  if (cachedProjectionSource?.kind === 'maplibre') {
    const { map, mapRoot, discoveryRootLabel, acquisition } = cachedProjectionSource;
    if (validateCachedMapLibre(map, mapRoot)) {
      const canvas = map.getCanvas();
      const br = canvas.getBoundingClientRect();
      return {
        live: { kind: 'maplibre', map, canvas, br, mapRoot, discoveryRootLabel },
        strategy: mapStrategyFromAcquisition('maplibre', acquisition),
      };
    }
    logThrottled(
      'cache-reject',
      { kind: 'maplibre', discoveryRootLabel, ...explainCachedMapLibreInvalid(map, mapRoot) },
      900,
    );
    invalidateProjectionCache('cached MapLibre invalid', discoveryRootLabel);
  }

  const ml = discoverMapLibreOrdered();
  if (ml) {
    cachedProjectionSource = {
      kind: 'maplibre',
      map: ml.map,
      mapRoot: ml.mapRoot,
      discoveryRootLabel: ml.discoveryRootLabel,
      acquisition: 'discover',
    };
    const canvas = ml.map.getCanvas();
    dbgProjectionSource({
      root: ml.discoveryRootLabel,
      source: 'maplibre-live',
      cached: false,
      canvasFound: true,
      reason: 'fresh discovery: MapLibre under map DOM root',
    });
    return {
      live: {
        kind: 'maplibre',
        map: ml.map,
        canvas,
        br: canvas.getBoundingClientRect(),
        mapRoot: ml.mapRoot,
        discoveryRootLabel: ml.discoveryRootLabel,
      },
      strategy: 'discovered-live-map-instance',
    };
  }

  const hd = tryHookedDeckResolved();
  if (hd) {
    cachedProjectionSource = {
      kind: 'deck',
      deck: hd.deck,
      canvas: hd.canvas,
      mapRoot: hd.mapRoot,
      discoveryRootLabel: hd.discoveryRootLabel,
      acquisition: 'hook',
    };
    dbgProjectionSource({
      root: hd.discoveryRootLabel,
      source: 'deck-live',
      cached: false,
      canvasFound: true,
      reason: 'hooked deck.gl instance',
    });
    return {
      live: {
        kind: 'deck',
        deck: hd.deck,
        canvas: hd.canvas,
        vp: hd.vp,
        br: hd.br,
        activeViewportIndex: hd.activeViewportIndex,
        mapRoot: hd.mapRoot,
        discoveryRootLabel: hd.discoveryRootLabel,
      },
      strategy: 'hooked-live-deck-viewport',
    };
  }

  if (cachedProjectionSource?.kind === 'deck') {
    const refreshed = validateCachedDeck(
      cachedProjectionSource.deck,
      cachedProjectionSource.canvas,
      cachedProjectionSource.mapRoot,
      cachedProjectionSource.discoveryRootLabel,
    );
    if (refreshed) {
      const { acquisition } = cachedProjectionSource;
      return {
        live: {
          kind: 'deck',
          deck: refreshed.deck,
          canvas: refreshed.canvas,
          vp: refreshed.vp,
          br: refreshed.br,
          activeViewportIndex: refreshed.activeViewportIndex,
          mapRoot: refreshed.mapRoot,
          discoveryRootLabel: refreshed.discoveryRootLabel,
        },
        strategy: mapStrategyFromAcquisition('deck', acquisition),
      };
    }
    logThrottled(
      'cache-reject',
      {
        kind: 'deck',
        discoveryRootLabel: cachedProjectionSource.discoveryRootLabel,
        ...explainCachedDeckInvalid(
          cachedProjectionSource.deck,
          cachedProjectionSource.canvas,
          cachedProjectionSource.mapRoot,
        ),
      },
      900,
    );
    invalidateProjectionCache('cached deck invalid', cachedProjectionSource.discoveryRootLabel);
  }

  const dk = discoverDeckOrdered();
  if (dk) {
    cachedProjectionSource = {
      kind: 'deck',
      deck: dk.deck,
      canvas: dk.canvas,
      mapRoot: dk.mapRoot,
      discoveryRootLabel: dk.discoveryRootLabel,
      acquisition: 'discover',
    };
    dbgProjectionSource({
      root: dk.discoveryRootLabel,
      source: 'deck-live',
      cached: false,
      canvasFound: true,
      reason: 'fresh discovery: deck.gl canvas under map DOM root',
    });
    return {
      live: {
        kind: 'deck',
        deck: dk.deck,
        canvas: dk.canvas,
        vp: dk.vp,
        br: dk.br,
        activeViewportIndex: dk.activeViewportIndex,
        mapRoot: dk.mapRoot,
        discoveryRootLabel: dk.discoveryRootLabel,
      },
      strategy: 'discovered-live-deck-viewport',
    };
  }

  const roots = getOrderedDiscoveryRoots();
  dbgProjectionSource({
    root: roots[0]?.label ?? '#main-window',
    source: 'none',
    cached: false,
    canvasFound: findPrimaryMapCanvas() !== null,
    reason: 'no MapLibre map and no deck viewport under discovery roots',
  });
  logResolveLiveFailureStructured('no MapLibre map and no deck viewport under discovery roots');
  return null;
}

function readPayload(): WareraViewportPayload | null {
  maybeLogRuntimeLadderState();

  const resolved = resolveLiveProjectionWithStrategy();
  if (resolved) {
    return buildPayloadFromLiveProjection(resolved.live, resolved.strategy);
  }

  const hint = getThrottledWindowCameraHint();
  const { payload, diag } = buildDomLiveViewportPayload(document, { windowCameraHint: hint });
  if (payload && (WBP_BRIDGE_SOURCE_DEBUG || WBP_OVERLAY_DEV_DEBUG)) {
    const now = Date.now();
    if (now - lastDomLiveEmitLogAt > 2500) {
      lastDomLiveEmitLogAt = now;
      console.log('[WBP bridge dom-live-viewport]', {
        sourceStrategy: payload.sourceStrategy,
        cameraFieldsAvailable: diag.cameraFieldsAvailable,
        cameraFieldsMissing: diag.cameraFieldsMissing,
        canvasCss: { w: payload.canvasWidth, h: payload.canvasHeight },
      });
    }
  }
  return payload;
}

function mapLibreProjectToScreen(map: MapLibreLike, lng: number, lat: number): { x: number; y: number } {
  let pt: { x: number; y: number };
  try {
    pt = map.project([lng, lat]);
  } catch {
    pt = map.project({ lng, lat });
  }
  const rect = map.getContainer().getBoundingClientRect();
  return { x: rect.left + pt.x, y: rect.top + pt.y };
}

function mapLibreUnprojectClient(map: MapLibreLike, clientX: number, clientY: number): { lng: number; lat: number } {
  const rect = map.getContainer().getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  const ll = map.unproject([x, y]);
  return { lng: ll.lng, lat: ll.lat };
}

type BridgeProjectionOps =
  | { mode: 'maplibre'; live: LiveProjection & { kind: 'maplibre' }; strategy: WbpViewportSourceStrategy }
  | { mode: 'deck'; live: LiveProjection & { kind: 'deck' }; strategy: WbpViewportSourceStrategy }
  | { mode: 'dom'; payload: WareraViewportPayload };

function resolveProjectionForBridgeOps(): BridgeProjectionOps | null {
  patchConstructorsLazy();
  const resolved = resolveLiveProjectionWithStrategy();
  if (resolved) {
    if (resolved.live.kind === 'maplibre') {
      return { mode: 'maplibre', live: resolved.live, strategy: resolved.strategy };
    }
    return { mode: 'deck', live: resolved.live, strategy: resolved.strategy };
  }
  const hint = getThrottledWindowCameraHint();
  const { payload } = buildDomLiveViewportPayload(document, { windowCameraHint: hint });
  if (!payload) return null;
  return { mode: 'dom', payload };
}

function handleProjectionRequest(ev: MessageEvent): void {
  if (ev.source !== window) return;
  const d = ev.data as {
    source?: string;
    id?: string;
    op?: string;
    clientX?: number;
    clientY?: number;
    batch?: [number, number][];
  };
  if (!d || d.source !== WBP_PROJ_REQ_SOURCE || typeof d.id !== 'string') return;

  try {
    const active = resolveProjectionForBridgeOps();
    if (!active) {
      window.postMessage(
        { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'no live projection source' },
        '*',
      );
      return;
    }

    if (!projReadyLogged) {
      projReadyLogged = true;
      if (WBP_OVERLAY_DEV_DEBUG) {
        console.log('[WBP bridge projection ready]', {
          mode: active.mode,
          sourceStrategy: active.mode === 'dom' ? active.payload.sourceStrategy : active.strategy,
          discoveryRoot: active.mode !== 'dom' ? active.live.discoveryRootLabel : 'dom-live',
        });
      }
    }

    if (active.mode === 'dom') {
      const pl = active.payload;
      const vp = webMercatorViewportFromPayload(pl);
      if (d.op === 'unproject') {
        const cx = d.clientX;
        const cy = d.clientY;
        if (typeof cx !== 'number' || typeof cy !== 'number') {
          window.postMessage(
            { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'bad unproject coords' },
            '*',
          );
          return;
        }
        const vx = cx - pl.canvasLeft;
        const vy = cy - pl.canvasTop;
        const [lng, lat] = vp.unproject([vx, vy]);
        window.postMessage({ source: WBP_PROJ_RES_SOURCE, id: d.id, ok: true, lng, lat }, '*');
        return;
      }
      if (d.op === 'projectBatch') {
        const batch = d.batch;
        if (!Array.isArray(batch)) {
          window.postMessage(
            { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'bad batch' },
            '*',
          );
          return;
        }
        const out: { x: number; y: number }[] = [];
        for (const pair of batch) {
          if (!Array.isArray(pair) || pair.length < 2) {
            window.postMessage(
              { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'bad batch point' },
              '*',
            );
            return;
          }
          const lng = Number(pair[0]);
          const lat = Number(pair[1]);
          let pxy: number[];
          try {
            pxy = vp.project([lng, lat, 0]);
          } catch {
            pxy = vp.project([lng, lat]);
          }
          out.push({ x: pl.canvasLeft + pxy[0]!, y: pl.canvasTop + pxy[1]! });
        }
        window.postMessage({ source: WBP_PROJ_RES_SOURCE, id: d.id, ok: true, batch: out }, '*');
        return;
      }
      window.postMessage(
        { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'unknown op' },
        '*',
      );
      return;
    }

    const live = active.live;
    if (live.kind === 'maplibre') {
      const { map } = live;
      if (d.op === 'unproject') {
        const cx = d.clientX;
        const cy = d.clientY;
        if (typeof cx !== 'number' || typeof cy !== 'number') {
          window.postMessage(
            { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'bad unproject coords' },
            '*',
          );
          return;
        }
        const { lng, lat } = mapLibreUnprojectClient(map, cx, cy);
        window.postMessage({ source: WBP_PROJ_RES_SOURCE, id: d.id, ok: true, lng, lat }, '*');
        return;
      }
      if (d.op === 'projectBatch') {
        const batch = d.batch;
        if (!Array.isArray(batch)) {
          window.postMessage(
            { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'bad batch' },
            '*',
          );
          return;
        }
        const out: { x: number; y: number }[] = [];
        for (const pair of batch) {
          if (!Array.isArray(pair) || pair.length < 2) {
            window.postMessage(
              { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'bad batch point' },
              '*',
            );
            return;
          }
          const lng = Number(pair[0]);
          const lat = Number(pair[1]);
          out.push(mapLibreProjectToScreen(map, lng, lat));
        }
        window.postMessage({ source: WBP_PROJ_RES_SOURCE, id: d.id, ok: true, batch: out }, '*');
        return;
      }
      window.postMessage(
        { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'unknown op' },
        '*',
      );
      return;
    }

    const { vp, br } = live;
    if (d.op === 'unproject') {
      const cx = d.clientX;
      const cy = d.clientY;
      if (typeof cx !== 'number' || typeof cy !== 'number') {
        window.postMessage(
          { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'bad unproject coords' },
          '*',
        );
        return;
      }
      const vx = cx - br.left;
      const vy = cy - br.top;
      let u: number[];
      try {
        u = vp.unproject([vx, vy, 0]);
      } catch {
        u = vp.unproject([vx, vy]);
      }
      const lng = u[0];
      const lat = u[1];
      window.postMessage({ source: WBP_PROJ_RES_SOURCE, id: d.id, ok: true, lng, lat }, '*');
      return;
    }

    if (d.op === 'projectBatch') {
      const batch = d.batch;
      if (!Array.isArray(batch)) {
        window.postMessage(
          { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'bad batch' },
          '*',
        );
        return;
      }
      const out: { x: number; y: number }[] = [];
      for (const pair of batch) {
        if (!Array.isArray(pair) || pair.length < 2) {
          window.postMessage(
            { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'bad batch point' },
            '*',
          );
          return;
        }
        const lng = Number(pair[0]);
        const lat = Number(pair[1]);
        let p: number[];
        try {
          p = vp.project([lng, lat, 0]);
        } catch {
          p = vp.project([lng, lat]);
        }
        out.push({ x: br.left + p[0]!, y: br.top + p[1]! });
      }
      window.postMessage({ source: WBP_PROJ_RES_SOURCE, id: d.id, ok: true, batch: out }, '*');
      return;
    }

    window.postMessage(
      { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: 'unknown op' },
      '*',
    );
  } catch (e) {
    window.postMessage(
      { source: WBP_PROJ_RES_SOURCE, id: d.id, ok: false, error: String(e) },
      '*',
    );
  }
}

function emitViewport(): void {
  const now = Date.now();
  let payload: WareraViewportPayload | null = null;
  try {
    payload = readPayload();
  } catch {
    payload = null;
  }

  const readOk = payload !== null;

  if (readOk && payload) {
    lastGoodViewportPayload = payload;
    lastSuccessfulPayloadReadAt = now;
  }

  let emitPayload: WareraViewportPayload | null;
  let emitT: number;

  if (readOk && payload) {
    emitPayload = payload;
    emitT = now;
    if (WBP_BRIDGE_SOURCE_DEBUG || WBP_OVERLAY_DEV_DEBUG) {
      if (now - lastEmitReadOkLogAt > 2000) {
        lastEmitReadOkLogAt = now;
        console.log('[WBP bridge viewport emit]', {
          readPayloadOk: true,
          emitReason: 'read-ok',
          sourceStrategy: payload.sourceStrategy,
          liveProjectionSource: payload.liveProjectionSource,
        });
      }
    }
  } else if (lastGoodViewportPayload && now - lastSuccessfulPayloadReadAt < SOURCE_LOST_EXPIRY_MS) {
    emitPayload = lastGoodViewportPayload;
    /** Always refresh so content `liveUpdatedAt` stays within `LIVE_MATH_TTL_MS` during transient read failures. */
    emitT = now;
    const sinceSuccess = now - lastSuccessfulPayloadReadAt;
    if (WBP_BRIDGE_SOURCE_DEBUG || WBP_OVERLAY_DEV_DEBUG) {
      if (now - lastEmitReuseLogAt > 750) {
        lastEmitReuseLogAt = now;
        console.log('[WBP bridge viewport emit]', {
          readPayloadOk: false,
          emitReason: 'reuse-last-good-payload',
          sinceLastSuccessfulReadMs: sinceSuccess,
          refreshedTimestampForContent: true,
        });
      }
    }
  } else {
    emitPayload = null;
    emitT = now;
    const nullReason = !lastGoodViewportPayload ? 'no-prior-successful-payload' : 'source-lost-hard-expiry';
    if (WBP_BRIDGE_SOURCE_DEBUG || WBP_OVERLAY_DEV_DEBUG) {
      if (now - lastEmitNullLogAt > 750) {
        lastEmitNullLogAt = now;
        console.log('[WBP bridge viewport emit]', {
          readPayloadOk: false,
          emitReason: 'emit-null',
          nullReason,
          msSinceLastSuccessfulRead: lastSuccessfulPayloadReadAt ? now - lastSuccessfulPayloadReadAt : null,
        });
      }
    }
    lastGoodViewportPayload = null;
  }

  window.postMessage(
    {
      source: MSG_SOURCE,
      type: 'viewport',
      payload: emitPayload,
      t: emitT,
    },
    '*',
  );
}

function tick(): void {
  emitViewport();
  requestAnimationFrame(tick);
}

let mapCanvasResizeObs: ResizeObserver | null = null;
let lastObservedCanvas: HTMLCanvasElement | null = null;
const mapMutationObservers: MutationObserver[] = [];

function detachMapCanvasResizeObserver(): void {
  mapCanvasResizeObs?.disconnect();
  mapCanvasResizeObs = null;
  lastObservedCanvas = null;
}

function attachMapCanvasResizeObserver(): void {
  const el = findPrimaryMapCanvas();
  if (el === lastObservedCanvas && mapCanvasResizeObs) return;
  detachMapCanvasResizeObserver();
  if (!el || typeof ResizeObserver === 'undefined') return;
  lastObservedCanvas = el;
  mapCanvasResizeObs = new ResizeObserver(() => {
    emitViewport();
  });
  mapCanvasResizeObs.observe(el);
}

function attachMapMutationObservers(): void {
  for (const mo of mapMutationObservers) mo.disconnect();
  mapMutationObservers.length = 0;
  if (typeof MutationObserver === 'undefined') return;

  const targets: Element[] = getOrderedDiscoveryRoots().map((r) => r.el);

  const cb = (): void => {
    noteMapCanvasMaybeChanged();
    attachMapCanvasResizeObserver();
    emitViewport();
  };

  for (const t of targets) {
    const mo = new MutationObserver(cb);
    mo.observe(t, { childList: true, subtree: true });
    mapMutationObservers.push(mo);
  }
}

if (!window.__WBP_MAP_BRIDGE_ACTIVE) {
  window.__WBP_MAP_BRIDGE_ACTIVE = true;
  window.addEventListener('message', handleProjectionRequest);
  lastTrackedMapCanvas = findPrimaryMapCanvas();
  attachMapCanvasResizeObserver();
  attachMapMutationObservers();
  requestAnimationFrame(tick);
}
