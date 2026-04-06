/**
 * SVG path generation for tactical shapes (framework-agnostic geometry → path d strings).
 */

export function quadraticArrowPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bend = 0.15,
): string {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const cx = mx + nx * len * bend;
  const cy = my + ny * len * bend;
  return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
}

export function linePath(x1: number, y1: number, x2: number, y2: number): string {
  return `M ${x1} ${y1} L ${x2} ${y2}`;
}

/** Unit tangent at end of quadratic Bezier Q: start, control, end. */
export function quadTangentAtEnd(
  _x0: number,
  _y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
): { x: number; y: number } {
  return { x: x1 - cx, y: y1 - cy };
}

export function normalize(v: { x: number; y: number }): { x: number; y: number } {
  const l = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / l, y: v.y / l };
}
