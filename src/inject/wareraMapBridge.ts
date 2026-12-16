/**
 * Page-world bridge, injected into app.warera.io by the content script.
 *
 * Content scripts run in an isolated JavaScript world and cannot see the page's map objects. This script runs in
 * the page's own world, locates the live map and posts its camera to the content script whenever it changes.
 *
 * Discovery order:
 * 1. MapLibre instance held in React state (WarEra renders the map with react-map-gl).
 * 2. MapLibre instance stored as a property on the map's DOM elements.
 * 3. deck.gl instance stored on a canvas (camera is read from its active viewport).
 *
 * If none is found the bridge posts `null`; the overlay then waits instead of guessing a camera.
 */

import type { CameraMessage, MapCamera } from '@/map/camera';
import { BRIDGE_SOURCE, cameraKey, isCameraRequestMessage } from '@/map/camera';
import { log } from '@/util/log';

interface MapLike {
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  getPitch(): number;
  getBearing(): number;
  getPadding?(): { top: number; bottom: number; left: number; right: number };
  getVerticalFieldOfView?(): number;
  getContainer(): HTMLElement;
  project(lngLat: [number, number]): { x: number; y: number };
  on(type: string, fn: () => void): unknown;
  off(type: string, fn: () => void): unknown;
}

interface DeckViewportLike {
  id?: string;
  longitude: number;
  latitude: number;
  zoom: number;
  pitch?: number;
  bearing?: number;
  width: number;
  height: number;
}

interface DeckLike {
  viewManager: { getViewports(): DeckViewportLike[] };
}

type Source =
  | { kind: 'maplibre'; map: MapLike; detach: () => void }
  | { kind: 'deck'; deck: DeckLike; canvas: HTMLCanvasElement };

const MAP_ROOT_SELECTORS = ['#map', '.maplibregl-map', '.mapboxgl-map'];
/** Property names libraries commonly use to keep a map instance on a DOM node. */
const MAP_PROPERTY_NAMES = ['_map', 'map', '__map', 'mapInstance', 'maplibreMap', 'mapboxMap', 'glMap'];
const MAX_FIBER_DEPTH = 40;
const MAX_HOOKS_PER_FIBER = 40;
const CHECK_INTERVAL_MS = 1000;
const GLOBAL_HANDLE = '__wbpMapBridgeV2';

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null;
const fn = (v: unknown, name: string): boolean => isRecord(v) && typeof v[name] === 'function';

function isMapLike(v: unknown): v is MapLike {
  return ['getCenter', 'getZoom', 'getPitch', 'getBearing', 'getContainer', 'project', 'on', 'off'].every(
    (m) => fn(v, m),
  );
}

function isDeckLike(v: unknown): v is DeckLike {
  return isRecord(v) && fn(v.viewManager, 'getViewports');
}

function safeGet(obj: unknown, key: string): unknown {
  try {
    return isRecord(obj) ? obj[key] : undefined;
  } catch {
    return undefined;
  }
}

/** Values worth testing for a map/deck instance, starting from one React hook or component state value. */
function expandCandidates(value: unknown): unknown[] {
  const current = safeGet(value, 'current');
  const out = [value, current, safeGet(value, '_map'), safeGet(current, '_map'), safeGet(value, 'deck')];
  out.push(safeGet(current, 'deck'), safeGet(value, '_deck'));
  if (fn(current, 'getMap')) {
    try {
      out.push((current as { getMap(): unknown }).getMap());
    } catch {
      // A MapRef without a mounted map throws; ignore it.
    }
  }
  return out;
}

/** Walks a DOM element's React fiber and its ancestors' state looking for a value accepted by `test`. */
function findInReactTree<T>(el: Element, test: (v: unknown) => v is T): T | null {
  const fiberKey = Object.keys(el).find(
    (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
  );
  let fiber = fiberKey ? (el as unknown as Rec)[fiberKey] : null;
  for (let depth = 0; isRecord(fiber) && depth < MAX_FIBER_DEPTH; depth++, fiber = fiber.return) {
    const state = fiber.memoizedState;
    if (isRecord(state) && 'next' in state) {
      // Function component: a linked list of hooks.
      let hook: unknown = state;
      for (let i = 0; isRecord(hook) && i < MAX_HOOKS_PER_FIBER; i++, hook = hook.next) {
        const hit = expandCandidates(hook.memoizedState).find(test);
        if (hit) return hit;
      }
    } else {
      const hit = expandCandidates(state).find(test);
      if (hit) return hit;
    }
    const instance = expandCandidates(fiber.stateNode).find(test);
    if (instance) return instance;
  }
  return null;
}

function findInOwnProperties<T>(el: Element, test: (v: unknown) => v is T): T | null {
  for (const key of MAP_PROPERTY_NAMES) {
    const v = safeGet(el, key);
    if (test(v)) return v;
  }
  for (const key of Object.keys(el)) {
    if (key.startsWith('__react')) continue;
    const v = safeGet(el, key);
    if (test(v)) return v;
  }
  return null;
}

function mapRoots(): Element[] {
  const roots = new Set<Element>();
  for (const sel of MAP_ROOT_SELECTORS) document.querySelectorAll(sel).forEach((el) => roots.add(el));
  return [...roots];
}

function belongsToRoot(map: MapLike, root: Element): boolean {
  try {
    const container = map.getContainer();
    return (
      container.isConnected && (container === root || root.contains(container) || container.contains(root))
    );
  } catch {
    return false;
  }
}

function discoverMapLibre(): MapLike | null {
  for (const root of mapRoots()) {
    // The map component usually sits a level or two above its container element.
    for (let el: Element | null = root, i = 0; el && i < 3; el = el.parentElement, i++) {
      const map = findInReactTree(el, isMapLike) ?? findInOwnProperties(el, isMapLike);
      if (map && belongsToRoot(map, root)) return map;
    }
    for (const child of root.querySelectorAll('.maplibregl-canvas-container, canvas')) {
      const map = findInOwnProperties(child, isMapLike);
      if (map && belongsToRoot(map, root)) return map;
    }
  }
  return null;
}

function discoverDeck(): { deck: DeckLike; canvas: HTMLCanvasElement } | null {
  for (const root of mapRoots()) {
    for (const canvas of root.querySelectorAll('canvas')) {
      const deck = findInOwnProperties(canvas, isDeckLike) ?? findInReactTree(canvas, isDeckLike);
      if (deck) return { deck, canvas };
    }
  }
  return null;
}

function readMapLibreCamera(map: MapLike): MapCamera | null {
  const container = map.getContainer();
  if (!container.isConnected) return null;
  const rect = container.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  const center = map.getCenter();
  const padding = map.getPadding?.() ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const fovy = map.getVerticalFieldOfView?.();
  return {
    longitude: center.lng,
    latitude: center.lat,
    zoom: map.getZoom(),
    pitch: map.getPitch(),
    bearing: map.getBearing(),
    ...(Number.isFinite(fovy) ? { fovy } : {}),
    padding: { top: padding.top, bottom: padding.bottom, left: padding.left, right: padding.right },
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

function readDeckCamera(deck: DeckLike, canvas: HTMLCanvasElement): MapCamera | null {
  if (!canvas.isConnected) return null;
  const viewports = deck.viewManager.getViewports().filter((v) => v && v.width > 0 && v.height > 0);
  const vp =
    viewports.find((v) => /map/i.test(String(v.id ?? ''))) ??
    viewports.sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const rect = canvas.getBoundingClientRect();
  if (!vp || rect.width < 1 || rect.height < 1) return null;
  // Viewports sized in device pixels need their zoom rescaled to CSS pixels.
  const zoom = vp.zoom + Math.log2(rect.width / vp.width);
  return {
    longitude: vp.longitude,
    latitude: vp.latitude,
    zoom,
    pitch: vp.pitch ?? 0,
    bearing: vp.bearing ?? 0,
    padding: { top: 0, bottom: 0, left: 0, right: 0 },
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

let source: Source | null = null;
let lastKey = '';
let publishQueued = false;
let deckPollFrame = 0;

function queuePublish(): void {
  if (publishQueued) return;
  publishQueued = true;
  requestAnimationFrame(() => {
    publishQueued = false;
    publish(false);
  });
}

function dropSource(): void {
  if (source?.kind === 'maplibre') source.detach();
  cancelAnimationFrame(deckPollFrame);
  source = null;
}

function sourceIsAlive(s: Source): boolean {
  if (s.kind === 'deck') return s.canvas.isConnected;
  try {
    return s.map.getContainer().isConnected;
  } catch {
    return false;
  }
}

function ensureSource(): Source | null {
  if (source && sourceIsAlive(source)) return source;
  dropSource();

  const map = discoverMapLibre();
  if (map) {
    const events = ['move', 'resize'];
    for (const e of events) map.on(e, queuePublish);
    source = {
      kind: 'maplibre',
      map,
      detach: () => {
        for (const e of events) {
          try {
            map.off(e, queuePublish);
          } catch {
            // The map was removed together with its listeners.
          }
        }
      },
    };
    log.debug('bridge: using MapLibre camera');
    return source;
  }

  const deck = discoverDeck();
  if (deck) {
    source = { kind: 'deck', ...deck };
    // deck.gl offers no public camera event; poll once per frame while it is the source.
    const poll = (): void => {
      publish(false);
      if (source?.kind === 'deck') deckPollFrame = requestAnimationFrame(poll);
    };
    deckPollFrame = requestAnimationFrame(poll);
    log.debug('bridge: using deck.gl viewport camera');
    return source;
  }
  return null;
}

function readCamera(): MapCamera | null {
  const s = ensureSource();
  if (!s) return null;
  try {
    return s.kind === 'maplibre' ? readMapLibreCamera(s.map) : readDeckCamera(s.deck, s.canvas);
  } catch (e) {
    log.debug('bridge: camera read failed', e);
    dropSource();
    return null;
  }
}

function publish(force: boolean): void {
  const camera = readCamera();
  const key = cameraKey(camera);
  if (!force && key === lastKey) return;
  lastKey = key;
  const message: CameraMessage = { source: BRIDGE_SOURCE, type: 'camera', camera };
  window.postMessage(message, window.location.origin);
}

function start(): void {
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source === window && isCameraRequestMessage(ev.data)) publish(true);
  });
  window.addEventListener('resize', queuePublish);
  // Picks up a map that mounts late or is replaced, and layout shifts that do not resize the map.
  setInterval(() => publish(false), CHECK_INTERVAL_MS);
  publish(true);
}

const globals = window as unknown as Record<string, unknown>;
if (globals[GLOBAL_HANDLE]) {
  // Already running (e.g. the content script restarted): answer through the existing instance.
  (globals[GLOBAL_HANDLE] as { publish(force: boolean): void }).publish(true);
} else {
  globals[GLOBAL_HANDLE] = { publish };
  start();
}
