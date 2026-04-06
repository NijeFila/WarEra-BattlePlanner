/**
 * Topology / TopoJSON-like decoding: arcs + transform → rings in geographic lng/lat.
 *
 * WarEra `map.getMapData` uses `objects.regions` (gameplay regions, ~726 MultiPolygons).
 * `objects.lands` is separate (coarse landmass, not keyed by regionId).
 *
 * `properties.position` is game/UI metadata — do not use as the geographic anchor; use polygon centroids.
 */

import type { TopoGeometry, WareraTopology } from '@/api/warera';
import { regionIdFromGeometry } from '@/api/warera';
import { WBP_OVERLAY_DEV_DEBUG } from '@/config/overlayDebug';
import type { Ring } from './polygon';
import { ringAbsArea, ringCentroid, pointInRing } from './polygon';

/** Verbose logs inside `findRegionContainingLngLat` when `debugPick: true` is passed. */
export const WBP_REGION_HIT_DEBUG = WBP_OVERLAY_DEV_DEBUG;

let ringConventionLogged = false;
let topologyBuildLogged = false;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function ringBBox(ring: Ring): { minLng: number; maxLng: number; minLat: number; maxLat: number } {
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const p of ring) {
    minLng = Math.min(minLng, p[0]!);
    maxLng = Math.max(maxLng, p[0]!);
    minLat = Math.min(minLat, p[1]!);
    maxLat = Math.max(maxLat, p[1]!);
  }
  return { minLng, maxLng, minLat, maxLat };
}

/** Haversine distance in km (sanity: pick vs centroid). */
function distanceKm(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const R = 6371;
  const toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR;
  const dLng = (lng2 - lng1) * toR;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface FindRegionOptions {
  debugPick?: boolean;
}

export function findNearestRegionIdWithinDegrees(
  index: RegionSpatialIndex,
  lng: number,
  lat: number,
  maxDeg: number,
): string | null {
  let bestId: string | null = null;
  let bestD2 = Infinity;
  for (const [id, c] of index.centroidById) {
    const d2 = (c[0] - lng) ** 2 + (c[1] - lat) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestId = id;
    }
  }
  if (bestId === null) return null;
  const distDeg = Math.sqrt(bestD2);
  if (distDeg > maxDeg) return null;
  return bestId;
}

/** One polygon shell: outer ring + holes (TopoJSON ring order). */
export interface PolygonPart {
  outer: Ring;
  holes: Ring[];
}

export interface DecodedRegionPolygon {
  regionId: string;
  /** WarEra slug from `properties.regionCode` (diagnostics). */
  regionCode?: string;
  /** Largest-area shell (anchors, prefetch, primary bbox). */
  outer: Ring;
  holes: Ring[];
  /** Other MultiPolygon parts (each with outer + holes). */
  subPolygons: PolygonPart[];
}

export interface RegionSpatialIndex {
  regions: DecodedRegionPolygon[];
  centroidById: Map<string, [number, number]>;
  /** Authoritative id source (logged once). */
  regionIdPropertyKey: string;
}

/**
 * Decode a single arc: cumulative TopoJSON deltas, then scale/translate.
 * Negative arc indices mean traverse reversed — reverse the **decoded points**, not the delta array.
 */
function decodeArc(
  topology: WareraTopology,
  arcIndex: number,
  reverse: boolean,
): [number, number][] {
  const arc = topology.arcs[arcIndex];
  if (!arc) return [];
  const t = topology.transform;
  let x = 0;
  let y = 0;
  const pts: [number, number][] = [];
  for (const d of arc) {
    if (!Array.isArray(d) || d.length < 2) continue;
    x += d[0]!;
    y += d[1]!;
    const lx = t ? t.translate[0]! + t.scale[0]! * x : x;
    const ly = t ? t.translate[1]! + t.scale[1]! * y : y;
    pts.push([lx, ly]);
  }
  if (reverse && pts.length > 1) pts.reverse();
  return pts;
}

function decodeRing(topology: WareraTopology, arcIndices: number[]): Ring {
  const out: Ring = [];
  for (const idx of arcIndices) {
    const rev = idx < 0;
    const ai = rev ? ~idx : idx;
    const seg = decodeArc(topology, ai, rev);
    if (out.length && seg.length) {
      const last = out[out.length - 1]!;
      const first = seg[0]!;
      if (last[0] === first[0] && last[1] === first[1]) seg.shift();
    }
    out.push(...seg);
  }
  return out;
}

/**
 * TopoJSON `arcs` shapes:
 * - Polygon: `[[a,b,c],[d,e]]` — array of rings (outer + holes), each ring is arc indices.
 * - MultiPolygon: `[[[a,b],[c]],[[d]]]` — array of polygons, each polygon is array of rings.
 * - Rare single ring: `[a,b,c]` — flat arc indices.
 */
function geometryToPolygonParts(topology: WareraTopology, geom: TopoGeometry): PolygonPart[] {
  const arcs = geom.arcs;
  if (!arcs?.length) return [];

  if (typeof arcs[0] === 'number') {
    const outer = decodeRing(topology, arcs as number[]);
    return outer.length >= 3 ? [{ outer, holes: [] }] : [];
  }

  const first0 = (arcs[0] as unknown[])[0];

  if (typeof first0 === 'number') {
    const rings = (arcs as number[][])
      .map((ringArcs) => decodeRing(topology, ringArcs))
      .filter((r) => r.length >= 3);
    if (!rings.length) return [];
    return [{ outer: rings[0]!, holes: rings.slice(1) }];
  }

  if (Array.isArray(first0)) {
    const parts: PolygonPart[] = [];
    for (const polygon of arcs as unknown as number[][][]) {
      if (!Array.isArray(polygon)) continue;
      const rings = polygon
        .map((ringArcs) => decodeRing(topology, ringArcs))
        .filter((r) => r.length >= 3);
      if (rings.length) parts.push({ outer: rings[0]!, holes: rings.slice(1) });
    }
    return parts;
  }

  return [];
}

function pickPrimaryPart(parts: PolygonPart[]): { primary: PolygonPart; sub: PolygonPart[] } {
  if (parts.length === 0) {
    return { primary: { outer: [], holes: [] }, sub: [] };
  }
  let bestI = 0;
  let bestA = ringAbsArea(parts[0]!.outer);
  for (let i = 1; i < parts.length; i++) {
    const a = ringAbsArea(parts[i]!.outer);
    if (a > bestA) {
      bestA = a;
      bestI = i;
    }
  }
  const primary = parts[bestI]!;
  const sub = parts.filter((_, i) => i !== bestI);
  return { primary, sub };
}

function readPropertiesPosition(geom: TopoGeometry): [number, number] | null {
  const p = geom.properties;
  if (!p || typeof p !== 'object') return null;
  const pos = (p as { position?: unknown }).position;
  if (!Array.isArray(pos) || pos.length < 2) return null;
  const a = Number(pos[0]);
  const b = Number(pos[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return [a, b];
}

function logTopologyAuthoritativeOnce(
  topology: WareraTopology,
  index: RegionSpatialIndex,
  duplicateIds: string[],
  skippedNoId: number,
): void {
  if (!WBP_OVERLAY_DEV_DEBUG) return;
  if (topologyBuildLogged) return;
  topologyBuildLogged = true;

  const landsN = topology.objects.lands?.geometries?.length ?? 0;
  const regionsN = topology.objects.regions?.geometries?.length ?? 0;
  const land0 = topology.objects.lands?.geometries?.[0];

  console.log('[WBP topology collections]', {
    authoritative: 'objects.regions (gameplay polygons, properties.regionId)',
    landsGeometryCount: landsN,
    regionsGeometryCount: regionsN,
    landSampleId: land0 ? regionIdFromGeometry(land0 as TopoGeometry) : null,
    regionSampleIds: (topology.objects.regions?.geometries ?? [])
      .slice(0, 3)
      .map((g) => regionIdFromGeometry(g as TopoGeometry)),
  });

  console.log('[WBP topology region id]', {
    propertyKey: 'properties.regionId',
    indexedFeatureCount: index.regions.length,
    skippedMissingRegionId: skippedNoId,
    duplicateRegionIds: duplicateIds.length ? duplicateIds : undefined,
  });

  const g0 = topology.objects.regions?.geometries?.[0] as TopoGeometry | undefined;
  const traceId = g0 ? regionIdFromGeometry(g0) : null;
  if (g0 && traceId) {
    const parts = geometryToPolygonParts(topology, g0);
    const { primary } = pickPrimaryPart(parts);
    const bb = primary.outer.length ? ringBBox(primary.outer) : null;
    const cen = primary.outer.length ? ringCentroid(primary.outer) : null;
    const pos = readPropertiesPosition(g0);
    const props = g0.properties as Record<string, unknown> | undefined;
    console.log('[WBP topology sample feature]', {
      regionId: traceId,
      regionCode: props?.regionCode,
      geometryType: g0.type,
      idPropertyUsed: 'properties.regionId',
      ringCount: parts.reduce((n, p) => n + 1 + p.holes.length, 0),
      decodedPartCount: parts.length,
      firstRingCoords: primary.outer.slice(0, 4),
      bounds: bb,
      centroidFromGeometry: cen,
      propertiesPosition: pos,
      positionVsCentroidKm:
        pos && cen ? distanceKm(pos[0], pos[1], cen[0], cen[1]) : null,
    });
    if (pos && cen && distanceKm(pos[0], pos[1], cen[0], cen[1]) > 200) {
      console.warn(
        '[WBP] properties.position disagrees with polygon centroid by >200km — anchors use geometry, not position',
      );
    }
  }
}

function warnBadCentroid(regionId: string, centroid: [number, number], bounds: ReturnType<typeof ringBBox>): void {
  if (!WBP_OVERLAY_DEV_DEBUG) return;
  const { minLng, maxLng, minLat, maxLat } = bounds;
  const [lng, lat] = centroid;
  if (lng < minLng - 1 || lng > maxLng + 1 || lat < minLat - 1 || lat > maxLat + 1) {
    console.warn('[WBP bad centroid]', { regionId, centroid, bounds });
  }
}

/**
 * Build spatial index from **`objects.regions`** (gameplay). `objects.lands` is not used for hit-testing.
 */
export function buildRegionIndex(topology: WareraTopology): RegionSpatialIndex {
  const regionsObj = topology.objects.regions;
  const geometries = regionsObj?.geometries ?? [];
  const decoded: DecodedRegionPolygon[] = [];
  const centroidById = new Map<string, [number, number]>();
  const idMerge = new Map<string, DecodedRegionPolygon>();
  const duplicateTracker = new Map<string, number>();
  let skippedNoId = 0;

  for (const g of geometries) {
    const geom = g as TopoGeometry;
    const id = regionIdFromGeometry(geom);
    if (!id) {
      skippedNoId++;
      continue;
    }

    const parts = geometryToPolygonParts(topology, geom);
    if (!parts.length) continue;

    const rc =
      isRecord(geom.properties) && typeof geom.properties.regionCode === 'string'
        ? geom.properties.regionCode
        : undefined;

    const { primary, sub } = pickPrimaryPart(parts);
    if (primary.outer.length < 3) continue;

    const subPolygons: PolygonPart[] = sub.map((p) => ({ outer: p.outer, holes: p.holes }));

    const bb = ringBBox(primary.outer);
    const centroid = ringCentroid(primary.outer);
    warnBadCentroid(id, centroid, bb);

    const existing = idMerge.get(id);
    if (existing) {
      duplicateTracker.set(id, (duplicateTracker.get(id) ?? 1) + 1);
      const combined: PolygonPart[] = [...eachPolygonPart(existing), ...parts];
      const pick = pickPrimaryPart(combined);
      existing.outer = pick.primary.outer;
      existing.holes = pick.primary.holes;
      existing.subPolygons = pick.sub;
      if (!existing.regionCode && rc) existing.regionCode = rc;
      centroidById.set(id, ringCentroid(pick.primary.outer));
      continue;
    }

    const row: DecodedRegionPolygon = {
      regionId: id,
      regionCode: rc,
      outer: primary.outer,
      holes: primary.holes,
      subPolygons: subPolygons,
    };
    idMerge.set(id, row);
    centroidById.set(id, centroid);
  }

  for (const r of idMerge.values()) {
    decoded.push(r);
  }

  const duplicateIds = [...duplicateTracker.keys()];
  const index: RegionSpatialIndex = {
    regions: decoded,
    centroidById,
    regionIdPropertyKey: 'regionId',
  };

  logTopologyAuthoritativeOnce(topology, index, duplicateIds, skippedNoId);
  return index;
}

function partContainsLngLat(lng: number, lat: number, outer: Ring, holes: Ring[]): boolean {
  if (!pointInRing(lng, lat, outer)) return false;
  for (const h of holes) {
    if (pointInRing(lng, lat, h)) return false;
  }
  return true;
}

function eachPolygonPart(r: DecodedRegionPolygon): PolygonPart[] {
  return [{ outer: r.outer, holes: r.holes }, ...r.subPolygons];
}

export function findRegionContainingLngLat(
  index: RegionSpatialIndex,
  lng: number,
  lat: number,
  options?: FindRegionOptions,
): string | null {
  const debug = options?.debugPick === true && WBP_REGION_HIT_DEBUG;

  if (debug) {
    if (!ringConventionLogged && index.regions.length > 0) {
      ringConventionLogged = true;
      const r0 = index.regions[0]!;
      const v = r0.outer[0];
      console.log('[WBP ring convention]', {
        assertion:
          'Rings use [longitude, latitude]; pointInRing(lng, lat, ring)',
        sampleRegionId: r0.regionId,
        sampleVertex: v,
      });
    }
    console.log('[WBP containment start]', {
      regionCount: index.regions.length,
      queryLngLat: { lng, lat },
    });
  }

  let bboxSkipped = 0;
  let bboxPassed = 0;
  let polygonHitsOnOuter = 0;
  let returnedId: string | null = null;

  for (const r of index.regions) {
    let matchedThisRegion = false;
    for (const part of eachPolygonPart(r)) {
      const bb = ringBBox(part.outer);
      if (lng < bb.minLng || lng > bb.maxLng || lat < bb.minLat || lat > bb.maxLat) {
        bboxSkipped++;
        continue;
      }
      bboxPassed++;
      if (partContainsLngLat(lng, lat, part.outer, part.holes)) {
        polygonHitsOnOuter++;
        returnedId = r.regionId;
        matchedThisRegion = true;
        break;
      }
    }
    if (matchedThisRegion) break;
  }

  if (debug) {
    console.log('[WBP containment summary]', {
      bboxSkipped,
      bboxPassed,
      polygonHitsOnOuter,
      matchedRegionId: returnedId,
    });
  }

  if (returnedId && debug) {
    const c = index.centroidById.get(returnedId);
    const row = index.regions.find((r) => r.regionId === returnedId);
    if (c) {
      const km = distanceKm(lng, lat, c[0], c[1]);
      console.log('[WBP pick matched]', {
        clickedLngLat: { lng, lat },
        matchedRegionId: returnedId,
        matchedRegionCode: row?.regionCode,
        matchedCentroid: c,
        centroidDistanceKm: km,
      });
      if (km > 800) {
        console.warn('[WBP pick] centroid is very far from click (>800km) — check geometry / id mapping', {
          returnedId,
          km,
        });
      }
    }
  }

  return returnedId;
}

export function getCentroid(index: RegionSpatialIndex, regionId: string): [number, number] | null {
  const c = index.centroidById.get(regionId);
  return c ?? null;
}

/** One-line index sanity check (only when overlay dev debug is on). */
export function logTopologyIndexDiagnostics(index: RegionSpatialIndex): void {
  if (!WBP_OVERLAY_DEV_DEBUG) return;
  const poly = index.regions[0];
  if (!poly) {
    console.log('[WBP topology index]', { regionCount: 0 });
    return;
  }
  const c = index.centroidById.get(poly.regionId);
  const bb = ringBBox(poly.outer);
  console.log('[WBP topology index]', {
    regionCount: index.regions.length,
    sampleRegionId: poly.regionId,
    sampleRegionCode: poly.regionCode ?? null,
    centroid: c ?? null,
    bounds: bb,
  });
}
