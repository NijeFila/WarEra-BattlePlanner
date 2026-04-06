/**
 * Safe validation for pasted JSON / share strings before touching the plan store.
 */

import type { Plan, PlanExportEnvelope } from '@/model/types';
import { PLAN_EXPORT_VERSION } from '@/config/constants';

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isIsoLike(s: string): boolean {
  return !Number.isNaN(Date.parse(s));
}

function validatePlanShape(p: unknown): p is Plan {
  if (!isObject(p)) return false;
  if (!isObject(p.meta)) return false;
  if (typeof p.meta.id !== 'string' || !p.meta.id) return false;
  if (typeof p.meta.name !== 'string') return false;
  if (typeof p.meta.createdAt !== 'string' || !isIsoLike(p.meta.createdAt)) return false;
  if (typeof p.meta.updatedAt !== 'string' || !isIsoLike(p.meta.updatedAt)) return false;
  if (!Array.isArray(p.layers)) return false;
  if (!Array.isArray(p.objects)) return false;
  for (const L of p.layers) {
    if (!isObject(L)) return false;
    if (typeof L.id !== 'string') return false;
    if (typeof L.name !== 'string') return false;
    if (typeof L.order !== 'number') return false;
    if (typeof L.visible !== 'boolean') return false;
    if (typeof L.locked !== 'boolean') return false;
  }
  for (const o of p.objects) {
    if (!isObject(o)) return false;
    if (typeof o.id !== 'string') return false;
    if (typeof o.type !== 'string') return false;
    if (typeof o.layerId !== 'string') return false;
    if (typeof o.visible !== 'boolean') return false;
    if (typeof o.locked !== 'boolean') return false;
  }
  return true;
}

export function parsePlanExportJson(text: string): PlanExportEnvelope | null {
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isObject(data)) return null;
  const sv = data.schemaVersion;
  if (typeof sv !== 'number' || sv < 1 || sv > PLAN_EXPORT_VERSION) return null;
  if (!validatePlanShape(data.plan)) return null;
  return { schemaVersion: sv, plan: data.plan };
}
