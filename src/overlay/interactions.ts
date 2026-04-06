/**
 * Pointer + keyboard interactions: selection, tool flows, dragging endpoints / point anchors.
 */

import type { PlanStore } from '@/store/planStore';
import type { MapProjectionAdapter } from '@/map/projection';
import { WarEraMapProjection } from '@/map/projection';
import type { RegionSpatialIndex } from '@/geometry/topology';
import { findRegionContainingLngLat } from '@/geometry/topology';
import { WBP_OVERLAY_DEV_DEBUG } from '@/config/overlayDebug';
import { clearPickDebugMarkers, setPickDebugMarkers } from '@/overlay/pickDebug';
import type { PlanObject, ToolId } from '@/model/types';
import { newId, nowIso } from '@/util/ids';

export interface InteractionContext {
  store: PlanStore;
  proj: MapProjectionAdapter;
  getIndex: () => RegionSpatialIndex | null;
  getPlanningMode: () => boolean;
  getBriefingMode: () => boolean;
  /** Map plans visible (panel expanded, not minimal UI). False during collapsed strip / minimal mode. */
  getPlansVisibleOnMap: () => boolean;
  getTool: () => ToolId;
  setTool: (t: ToolId) => void;
  getSelectedId: () => string | null;
  setSelectedId: (id: string | null) => void;
  requestRedraw: () => void;
  /** Top SVG element (full viewport). */
  svg: SVGSVGElement;
  /** Transparent rect for map picks when tools need empty-space clicks. */
  hitLayer: SVGRectElement;
}

type PendingTwoRegion = { from: string };

function projModeLabel(p: MapProjectionAdapter): string {
  return p instanceof WarEraMapProjection ? p.getProjectionMode() : 'cookie-fallback';
}

function logPickMissDiagnostics(index: RegionSpatialIndex, lng: number, lat: number): void {
  if (!WBP_OVERLAY_DEV_DEBUG) return;
  let best: { id: string; d2: number; c: [number, number] } | null = null;
  for (const [id, c] of index.centroidById) {
    const d2 = (c[0] - lng) ** 2 + (c[1] - lat) ** 2;
    if (!best || d2 < best.d2) best = { id, d2, c };
  }
  const invalidGeo =
    !Number.isFinite(lng) ||
    !Number.isFinite(lat) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180;
  const wildlyOff = best != null && Math.sqrt(best.d2) > 25 && !invalidGeo;
  console.log('[WBP pick miss]', {
    nearestCentroidRegionId: best?.id ?? null,
    nearestCentroidLngLat: best?.c ?? null,
    distanceDegApprox: best ? Math.sqrt(best.d2) : null,
    queryLngLat: { lng, lat },
    invalidGeo,
    wildlyOffLikelyProjection: wildlyOff ? 'click maps to lng/lat far from all centroids' : undefined,
  });
  console.log(
    '[WBP pick index sample]',
    index.regions.slice(0, 5).map((r) => ({
      id: r.regionId,
      centroid: index.centroidById.get(r.regionId),
    })),
  );
}

export class PlanInteractions {
  private pending: PendingTwoRegion | null = null;
  private pendingRedrawRaf = false;
  private lastPendingPointerLogAt = 0;
  private drag:
    | {
        objectId: string;
        kind: 'endpointA' | 'endpointB' | 'movePoint';
      }
    | null = null;

  constructor(private ctx: InteractionContext) {
    this.onPointerDown = this.onPointerDown.bind(this);
    this.onPointerMove = this.onPointerMove.bind(this);
    this.onPointerUp = this.onPointerUp.bind(this);
    this.ctx.svg.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
  }

  dispose(): void {
    this.ctx.svg.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
  }

  /** First region picked for Attack/Support/Defense (awaiting second click). */
  getPendingFromRegionId(): string | null {
    return this.pending?.from ?? null;
  }

  resetPending(): void {
    this.pending = null;
  }

  setHitLayerActive(on: boolean): void {
    this.ctx.hitLayer.style.pointerEvents = on ? 'auto' : 'none';
  }

  private onPointerDown(ev: PointerEvent): void {
    if (!this.ctx.getPlanningMode() || this.ctx.getBriefingMode()) return;
    if (!this.ctx.getPlansVisibleOnMap()) return;
    const target = ev.target as Element | null;
    if (!target) return;

    if (target === this.ctx.hitLayer || (target as Element).id === 'wbp-hit-layer') {
      void this.runMapPick(ev);
      return;
    }

    const g = target.closest?.('[data-wbp-id]') as SVGGElement | null;
    if (g) {
      const id = g.getAttribute('data-wbp-id');
      if (!id) return;
      const handle = target.closest?.('[data-wbp-handle]') as SVGCircleElement | null;
      if (handle) {
        const kind = handle.getAttribute('data-wbp-handle');
        const plan = this.ctx.store.getActivePlan();
        if (!plan) return;
        const obj = plan.objects.find((o) => o.id === id);
        if (!obj || obj.locked) return;
        if (kind === 'endpoint') {
          const which = this.endpointFromEvent(ev, obj);
          if (!which) return;
          this.drag = { objectId: id, kind: which };
        } else if (kind === 'move') {
          this.drag = { objectId: id, kind: 'movePoint' };
        }
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }

      if (this.ctx.getTool() === 'select') {
        this.ctx.setSelectedId(id);
        this.updateHitLayerForTool();
        this.ctx.requestRedraw();
        ev.preventDefault();
        ev.stopPropagation();
      }
    }
  }

  private endpointFromEvent(
    ev: PointerEvent,
    obj: PlanObject,
  ): 'endpointA' | 'endpointB' | null {
    if (obj.type !== 'attack_arrow' && obj.type !== 'support_arrow' && obj.type !== 'defense_line') {
      return null;
    }
    const index = this.ctx.getIndex();
    if (!index) return null;
    const { proj } = this.ctx;
    const a = index.centroidById.get(obj.fromRegionId);
    const b = index.centroidById.get(obj.toRegionId);
    if (!a || !b) return null;
    const p1 = proj.lngLatToScreen(a[0], a[1]);
    const p2 = proj.lngLatToScreen(b[0], b[1]);
    const d1 = (ev.clientX - p1.x) ** 2 + (ev.clientY - p1.y) ** 2;
    const d2 = (ev.clientX - p2.x) ** 2 + (ev.clientY - p2.y) ** 2;
    return d1 <= d2 ? 'endpointA' : 'endpointB';
  }

  private async runMapPick(ev: PointerEvent): Promise<void> {
    if (!WBP_OVERLAY_DEV_DEBUG) clearPickDebugMarkers();

    const tool = this.ctx.getTool();
    const planningMode = this.ctx.getPlanningMode();
    const hitLayerActive = this.ctx.hitLayer.style.pointerEvents === 'auto';
    const index = this.ctx.getIndex();
    const hasIndex = !!index && index.regions.length > 0;

    if (WBP_OVERLAY_DEV_DEBUG) {
      console.log('[WBP pick start]', {
        tool,
        clientX: ev.clientX,
        clientY: ev.clientY,
        planningMode,
        hitLayerActive,
        hasIndex,
        regionCount: index?.regions.length ?? 0,
      });
    }

    const x = ev.clientX;
    const y = ev.clientY;
    const proj = this.ctx.proj;
    let geo: { lng: number; lat: number };
    let roundTrip: { x: number; y: number };
    let projectionMode: string;

    if (proj instanceof WarEraMapProjection) {
      geo = await proj.unprojectScreenCss(x, y);
      const rt = await proj.projectLngLatBridgeCss(geo.lng, geo.lat);
      roundTrip = { x: rt.x, y: rt.y };
      const errorPx = Math.hypot(rt.x - x, rt.y - y);
      const um = proj.getLastUnprojectMode();
      projectionMode =
        um === 'bridge-unproject' && rt.mode === 'bridge-project'
          ? 'bridge-roundtrip'
          : um === 'dom-math-reconstructed' || um === 'payload-webmercator-reconstructed'
            ? 'reconstructed-pick'
            : 'cookie-fallback';
      if (WBP_OVERLAY_DEV_DEBUG) {
        console.log('[WBP roundtrip]', {
          raw: { x, y },
          geo,
          roundTrip,
          errorPx,
          projectionMode,
        });
      }
    } else {
      geo = proj.screenToLngLat(x, y);
      const rt = proj.lngLatToScreen(geo.lng, geo.lat);
      roundTrip = { x: rt.x, y: rt.y };
      const errorPx = Math.hypot(rt.x - x, rt.y - y);
      projectionMode = 'cookie-fallback';
      if (WBP_OVERLAY_DEV_DEBUG) {
        console.log('[WBP roundtrip]', {
          raw: { x, y },
          geo,
          roundTrip,
          errorPx,
          projectionMode,
        });
      }
    }

    if (WBP_OVERLAY_DEV_DEBUG) {
      console.log('[WBP pick projected]', { x, y, lng: geo.lng, lat: geo.lat });
    }

    if (!index || index.regions.length === 0) {
      if (WBP_OVERLAY_DEV_DEBUG) {
        setPickDebugMarkers({
          clickClient: { x, y },
          roundTripScreen: roundTrip,
          hitCentroidScreen: null,
        });
      }
      this.ctx.requestRedraw();
      return;
    }

    const { lng, lat } = geo;
    let regionId = findRegionContainingLngLat(index, lng, lat, {
      debugPick: WBP_OVERLAY_DEV_DEBUG,
    });
    if (WBP_OVERLAY_DEV_DEBUG) {
      console.log('[WBP pick region]', { lng, lat, regionId });
    }

    if (!regionId) {
      logPickMissDiagnostics(index, lng, lat);
      if (WBP_OVERLAY_DEV_DEBUG) {
        console.warn('[WBP pick] no region for click (nearest-centroid fallback disabled)');
        setPickDebugMarkers({
          clickClient: { x, y },
          roundTripScreen: roundTrip,
          hitCentroidScreen: null,
        });
      }
      this.ctx.requestRedraw();
      return;
    }

    const hitC = index.centroidById.get(regionId);
    const hitCentroidScreen = hitC ? this.ctx.proj.lngLatToScreen(hitC[0], hitC[1]) : null;
    if (WBP_OVERLAY_DEV_DEBUG) {
      setPickDebugMarkers({
        clickClient: { x, y },
        roundTripScreen: roundTrip,
        hitCentroidScreen: hitCentroidScreen
          ? { x: hitCentroidScreen.x, y: hitCentroidScreen.y }
          : null,
      });
    }

    const plan = this.ctx.store.getActivePlan();
    if (!plan) return;
    const planId = plan.meta.id;
    const defaultLayer = [...plan.layers].sort((a, b) => a.order - b.order)[0];
    if (!defaultLayer) return;

    const t = nowIso();

    if (tool === 'attack_arrow' || tool === 'support_arrow' || tool === 'defense_line') {
      if (!this.pending) {
        this.pending = { from: regionId };
        this.updateHitLayerForTool();
        this.ctx.requestRedraw();
        return;
      }
      const from = this.pending.from;
      this.pending = null;
      if (from === regionId) return;
      const base = {
        id: newId('obj'),
        layerId: defaultLayer.id,
        visible: true,
        locked: false,
        createdAt: t,
        updatedAt: t,
      };
      if (tool === 'attack_arrow') {
        this.ctx.store.addObject(planId, {
          ...base,
          type: 'attack_arrow',
          fromRegionId: from,
          toRegionId: regionId,
          style: { stroke: '#ff4444', strokeWidth: 3, arrowhead: 'triangle' },
        });
      } else if (tool === 'support_arrow') {
        this.ctx.store.addObject(planId, {
          ...base,
          type: 'support_arrow',
          fromRegionId: from,
          toRegionId: regionId,
          style: { stroke: '#44aaff', strokeWidth: 3, arrowhead: 'triangle' },
        });
      } else {
        this.ctx.store.addObject(planId, {
          ...base,
          type: 'defense_line',
          fromRegionId: from,
          toRegionId: regionId,
          style: { stroke: '#ffcc33', strokeWidth: 6, dashArray: '10 6' },
        });
      }
      const p = this.ctx.store.getActivePlan();
      const last = p?.objects[p.objects.length - 1];
      if (last) this.ctx.setSelectedId(last.id);
      const ca = index.centroidById.get(from);
      const cb = index.centroidById.get(regionId);
      if (WBP_OVERLAY_DEV_DEBUG && ca && cb) {
        const fromScreen = this.ctx.proj.lngLatToScreen(ca[0], ca[1]);
        const toScreen = this.ctx.proj.lngLatToScreen(cb[0], cb[1]);
        console.log('[WBP arrow]', {
          fromRegionId: from,
          toRegionId: regionId,
          fromCentroid: ca,
          toCentroid: cb,
          fromScreen,
          toScreen,
          projectionMode: projModeLabel(this.ctx.proj),
        });
      }
      this.updateHitLayerForTool();
      this.ctx.requestRedraw();
      return;
    }

    if (tool === 'revolt_marker') {
      this.ctx.store.addObject(planId, {
        id: newId('obj'),
        type: 'revolt_marker',
        layerId: defaultLayer.id,
        visible: true,
        locked: false,
        regionId,
        createdAt: t,
        updatedAt: t,
        style: { fill: '#aa44ff' },
      });
      const p = this.ctx.store.getActivePlan();
      const last = p?.objects[p.objects.length - 1];
      if (last) this.ctx.setSelectedId(last.id);
      this.updateHitLayerForTool();
      this.ctx.requestRedraw();
      return;
    }

    if (tool === 'generic_marker') {
      this.ctx.store.addObject(planId, {
        id: newId('obj'),
        type: 'generic_marker',
        layerId: defaultLayer.id,
        visible: true,
        locked: false,
        regionId,
        createdAt: t,
        updatedAt: t,
        style: { stroke: '#cccccc', fill: 'rgba(255,255,255,0.15)' },
      });
      const p = this.ctx.store.getActivePlan();
      const last = p?.objects[p.objects.length - 1];
      if (last) this.ctx.setSelectedId(last.id);
      this.updateHitLayerForTool();
      this.ctx.requestRedraw();
      return;
    }

    if (tool === 'note') {
      if (WBP_OVERLAY_DEV_DEBUG) console.log('[WBP note create]', { regionId });
      this.ctx.store.addObject(planId, {
        id: newId('obj'),
        type: 'note',
        layerId: defaultLayer.id,
        visible: true,
        locked: false,
        text: 'Note',
        anchor: { kind: 'region_centroid', regionId },
        createdAt: t,
        updatedAt: t,
        style: { fill: '#eaeaea', fontSize: 14 },
      });
      const p = this.ctx.store.getActivePlan();
      const last = p?.objects[p.objects.length - 1];
      if (last) this.ctx.setSelectedId(last.id);
      this.updateHitLayerForTool();
      this.ctx.requestRedraw();
    }
  }

  private onPointerMove(ev: PointerEvent): void {
    if (this.pending) {
      const t = this.ctx.getTool();
      if (t === 'attack_arrow' || t === 'support_arrow' || t === 'defense_line') {
        const now = Date.now();
        if (WBP_OVERLAY_DEV_DEBUG && now - this.lastPendingPointerLogAt > 180) {
          this.lastPendingPointerLogAt = now;
          const w = window.innerWidth;
          const h = window.innerHeight;
          const cx = ev.clientX;
          const cy = ev.clientY;
          const rx = Math.max(0, Math.min(w, cx));
          const ry = Math.max(0, Math.min(h, cy));
          console.log('[WBP preview move]', {
            clientX: cx,
            clientY: cy,
            renderedEndpointAfterClamp: { x: rx, y: ry },
            inViewport: cx >= 0 && cx <= w && cy >= 0 && cy <= h,
          });
        }
        if (!this.pendingRedrawRaf) {
          this.pendingRedrawRaf = true;
          requestAnimationFrame(() => {
            this.pendingRedrawRaf = false;
            if (this.pending) this.ctx.requestRedraw();
          });
        }
      }
    }

    const drag = this.drag;
    if (!drag) return;
    void this.applyDrag(ev, drag);
  }

  private async pointerToLngLat(ev: PointerEvent): Promise<{ lng: number; lat: number }> {
    const p = this.ctx.proj;
    if (p instanceof WarEraMapProjection) {
      return p.unprojectScreenCss(ev.clientX, ev.clientY);
    }
    return p.screenToLngLat(ev.clientX, ev.clientY);
  }

  private async applyDrag(
    ev: PointerEvent,
    drag: { objectId: string; kind: 'endpointA' | 'endpointB' | 'movePoint' },
  ): Promise<void> {
    const plan = this.ctx.store.getActivePlan();
    if (!plan) return;
    const obj = plan.objects.find((o) => o.id === drag.objectId);
    if (!obj) return;

    const { lng, lat } = await this.pointerToLngLat(ev);
    if (this.drag !== drag) return;

    const index = this.ctx.getIndex();
    const planId = plan.meta.id;

    if (drag.kind === 'movePoint' && obj.type === 'note') {
      const rid = index ? findRegionContainingLngLat(index, lng, lat) : null;
      if (rid) {
        this.ctx.store.updateObject(planId, obj.id, {
          anchor: { kind: 'region_centroid', regionId: rid },
        });
      } else {
        this.ctx.store.updateObject(planId, obj.id, {
          anchor: { kind: 'lng_lat', lng, lat },
        });
      }
      this.ctx.requestRedraw();
      return;
    }

    if (
      drag.kind === 'movePoint' &&
      (obj.type === 'revolt_marker' || obj.type === 'generic_marker')
    ) {
      const rid = index ? findRegionContainingLngLat(index, lng, lat) : null;
      if (rid) {
        this.ctx.store.updateObject(planId, obj.id, { regionId: rid });
        this.ctx.requestRedraw();
      }
      return;
    }

    if (
      (drag.kind === 'endpointA' || drag.kind === 'endpointB') &&
      (obj.type === 'attack_arrow' || obj.type === 'support_arrow' || obj.type === 'defense_line')
    ) {
      const rid = index ? findRegionContainingLngLat(index, lng, lat) : null;
      if (!rid) return;
      if (drag.kind === 'endpointA') {
        this.ctx.store.updateObject(planId, obj.id, { fromRegionId: rid });
      } else {
        this.ctx.store.updateObject(planId, obj.id, { toRegionId: rid });
      }
      this.ctx.requestRedraw();
    }
  }

  private onPointerUp(): void {
    this.drag = null;
  }

  /** Call when tool or planning mode changes. */
  updateHitLayerForTool(): void {
    if (!this.ctx.getPlanningMode() || this.ctx.getBriefingMode()) {
      this.setHitLayerActive(false);
      return;
    }
    if (!this.ctx.getPlansVisibleOnMap()) {
      this.setHitLayerActive(false);
      return;
    }
    const t = this.ctx.getTool();
    const needs =
      t === 'attack_arrow' ||
      t === 'support_arrow' ||
      t === 'defense_line' ||
      t === 'revolt_marker' ||
      t === 'generic_marker' ||
      t === 'note' ||
      !!this.pending;
    this.setHitLayerActive(needs);
  }
}
