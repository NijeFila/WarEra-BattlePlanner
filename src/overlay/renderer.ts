/**
 * Renders structured plan objects into SVG (editable DOM), separate from interaction wiring.
 */

import type { Plan, PlanObject, Layer, ToolId, ViewState } from '@/model/types';
import type { MapProjectionAdapter } from '@/map/projection';
import { WarEraMapProjection } from '@/map/projection';
import type { DecodedRegionPolygon, RegionSpatialIndex } from '@/geometry/topology';
import { getCentroid } from '@/geometry/topology';
import { WBP_DEBUG_TOPOLOGY_OUTLINE_REGION_ID } from '@/config/overlayDebug';
import { WBP_OVERLAY_DEV_DEBUG } from '@/config/overlayDebug';
import { linePath, quadraticArrowPath } from '@/overlay/svgPaths';
import { getPickDebugMarkers } from '@/overlay/pickDebug';

export interface RenderModel {
  plan: Plan;
  selectedId: string | null;
  briefingMode: boolean;
  planningMode: boolean;
  /** False when the panel is collapsed/minimal/hidden: do not draw plans, previews, or plan hit targets. */
  showPlansOnMap: boolean;
  tool: ToolId;
  /** Pending first region for Attack/Support/Defense. */
  pendingTwoRegionFromId: string | null;
  /** Latest pointer (viewport CSS px) for pending preview line. */
  pointerClient: { x: number; y: number } | null;
}

const DEFAULT_ATTACK_STROKE = '#ff4444';
const DEFAULT_SUPPORT_STROKE = '#44aaff';
const DEFAULT_DEFENSE_STROKE = '#ffcc33';
const DEFAULT_REVOLT_FILL = '#aa44ff';
const DEFAULT_MARKER_STROKE = '#cccccc';

/** Corner probe (layout only). */
const WBP_DEBUG_LAYOUT = false;

/** Only used when {@link WBP_OVERLAY_DEV_DEBUG} enables anchor-distance skip. */
const WBP_SKIP_ANCHOR_MAX_VIEW_DEG = 38;

/** Throttle `[WBP preview]` logs while pending. */
const WBP_PREVIEW_LOG_MS = 200;
let lastWbpPreviewLogAt = 0;

/**
 * Debug: clamp preview mouse endpoint to viewport. If wild lines disappear, raw mouse coords were wrong.
 * Set `false` once verified.
 */
const WBP_CLAMP_PREVIEW_MOUSE = true;

/** Viewport CSS pixel clamp (same convention as `clientX` / `clientY`). */
function clampToViewportCss(x: number, y: number): { x: number; y: number } {
  const w = typeof window !== 'undefined' ? window.innerWidth : 0;
  const h = typeof window !== 'undefined' ? window.innerHeight : 0;
  return { x: Math.max(0, Math.min(w, x)), y: Math.max(0, Math.min(h, y)) };
}

function layerById(plan: Plan, id: string): Layer | undefined {
  return plan.layers.find((l) => l.id === id);
}

function isRenderable(plan: Plan, obj: PlanObject): boolean {
  const L = layerById(plan, obj.layerId);
  if (!L?.visible || !obj.visible) return false;
  return true;
}

function resolveEndpoints(
  obj: PlanObject,
  index: RegionSpatialIndex | null,
  proj: MapProjectionAdapter,
): { x1: number; y1: number; x2: number; y2: number } | null {
  if (obj.type === 'attack_arrow' || obj.type === 'support_arrow' || obj.type === 'defense_line') {
    if (!index) return null;
    const a = getCentroid(index, obj.fromRegionId);
    const b = getCentroid(index, obj.toRegionId);
    if (!a || !b) return null;
    const p1 = proj.lngLatToScreen(a[0], a[1]);
    const p2 = proj.lngLatToScreen(b[0], b[1]);
    return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
  }
  return null;
}

function projectionModeLabel(proj: MapProjectionAdapter): string {
  return proj instanceof WarEraMapProjection ? proj.getProjectionMode() : 'cookie-fallback';
}

function roughDegFromViewCenter(centroid: readonly [number, number], vs: ViewState): number {
  return Math.hypot(centroid[0] - vs.longitude, centroid[1] - vs.latitude);
}

function shouldSkipAnchoredFarFromView(
  centroid: readonly [number, number] | null,
  vs: ViewState,
  objectId: string,
  kind: string,
): boolean {
  if (!WBP_OVERLAY_DEV_DEBUG) return false;
  if (!centroid) return false;
  const d = roughDegFromViewCenter(centroid, vs);
  if (d <= WBP_SKIP_ANCHOR_MAX_VIEW_DEG) return false;
  console.warn('[WBP skip render anchor far from map view]', {
    objectId,
    kind,
    centroid,
    viewCenter: { lng: vs.longitude, lat: vs.latitude },
    roughDeg: d,
    maxDeg: WBP_SKIP_ANCHOR_MAX_VIEW_DEG,
  });
  return true;
}

function regionOuterRingsForDebug(r: DecodedRegionPolygon): [number, number][][] {
  return [r.outer, ...r.subPolygons.map((s) => s.outer)];
}

function warnIfOffscreen(
  id: string,
  type: string,
  x: number,
  y: number,
  centroid: readonly [number, number] | null,
): void {
  if (!WBP_OVERLAY_DEV_DEBUG) return;
  const m = 200;
  const w = typeof window !== 'undefined' ? window.innerWidth : 0;
  const h = typeof window !== 'undefined' ? window.innerHeight : 0;
  if (x < -m || y < -m || x > w + m || y > h + m) {
    console.warn('[WBP offscreen]', { id, type, centroid, screen: { x, y }, viewport: { w, h } });
  }
}

function resolvePoint(
  obj: PlanObject,
  index: RegionSpatialIndex | null,
  proj: MapProjectionAdapter,
): { x: number; y: number } | null {
  if (obj.type === 'revolt_marker' || obj.type === 'generic_marker') {
    if (!index) return null;
    const c = getCentroid(index, obj.regionId);
    if (!c) return null;
    return proj.lngLatToScreen(c[0], c[1]);
  }
  if (obj.type === 'note') {
    if (obj.anchor.kind === 'region_centroid') {
      if (!index) return null;
      const c = getCentroid(index, obj.anchor.regionId);
      if (!c) return null;
      return proj.lngLatToScreen(c[0], c[1]);
    }
    return proj.lngLatToScreen(obj.anchor.lng, obj.anchor.lat);
  }
  return null;
}

function ensureDefs(svg: SVGSVGElement): SVGDefsElement {
  let d = svg.querySelector('defs');
  if (!d) {
    d = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    svg.insertBefore(d, svg.firstChild);
  }
  return d as SVGDefsElement;
}

function ensureArrowheadMarker(defs: SVGDefsElement, id: string, color: string): void {
  if (defs.querySelector(`#${id}`)) return;
  const marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
  marker.setAttribute('id', id);
  marker.setAttribute('markerWidth', '10');
  marker.setAttribute('markerHeight', '10');
  marker.setAttribute('refX', '8');
  marker.setAttribute('refY', '5');
  marker.setAttribute('orient', 'auto');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M0,0 L10,5 L0,10 z');
  path.setAttribute('fill', color);
  marker.appendChild(path);
  defs.appendChild(marker);
}

export class PlanOverlayRenderer {
  constructor(
    private svg: SVGSVGElement,
    private proj: MapProjectionAdapter,
    private getIndex: () => RegionSpatialIndex | null,
  ) {}

  /**
   * All geometry uses **viewport CSS pixels** for x/y. Bootstrap sets `viewBox="0 0 innerWidth innerHeight"`
   * + `preserveAspectRatio="none"` so SVG user space matches `lngLatToScreen` and `clientX`/`clientY`.
   */
  render(model: RenderModel): void {
    const index = this.getIndex();
    const vs = this.proj.getViewState();
    const { plan, selectedId, briefingMode, planningMode, tool, showPlansOnMap } = model;
    const objectPointerEvents =
      showPlansOnMap && planningMode && !briefingMode && tool === 'select' ? 'auto' : 'none';

    const defs = ensureDefs(this.svg);
    ensureArrowheadMarker(defs, 'wbp-arrowhead-red', DEFAULT_ATTACK_STROKE);
    ensureArrowheadMarker(defs, 'wbp-arrowhead-blue', DEFAULT_SUPPORT_STROKE);

    let root = this.svg.querySelector('#wbp-objects') as SVGGElement | null;
    if (!root) {
      root = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      root.id = 'wbp-objects';
      this.svg.appendChild(root);
    }
    while (root.firstChild) root.removeChild(root.firstChild);

    const showHandles = showPlansOnMap && !briefingMode && selectedId !== null;

    if (showPlansOnMap) {
    for (const obj of plan.objects) {
      if (!isRenderable(plan, obj)) continue;
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('data-wbp-id', obj.id);
      g.setAttribute('data-wbp-type', obj.type);
      g.style.pointerEvents = objectPointerEvents;
      g.style.cursor =
        objectPointerEvents === 'auto' && !obj.locked ? 'pointer' : 'default';

      if (obj.type === 'attack_arrow' || obj.type === 'support_arrow') {
        const ca = index ? getCentroid(index, obj.fromRegionId) : null;
        const cb = index ? getCentroid(index, obj.toRegionId) : null;
        if (
          shouldSkipAnchoredFarFromView(ca, vs, obj.id, `${obj.type}:from`) ||
          shouldSkipAnchoredFarFromView(cb, vs, obj.id, `${obj.type}:to`)
        ) {
          continue;
        }
        const ends = resolveEndpoints(obj, index, this.proj);
        if (!ends) continue;
        if (WBP_OVERLAY_DEV_DEBUG && index) {
          console.log('[WBP projected]', {
            id: obj.id,
            type: obj.type,
            centroidA: ca,
            centroidB: cb,
            screen: ends,
            viewState: vs,
            projectionMode: projectionModeLabel(this.proj),
          });
        }
        const bend = obj.type === 'support_arrow' ? -0.12 : 0.12;
        const d = quadraticArrowPath(ends.x1, ends.y1, ends.x2, ends.y2, bend);
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        const stroke =
          (obj.style && 'stroke' in obj.style && obj.style.stroke) ||
          (obj.type === 'support_arrow' ? DEFAULT_SUPPORT_STROKE : DEFAULT_ATTACK_STROKE);
        const sw =
          (obj.style && 'strokeWidth' in obj.style && obj.style.strokeWidth) || 3;
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', stroke);
        path.setAttribute('stroke-width', String(sw));
        path.setAttribute(
          'marker-end',
          `url(#${obj.type === 'support_arrow' ? 'wbp-arrowhead-blue' : 'wbp-arrowhead-red'})`,
        );
        if (selectedId === obj.id && showHandles) {
          path.setAttribute('stroke', '#ffffff');
          path.setAttribute('stroke-width', String(Number(sw) + 2));
        }
        g.appendChild(path);
      } else if (obj.type === 'defense_line') {
        const ca = index ? getCentroid(index, obj.fromRegionId) : null;
        const cb = index ? getCentroid(index, obj.toRegionId) : null;
        if (
          shouldSkipAnchoredFarFromView(ca, vs, obj.id, 'defense_line:from') ||
          shouldSkipAnchoredFarFromView(cb, vs, obj.id, 'defense_line:to')
        ) {
          continue;
        }
        const ends = resolveEndpoints(obj, index, this.proj);
        if (!ends) continue;
        if (WBP_OVERLAY_DEV_DEBUG && index) {
          console.log('[WBP projected]', {
            id: obj.id,
            type: obj.type,
            centroidA: ca,
            centroidB: cb,
            screen: ends,
            viewState: vs,
            projectionMode: projectionModeLabel(this.proj),
          });
        }
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', linePath(ends.x1, ends.y1, ends.x2, ends.y2));
        const stroke =
          (obj.style && 'stroke' in obj.style && obj.style.stroke) || DEFAULT_DEFENSE_STROKE;
        const sw =
          (obj.style && 'strokeWidth' in obj.style && obj.style.strokeWidth) || 6;
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', stroke);
        path.setAttribute('stroke-width', String(sw));
        path.setAttribute('stroke-dasharray', '10 6');
        path.setAttribute('opacity', String(obj.style?.opacity ?? 0.85));
        if (selectedId === obj.id && showHandles) {
          path.setAttribute('stroke', '#ffffff');
        }
        g.appendChild(path);
      } else if (obj.type === 'revolt_marker') {
        const rawCentroid =
          index && obj.regionId ? getCentroid(index, obj.regionId) : null;
        if (shouldSkipAnchoredFarFromView(rawCentroid, vs, obj.id, 'revolt_marker')) continue;
        const p = resolvePoint(obj, index, this.proj);
        if (!p) continue;
        if (WBP_OVERLAY_DEV_DEBUG) {
          console.log('[WBP projected]', {
            id: obj.id,
            type: obj.type,
            centroid: rawCentroid,
            screen: p,
            viewState: vs,
            projectionMode: projectionModeLabel(this.proj),
          });
        }
        warnIfOffscreen(obj.id, obj.type, p.x, p.y, rawCentroid);
        const outer = 14;
        const inner = 6;
        const star = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        let d = '';
        for (let i = 0; i < 10; i++) {
          const rad = i % 2 === 0 ? outer : inner;
          const a = -Math.PI / 2 + (i * Math.PI) / 5;
          const ox = p.x + Math.cos(a) * rad;
          const oy = p.y + Math.sin(a) * rad;
          d += (i === 0 ? 'M' : 'L') + `${ox},${oy}`;
        }
        star.setAttribute('d', `${d}Z`);
        star.setAttribute('fill', (obj.style && obj.style.fill) || DEFAULT_REVOLT_FILL);
        star.setAttribute('stroke', '#000');
        star.setAttribute('stroke-width', '1');
        g.appendChild(star);
      } else if (obj.type === 'generic_marker') {
        const rawCentroid =
          index && obj.regionId ? getCentroid(index, obj.regionId) : null;
        if (shouldSkipAnchoredFarFromView(rawCentroid, vs, obj.id, 'generic_marker')) continue;
        const p = resolvePoint(obj, index, this.proj);
        if (!p) continue;
        if (WBP_OVERLAY_DEV_DEBUG) {
          console.log('[WBP projected]', {
            id: obj.id,
            type: obj.type,
            centroid: rawCentroid,
            screen: p,
            viewState: vs,
            projectionMode: projectionModeLabel(this.proj),
          });
        }
        warnIfOffscreen(obj.id, obj.type, p.x, p.y, rawCentroid);
        const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        c.setAttribute('cx', String(p.x));
        c.setAttribute('cy', String(p.y));
        c.setAttribute('r', WBP_OVERLAY_DEV_DEBUG ? '14' : '8');
        c.setAttribute(
          'fill',
          WBP_OVERLAY_DEV_DEBUG
            ? 'rgba(0,255,0,0.35)'
            : (obj.style && obj.style.fill) || 'none',
        );
        c.setAttribute(
          'stroke',
          WBP_OVERLAY_DEV_DEBUG ? '#00ff00' : (obj.style && obj.style.stroke) || DEFAULT_MARKER_STROKE,
        );
        c.setAttribute('stroke-width', WBP_OVERLAY_DEV_DEBUG ? '3' : '2');
        g.appendChild(c);
      } else if (obj.type === 'note') {
        let rawCentroid: [number, number] | null = null;
        if (obj.anchor.kind === 'region_centroid' && index) {
          rawCentroid = getCentroid(index, obj.anchor.regionId);
          if (shouldSkipAnchoredFarFromView(rawCentroid, vs, obj.id, 'note:region')) continue;
        } else if (obj.anchor.kind === 'lng_lat') {
          rawCentroid = [obj.anchor.lng, obj.anchor.lat];
        }
        const p = resolvePoint(obj, index, this.proj);
        if (!p) continue;
        if (WBP_OVERLAY_DEV_DEBUG) {
          console.log('[WBP projected]', {
            id: obj.id,
            type: obj.type,
            centroid: rawCentroid,
            screen: p,
            viewState: vs,
            projectionMode: projectionModeLabel(this.proj),
          });
        }
        warnIfOffscreen(obj.id, obj.type, p.x, p.y, rawCentroid);
        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('x', String(p.x + 8));
        text.setAttribute('y', String(p.y - 8));
        if (WBP_OVERLAY_DEV_DEBUG) {
          text.setAttribute('fill', '#00ff00');
          text.setAttribute('font-size', '24');
          text.setAttribute('stroke', '#000');
          text.setAttribute('stroke-width', '0.75');
          text.setAttribute('paint-order', 'stroke fill');
        } else {
          text.setAttribute('fill', (obj.style && 'fill' in obj.style && obj.style.fill) || '#eaeaea');
          const fs = (obj.style && 'fontSize' in obj.style && obj.style.fontSize) || 14;
          text.setAttribute('font-size', String(fs));
        }
        text.setAttribute('font-family', 'system-ui, sans-serif');
        text.textContent = obj.text || obj.label || 'Note';
        g.appendChild(text);
      }

      if (selectedId === obj.id && showHandles && !obj.locked) {
        const ends = resolveEndpoints(obj, index, this.proj);
        if (ends) {
          for (const [x, y] of [
            [ends.x1, ends.y1],
            [ends.x2, ends.y2],
          ] as const) {
            const h = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            h.setAttribute('cx', String(x));
            h.setAttribute('cy', String(y));
            h.setAttribute('r', '6');
            h.setAttribute('fill', '#fff');
            h.setAttribute('stroke', '#333');
            h.setAttribute('data-wbp-handle', 'endpoint');
            g.appendChild(h);
          }
        } else {
          const p = resolvePoint(obj, index, this.proj);
          if (p) {
            const h = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            h.setAttribute('cx', String(p.x));
            h.setAttribute('cy', String(p.y));
            h.setAttribute('r', '6');
            h.setAttribute('fill', '#fff');
            h.setAttribute('stroke', '#333');
            h.setAttribute('data-wbp-handle', 'move');
            g.appendChild(h);
          }
        }
      }

      root.appendChild(g);
    }
    }

    const pickDbg =
      showPlansOnMap && WBP_OVERLAY_DEV_DEBUG ? getPickDebugMarkers() : null;
    if (pickDbg) {
      const dg = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      dg.id = 'wbp-pick-debug';
      dg.setAttribute('pointer-events', 'none');
      const cyan = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      cyan.setAttribute('cx', String(pickDbg.clickClient.x));
      cyan.setAttribute('cy', String(pickDbg.clickClient.y));
      cyan.setAttribute('r', '9');
      cyan.setAttribute('fill', 'rgba(0, 255, 255, 0.4)');
      cyan.setAttribute('stroke', '#00ffff');
      cyan.setAttribute('stroke-width', '2');
      dg.appendChild(cyan);
      if (pickDbg.roundTripScreen) {
        const yel = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        yel.setAttribute('cx', String(pickDbg.roundTripScreen.x));
        yel.setAttribute('cy', String(pickDbg.roundTripScreen.y));
        yel.setAttribute('r', '8');
        yel.setAttribute('fill', 'rgba(255, 255, 0, 0.45)');
        yel.setAttribute('stroke', '#ffff00');
        yel.setAttribute('stroke-width', '2');
        dg.appendChild(yel);
      }
      if (pickDbg.hitCentroidScreen) {
        const grn = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        grn.setAttribute('cx', String(pickDbg.hitCentroidScreen.x));
        grn.setAttribute('cy', String(pickDbg.hitCentroidScreen.y));
        grn.setAttribute('r', '10');
        grn.setAttribute('fill', 'rgba(0, 255, 100, 0.4)');
        grn.setAttribute('stroke', '#00ff66');
        grn.setAttribute('stroke-width', '2');
        dg.appendChild(grn);
      }
      root.appendChild(dg);
    }

    if (showPlansOnMap && WBP_OVERLAY_DEV_DEBUG && index && WBP_DEBUG_TOPOLOGY_OUTLINE_REGION_ID) {
      const tr = index.regions.find((r) => r.regionId === WBP_DEBUG_TOPOLOGY_OUTLINE_REGION_ID);
      if (tr) {
        const tg = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        tg.id = 'wbp-topo-debug-outline';
        tg.setAttribute('pointer-events', 'none');
        let ringIdx = 0;
        for (const ring of regionOuterRingsForDebug(tr)) {
          if (ring.length < 2) continue;
          const segs: string[] = [];
          for (let i = 0; i < ring.length; i++) {
            const ll = ring[i]!;
            const s = this.proj.lngLatToScreen(ll[0], ll[1]);
            segs.push(`${i === 0 ? 'M' : 'L'}${s.x},${s.y}`);
          }
          segs.push('Z');
          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          path.setAttribute('d', segs.join(' '));
          path.setAttribute('fill', 'none');
          path.setAttribute('stroke', '#ff00ff');
          path.setAttribute('stroke-width', '2.5');
          if (ringIdx++ > 0) path.setAttribute('stroke-dasharray', '8 4');
          tg.appendChild(path);
        }
        root.appendChild(tg);
      }
    }

    if (
      showPlansOnMap &&
      planningMode &&
      !briefingMode &&
      model.pendingTwoRegionFromId &&
      index &&
      (tool === 'attack_arrow' || tool === 'support_arrow' || tool === 'defense_line')
    ) {
      const c = getCentroid(index, model.pendingTwoRegionFromId);
      if (c) {
        const src = this.proj.lngLatToScreen(c[0], c[1]);
        const rawMouse = model.pointerClient;
        const mouseRaw = rawMouse ? { x: rawMouse.x, y: rawMouse.y } : null;
        const mouseRender =
          rawMouse != null
            ? WBP_CLAMP_PREVIEW_MOUSE
              ? clampToViewportCss(rawMouse.x, rawMouse.y)
              : { x: rawMouse.x, y: rawMouse.y }
            : null;

        const now = Date.now();
        if (WBP_OVERLAY_DEV_DEBUG && now - lastWbpPreviewLogAt > WBP_PREVIEW_LOG_MS) {
          lastWbpPreviewLogAt = now;
          console.log('[WBP preview]', {
            sourceRegionId: model.pendingTwoRegionFromId,
            sourceCentroid: [c[0], c[1]] as [number, number],
            sourceScreen: { x: src.x, y: src.y },
            mouseScreenRaw: mouseRaw,
            mouseScreenForRender: mouseRender,
            mouseConvention:
              'viewport CSS pixels from PointerEvent.clientX/clientY only (not SVG-local, not pageX)',
            projectionMode: projectionModeLabel(this.proj),
          });
        }

        const pg = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        pg.id = 'wbp-pending-preview';
        pg.setAttribute('pointer-events', 'none');

        const srcDot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        srcDot.setAttribute('cx', String(src.x));
        srcDot.setAttribute('cy', String(src.y));
        srcDot.setAttribute('r', '8');
        srcDot.setAttribute('fill', 'rgba(255, 120, 0, 0.55)');
        srcDot.setAttribute('stroke', '#ff8c00');
        srcDot.setAttribute('stroke-width', '2');
        pg.appendChild(srcDot);

        if (mouseRender) {
          const mouseDot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
          mouseDot.setAttribute('cx', String(mouseRender.x));
          mouseDot.setAttribute('cy', String(mouseRender.y));
          mouseDot.setAttribute('r', '6');
          mouseDot.setAttribute('fill', 'rgba(0, 220, 255, 0.45)');
          mouseDot.setAttribute('stroke', '#00e0ff');
          mouseDot.setAttribute('stroke-width', '2');
          pg.appendChild(mouseDot);

          const pl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          pl.setAttribute('d', linePath(src.x, src.y, mouseRender.x, mouseRender.y));
          pl.setAttribute('stroke', 'rgba(255, 200, 120, 0.85)');
          pl.setAttribute('stroke-width', '1.5');
          pl.setAttribute('stroke-dasharray', '6 4');
          pl.setAttribute('fill', 'none');
          pl.setAttribute('stroke-linecap', 'round');
          pg.appendChild(pl);
        }

        root.appendChild(pg);
      }
    }

    if (WBP_DEBUG_LAYOUT) {
      let dbg = this.svg.querySelector('#wbp-debug-probe') as SVGCircleElement | null;
      if (!dbg) {
        dbg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dbg.id = 'wbp-debug-probe';
        dbg.setAttribute('r', '10');
        dbg.setAttribute('fill', '#ff0000');
        dbg.setAttribute('stroke', '#ffffff');
        dbg.setAttribute('stroke-width', '2');
        dbg.setAttribute('pointer-events', 'none');
        this.svg.appendChild(dbg);
      }
      dbg.setAttribute('cx', '100');
      dbg.setAttribute('cy', '100');
    } else {
      this.svg.querySelector('#wbp-debug-probe')?.remove();
    }

    if (WBP_OVERLAY_DEV_DEBUG && this.proj instanceof WarEraMapProjection) {
      const ctr = this.proj.debugMapCenterScreen();
      let yc = this.svg.querySelector('#wbp-debug-map-center') as SVGCircleElement | null;
      if (ctr) {
        if (!yc) {
          yc = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
          yc.id = 'wbp-debug-map-center';
          yc.setAttribute('r', '12');
          yc.setAttribute('fill', '#ffff00');
          yc.setAttribute('stroke', '#333');
          yc.setAttribute('stroke-width', '2');
          yc.setAttribute('pointer-events', 'none');
          this.svg.appendChild(yc);
        }
        yc.setAttribute('cx', String(ctr.x));
        yc.setAttribute('cy', String(ctr.y));
      }
    } else {
      this.svg.querySelector('#wbp-debug-map-center')?.remove();
    }
  }
}
