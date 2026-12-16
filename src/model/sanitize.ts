/**
 * Validation for plans coming from storage, files or share codes.
 *
 * Anything that does not match the model is repaired or dropped rather than trusted: invalid objects are skipped,
 * unknown layer references are reassigned, strings are length-capped and colors are restricted to plain CSS color
 * syntax. A plan that cannot be repaired yields `null`.
 */

import type {
  ConnectorObject,
  Layer,
  MarkerObject,
  NoteObject,
  ObjectStyle,
  Plan,
  PlanObject,
  PointAnchor,
} from './types';
import { CONNECTOR_TYPES, MARKER_TYPES } from './types';
import { newId, nowIso } from '@/util/ids';

export interface SizeLimits {
  planName: number;
  layerName: number;
  label: number;
  noteText: number;
  id: number;
  layers: number;
  objects: number;
}

/** Limits for text typed in the panel and for adding layers and objects. */
export const LIMITS: SizeLimits = {
  planName: 120,
  layerName: 80,
  label: 200,
  noteText: 2000,
  id: 128,
  layers: 64,
  objects: 5000,
};

/** Imported plans can come from anywhere; these caps only bound hostile input and sit far above normal use. */
export const IMPORT_LIMITS: SizeLimits = {
  planName: 1000,
  layerName: 1000,
  label: 2000,
  noteText: 20_000,
  id: 256,
  layers: 500,
  objects: 20_000,
};

/** Stored plans were written by the extension itself, possibly by older versions, and are never truncated. */
export const STORED_LIMITS: SizeLimits = {
  planName: Infinity,
  layerName: Infinity,
  label: Infinity,
  noteText: Infinity,
  id: Infinity,
  layers: Infinity,
  objects: Infinity,
};

export const DEFAULT_LAYER_NAME = 'Layer 1';

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

function text(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  // Strip control characters except tab and newline.
  const s = v.replace(/\p{Cc}/gu, (c) => (c === '\n' || c === '\t' ? c : ''));
  return s.slice(0, max);
}

/** Ids are never truncated (that would break references); overlong ones are rejected. */
function id(v: unknown, max: number): string | undefined {
  const s = text(v, Infinity);
  return s && s.trim() && s.length <= max ? s : undefined;
}

function finite(v: unknown, min: number, max: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
}

function timestamp(v: unknown, fallback: string): string {
  return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : fallback;
}

const COLOR_PATTERN =
  /^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|(rgb|hsl)a?\([0-9.,%\s/deg]+\)|[a-z]{3,20})$/i;

export function sanitizeColor(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  return s.length <= 64 && COLOR_PATTERN.test(s) ? s : undefined;
}

function sanitizeStyle(v: unknown): ObjectStyle | undefined {
  if (!isRecord(v)) return undefined;
  const style: ObjectStyle = {
    stroke: sanitizeColor(v.stroke),
    fill: sanitizeColor(v.fill),
    strokeWidth: finite(v.strokeWidth, 0.5, 24),
    opacity: finite(v.opacity, 0, 1),
    fontSize: finite(v.fontSize, 8, 72),
  };
  for (const key of Object.keys(style) as (keyof ObjectStyle)[]) {
    if (style[key] === undefined) delete style[key];
  }
  return Object.keys(style).length ? style : undefined;
}

function sanitizeAnchor(v: unknown, limits: SizeLimits): PointAnchor | undefined {
  if (!isRecord(v)) return undefined;
  if (v.kind === 'region_centroid') {
    const regionId = id(v.regionId, limits.id);
    return regionId ? { kind: 'region_centroid', regionId } : undefined;
  }
  if (v.kind === 'lng_lat') {
    const lng = finite(v.lng, -180, 180);
    const lat = finite(v.lat, -90, 90);
    return lng !== undefined && lat !== undefined ? { kind: 'lng_lat', lng, lat } : undefined;
  }
  return undefined;
}

function sanitizeObject(
  v: unknown,
  layerIds: Set<string>,
  fallbackLayerId: string,
  limits: SizeLimits,
): PlanObject | null {
  if (!isRecord(v)) return null;
  const objectId = id(v.id, limits.id);
  if (!objectId || typeof v.type !== 'string') return null;
  const now = nowIso();
  const base = {
    id: objectId,
    layerId: typeof v.layerId === 'string' && layerIds.has(v.layerId) ? v.layerId : fallbackLayerId,
    visible: typeof v.visible === 'boolean' ? v.visible : true,
    locked: typeof v.locked === 'boolean' ? v.locked : false,
    label: text(v.label, limits.label) || undefined,
    style: sanitizeStyle(v.style),
    createdAt: timestamp(v.createdAt, now),
    updatedAt: timestamp(v.updatedAt, now),
  };
  if (!base.label) delete base.label;
  if (!base.style) delete base.style;

  if ((CONNECTOR_TYPES as readonly string[]).includes(v.type)) {
    const fromRegionId = id(v.fromRegionId, limits.id);
    const toRegionId = id(v.toRegionId, limits.id);
    if (!fromRegionId || !toRegionId) return null;
    return { ...base, type: v.type as ConnectorObject['type'], fromRegionId, toRegionId };
  }
  if ((MARKER_TYPES as readonly string[]).includes(v.type)) {
    const regionId = id(v.regionId, limits.id);
    if (!regionId) return null;
    return { ...base, type: v.type as MarkerObject['type'], regionId };
  }
  if (v.type === 'note') {
    const anchor = sanitizeAnchor(v.anchor, limits);
    if (!anchor) return null;
    return { ...base, type: 'note', text: text(v.text, limits.noteText) ?? '', anchor } satisfies NoteObject;
  }
  return null;
}

function sanitizeLayers(v: unknown, limits: SizeLimits): Layer[] {
  const seen = new Set<string>();
  const layers: Layer[] = [];
  for (const raw of Array.isArray(v) ? v.slice(0, limits.layers) : []) {
    if (!isRecord(raw)) continue;
    const layerId = id(raw.id, limits.id);
    if (!layerId || seen.has(layerId)) continue;
    seen.add(layerId);
    layers.push({
      id: layerId,
      name: text(raw.name, limits.layerName)?.trim() || `Layer ${layers.length + 1}`,
      visible: typeof raw.visible === 'boolean' ? raw.visible : true,
      locked: typeof raw.locked === 'boolean' ? raw.locked : false,
      order: finite(raw.order, -1e6, 1e6) ?? layers.length,
    });
  }
  // Normalize ordering to 0..n-1 while keeping the stored relative order.
  layers.sort((a, b) => a.order - b.order).forEach((l, i) => (l.order = i));
  return layers;
}

export function sanitizePlan(v: unknown, limits: SizeLimits = IMPORT_LIMITS): Plan | null {
  if (!isRecord(v) || !isRecord(v.meta)) return null;
  const planId = id(v.meta.id, limits.id);
  if (!planId) return null;
  const now = nowIso();

  const layers = sanitizeLayers(v.layers, limits);
  if (!layers.length) {
    layers.push({ id: newId('layer'), name: DEFAULT_LAYER_NAME, visible: true, locked: false, order: 0 });
  }
  const layerIds = new Set(layers.map((l) => l.id));

  const objects: PlanObject[] = [];
  const seenObjects = new Set<string>();
  for (const raw of Array.isArray(v.objects) ? v.objects.slice(0, limits.objects) : []) {
    const obj = sanitizeObject(raw, layerIds, layers[0]!.id, limits);
    if (obj && !seenObjects.has(obj.id)) {
      seenObjects.add(obj.id);
      objects.push(obj);
    }
  }

  return {
    meta: {
      id: planId,
      name: text(v.meta.name, limits.planName)?.trim() || 'Untitled plan',
      createdAt: timestamp(v.meta.createdAt, now),
      updatedAt: timestamp(v.meta.updatedAt, now),
    },
    layers,
    objects,
  };
}
