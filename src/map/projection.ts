/**
 * Geographic ↔ screen conversion for the overlay, in viewport CSS pixels (the space of `clientX` / `clientY`).
 *
 * The math reproduces MapLibre's own Web Mercator camera from the snapshot the bridge posts, so projecting here
 * is synchronous and matches `map.project()` for every point in front of the camera.
 */

import { WebMercatorViewport } from '@math.gl/web-mercator';
import type { MapCamera } from './camera';
import { cameraKey } from './camera';

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface LngLat {
  lng: number;
  lat: number;
}

/** Normalizes a longitude into [-180, 180). */
export function normalizeLng(lng: number): number {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

/** Shifts a longitude by whole turns onto the world copy closest to `ref`. */
export function wrapNear(lng: number, ref: number): number {
  return lng + 360 * Math.round((ref - lng) / 360);
}

export class MapProjection {
  private camera: MapCamera | null = null;
  private key = cameraKey(null);
  private viewport: WebMercatorViewport | null = null;
  /** Screen-space shift of the map center caused by camera padding. */
  private offsetX = 0;
  private offsetY = 0;

  /** Updates the camera; returns true when it actually changed. */
  setCamera(camera: MapCamera | null): boolean {
    const key = cameraKey(camera);
    if (key === this.key) return false;
    this.key = key;
    this.camera = camera;
    if (!camera) {
      this.viewport = null;
      return true;
    }
    this.viewport = new WebMercatorViewport({
      width: camera.width,
      height: camera.height,
      longitude: camera.longitude,
      latitude: camera.latitude,
      zoom: camera.zoom,
      pitch: camera.pitch,
      bearing: camera.bearing,
      ...(camera.fovy ? { fovy: camera.fovy } : {}),
    });
    this.offsetX = camera.left + (camera.padding.left - camera.padding.right) / 2;
    this.offsetY = camera.top + (camera.padding.top - camera.padding.bottom) / 2;
    return true;
  }

  get ready(): boolean {
    return this.viewport !== null;
  }

  getCamera(): MapCamera | null {
    return this.camera;
  }

  /**
   * Projects onto the world copy closest to `nearLng` (default: the camera center). The map repeats
   * horizontally, so after panning across the antimeridian a region is visible at `lng ± 360`.
   */
  project(lng: number, lat: number, nearLng = this.camera?.longitude ?? 0): ScreenPoint | null {
    if (!this.viewport) return null;
    const [x, y] = this.viewport.project([wrapNear(lng, nearLng), lat]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x: x! + this.offsetX, y: y! + this.offsetY };
  }

  /** Geographic position under a screen point, with longitude normalized into [-180, 180). */
  unproject(x: number, y: number): LngLat | null {
    if (!this.viewport) return null;
    const [lng, lat] = this.viewport.unproject([x - this.offsetX, y - this.offsetY]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    return { lng: normalizeLng(lng!), lat: lat! };
  }
}
