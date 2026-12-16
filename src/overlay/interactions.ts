/**
 * Pointer handling for planning mode.
 *
 * Placement never blocks map navigation: the map keeps receiving drags (pan) and wheel events (zoom). Only a
 * plain click on the map surface, with a placement tool active, is intercepted and turned into a placement.
 * With the select tool, plan objects are clickable and their handles can be dragged between regions.
 */

import type { ConnectorObject, PlanObject, ToolId } from '@/model/types';
import { OBJECT_KINDS } from '@/model/objectKinds';
import type { Region, RegionIndex } from '@/geometry/topology';
import { findRegionAt } from '@/geometry/topology';
import type { MapProjection, ScreenPoint } from '@/map/projection';
import type { PlanStore } from '@/store/planStore';
import { newId, nowIso } from '@/util/ids';

/** Max pointer travel (px) for a press to count as a click rather than a map drag. */
const CLICK_SLOP_PX = 6;

export interface InteractionHost {
  store: PlanStore;
  projection: MapProjection;
  svg: SVGSVGElement;
  getIndex(): RegionIndex | null;
  /** Planning mode on, not capturing, map and regions available. */
  canEdit(): boolean;
  getTool(): ToolId;
  getSelectedId(): string | null;
  /** Selects an object; `keepTool` leaves the current tool active (used right after placing). */
  select(id: string | null, keepTool?: boolean): void;
  /** Layer new objects go to, or null when none is writable. */
  getTargetLayerId(): string | null;
  /** Something visual changed (preview, hover); redraw the overlay. */
  requestRender(): void;
  notify(message: string, tone?: 'info' | 'error'): void;
  /** A note was just placed; let the user type its text. */
  onNoteCreated(id: string): void;
}

interface DragState {
  objectId: string;
  handle: 'from' | 'to' | 'move';
  pointerId: number;
}

/** True for events on the map itself (not on map controls or page UI). */
export function isMapSurface(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (!target.closest('#map, .maplibregl-map, .mapboxgl-map')) return false;
  return !target.closest('.maplibregl-ctrl, .mapboxgl-ctrl, button, a, input, textarea, select');
}

export class PlanInteractions {
  private pendingFrom: string | null = null;
  private pointer: ScreenPoint | null = null;
  private hoverRegion: Region | null = null;
  private pressStart: ScreenPoint | null = null;
  private drag: DragState | null = null;
  private readonly disposers: (() => void)[] = [];

  constructor(private readonly host: InteractionHost) {
    const on = <K extends keyof WindowEventMap>(
      target: Window | SVGSVGElement,
      type: K,
      fn: (ev: WindowEventMap[K]) => void,
      capture: boolean,
    ): void => {
      target.addEventListener(type, fn as EventListener, capture);
      this.disposers.push(() => target.removeEventListener(type, fn as EventListener, capture));
    };
    on(window, 'pointerdown', (e) => this.onWindowPointerDown(e), true);
    on(window, 'click', (e) => this.onWindowClick(e), true);
    on(window, 'pointermove', (e) => this.onPointerMove(e), true);
    on(host.svg, 'pointerdown', (e) => this.onObjectPointerDown(e), false);
    on(host.svg, 'pointermove', (e) => this.onDragMove(e), false);
    on(host.svg, 'pointerup', (e) => this.endDrag(e), false);
    on(host.svg, 'pointercancel', (e) => this.endDrag(e), false);
    // Capture can also end without a pointerup, e.g. when the overlay is hidden mid-drag.
    on(host.svg, 'lostpointercapture', (e) => this.endDrag(e), false);
    on(host.svg, 'wheel', (e) => this.forwardWheel(e), false);
  }

  dispose(): void {
    this.endDrag();
    for (const d of this.disposers.splice(0)) d();
  }

  /** First region of a two-region placement, if one is pending. */
  get pendingFromRegionId(): string | null {
    return this.pendingFrom;
  }

  get pointerPosition(): ScreenPoint | null {
    return this.pointer;
  }

  get hoveredRegion(): Region | null {
    return this.hoverRegion;
  }

  /** Ends any drag and pending placement, e.g. when planning mode is turned off. */
  reset(): void {
    this.endDrag();
    this.cancelPending();
    this.hoverRegion = null;
    this.pointer = null;
  }

  /** Cancels a half-finished two-region placement. Returns true if there was one. */
  cancelPending(): boolean {
    if (!this.pendingFrom) return false;
    this.pendingFrom = null;
    this.host.requestRender();
    return true;
  }

  private placementTool(): Exclude<ToolId, 'select'> | null {
    const tool = this.host.getTool();
    return tool !== 'select' && this.host.canEdit() ? tool : null;
  }

  private regionAt(x: number, y: number): Region | null {
    const index = this.host.getIndex();
    const geo = this.host.projection.unproject(x, y);
    return index && geo ? findRegionAt(index, geo.lng, geo.lat) : null;
  }

  // ---------------------------------------------------------------------------------------------
  // Placement on the map
  // ---------------------------------------------------------------------------------------------

  private onWindowPointerDown(ev: PointerEvent): void {
    this.pressStart = ev.button === 0 && isMapSurface(ev.target) ? { x: ev.clientX, y: ev.clientY } : null;
  }

  private onWindowClick(ev: MouseEvent): void {
    const start = this.pressStart;
    this.pressStart = null;
    if (ev.button !== 0 || !isMapSurface(ev.target)) return;
    const isClick = !!start && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) <= CLICK_SLOP_PX;

    const tool = this.placementTool();
    if (!tool) {
      // Select tool: clicking empty map clears the selection; the game still receives the click.
      if (isClick && this.host.canEdit() && this.host.getSelectedId()) this.host.select(null);
      return;
    }
    if (!isClick) return;
    // Keep the game from treating the placement click as its own (e.g. opening a region panel).
    ev.preventDefault();
    ev.stopPropagation();

    const plan = this.host.store.getActivePlan();
    const layerId = this.host.getTargetLayerId();
    if (!plan) return;
    if (!layerId) {
      this.host.notify('All layers are locked. Unlock a layer to add objects.', 'error');
      return;
    }

    if (tool === 'note') {
      // Notes are free annotations: they stay exactly where they were placed, also over water.
      const geo = this.host.projection.unproject(ev.clientX, ev.clientY);
      if (geo) this.placeNote(plan.meta.id, layerId, geo.lng, geo.lat);
      return;
    }

    const region = this.regionAt(ev.clientX, ev.clientY);
    if (!region) {
      this.host.notify('No region there. Click on land inside a region.', 'error');
      return;
    }
    this.place(plan.meta.id, layerId, tool, region);
  }

  private placeNote(planId: string, layerId: string, lng: number, lat: number): void {
    const obj = this.create(layerId, { type: 'note', text: '', anchor: { kind: 'lng_lat', lng, lat } });
    if (this.host.store.addObject(planId, obj)) {
      this.host.select(obj.id, true);
      this.host.onNoteCreated(obj.id);
    }
  }

  private place(
    planId: string,
    layerId: string,
    tool: Exclude<ToolId, 'select' | 'note'>,
    region: Region,
  ): void {
    const { store } = this.host;

    if (OBJECT_KINDS[tool].twoRegions) {
      if (!this.pendingFrom) {
        this.pendingFrom = region.id;
        this.host.requestRender();
        return;
      }
      if (this.pendingFrom === region.id) return;
      const obj = this.create(layerId, {
        type: tool as ConnectorObject['type'],
        fromRegionId: this.pendingFrom,
        toRegionId: region.id,
      });
      this.pendingFrom = null;
      if (store.addObject(planId, obj)) this.host.select(obj.id, true);
      return;
    }

    const obj = this.create(layerId, { type: tool, regionId: region.id });
    if (store.addObject(planId, obj)) this.host.select(obj.id, true);
  }

  private create<T extends Partial<PlanObject>>(layerId: string, fields: T): PlanObject {
    const t = nowIso();
    return {
      id: newId('obj'),
      layerId,
      visible: true,
      locked: false,
      style: { ...OBJECT_KINDS[fields.type!].defaultStyle },
      createdAt: t,
      updatedAt: t,
      ...fields,
    } as unknown as PlanObject;
  }

  private onPointerMove(ev: PointerEvent): void {
    if (this.drag) return;
    const tool = this.placementTool();
    if (!tool) {
      if (this.hoverRegion || this.pointer) {
        this.hoverRegion = null;
        this.pointer = null;
        this.host.requestRender();
      }
      return;
    }
    this.pointer = { x: ev.clientX, y: ev.clientY };
    const overMap = isMapSurface(ev.target);
    const region = overMap ? this.regionAt(ev.clientX, ev.clientY) : null;
    if (region !== this.hoverRegion || this.pendingFrom || overMap) {
      this.hoverRegion = region;
      this.host.requestRender();
    }
  }

  /** Plan objects sit above the map; pass wheel events through so zooming works anywhere. */
  private forwardWheel(ev: WheelEvent): void {
    const canvas = document.querySelector('#map canvas, .maplibregl-canvas, .mapboxgl-canvas');
    if (!canvas) return;
    ev.preventDefault();
    canvas.dispatchEvent(new WheelEvent('wheel', ev));
  }

  // ---------------------------------------------------------------------------------------------
  // Selecting and dragging existing objects
  // ---------------------------------------------------------------------------------------------

  private onObjectPointerDown(ev: PointerEvent): void {
    if (ev.button !== 0 || !this.host.canEdit() || this.host.getTool() !== 'select') return;
    const target = ev.target as Element | null;
    const group = target?.closest('[data-wbp-id]');
    const id = group?.getAttribute('data-wbp-id');
    if (!id) return;
    ev.preventDefault();
    ev.stopPropagation();

    const handle = target?.closest('[data-wbp-handle]')?.getAttribute('data-wbp-handle');
    if (handle === 'from' || handle === 'to' || handle === 'move') {
      this.drag = { objectId: id, handle, pointerId: ev.pointerId };
      this.host.svg.setPointerCapture(ev.pointerId);
      this.host.store.beginGesture();
      return;
    }
    this.host.select(id);
  }

  private onDragMove(ev: PointerEvent): void {
    const drag = this.drag;
    if (!drag || ev.pointerId !== drag.pointerId) return;
    if (!this.host.canEdit()) {
      this.endDrag();
      return;
    }
    const plan = this.host.store.getActivePlan();
    const obj = plan?.objects.find((o) => o.id === drag.objectId);
    if (!plan || !obj) return;

    const region = this.regionAt(ev.clientX, ev.clientY);
    const { store } = this.host;
    if (drag.handle === 'from' && 'fromRegionId' in obj && region) {
      if (region.id !== obj.toRegionId) store.updateObject(plan.meta.id, obj.id, { fromRegionId: region.id });
    } else if (drag.handle === 'to' && 'toRegionId' in obj && region) {
      if (region.id !== obj.fromRegionId) store.updateObject(plan.meta.id, obj.id, { toRegionId: region.id });
    } else if (drag.handle === 'move' && obj.type === 'note') {
      const geo = this.host.projection.unproject(ev.clientX, ev.clientY);
      if (geo)
        store.updateObject(plan.meta.id, obj.id, { anchor: { kind: 'lng_lat', lng: geo.lng, lat: geo.lat } });
    } else if (drag.handle === 'move' && 'regionId' in obj && region) {
      store.updateObject(plan.meta.id, obj.id, { regionId: region.id });
    }
  }

  private endDrag(ev?: PointerEvent): void {
    const drag = this.drag;
    if (!drag || (ev && ev.pointerId !== drag.pointerId)) return;
    // Clear first: releasing capture can dispatch `lostpointercapture`, which calls back into here.
    this.drag = null;
    this.host.store.endGesture();
    if (this.host.svg.hasPointerCapture(drag.pointerId)) this.host.svg.releasePointerCapture(drag.pointerId);
  }
}
