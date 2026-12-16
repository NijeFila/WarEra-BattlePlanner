/**
 * Decodes the WarEra TopoJSON topology into a region index for hit testing and anchoring.
 *
 * - `objects.regions` holds one (Multi)Polygon per gameplay region, keyed by `properties.regionId`.
 * - `objects.regionLabels` holds the point where the game draws each region's name. That point is used as the
 *   region anchor because it always lies inside the region, whereas the polygon centroid of a concave region
 *   can fall outside it. The centroid of the largest part is the fallback when no label exists.
 */

import type { TopoGeometry, WareraTopology } from '@/api/warera';
import type { BBox, Point, Ring } from './polygon';
import { bboxContains, pointInRing, ringAbsArea, ringBBox, ringCentroid } from './polygon';

export interface PolygonPart {
  outer: Ring;
  holes: Ring[];
  bbox: BBox;
}

export interface Region {
  id: string;
  /** Display name, e.g. "Pest"; falls back to the region code or id. */
  name: string;
  /** ISO-like country code of the region's label, when present. */
  countryCode?: string;
  /** Point used to attach arrows, markers and notes. */
  anchor: Point;
  parts: PolygonPart[];
  bbox: BBox;
}

export interface RegionIndex {
  regions: Region[];
  byId: Map<string, Region>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** Gameplay id of a region geometry: `properties.regionId` only (other ids do not match game ids). */
export function regionIdOf(geom: TopoGeometry): string | null {
  const id = geom.properties?.regionId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/** Decodes one arc (delta-encoded when the topology is quantized). Negative indices reverse the arc. */
function decodeArc(topology: WareraTopology, index: number): Point[] {
  const reverse = index < 0;
  const arc = topology.arcs[reverse ? ~index : index];
  if (!arc) return [];
  const t = topology.transform;
  const points: Point[] = [];
  let x = 0;
  let y = 0;
  for (const pos of arc) {
    if (!Array.isArray(pos) || pos.length < 2) continue;
    if (t) {
      x += pos[0]!;
      y += pos[1]!;
      points.push([t.translate[0] + t.scale[0] * x, t.translate[1] + t.scale[1] * y]);
    } else {
      points.push([pos[0]!, pos[1]!]);
    }
  }
  if (reverse) points.reverse();
  return points;
}

function decodeRing(topology: WareraTopology, arcIndices: number[]): Ring {
  const ring: Ring = [];
  for (const idx of arcIndices) {
    const seg = decodeArc(topology, idx);
    // Consecutive arcs share their joining vertex.
    if (ring.length && seg.length) {
      const last = ring[ring.length - 1]!;
      if (last[0] === seg[0]![0] && last[1] === seg[0]![1]) seg.shift();
    }
    ring.push(...seg);
  }
  return ring;
}

function toPart(rings: Ring[]): PolygonPart | null {
  const valid = rings.filter((r) => r.length >= 3);
  if (!valid.length) return null;
  const outer = valid[0]!;
  return { outer, holes: valid.slice(1), bbox: ringBBox(outer) };
}

const isNumberArray = (v: unknown): v is number[] =>
  Array.isArray(v) && v.every((n) => typeof n === 'number');

/** Polygon arcs are `number[][]` (rings); MultiPolygon arcs are `number[][][]` (polygons of rings). */
function decodeParts(topology: WareraTopology, geom: TopoGeometry): PolygonPart[] {
  const arcs = geom.arcs;
  if (!Array.isArray(arcs) || arcs.length === 0) return [];
  const polygons: number[][][] =
    geom.type === 'Polygon' || isNumberArray(arcs[0]) ? [arcs as number[][]] : (arcs as number[][][]);
  const parts: PolygonPart[] = [];
  for (const polygon of polygons) {
    if (!Array.isArray(polygon)) continue;
    const part = toPart(polygon.filter(isNumberArray).map((ring) => decodeRing(topology, ring)));
    if (part) parts.push(part);
  }
  return parts;
}

function unionBBox(parts: PolygonPart[]): BBox {
  return parts.reduce<BBox>(
    (acc, p) => ({
      minX: Math.min(acc.minX, p.bbox.minX),
      minY: Math.min(acc.minY, p.bbox.minY),
      maxX: Math.max(acc.maxX, p.bbox.maxX),
      maxY: Math.max(acc.maxY, p.bbox.maxY),
    }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  );
}

function largestPart(parts: PolygonPart[]): PolygonPart {
  return parts.reduce((best, p) => (ringAbsArea(p.outer) > ringAbsArea(best.outer) ? p : best));
}

function partContains(part: PolygonPart, x: number, y: number): boolean {
  if (!bboxContains(part.bbox, x, y) || !pointInRing(x, y, part.outer)) return false;
  return !part.holes.some((h) => pointInRing(x, y, h));
}

interface LabelInfo {
  point: Point | null;
  name?: string;
  countryCode?: string;
}

function readLabels(topology: WareraTopology): Map<string, LabelInfo> {
  const labels = new Map<string, LabelInfo>();
  for (const g of topology.objects.regionLabels?.geometries ?? []) {
    const id = regionIdOf(g);
    if (!id) continue;
    const c = g.coordinates;
    const point =
      Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])
        ? ([Number(c[0]), Number(c[1])] as Point)
        : null;
    const p = g.properties ?? {};
    labels.set(id, {
      point,
      name: typeof p.name === 'string' && p.name ? p.name : undefined,
      countryCode: typeof p.countryCode === 'string' && p.countryCode ? p.countryCode : undefined,
    });
  }
  return labels;
}

export function buildRegionIndex(topology: WareraTopology): RegionIndex {
  const labels = readLabels(topology);
  const partsById = new Map<string, { parts: PolygonPart[]; code?: string }>();

  for (const geom of topology.objects.regions?.geometries ?? []) {
    const id = regionIdOf(geom);
    if (!id) continue;
    const parts = decodeParts(topology, geom);
    if (!parts.length) continue;
    const code = isRecord(geom.properties) ? geom.properties.regionCode : undefined;
    const entry = partsById.get(id) ?? { parts: [], code: typeof code === 'string' ? code : undefined };
    entry.parts.push(...parts);
    partsById.set(id, entry);
  }

  const regions: Region[] = [];
  for (const [id, { parts, code }] of partsById) {
    const label = labels.get(id);
    const inside = (p: Point | null | undefined): p is Point =>
      !!p && parts.some((part) => partContains(part, p[0], p[1]));
    const anchor = inside(label?.point) ? label.point : ringCentroid(largestPart(parts).outer);
    regions.push({
      id,
      name: label?.name ?? code ?? id,
      countryCode: label?.countryCode,
      anchor,
      parts,
      bbox: unionBBox(parts),
    });
  }

  return { regions, byId: new Map(regions.map((r) => [r.id, r])) };
}

/** Region containing the given lng/lat, or null (e.g. over water). */
export function findRegionAt(index: RegionIndex, lng: number, lat: number): Region | null {
  for (const region of index.regions) {
    if (!bboxContains(region.bbox, lng, lat)) continue;
    if (region.parts.some((part) => partContains(part, lng, lat))) return region;
  }
  return null;
}

export function regionAnchor(index: RegionIndex | null, regionId: string): Point | null {
  return index?.byId.get(regionId)?.anchor ?? null;
}

export function regionName(index: RegionIndex | null, regionId: string): string {
  return index?.byId.get(regionId)?.name ?? 'Unknown region';
}
