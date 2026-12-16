/**
 * WarEra public map data over its tRPC HTTP API.
 *
 * `GET https://api{2..5}.warera.io/trpc/map.getMapData` returns `{ result: { data: { map, ... } } }` where `map`
 * is a TopoJSON topology. The extension only reads the `regions` and `regionLabels` collections. Requests are
 * anonymous (`credentials: 'omit'`); no account data is involved.
 */

/** TopoJSON topology as returned under `result.data.map`. */
export interface WareraTopology {
  type: 'Topology';
  arcs: number[][][];
  objects: Record<string, TopoObject | undefined>;
  transform?: {
    scale: [number, number];
    translate: [number, number];
  };
}

export interface TopoObject {
  type: string;
  geometries?: TopoGeometry[];
}

export interface TopoGeometry {
  type: string;
  properties?: Record<string, unknown>;
  arcs?: unknown;
  coordinates?: unknown;
  id?: string | number;
}

/** The API rotates across these hosts; any of them serves the same data. */
export const WARERA_API_ORIGINS = [
  'https://api2.warera.io',
  'https://api3.warera.io',
  'https://api4.warera.io',
  'https://api5.warera.io',
] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** Returns the topology from a `map.getMapData` body (with or without the tRPC envelope), or null. */
export function parseMapDataResponse(json: unknown): WareraTopology | null {
  let data: unknown = json;
  if (isRecord(data) && isRecord(data.result)) data = data.result.data;
  if (!isRecord(data)) return null;
  const map = data.map;
  if (!isRecord(map) || map.type !== 'Topology') return null;
  if (!Array.isArray(map.arcs) || !isRecord(map.objects)) return null;
  return map as unknown as WareraTopology;
}

function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Fetches the world topology, trying the API hosts in random order until one answers.
 * Throws if every host fails, with the last error as the message.
 */
export async function fetchMapTopology(signal?: AbortSignal): Promise<WareraTopology> {
  let lastError = 'no API host reachable';
  for (const origin of shuffled(WARERA_API_ORIGINS)) {
    try {
      const res = await fetch(`${origin}/trpc/map.getMapData`, {
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        signal,
      });
      if (!res.ok) {
        lastError = `HTTP ${res.status} from ${origin}`;
        continue;
      }
      const topology = parseMapDataResponse(await res.json());
      if (topology) return topology;
      lastError = `unexpected response shape from ${origin}`;
    } catch (e) {
      if (signal?.aborted) throw e;
      lastError = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(lastError);
}
