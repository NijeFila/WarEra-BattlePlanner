/**
 * Holds decoded region topology for the current page session (not persisted in plans).
 * Source: WarEra `map.getMapData` (tRPC GET) — full Topology in `result.data.map`.
 * `region.getById` (POST) does not always include `map`; paste-JSON fallback accepts any payload with Topology.
 */

import type { WareraRegionPayload } from '@/api/warera';
import { buildRegionIndex, type RegionSpatialIndex } from '@/geometry/topology';

export class RegionIndexHolder {
  private index: RegionSpatialIndex | null = null;

  clear(): void {
    this.index = null;
  }

  setFromWareraPayload(payload: WareraRegionPayload | null): void {
    if (!payload?.map) {
      this.index = null;
      return;
    }
    this.index = buildRegionIndex(payload.map);
  }

  get(): RegionSpatialIndex | null {
    return this.index;
  }
}
