/**
 * Small hand-built topology in the WarEra `map.getMapData` format, covering the cases the decoder must handle.
 *
 *   A  square (0..10)                        label "Alpha" inside
 *   B  U-shape (20..30), centroid in the gap label "Bravo" inside the left arm
 *   C  square (40..50) with a hole (44..46)  label outside the region (must be ignored)
 *   D  multipolygon: small (60..62) + large (70..80), no label
 *   E  square (0..10, 20..30) drawn with a reversed arc reference
 *   –  a region without `regionId` (must be skipped)
 */

import type { WareraTopology } from '@/api/warera';

type P = [number, number];

/** Quantized arcs store the first point absolutely and the rest as deltas. */
function deltas(points: P[]): number[][] {
  return points.map((p, i) => (i === 0 ? [...p] : [p[0] - points[i - 1]![0], p[1] - points[i - 1]![1]]));
}

const ring = (...points: P[]): P[] => [...points, points[0]!];

const arcs = [
  ring([0, 0], [10, 0], [10, 10], [0, 10]), // 0: A
  ring([20, 0], [30, 0], [30, 10], [28, 10], [28, 2], [22, 2], [22, 10], [20, 10]), // 1: B
  ring([40, 0], [50, 0], [50, 10], [40, 10]), // 2: C outer
  ring([44, 4], [44, 6], [46, 6], [46, 4]), // 3: C hole
  ring([60, 0], [62, 0], [62, 2], [60, 2]), // 4: D small part
  ring([70, 0], [80, 0], [80, 10], [70, 10]), // 5: D large part
  ring([0, 20], [0, 30], [10, 30], [10, 20]), // 6: E, used reversed
  ring([90, 0], [95, 0], [95, 5], [90, 5]), // 7: region without id
].map(deltas);

const region = (regionId: string | undefined, type: string, arcRefs: unknown, regionCode?: string) => ({
  type,
  arcs: arcRefs,
  properties: { ...(regionId ? { regionId } : {}), ...(regionCode ? { regionCode } : {}) },
});

const label = (regionId: string, coordinates: P, name: string, countryCode?: string) => ({
  type: 'Point',
  coordinates,
  properties: { regionId, name, ...(countryCode ? { countryCode } : {}) },
});

export const TOPOLOGY: WareraTopology = {
  type: 'Topology',
  transform: { scale: [1, 1], translate: [0, 0] },
  arcs,
  objects: {
    regions: {
      type: 'GeometryCollection',
      geometries: [
        region('A', 'Polygon', [[0]], 'aa-alpha'),
        region('B', 'Polygon', [[1]]),
        region('C', 'Polygon', [[2], [3]], 'cc-charlie'),
        region('D', 'MultiPolygon', [[[4]], [[5]]], 'dd-delta'),
        region('E', 'Polygon', [[~6]]),
        region(undefined, 'Polygon', [[7]]),
      ],
    },
    regionLabels: {
      type: 'GeometryCollection',
      geometries: [
        label('A', [5, 5], 'Alpha', 'aa'),
        label('B', [21, 5], 'Bravo'),
        label('C', [100, 100], 'Charlie'),
      ],
    },
  },
};
