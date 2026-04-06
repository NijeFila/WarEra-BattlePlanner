import type { MapViewStateCookie } from '@/model/types';

export function parseMapViewStateCookie(cookieStr: string): MapViewStateCookie | null {
  const parts = cookieStr.split(';');
  for (const p of parts) {
    const [k, ...rest] = p.trim().split('=');
    if (k === 'mapViewState' && rest.length) {
      try {
        const raw = decodeURIComponent(rest.join('='));
        const v = JSON.parse(raw) as unknown;
        if (!v || typeof v !== 'object') return null;
        const o = v as Record<string, unknown>;
        const longitude = Number(o.longitude);
        const latitude = Number(o.latitude);
        const zoom = Number(o.zoom);
        const pitch = Number(o.pitch);
        const bearing = Number(o.bearing);
        if (![longitude, latitude, zoom, pitch, bearing].every(Number.isFinite)) return null;
        return {
          longitude,
          latitude,
          zoom,
          pitch,
          bearing,
          padding: o.padding,
        };
      } catch {
        return null;
      }
    }
  }
  return null;
}
