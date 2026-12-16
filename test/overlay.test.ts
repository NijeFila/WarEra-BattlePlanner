// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRegionIndex } from '@/geometry/topology';
import { MapProjection } from '@/map/projection';
import { OverlayRenderer, type RenderState } from '@/overlay/renderer';
import { isMapSurface, PlanInteractions, type InteractionHost } from '@/overlay/interactions';
import { PlanStore } from '@/store/planStore';
import type { ConnectorObject, Plan, PlanObject, ToolId } from '@/model/types';
import { TOPOLOGY } from './fixtures/topology';

const index = buildRegionIndex(TOPOLOGY);

/** Camera that shows the fixture's 0..100 degree range around the equator on a 1000x500 map. */
function projection(): MapProjection {
  const p = new MapProjection();
  p.setCamera({
    longitude: 50,
    latitude: 10,
    zoom: 2.5,
    pitch: 0,
    bearing: 0,
    padding: { top: 0, bottom: 0, left: 0, right: 0 },
    left: 0,
    top: 0,
    width: 1000,
    height: 500,
  });
  return p;
}

const T = '2026-01-01T00:00:00.000Z';
const common = { visible: true, locked: false, createdAt: T, updatedAt: T };

function plan(objects: PlanObject[], layerOverrides: Partial<Plan['layers'][number]>[] = []): Plan {
  return {
    meta: { id: 'p', name: 'Test', createdAt: T, updatedAt: T },
    layers: [
      { id: 'top', name: 'Top', visible: true, locked: false, order: 0, ...layerOverrides[0] },
      { id: 'bottom', name: 'Bottom', visible: true, locked: false, order: 1, ...layerOverrides[1] },
    ],
    objects,
  };
}

function render(p: Plan, overrides: Partial<RenderState> = {}): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  new OverlayRenderer(svg, projection()).render({
    plan: p,
    index,
    selectedId: null,
    interactive: true,
    editing: true,
    preview: null,
    hover: null,
    caption: null,
    ...overrides,
  });
  return svg;
}

describe('OverlayRenderer', () => {
  const arrow = (id: string, layerId: string, stroke?: string): ConnectorObject => ({
    ...common,
    id,
    layerId,
    type: 'attack_arrow',
    fromRegionId: 'A',
    toRegionId: 'D',
    ...(stroke ? { style: { stroke } } : {}),
  });

  it('gives each arrow color its own arrowhead', () => {
    const svg = render(
      plan([arrow('a', 'top', '#00ff00'), arrow('b', 'top', '#0000ff'), arrow('c', 'top', '#00ff00')]),
    );
    const heads = svg.querySelectorAll('marker path');
    expect([...heads].map((h) => h.getAttribute('fill')).sort()).toEqual(['#0000ff', '#00ff00']);
    const ref = svg.querySelector('[data-wbp-id="b"] path[marker-end]')?.getAttribute('marker-end');
    const marker = svg.querySelector(`marker${ref!.slice(4, -1)}`);
    expect(marker?.querySelector('path')?.getAttribute('fill')).toBe('#0000ff');
  });

  it('skips hidden objects, hidden layers and unknown regions', () => {
    const svg = render(
      plan(
        [
          arrow('shown', 'top'),
          { ...arrow('hidden', 'top'), visible: false },
          arrow('in-hidden-layer', 'bottom'),
          { ...arrow('unknown', 'top'), toRegionId: 'nowhere' },
        ],
        [{}, { visible: false }],
      ),
    );
    expect([...svg.querySelectorAll('[data-wbp-id]')].map((g) => g.getAttribute('data-wbp-id'))).toEqual([
      'shown',
    ]);
  });

  it('draws layers listed first on top', () => {
    const svg = render(plan([arrow('upper', 'top'), arrow('lower', 'bottom')]));
    expect([...svg.querySelectorAll('[data-wbp-id]')].map((g) => g.getAttribute('data-wbp-id'))).toEqual([
      'lower',
      'upper',
    ]);
  });

  it('shows handles only for the selected, editable object', () => {
    const objects = [arrow('a', 'top'), arrow('b', 'bottom')];
    expect(render(plan(objects), { selectedId: 'a' }).querySelectorAll('[data-wbp-handle]')).toHaveLength(2);
    expect(
      render(plan(objects), { selectedId: 'a', editing: false }).querySelectorAll('[data-wbp-handle]'),
    ).toHaveLength(0);
    expect(
      render(plan(objects, [{}, { locked: true }]), { selectedId: 'b' }).querySelectorAll(
        '[data-wbp-handle]',
      ),
    ).toHaveLength(0);
  });

  it('renders labels and multi-line notes as text', () => {
    const svg = render(
      plan([
        { ...arrow('a', 'top'), label: 'Main push' },
        {
          ...common,
          id: 'n',
          layerId: 'top',
          type: 'note',
          text: 'Hold\nthe line',
          anchor: { kind: 'region_centroid', regionId: 'B' },
        },
      ]),
    );
    expect([...svg.querySelectorAll('tspan')].map((t) => t.textContent)).toEqual([
      'Main push',
      'Hold',
      'the line',
    ]);
  });

  it('draws arrows across the antimeridian the short way', () => {
    const p = new MapProjection();
    p.setCamera({
      longitude: 180,
      latitude: 0,
      zoom: 3,
      pitch: 0,
      bearing: 0,
      padding: { top: 0, bottom: 0, left: 0, right: 0 },
      left: 0,
      top: 0,
      width: 1000,
      height: 500,
    });
    const region = (id: string, lng: number) => ({ ...index.regions[0]!, id, name: id, anchor: [lng, 0] });
    const wrapIndex = {
      regions: [],
      byId: new Map([
        ['west', region('west', 175)],
        ['east', region('east', -175)],
      ]),
    } as unknown as typeof index;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    new OverlayRenderer(svg, p).render({
      plan: plan([{ ...arrow('a', 'top'), fromRegionId: 'west', toRegionId: 'east' }]),
      index: wrapIndex,
      selectedId: null,
      interactive: false,
      editing: true,
      preview: null,
      hover: null,
      caption: null,
    });
    const d = svg.querySelector('[data-wbp-id="a"] path[marker-end]')!.getAttribute('d')!;
    const xs = [...d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => Number(m[1]));
    expect(xs.length).toBeGreaterThan(1);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(200);
  });

  it('draws nothing until the map camera is known', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    new OverlayRenderer(svg, new MapProjection()).render({
      plan: plan([arrow('a', 'top')]),
      index,
      selectedId: null,
      interactive: false,
      editing: true,
      preview: null,
      hover: null,
      caption: null,
    });
    expect(svg.querySelectorAll('[data-wbp-id]')).toHaveLength(0);
  });
});

describe('PlanInteractions', () => {
  let store: PlanStore;
  let interactions: PlanInteractions;
  let canvas: HTMLCanvasElement;
  let tool: ToolId;
  let selected: string | null;
  const notify = vi.fn();
  const proj = projection();

  beforeEach(async () => {
    document.body.innerHTML =
      '<div id="map"><canvas class="maplibregl-canvas"></canvas><div class="maplibregl-ctrl"><button>+</button></div></div>';
    canvas = document.querySelector('canvas')!;
    store = new PlanStore({ get: async () => ({}), set: async () => true }, 0);
    await store.hydrate();
    tool = 'select';
    selected = null;
    notify.mockReset();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    document.body.append(svg);
    const host: InteractionHost = {
      store,
      projection: proj,
      svg,
      getIndex: () => index,
      canEdit: () => true,
      getTool: () => tool,
      getSelectedId: () => selected,
      select: (id) => (selected = id),
      getTargetLayerId: () => store.getActivePlan()!.layers[0]!.id,
      requestRender: () => {},
      notify,
      onNoteCreated: () => {},
    };
    interactions = new PlanInteractions(host);
  });

  afterEach(() => interactions.dispose());

  /** Screen position of a lng/lat in the test camera. */
  const at = (lng: number, lat: number) => proj.project(lng, lat)!;

  function click(
    x: number,
    y: number,
    target: Element = canvas,
    moveTo?: { x: number; y: number },
  ): MouseEvent {
    target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y }));
    const end = moveTo ?? { x, y };
    const ev = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: end.x,
      clientY: end.y,
    });
    target.dispatchEvent(ev);
    return ev;
  }

  const objects = () => store.getActivePlan()!.objects;

  it('places a marker on the clicked region and keeps the click from the game', () => {
    tool = 'revolt_marker';
    const p = at(5, 5);
    const ev = click(p.x, p.y);
    expect(objects()).toMatchObject([{ type: 'revolt_marker', regionId: 'A' }]);
    expect(ev.defaultPrevented).toBe(true);
    expect(selected).toBe(objects()[0]!.id);
  });

  it('places an arrow with two clicks', () => {
    tool = 'attack_arrow';
    const a = at(5, 5);
    const d = at(75, 5);
    click(a.x, a.y);
    expect(interactions.pendingFromRegionId).toBe('A');
    expect(objects()).toHaveLength(0);
    click(d.x, d.y);
    expect(objects()).toMatchObject([{ type: 'attack_arrow', fromRegionId: 'A', toRegionId: 'D' }]);
    expect(interactions.pendingFromRegionId).toBeNull();
  });

  it('treats a drag as map panning, not a placement', () => {
    tool = 'generic_marker';
    const p = at(5, 5);
    const ev = click(p.x, p.y, canvas, { x: p.x + 40, y: p.y });
    expect(objects()).toHaveLength(0);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('ignores clicks on map controls', () => {
    tool = 'generic_marker';
    const button = document.querySelector('.maplibregl-ctrl button')!;
    expect(isMapSurface(button)).toBe(false);
    expect(isMapSurface(canvas)).toBe(true);
    const p = at(5, 5);
    click(p.x, p.y, button);
    expect(objects()).toHaveLength(0);
  });

  it('reports clicks outside any region', () => {
    tool = 'generic_marker';
    const water = at(15, 5);
    click(water.x, water.y);
    expect(objects()).toHaveLength(0);
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('No region'), 'error');
  });

  it('pins notes exactly where clicked, even outside regions', () => {
    tool = 'note';
    const water = at(15, 5);
    click(water.x, water.y);
    const note = objects()[0];
    expect(note?.type).toBe('note');
    expect(note?.type === 'note' && note.anchor.kind).toBe('lng_lat');
    const anchor = note?.type === 'note' && note.anchor.kind === 'lng_lat' ? note.anchor : null;
    expect(anchor?.lng).toBeCloseTo(15, 6);
    expect(anchor?.lat).toBeCloseTo(5, 6);
    expect(notify).not.toHaveBeenCalled();
  });

  it('clears the selection on a plain map click with the select tool', () => {
    selected = 'something';
    const p = at(5, 5);
    const ev = click(p.x, p.y);
    expect(selected).toBeNull();
    expect(ev.defaultPrevented).toBe(false);
  });

  it('ends a handle drag when pointer capture is lost', () => {
    const svg = document.querySelector('svg')!;
    Object.assign(svg, {
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
      hasPointerCapture: () => true,
    });
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('data-wbp-id', 'x');
    const handle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    handle.setAttribute('data-wbp-handle', 'move');
    g.append(handle);
    svg.append(g);

    handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 7 }));
    svg.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 7 }));

    // With the drag's gesture closed, each edit is its own undo step again.
    const planId = store.getActivePlan()!.meta.id;
    const layerId = store.getActivePlan()!.layers[0]!.id;
    const marker = (id: string): PlanObject => ({
      ...common,
      id,
      layerId,
      type: 'generic_marker',
      regionId: 'A',
    });
    store.addObject(planId, marker('m1'));
    store.addObject(planId, marker('m2'));
    store.undo();
    expect(objects().map((o) => o.id)).toEqual(['m1']);
  });

  it('cancels a pending arrow', () => {
    tool = 'support_arrow';
    const p = at(5, 5);
    click(p.x, p.y);
    expect(interactions.cancelPending()).toBe(true);
    expect(interactions.pendingFromRegionId).toBeNull();
    expect(interactions.cancelPending()).toBe(false);
  });
});
