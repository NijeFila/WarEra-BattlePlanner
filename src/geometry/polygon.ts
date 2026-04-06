/**
 * 2D polygon helpers in projected or geographic plane (MVP uses ring coordinates as provided).
 */

export type Ring = [number, number][];

/** Absolute planar area from shoelace (for comparing polygon part sizes in lng/lat space). */
export function ringAbsArea(ring: Ring): number {
  if (ring.length < 3) return 0;
  let twice = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const p1 = ring[j]!;
    const p2 = ring[i]!;
    twice += p1[0] * p2[1] - p2[0] * p1[1];
  }
  return Math.abs(twice / 2);
}

export function ringCentroid(ring: Ring): [number, number] {
  if (ring.length === 0) return [0, 0];
  let twice = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const p1 = ring[j]!;
    const p2 = ring[i]!;
    const f = p1[0] * p2[1] - p2[0] * p1[1];
    twice += f;
    cx += (p1[0] + p2[0]) * f;
    cy += (p1[1] + p2[1]) * f;
  }
  if (twice === 0) {
    const sx = ring.reduce((s, p) => s + p[0], 0);
    const sy = ring.reduce((s, p) => s + p[1], 0);
    return [sx / ring.length, sy / ring.length];
  }
  const area = twice / 2;
  return [cx / (6 * area), cy / (6 * area)];
}

/** Ray-cast point-in-polygon; ring closed or open. */
export function pointInRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const denom = yj - yi;
    if (denom === 0) continue;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / denom + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
