/**
 * WarEra map and region data over public tRPC HTTP endpoints.
 *
 * Hosts: `https://api2.warera.io` … `api5.warera.io`, path `/trpc/<procedure>`.
 * `map.getMapData` is a GET; `region.getById` is POST with JSON `{ regionId }`.
 * Topology for planning comes from `map.getMapData` (`result.data.map`); `region.getById` may omit map data.
 *
 * Requests use `credentials: 'omit'`. If the API later requires cookies, this module would need to change.
 */

/** TopoJSON-like topology object as returned under `result.data.map`. */
export interface WareraTopology {
  type: 'Topology';
  arcs: number[][][];
  objects: {
    lands?: TopoObject;
    regions?: TopoObject;
    [key: string]: TopoObject | undefined;
  };
  transform?: {
    scale: [number, number];
    translate: [number, number];
  };
  bbox?: [number, number, number, number];
}

export interface TopoObject {
  type: string;
  geometries?: TopoGeometry[];
  [key: string]: unknown;
}

export interface TopoGeometry {
  type: string;
  properties?: Record<string, unknown>;
  arcs?: number[][] | number[];
  id?: string | number;
  [key: string]: unknown;
}

export interface AttackLine {
  from: [number, number];
  to: [number, number];
  fromColor?: string;
  toColor?: string;
  [key: string]: unknown;
}

/** Parsed `map.getMapData` payload with required `map` topology. */
export interface WareraRegionPayload {
  map: WareraTopology;
  dynamicData?: {
    attackLines?: AttackLine[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface RegionRecord {
  id: string;
  name?: string;
}

/** API host pool (WarEra client rotates among these). */
export const WARERA_TRPC_ORIGINS = [
  'https://api2.warera.io',
  'https://api3.warera.io',
  'https://api4.warera.io',
  'https://api5.warera.io',
] as const;

export function pickWareraTrpcOrigin(): string {
  const i = Math.floor(Math.random() * WARERA_TRPC_ORIGINS.length);
  return WARERA_TRPC_ORIGINS[i]!;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/**
 * Unwrap tRPC HTTP JSON `{ result: { data: ... } }`.
 */
export function parseTrpcResultData(json: unknown): unknown {
  if (!isObject(json)) return null;
  const r = json.result;
  if (!isObject(r)) return null;
  return r.data ?? null;
}

/**
 * Safe parse of an unknown JSON value into `WareraRegionPayload` if the required `map` topology is present.
 */
export function parseRegionGetByIdResponse(data: unknown): WareraRegionPayload | null {
  if (!isObject(data)) return null;
  const map = data.map;
  if (!isObject(map)) return null;
  if (map.type !== 'Topology') return null;
  if (!Array.isArray(map.arcs)) return null;
  if (!isObject(map.objects)) return null;
  return data as WareraRegionPayload;
}

/**
 * Gameplay region id: **only** `properties.regionId` from WarEra `map.getMapData` / `objects.regions`.
 * Do not fall back to `geometry.id`, slug, or code — those are not guaranteed to match gameplay ids.
 */
export function regionIdFromGeometry(geom: TopoGeometry): string | null {
  const p = geom.properties;
  if (isObject(p) && typeof p.regionId === 'string' && p.regionId.length > 0) {
    return p.regionId;
  }
  return null;
}

/**
 * Global map topology + dynamic overlays (attack lines, etc.). Public GET on api hosts.
 */
export async function fetchMapGetMapData(signal?: AbortSignal): Promise<WareraRegionPayload | null> {
  const origin = pickWareraTrpcOrigin();
  const url = `${origin}/trpc/map.getMapData`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
    credentials: 'omit',
  });
  if (!res.ok) {
    console.warn('[WBP] map.getMapData HTTP', res.status, url);
    return null;
  }
  const json: unknown = await res.json();
  const data = parseTrpcResultData(json);
  return parseRegionGetByIdResponse(data);
}

/**
 * Region document by Mongo id. Topology may be omitted in unauthenticated responses — do not rely on `map` here.
 */
export async function fetchRegionById(regionId: string, signal?: AbortSignal): Promise<Record<string, unknown> | null> {
  const origin = pickWareraTrpcOrigin();
  const url = `${origin}/trpc/region.getById`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ regionId }),
    signal,
    credentials: 'omit',
  });
  if (!res.ok) {
    console.warn('[WBP] region.getById HTTP', res.status, url);
    return null;
  }
  const json: unknown = await res.json();
  const data = parseTrpcResultData(json);
  return isObject(data) ? data : null;
}

/** First path segment after `/region/` (e.g. `/region/<id>/…`). */
export function regionIdFromLocationPathname(pathname: string): string | null {
  const m = pathname.match(/^\/region\/([^/]+)/);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export function parseRegionsObjectResponse(data: unknown): WareraRegionPayload | null {
  return parseRegionGetByIdResponse(data);
}
