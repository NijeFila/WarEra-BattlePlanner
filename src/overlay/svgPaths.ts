/**
 * Path geometry for tactical shapes, in screen space.
 */

export interface Pt {
  x: number;
  y: number;
}

/** Control point of a quadratic curve bowed sideways by `bend` × the chord length. */
export function curveControlPoint(a: Pt, b: Pt, bend: number): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return { x: (a.x + b.x) / 2 - dy * bend, y: (a.y + b.y) / 2 + dx * bend };
}

export function curvePath(a: Pt, b: Pt, bend: number): string {
  const c = curveControlPoint(a, b, bend);
  return `M${a.x},${a.y} Q${c.x},${c.y} ${b.x},${b.y}`;
}

/** Point halfway along the quadratic curve used by {@link curvePath}. */
export function curveMidpoint(a: Pt, b: Pt, bend: number): Pt {
  const c = curveControlPoint(a, b, bend);
  return { x: 0.25 * a.x + 0.5 * c.x + 0.25 * b.x, y: 0.25 * a.y + 0.5 * c.y + 0.25 * b.y };
}

export function linePath(a: Pt, b: Pt): string {
  return `M${a.x},${a.y} L${b.x},${b.y}`;
}

/** Five-pointed star centered on `c`. */
export function starPath(c: Pt, outer: number, inner: number): string {
  let d = '';
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    d += `${i === 0 ? 'M' : 'L'}${c.x + Math.cos(a) * r},${c.y + Math.sin(a) * r}`;
  }
  return `${d}Z`;
}
