/**
 * Map-root DOM live viewport: real canvas geometry + best-effort camera (cookie / dataset / hints).
 * Used when MapLibre/deck instances are not reachable from the DOM (injected bridge + content script).
 */

import type { MapViewStateCookie } from '@/model/types';
import type { DomReconstructionDiag, WareraViewportPayload } from '@/model/wareraLiveViewport';
import { parseMapViewStateCookie } from '@/map/mapViewStateCookie';

function getOrderedMapRoots(doc: Document): Element[] {
  const out: Element[] = [];
  const mapById = doc.getElementById('map');
  if (mapById) out.push(mapById);
  const mlMap = doc.querySelector('.maplibregl-map');
  if (mlMap) out.push(mlMap);
  const mlCc = doc.querySelector('.maplibregl-canvas-container');
  if (mlCc) out.push(mlCc);
  return out;
}

/** Primary map canvas under WarEra / MapLibre DOM (same idea as bridge `findPrimaryMapCanvas`). */
export function getMapPrimaryCanvas(doc: Document | null | undefined): HTMLCanvasElement | null {
  if (!doc) return null;
  for (const el of getOrderedMapRoots(doc)) {
    const prefer = el.querySelector('canvas.maplibregl-canvas');
    if (prefer instanceof HTMLCanvasElement) return prefer;
    const mapbox = el.querySelector('.mapboxgl-canvas');
    if (mapbox instanceof HTMLCanvasElement) return mapbox;
    const any = el.querySelector('canvas');
    if (any instanceof HTMLCanvasElement) return any;
  }
  return null;
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* ignore */
  }
  return null;
}

/** Read partial camera from `data-*` on map roots (framework-specific; safe no-op if absent). */
function tryCameraFromElementDataset(el: Element | null): Partial<MapViewStateCookie> | null {
  if (!el) return null;
  const ds = (el as HTMLElement).dataset;
  if (!ds) return null;
  const keys = ['mapViewState', 'viewState', 'camera', 'mapstate', 'initialViewState'] as const;
  for (const key of keys) {
    const raw = (ds as Record<string, string | undefined>)[key];
    if (!raw || typeof raw !== 'string') continue;
    const o = tryParseJsonObject(raw);
    if (!o) continue;
    const longitude = Number(o.longitude);
    const latitude = Number(o.latitude);
    const zoom = Number(o.zoom);
    const pitch = Number(o.pitch);
    const bearing = Number(o.bearing);
    const out: Partial<MapViewStateCookie> = {};
    if (Number.isFinite(longitude)) out.longitude = longitude;
    if (Number.isFinite(latitude)) out.latitude = latitude;
    if (Number.isFinite(zoom)) out.zoom = zoom;
    if (Number.isFinite(pitch)) out.pitch = pitch;
    if (Number.isFinite(bearing)) out.bearing = bearing;
    if (Object.keys(out).length >= 3) return out;
  }
  return null;
}

const WINDOW_CAMERA_KEYS = [
  '__WARERA_MAP_VIEW_STATE__',
  '__WARERA_VIEW_STATE__',
  'wareraMapViewState',
  '__MAP_VIEW_STATE__',
] as const;

/** Best-effort: known globals that might hold sync view state (bridge may pass pre-probed value). */
export function tryReadCameraFromWindow(win: Window): Partial<MapViewStateCookie> | null {
  const w = win as unknown as Record<string, unknown>;
  for (const key of WINDOW_CAMERA_KEYS) {
    const v = w[key];
    if (!v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    const longitude = Number(o.longitude);
    const latitude = Number(o.latitude);
    const zoom = Number(o.zoom);
    if (![longitude, latitude, zoom].every(Number.isFinite)) continue;
    return {
      longitude,
      latitude,
      zoom,
      pitch: Number.isFinite(Number(o.pitch)) ? Number(o.pitch) : 0,
      bearing: Number.isFinite(Number(o.bearing)) ? Number(o.bearing) : 0,
    };
  }
  return null;
}

const DEFAULT_CAM: MapViewStateCookie = {
  longitude: 0,
  latitude: 20,
  zoom: 2,
  pitch: 0,
  bearing: 0,
};

function mergeCameraSources(
  cookie: MapViewStateCookie | null,
  fromMapEl: Partial<MapViewStateCookie> | null,
  fromMl: Partial<MapViewStateCookie> | null,
  winHint: Partial<MapViewStateCookie> | null,
): { camera: MapViewStateCookie; available: string[]; missing: string[] } {
  const available: string[] = [];
  const missing: string[] = [];
  const cookieOk =
    cookie &&
    [cookie.longitude, cookie.latitude, cookie.zoom, cookie.pitch, cookie.bearing].every(Number.isFinite);
  if (cookieOk) available.push('cookie-mapViewState');
  else missing.push('cookie-mapViewState');

  const base = cookieOk ? cookie! : { ...DEFAULT_CAM };
  const cam = { ...base };

  const apply = (label: string, p: Partial<MapViewStateCookie> | null): void => {
    if (!p) return;
    let touched = false;
    (['longitude', 'latitude', 'zoom', 'pitch', 'bearing'] as const).forEach((k) => {
      if (Number.isFinite(p[k] as number)) {
        (cam as Record<string, number>)[k] = p[k] as number;
        touched = true;
      }
    });
    if (touched) available.push(label);
  };

  apply('dataset-#map', fromMapEl);
  apply('dataset-.maplibregl-map', fromMl);
  apply('window-global-hint', winHint);

  if (!cookieOk && !available.some((a) => a.startsWith('dataset')) && !available.includes('window-global-hint')) {
    missing.push('camera-using-defaults');
  }

  return { camera: cam, available: [...new Set(available)], missing: [...new Set(missing)] };
}

export interface BuildDomLiveViewportOptions {
  /** Bridge-only: result of {@link tryReadCameraFromWindow} throttled in page world. */
  windowCameraHint?: Partial<MapViewStateCookie> | null;
}

/**
 * Build a {@link WareraViewportPayload} from the visible map canvas + camera heuristics.
 * Returns null if no map canvas is found under standard roots.
 */
export function buildDomLiveViewportPayload(
  doc: Document | null | undefined,
  options?: BuildDomLiveViewportOptions,
): { payload: WareraViewportPayload | null; diag: DomReconstructionDiag } {
  if (!doc) {
    return {
      payload: null,
      diag: { cameraFieldsAvailable: [], cameraFieldsMissing: ['document', 'canvas'] },
    };
  }

  const canvas = getMapPrimaryCanvas(doc);
  if (!canvas) {
    return {
      payload: null,
      diag: { cameraFieldsAvailable: [], cameraFieldsMissing: ['map-canvas-under-roots'] },
    };
  }

  const br = canvas.getBoundingClientRect();
  if (br.width < 2 || br.height < 2) {
    return {
      payload: null,
      diag: { cameraFieldsAvailable: [], cameraFieldsMissing: ['canvas-nonzero-css-size'] },
    };
  }

  const cookie = parseMapViewStateCookie(doc.cookie || '');
  const fromMapEl = tryCameraFromElementDataset(doc.getElementById('map'));
  const fromMl = tryCameraFromElementDataset(doc.querySelector('.maplibregl-map'));
  const winHint = options?.windowCameraHint ?? null;
  const { camera, available, missing } = mergeCameraSources(cookie, fromMapEl, fromMl, winHint);

  /**
   * `liveProjectionSource: 'dom-math'`: geographic math must use **CSS** canvas size (`canvasWidth` / `canvasHeight`
   * from `getBoundingClientRect`) and **raw** `zoom` from cookie/window state. Do not apply deck-style buffer/CSS
   * zoom correction in {@link webMercatorViewportFromPayload}. `width` / `height` / `bufferWidth` / `bufferHeight`
   * mirror the canvas backing store for diagnostics only; projection ignores them for zoom when source is dom-math.
   */
  const payload: WareraViewportPayload = {
    width: Math.max(1, canvas.width),
    height: Math.max(1, canvas.height),
    longitude: camera.longitude,
    latitude: camera.latitude,
    zoom: camera.zoom,
    pitch: camera.pitch,
    bearing: camera.bearing,
    canvasLeft: br.left,
    canvasTop: br.top,
    canvasWidth: br.width,
    canvasHeight: br.height,
    bufferWidth: canvas.width,
    bufferHeight: canvas.height,
    activeViewportIndex: -1,
    liveProjectionSource: 'dom-math',
    sourceStrategy: 'map-root-dom-live-reconstruction',
    domReconstructionDiag: {
      cameraFieldsAvailable: available,
      cameraFieldsMissing: missing,
    },
  };

  return { payload, diag: { cameraFieldsAvailable: available, cameraFieldsMissing: missing } };
}
