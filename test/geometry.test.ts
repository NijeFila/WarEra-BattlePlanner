import { describe, expect, it } from 'vitest';
import {
  bboxContains,
  pointInRing,
  ringAbsArea,
  ringBBox,
  ringCentroid,
  type Ring,
} from '@/geometry/polygon';
import { buildRegionIndex, findRegionAt, regionAnchor, regionName } from '@/geometry/topology';
import { parseMapDataResponse } from '@/api/warera';
import { TOPOLOGY } from './fixtures/topology';

const square: Ring = [
  [0, 0],
  [4, 0],
  [4, 4],
  [0, 4],
];

describe('polygon helpers', () => {
  it('computes area regardless of winding', () => {
    expect(ringAbsArea(square)).toBe(16);
    expect(ringAbsArea([...square].reverse())).toBe(16);
    expect(ringAbsArea(square.slice(0, 2))).toBe(0);
  });

  it('computes the area-weighted centroid', () => {
    expect(ringCentroid(square)).toEqual([2, 2]);
  });

  it('falls back to the vertex average for degenerate rings', () => {
    expect(
      ringCentroid([
        [0, 0],
        [2, 0],
        [4, 0],
      ]),
    ).toEqual([2, 0]);
    expect(ringCentroid([])).toEqual([0, 0]);
  });

  it('tests point containment with open and closed rings', () => {
    expect(pointInRing(2, 2, square)).toBe(true);
    expect(pointInRing(5, 2, square)).toBe(false);
    expect(pointInRing(2, 2, [...square, square[0]!])).toBe(true);
  });

  it('computes bounding boxes', () => {
    const b = ringBBox(square);
    expect(b).toEqual({ minX: 0, minY: 0, maxX: 4, maxY: 4 });
    expect(bboxContains(b, 4, 4)).toBe(true);
    expect(bboxContains(b, 4.01, 4)).toBe(false);
  });
});

describe('region index', () => {
  const index = buildRegionIndex(TOPOLOGY);

  it('indexes regions with a regionId and skips the rest', () => {
    expect(index.regions.map((r) => r.id).sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('uses label names, then region codes, then ids', () => {
    expect(regionName(index, 'A')).toBe('Alpha');
    expect(regionName(index, 'C')).toBe('Charlie');
    expect(regionName(index, 'D')).toBe('dd-delta');
    expect(regionName(index, 'E')).toBe('E');
    expect(regionName(index, 'missing')).toBe('Unknown region');
    expect(index.byId.get('A')?.countryCode).toBe('aa');
  });

  it('anchors on the label point when it lies inside the region', () => {
    expect(regionAnchor(index, 'A')).toEqual([5, 5]);
    expect(regionAnchor(index, 'B')).toEqual([21, 5]);
  });

  it('falls back to the centroid of the largest part', () => {
    expect(regionAnchor(index, 'C')).toEqual([45, 5]);
    expect(regionAnchor(index, 'D')).toEqual([75, 5]);
    expect(regionAnchor(index, 'missing')).toBeNull();
  });

  it('finds the region containing a point', () => {
    expect(findRegionAt(index, 5, 5)?.id).toBe('A');
    expect(findRegionAt(index, 21, 9)?.id).toBe('B');
    expect(findRegionAt(index, 61, 1)?.id).toBe('D');
    expect(findRegionAt(index, 5, 25)?.id).toBe('E');
  });

  it('treats holes and gaps as outside', () => {
    expect(findRegionAt(index, 45, 5)).toBeNull();
    expect(findRegionAt(index, 25, 8)).toBeNull();
    expect(findRegionAt(index, 15, 5)).toBeNull();
  });

  it('decodes quantized arcs with a transform', () => {
    const scaled = buildRegionIndex({
      ...TOPOLOGY,
      transform: { scale: [0.5, 2], translate: [100, -10] },
    });
    // A's label (5, 5) is outside the transformed square, so the anchor is its centroid.
    expect(regionAnchor(scaled, 'A')).toEqual([102.5, 0]);
    expect(findRegionAt(scaled, 101, 5)?.id).toBe('A');
  });
});

describe('map data parsing', () => {
  it('accepts the tRPC envelope and bare data', () => {
    expect(parseMapDataResponse({ result: { data: { map: TOPOLOGY } } })).toBe(TOPOLOGY);
    expect(parseMapDataResponse({ map: TOPOLOGY })).toBe(TOPOLOGY);
  });

  it('rejects unexpected shapes', () => {
    expect(parseMapDataResponse(null)).toBeNull();
    expect(parseMapDataResponse({ result: { data: {} } })).toBeNull();
    expect(parseMapDataResponse({ map: { ...TOPOLOGY, type: 'FeatureCollection' } })).toBeNull();
    expect(parseMapDataResponse({ map: { ...TOPOLOGY, arcs: null } })).toBeNull();
  });
});
