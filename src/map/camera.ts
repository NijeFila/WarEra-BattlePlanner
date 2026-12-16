/**
 * Map camera snapshot shared between the page-world bridge and the content script, plus the window message
 * protocol they use. Both sides run in the same tab but in different JavaScript worlds, so the camera travels
 * as plain data through `window.postMessage`.
 */

/** Message source tags. The suffix is the protocol version; bump it when the message shape changes. */
export const BRIDGE_SOURCE = 'wbp-bridge/2';
export const CONTENT_SOURCE = 'wbp-content/2';

export interface CameraPadding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Web Mercator camera of the visible map, with the map element's position in viewport CSS pixels. */
export interface MapCamera {
  longitude: number;
  latitude: number;
  zoom: number;
  pitch: number;
  bearing: number;
  /** Vertical field of view in degrees, when the map exposes it. */
  fovy?: number;
  padding: CameraPadding;
  /** Map element bounds in viewport CSS pixels. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Bridge → content: the current camera, or null when no map is available. */
export interface CameraMessage {
  source: typeof BRIDGE_SOURCE;
  type: 'camera';
  camera: MapCamera | null;
}

/** Content → bridge: ask for the current camera (sent after the content script starts listening). */
export interface CameraRequestMessage {
  source: typeof CONTENT_SOURCE;
  type: 'request-camera';
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function isMapCamera(v: unknown): v is MapCamera {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  const p = c.padding as Record<string, unknown> | undefined;
  return (
    ['longitude', 'latitude', 'zoom', 'pitch', 'bearing', 'left', 'top', 'width', 'height'].every((k) =>
      isFiniteNumber(c[k]),
    ) &&
    (c.fovy === undefined || isFiniteNumber(c.fovy)) &&
    typeof p === 'object' &&
    p !== null &&
    ['top', 'bottom', 'left', 'right'].every((k) => isFiniteNumber(p[k])) &&
    (c.width as number) > 0 &&
    (c.height as number) > 0
  );
}

export function isCameraMessage(v: unknown): v is CameraMessage {
  if (typeof v !== 'object' || v === null) return false;
  const m = v as Record<string, unknown>;
  return m.source === BRIDGE_SOURCE && m.type === 'camera' && (m.camera === null || isMapCamera(m.camera));
}

export function isCameraRequestMessage(v: unknown): v is CameraRequestMessage {
  if (typeof v !== 'object' || v === null) return false;
  const m = v as Record<string, unknown>;
  return m.source === CONTENT_SOURCE && m.type === 'request-camera';
}

/** Stable key for change detection (values rounded to sub-pixel / micro-degree precision). */
export function cameraKey(c: MapCamera | null): string {
  if (!c) return 'none';
  const r = (n: number, d = 6): string => n.toFixed(d);
  return [
    r(c.longitude),
    r(c.latitude),
    r(c.zoom),
    r(c.pitch, 3),
    r(c.bearing, 3),
    r(c.fovy ?? 0, 3),
    c.padding.top,
    c.padding.bottom,
    c.padding.left,
    c.padding.right,
    r(c.left, 1),
    r(c.top, 1),
    r(c.width, 1),
    r(c.height, 1),
  ].join('|');
}
