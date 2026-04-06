/**
 * Storage migrations: bump schemaVersion when persisted shape changes.
 */

import type { Plan } from '@/model/types';
import type { PersistedRootV1 } from './persisted';
import { STORAGE_SCHEMA_VERSION } from '@/config/constants';
import { emptyPersistedV1 } from './persisted';

export function migratePersisted(raw: unknown): PersistedRootV1 {
  const base = emptyPersistedV1();

  if (!raw || typeof raw !== 'object') {
    return base;
  }

  const o = raw as Record<string, unknown>;
  const ver = typeof o.schemaVersion === 'number' ? o.schemaVersion : 0;

  if (ver !== STORAGE_SCHEMA_VERSION && ver !== 0) {
    // TODO: implement forward-compatible readers if older versions exist in the wild.
    console.warn('[WBP] Unknown storage schemaVersion; resetting extension storage document.');
    return base;
  }

  const plans = Array.isArray(o.plans) ? (o.plans as Plan[]) : [];
  const uiPrefs =
    typeof o.uiPrefs === 'object' && o.uiPrefs !== null
      ? { ...base.uiPrefs, ...(o.uiPrefs as object) }
      : base.uiPrefs;
  const hotkeys =
    typeof o.hotkeys === 'object' && o.hotkeys !== null
      ? { ...base.hotkeys, ...(o.hotkeys as object) }
      : base.hotkeys;

  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    plans,
    activePlanId:
      typeof o.activePlanId === 'string' || o.activePlanId === null ? (o.activePlanId as string | null) : base.activePlanId,
    uiPrefs,
    hotkeys,
  };
}
