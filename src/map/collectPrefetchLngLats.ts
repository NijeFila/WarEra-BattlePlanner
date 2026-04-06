/**
 * Collect unique WGS84 points that need `project()` for the current render pass.
 */

import type { Plan } from '@/model/types';
import type { RegionSpatialIndex } from '@/geometry/topology';
import { getCentroid } from '@/geometry/topology';
import { WBP_DEBUG_TOPOLOGY_OUTLINE_REGION_ID } from '@/config/overlayDebug';

export function lngLatCacheKey(lng: number, lat: number): string {
  return `${lng.toFixed(8)},${lat.toFixed(8)}`;
}

export function collectLngLatsForBridgePrefetch(
  plan: Plan,
  index: RegionSpatialIndex | null,
  pendingTwoRegionFromId: string | null,
  liveCenter: { lng: number; lat: number } | null,
): [number, number][] {
  const seen = new Set<string>();
  const out: [number, number][] = [];
  const add = (lng: number, lat: number): void => {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    const k = lngLatCacheKey(lng, lat);
    if (seen.has(k)) return;
    seen.add(k);
    out.push([lng, lat]);
  };

  if (liveCenter) add(liveCenter.lng, liveCenter.lat);
  if (index && pendingTwoRegionFromId) {
    const c = getCentroid(index, pendingTwoRegionFromId);
    if (c) add(c[0], c[1]);
  }
  if (!index) return out;

  for (const obj of plan.objects) {
    if (!obj.visible) continue;
    switch (obj.type) {
      case 'attack_arrow':
      case 'support_arrow':
      case 'defense_line': {
        const a = getCentroid(index, obj.fromRegionId);
        const b = getCentroid(index, obj.toRegionId);
        if (a) add(a[0], a[1]);
        if (b) add(b[0], b[1]);
        break;
      }
      case 'revolt_marker':
      case 'generic_marker': {
        const c = getCentroid(index, obj.regionId);
        if (c) add(c[0], c[1]);
        break;
      }
      case 'note': {
        if (obj.anchor.kind === 'region_centroid') {
          const c = getCentroid(index, obj.anchor.regionId);
          if (c) add(c[0], c[1]);
        } else {
          add(obj.anchor.lng, obj.anchor.lat);
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/**
 * All geographic points the overlay may project in one `renderer.render` pass (bridge batch source).
 */
export function collectLngLatsForRenderProjection(
  plan: Plan,
  index: RegionSpatialIndex | null,
  pendingTwoRegionFromId: string | null,
  liveCenter: { lng: number; lat: number } | null,
  includeTopologyDebugOutline: boolean,
): [number, number][] {
  const base = collectLngLatsForBridgePrefetch(
    plan,
    index,
    pendingTwoRegionFromId,
    liveCenter,
  );
  if (!includeTopologyDebugOutline || !index) return base;

  const seen = new Set(base.map(([lng, lat]) => lngLatCacheKey(lng, lat)));
  const out: [number, number][] = [...base];
  const add = (lng: number, lat: number): void => {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    const k = lngLatCacheKey(lng, lat);
    if (seen.has(k)) return;
    seen.add(k);
    out.push([lng, lat]);
  };

  const tr = WBP_DEBUG_TOPOLOGY_OUTLINE_REGION_ID
    ? index.regions.find((r) => r.regionId === WBP_DEBUG_TOPOLOGY_OUTLINE_REGION_ID)
    : undefined;
  if (tr) {
    const rings = [tr.outer, ...tr.subPolygons.map((s) => s.outer)];
    for (const ring of rings) {
      for (const ll of ring) {
        add(ll[0]!, ll[1]!);
      }
    }
  }
  return out;
}
