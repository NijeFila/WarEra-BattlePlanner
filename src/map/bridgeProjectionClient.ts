/**
 * Request/response with `warera-map-bridge.js` (page world) for deck viewport `project` / `unproject`.
 * Screen space = browser viewport CSS pixels (same as `clientX` / `clientY`).
 */

import { WBP_PROJ_REQ_SOURCE, WBP_PROJ_RES_SOURCE } from '@/config/constants';

const TIMEOUT_MS = 1500;

export interface UnprojectResult {
  lng: number;
  lat: number;
}

export class BridgeProjectionClient {
  private seq = 0;
  private pending = new Map<
    string,
    {
      resolve: (v: unknown) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor() {
    window.addEventListener('message', this.onMessage);
  }

  dispose(): void {
    window.removeEventListener('message', this.onMessage);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('disposed'));
    }
    this.pending.clear();
  }

  private onMessage = (ev: MessageEvent): void => {
    if (ev.source !== window) return;
    const d = ev.data as {
      source?: string;
      id?: string;
      ok?: boolean;
      lng?: number;
      lat?: number;
      batch?: { x: number; y: number }[];
      error?: string;
    };
    if (!d || d.source !== WBP_PROJ_RES_SOURCE || typeof d.id !== 'string') return;
    const p = this.pending.get(d.id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(d.id);
    if (d.ok) p.resolve(d);
    else p.reject(new Error(d.error || 'bridge projection failed'));
  };

  private nextId(): string {
    return `wbp-${++this.seq}-${Date.now()}`;
  }

  private post(payload: Record<string, unknown>): void {
    window.postMessage({ source: WBP_PROJ_REQ_SOURCE, ...payload }, '*');
  }

  async unproject(clientX: number, clientY: number): Promise<UnprojectResult> {
    const id = this.nextId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('bridge unproject timeout'));
      }, TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (raw: unknown) => {
          const d = raw as { lng?: number; lat?: number };
          if (typeof d.lng !== 'number' || typeof d.lat !== 'number') {
            reject(new Error('bridge unproject bad payload'));
            return;
          }
          resolve({ lng: d.lng, lat: d.lat });
        },
        reject,
        timer,
      });
      this.post({ id, op: 'unproject', clientX, clientY });
    });
  }

  async projectBatch(points: [number, number][]): Promise<{ x: number; y: number }[]> {
    if (points.length === 0) return [];
    const id = this.nextId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('bridge projectBatch timeout'));
      }, TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (raw: unknown) => {
          const d = raw as { batch?: { x: number; y: number }[] };
          if (!Array.isArray(d.batch) || d.batch.length !== points.length) {
            reject(new Error('bridge projectBatch bad payload'));
            return;
          }
          resolve(d.batch);
        },
        reject,
        timer,
      });
      this.post({ id, op: 'projectBatch', batch: points });
    });
  }
}
