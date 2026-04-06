/**
 * Centralized default hotkeys and combo matching (configurable via store.hotkeys).
 */

import type { HotkeyAction, HotkeyMap, KeyCombo } from '@/model/types';

export const DEFAULT_HOTKEYS: HotkeyMap = {
  toggle_planning: { key: 'p', shift: true },
  tool_select: { key: 'v' },
  tool_attack_arrow: { key: '1' },
  tool_support_arrow: { key: '2' },
  tool_defense_line: { key: '3' },
  tool_revolt_marker: { key: '4' },
  tool_generic_marker: { key: '5' },
  tool_note: { key: '6' },
  cancel_pending_or_select: { key: 'Escape' },
  delete_selected: { key: 'Delete' },
  duplicate_selected: { key: 'd', ctrl: true },
  undo: { key: 'z', ctrl: true },
  redo: { key: 'y', ctrl: true },
  toggle_ui_visibility: { key: 'h', shift: true },
  export_screenshot: { key: 's', ctrl: true, shift: true },
};

function normKey(k: string): string {
  if (k === ' ') return ' ';
  return k.length === 1 ? k.toLowerCase() : k;
}

export function comboMatches(ev: KeyboardEvent, combo: KeyCombo | undefined): boolean {
  if (!combo) return false;
  const key = normKey(combo.key);
  const evKey = normKey(ev.key);
  if (evKey !== key) return false;
  if (!!combo.ctrl !== (ev.ctrlKey || ev.metaKey)) return false;
  if (!!combo.shift !== ev.shiftKey) return false;
  if (!!combo.alt !== ev.altKey) return false;
  return true;
}

export function resolveHotkeyMap(overrides: HotkeyMap | undefined): HotkeyMap {
  return { ...DEFAULT_HOTKEYS, ...overrides };
}

export function findAction(ev: KeyboardEvent, map: HotkeyMap): HotkeyAction | null {
  const entries = Object.entries(map) as [HotkeyAction, KeyCombo | undefined][];
  for (const [action, combo] of entries) {
    if (comboMatches(ev, combo)) return action;
  }
  return null;
}
