import { describe, expect, it } from 'vitest';
import type { MapCamera } from '@/map/camera';
import { BRIDGE_SOURCE, cameraKey, isCameraMessage, isCameraRequestMessage, isMapCamera } from '@/map/camera';
import { MapProjection, normalizeLng, wrapNear } from '@/map/projection';

const camera = (overrides: Partial<MapCamera> = {}): MapCamera => ({
  longitude: 15,
  latitude: 50,
  zoom: 4,
  pitch: 0,
  bearing: 0,
  padding: { top: 0, bottom: 0, left: 0, right: 0 },
  left: 0,
  top: 0,
  width: 1200,
  height: 800,
  ...overrides,
});

describe('camera validation', () => {
  it('accepts a complete camera', () => {
    expect(isMapCamera(camera())).toBe(true);
    expect(isMapCamera(camera({ fovy: 36.87 }))).toBe(true);
  });

  it.each([
    ['missing field', { ...camera(), zoom: undefined }],
    ['non-finite value', camera({ latitude: Number.NaN })],
    ['zero size', camera({ width: 0 })],
    ['bad padding', { ...camera(), padding: { top: 0 } }],
    ['bad fovy', camera({ fovy: Number.POSITIVE_INFINITY })],
  ])('rejects %s', (_, value) => {
    expect(isMapCamera(value)).toBe(false);
  });

  it('validates messages', () => {
    expect(isCameraMessage({ source: BRIDGE_SOURCE, type: 'camera', camera: camera() })).toBe(true);
    expect(isCameraMessage({ source: BRIDGE_SOURCE, type: 'camera', camera: null })).toBe(true);
    expect(isCameraMessage({ source: 'other', type: 'camera', camera: null })).toBe(false);
    expect(isCameraMessage({ source: BRIDGE_SOURCE, type: 'camera', camera: { zoom: 1 } })).toBe(false);
    expect(isCameraRequestMessage({ source: 'wbp-content/2', type: 'request-camera' })).toBe(true);
  });

  it('builds keys that ignore sub-precision jitter', () => {
    expect(cameraKey(camera())).toBe(cameraKey(camera({ longitude: 15 + 1e-9 })));
    expect(cameraKey(camera())).not.toBe(cameraKey(camera({ zoom: 4.001 })));
    expect(cameraKey(null)).toBe('none');
  });
});

describe('MapProjection', () => {
  it('is not ready without a camera', () => {
    const p = new MapProjection();
    expect(p.ready).toBe(false);
    expect(p.project(0, 0)).toBeNull();
    expect(p.unproject(0, 0)).toBeNull();
  });

  it('projects the camera center to the middle of the map element', () => {
    const p = new MapProjection();
    p.setCamera(camera({ left: 100, top: 50 }));
    const c = p.project(15, 50)!;
    expect(c.x).toBeCloseTo(100 + 600, 6);
    expect(c.y).toBeCloseTo(50 + 400, 6);
  });

  it('round-trips between screen and geographic coordinates', () => {
    const p = new MapProjection();
    p.setCamera(camera({ pitch: 30, bearing: 20, left: 10, top: 20 }));
    const geo = p.unproject(300, 250)!;
    const back = p.project(geo.lng, geo.lat)!;
    expect(back.x).toBeCloseTo(300, 6);
    expect(back.y).toBeCloseTo(250, 6);
  });

  it('places east to the right and north up', () => {
    const p = new MapProjection();
    p.setCamera(camera());
    const center = p.project(15, 50)!;
    expect(p.project(20, 50)!.x).toBeGreaterThan(center.x);
    expect(p.project(15, 55)!.y).toBeLessThan(center.y);
  });

  it('shifts the center by asymmetric padding like MapLibre', () => {
    const p = new MapProjection();
    p.setCamera(camera({ padding: { top: 100, bottom: 0, left: 300, right: 0 } }));
    const c = p.project(15, 50)!;
    expect(c.x).toBeCloseTo(600 + 150, 6);
    expect(c.y).toBeCloseTo(400 + 50, 6);
  });

  it('reports whether the camera changed', () => {
    const p = new MapProjection();
    expect(p.setCamera(camera())).toBe(true);
    expect(p.setCamera(camera())).toBe(false);
    expect(p.setCamera(camera({ zoom: 5 }))).toBe(true);
    expect(p.setCamera(null)).toBe(true);
    expect(p.ready).toBe(false);
  });

  it('normalizes unprojected longitudes on wrapped world copies', () => {
    const p = new MapProjection();
    p.setCamera(camera({ longitude: 190, latitude: 0 }));
    expect(p.unproject(600, 400)!.lng).toBeCloseTo(-170, 6);
  });

  it('projects onto the world copy nearest the camera', () => {
    const p = new MapProjection();
    p.setCamera(camera({ longitude: 190, latitude: 0 }));
    const c = p.project(-170, 0)!;
    expect(c.x).toBeCloseTo(600, 6);
    expect(c.y).toBeCloseTo(400, 6);
  });
});

describe('longitude helpers', () => {
  it.each([
    [0, 0],
    [180, -180],
    [-180, -180],
    [190, -170],
    [-190, 170],
    [725, 5],
  ])('normalizes %d to %d', (input, expected) => {
    expect(normalizeLng(input)).toBeCloseTo(expected, 9);
  });

  it('wraps to the copy nearest a reference longitude', () => {
    expect(wrapNear(-170, 190)).toBe(190);
    expect(wrapNear(170, -175)).toBe(-190);
    expect(wrapNear(10, 0)).toBe(10);
  });
});
