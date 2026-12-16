/**
 * Draws the active plan into the overlay SVG. Each render rebuilds the object layer from scratch; plans are
 * small, and rebuilding keeps the DOM a pure function of the plan and camera.
 *
 * Coordinates are viewport CSS pixels: the SVG covers the viewport without a viewBox, so user units equal
 * `clientX` / `clientY`.
 */

import type { ConnectorObject, Layer, Plan, PlanObject } from '@/model/types';
import { isConnector, isMarker } from '@/model/types';
import { OBJECT_KINDS, primaryColor } from '@/model/objectKinds';
import type { RegionIndex } from '@/geometry/topology';
import { regionAnchor } from '@/geometry/topology';
import type { MapProjection, ScreenPoint } from '@/map/projection';
import { wrapNear } from '@/map/projection';
import type { Pt } from './svgPaths';
import { curveMidpoint, curvePath, linePath, starPath } from './svgPaths';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Arrow curvature: attacks bow one way, support the other, so opposing arrows do not overlap. */
const BEND: Record<ConnectorObject['type'], number> = {
  attack_arrow: 0.12,
  support_arrow: -0.12,
  defense_line: 0,
};

export interface RenderState {
  plan: Plan | null;
  index: RegionIndex | null;
  selectedId: string | null;
  /** Objects react to the pointer (select tool active). */
  interactive: boolean;
  /** Editing affordances (handles, previews, hover label). Off for briefing screenshots. */
  editing: boolean;
  /** First region of a two-region tool and the current pointer, while placing. */
  preview: { fromRegionId: string; type: ConnectorObject['type']; pointer: ScreenPoint | null } | null;
  /** Region under the pointer while a placement tool is active. */
  hover: { name: string; pointer: ScreenPoint } | null;
  /** Title card for briefing screenshots. */
  caption: BriefingCaption | null;
}

export interface BriefingCaption {
  title: string;
  subtitle: string;
  legend: { color: string; label: string }[];
}

function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent?.appendChild(node);
  return node;
}

/** Text with a dark outline so it stays readable on any map color. Supports multiple lines. */
function haloText(
  parent: Element,
  text: string,
  at: Pt,
  opts: { size: number; color: string; anchor?: string },
): void {
  const lines = text.split('\n').slice(0, 12);
  const node = el(
    'text',
    {
      x: at.x,
      y: at.y,
      'font-size': opts.size,
      'font-family': 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      'font-weight': 600,
      fill: opts.color,
      stroke: 'rgba(10, 12, 18, 0.9)',
      'stroke-width': Math.max(2.5, opts.size / 4),
      'stroke-linejoin': 'round',
      'paint-order': 'stroke',
      'text-anchor': opts.anchor ?? 'start',
      class: 'wbp-text',
    },
    parent,
  );
  lines.forEach((line, i) => {
    const span = el('tspan', { x: at.x, dy: i === 0 ? 0 : '1.2em' }, node);
    span.textContent = line || ' ';
  });
}

export class OverlayRenderer {
  private readonly defs: SVGDefsElement;
  private readonly root: SVGGElement;
  private readonly markers = new Set<string>();

  constructor(
    svg: SVGSVGElement,
    private readonly projection: MapProjection,
  ) {
    this.defs = el('defs', {}, svg);
    this.root = el('g', { class: 'wbp-objects' }, svg);
  }

  clear(): void {
    this.root.replaceChildren();
  }

  render(state: RenderState): void {
    this.clear();
    const { plan, index } = state;
    if (!plan || !index || !this.projection.ready) return;

    const layers = new Map(plan.layers.map((l) => [l.id, l]));
    // Layers listed first in the panel are drawn last, i.e. on top.
    const ordered = plan.objects
      .filter((o) => o.visible && layers.get(o.layerId)?.visible !== false)
      .sort((a, b) => (layers.get(b.layerId)?.order ?? 0) - (layers.get(a.layerId)?.order ?? 0));

    for (const obj of ordered) {
      const layer = layers.get(obj.layerId);
      this.renderObject(obj, layer, state);
    }
    if (state.editing) {
      this.renderPreview(state);
      this.renderHover(state);
    }
    if (state.caption) this.renderCaption(state.caption);
  }

  private anchorOf(index: RegionIndex, regionId: string): Pt | null {
    const a = regionAnchor(index, regionId);
    return a ? this.projection.project(a[0], a[1]) : null;
  }

  /** Both ends of a connector, with the target on the same world copy as the source (the short way round). */
  private connectorEnds(index: RegionIndex, obj: ConnectorObject): [Pt, Pt] | null {
    const from = regionAnchor(index, obj.fromRegionId);
    const to = regionAnchor(index, obj.toRegionId);
    if (!from || !to) return null;
    const fromLng = wrapNear(from[0], this.projection.getCamera()?.longitude ?? 0);
    const a = this.projection.project(fromLng, from[1], fromLng);
    const b = this.projection.project(to[0], to[1], fromLng);
    return a && b ? [a, b] : null;
  }

  private notePoint(index: RegionIndex, obj: PlanObject): Pt | null {
    if (obj.type !== 'note') return null;
    return obj.anchor.kind === 'region_centroid'
      ? this.anchorOf(index, obj.anchor.regionId)
      : this.projection.project(obj.anchor.lng, obj.anchor.lat);
  }

  private renderObject(obj: PlanObject, layer: Layer | undefined, state: RenderState): void {
    const index = state.index!;
    const selected = state.selectedId === obj.id;
    const editable = state.editing && selected && !obj.locked && !layer?.locked;
    const g = el('g', { 'data-wbp-id': obj.id, class: 'wbp-object' });
    g.classList.toggle('wbp-interactive', state.interactive);
    g.classList.toggle('wbp-selected', selected && state.editing);
    const color = primaryColor(obj);

    if (isConnector(obj)) {
      const ends = this.connectorEnds(index, obj);
      if (!ends) return;
      const [a, b] = ends;
      const bend = BEND[obj.type];
      const d = bend ? curvePath(a, b, bend) : linePath(a, b);
      const width = obj.style?.strokeWidth ?? OBJECT_KINDS[obj.type].defaultStyle.strokeWidth ?? 3;

      el('path', { d, class: 'wbp-hit', 'stroke-width': Math.max(14, width + 10) }, g);
      if (selected && state.editing) el('path', { d, class: 'wbp-halo', 'stroke-width': width + 8 }, g);
      const path = el(
        'path',
        { d, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round' },
        g,
      );
      if (obj.type === 'defense_line') {
        path.setAttribute('stroke-dasharray', `${width * 2} ${width * 1.2}`);
        path.setAttribute('opacity', String(obj.style?.opacity ?? 0.9));
      } else {
        path.setAttribute('marker-end', `url(#${this.arrowhead(color)})`);
        if (obj.style?.opacity !== undefined) path.setAttribute('opacity', String(obj.style.opacity));
      }

      if (obj.label) {
        const mid = bend ? curveMidpoint(a, b, bend) : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        haloText(g, obj.label, { x: mid.x, y: mid.y - 8 }, { size: 13, color: '#ffffff', anchor: 'middle' });
      }
      if (editable) {
        this.handle(g, a, 'from');
        this.handle(g, b, 'to');
      }
    } else if (isMarker(obj)) {
      const p = this.anchorOf(index, obj.regionId);
      if (!p) return;
      el('circle', { cx: p.x, cy: p.y, r: 16, class: 'wbp-hit' }, g);
      if (selected && state.editing) el('circle', { cx: p.x, cy: p.y, r: 17, class: 'wbp-halo-fill' }, g);
      if (obj.type === 'revolt_marker') {
        el('path', { d: starPath(p, 14, 6), fill: color, stroke: '#0a0c12', 'stroke-width': 1.5 }, g);
      } else {
        el(
          'circle',
          {
            cx: p.x,
            cy: p.y,
            r: 9,
            fill: obj.style?.fill ?? 'rgba(255, 255, 255, 0.15)',
            stroke: color,
            'stroke-width': obj.style?.strokeWidth ?? 2.5,
          },
          g,
        );
      }
      if (obj.label) haloText(g, obj.label, { x: p.x + 18, y: p.y + 4 }, { size: 13, color: '#ffffff' });
      if (editable) this.handle(g, p, 'move');
    } else {
      const p = this.notePoint(index, obj);
      if (!p) return;
      const size = obj.style?.fontSize ?? 14;
      const text = obj.text.trim() || obj.label || 'Note';
      el('circle', { cx: p.x, cy: p.y, r: 4, fill: color, stroke: '#0a0c12', 'stroke-width': 1.5 }, g);
      haloText(g, text, { x: p.x + 9, y: p.y - 7 }, { size, color });
      // The text bounding box is only known after layout, so the hit area is a generous estimate.
      const lines = text.split('\n');
      const longest = Math.max(...lines.map((l) => l.length));
      el(
        'rect',
        {
          x: p.x - 6,
          y: p.y - 7 - size,
          width: Math.min(600, longest * size * 0.62 + 20),
          height: lines.length * size * 1.2 + 12,
          class: 'wbp-hit',
        },
        g,
      );
      if (selected && state.editing) el('circle', { cx: p.x, cy: p.y, r: 9, class: 'wbp-halo-fill' }, g);
      if (editable) this.handle(g, p, 'move');
    }

    this.root.appendChild(g);
  }

  private handle(parent: Element, at: Pt, kind: 'from' | 'to' | 'move'): void {
    el('circle', { cx: at.x, cy: at.y, r: 7, class: 'wbp-handle', 'data-wbp-handle': kind }, parent);
  }

  private renderPreview(state: RenderState): void {
    const p = state.preview;
    if (!p || !state.index) return;
    const from = this.anchorOf(state.index, p.fromRegionId);
    if (!from) return;
    const g = el('g', { class: 'wbp-preview' }, this.root);
    const color = OBJECT_KINDS[p.type].color;
    el(
      'circle',
      { cx: from.x, cy: from.y, r: 9, fill: color, 'fill-opacity': 0.35, stroke: color, 'stroke-width': 2 },
      g,
    );
    if (p.pointer) {
      el(
        'path',
        {
          d: linePath(from, p.pointer),
          stroke: color,
          'stroke-width': 2,
          'stroke-dasharray': '6 5',
          'stroke-linecap': 'round',
          fill: 'none',
        },
        g,
      );
    }
  }

  private renderHover(state: RenderState): void {
    if (!state.hover) return;
    const g = el('g', { class: 'wbp-preview' }, this.root);
    haloText(
      g,
      state.hover.name,
      { x: state.hover.pointer.x + 14, y: state.hover.pointer.y + 26 },
      {
        size: 12,
        color: '#ffe8a3',
      },
    );
  }

  /** Plan name, time and legend in the top-left corner of briefing screenshots. */
  private renderCaption(caption: BriefingCaption): void {
    const g = el('g', { class: 'wbp-caption' }, this.root);
    const pad = 14;
    const x = 20 + pad;
    let y = 20 + pad + 16;
    const texts: SVGTextElement[] = [];
    const line = (content: string, size: number, color: string, weight: number, dx = 0): SVGTextElement => {
      const t = el(
        'text',
        { x: x + dx, y, 'font-size': size, 'font-weight': weight, fill: color, class: 'wbp-text' },
        g,
      );
      t.textContent = content;
      texts.push(t);
      return t;
    };
    line(caption.title, 18, '#ffffff', 700);
    y += 20;
    line(caption.subtitle, 12, '#aab4c8', 500);
    for (const item of caption.legend) {
      y += 22;
      el('rect', { x, y: y - 10, width: 18, height: 5, rx: 2, fill: item.color }, g);
      line(item.label, 13, '#e8eaef', 500, 28);
    }
    const width = Math.max(...texts.map((t) => t.getComputedTextLength() + Number(t.getAttribute('x')) - x));
    const card = el('rect', {
      x: 20,
      y: 20,
      width: width + pad * 2,
      height: y - 20 + pad,
      rx: 10,
      fill: 'rgba(10, 12, 18, 0.82)',
      stroke: 'rgba(255, 255, 255, 0.12)',
    });
    g.insertBefore(card, g.firstChild);
  }

  /** Returns the id of an arrowhead marker in `color`, creating it on first use. */
  private arrowhead(color: string): string {
    let hash = 0;
    for (let i = 0; i < color.length; i++) hash = (hash * 31 + color.charCodeAt(i)) | 0;
    const id = `wbp-arrowhead-${(hash >>> 0).toString(36)}`;
    if (!this.markers.has(id)) {
      this.markers.add(id);
      const marker = el(
        'marker',
        {
          id,
          viewBox: '0 0 10 10',
          refX: 6,
          refY: 5,
          markerWidth: 4.5,
          markerHeight: 4.5,
          orient: 'auto-start-reverse',
          markerUnits: 'strokeWidth',
        },
        this.defs,
      );
      el('path', { d: 'M0,0 L10,5 L0,10 L2.5,5 z', fill: color }, marker);
    }
    return id;
  }
}
