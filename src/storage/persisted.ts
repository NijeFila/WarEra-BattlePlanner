/**
 * Shape stored in chrome.storage.local (single document + prefs).
 */

import type { Plan } from '@/model/types';
import type { HotkeyMap, UiPrefs } from '@/model/types';
import { STORAGE_SCHEMA_VERSION } from '@/config/constants';

export interface PersistedRootV1 {
  schemaVersion: typeof STORAGE_SCHEMA_VERSION;
  plans: Plan[];
  activePlanId: string | null;
  uiPrefs: UiPrefs;
  hotkeys: HotkeyMap;
}

export function emptyPersistedV1(): PersistedRootV1 {
  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    plans: [],
    activePlanId: null,
    uiPrefs: {
      planningMode: false,
      panelCollapsed: false,
      panelOpen: true,
      minimalUi: false,
      lastTool: 'select',
    },
    hotkeys: {},
  };
}
