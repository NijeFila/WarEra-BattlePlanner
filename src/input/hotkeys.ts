/**
 * Keyboard shortcuts: defaults, user overrides, matching and display.
 */

import type { HotkeyAction, HotkeyMap, HotkeyOverrides, KeyCombo } from '@/model/types';

export const DEFAULT_HOTKEYS: HotkeyMap = {
  toggle_planning: [{ key: 'p', shift: true }],
  toggle_ui_visibility: [{ key: 'h', shift: true }],
  tool_select: [{ key: 'v' }],
  tool_attack_arrow: [{ key: '1' }],
  tool_support_arrow: [{ key: '2' }],
  tool_defense_line: [{ key: '3' }],
  tool_revolt_marker: [{ key: '4' }],
  tool_generic_marker: [{ key: '5' }],
  tool_note: [{ key: '6' }],
  cancel: [{ key: 'Escape' }],
  delete_selected: [{ key: 'Delete' }, { key: 'Backspace' }],
  duplicate_selected: [{ key: 'd', ctrl: true }],
  undo: [{ key: 'z', ctrl: true }],
  redo: [
    { key: 'y', ctrl: true },
    { key: 'z', ctrl: true, shift: true },
  ],
  export_screenshot: [{ key: 's', ctrl: true, shift: true }],
};

/** Actions that work while planning mode is off (everything else is ignored so the game keeps its keys). */
export const GLOBAL_ACTIONS: ReadonlySet<HotkeyAction> = new Set(['toggle_planning', 'toggle_ui_visibility']);

const normalizeKey = (key: string): string => (key.length === 1 ? key.toLowerCase() : key);

function isKeyCombo(v: unknown): v is KeyCombo {
  return typeof v === 'object' && v !== null && typeof (v as KeyCombo).key === 'string';
}

/** Defaults with stored overrides applied; malformed overrides are ignored. */
export function resolveHotkeys(overrides: HotkeyOverrides | undefined): HotkeyMap {
  const map: HotkeyMap = { ...DEFAULT_HOTKEYS };
  for (const [action, value] of Object.entries(overrides ?? {})) {
    if (!(action in DEFAULT_HOTKEYS)) continue;
    const combos = (Array.isArray(value) ? value : [value]).filter(isKeyCombo);
    if (combos.length) map[action as HotkeyAction] = combos;
  }
  return map;
}

export type KeyEventLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

export function comboMatches(ev: KeyEventLike, combo: KeyCombo): boolean {
  return (
    normalizeKey(ev.key) === normalizeKey(combo.key) &&
    !!combo.ctrl === (ev.ctrlKey || ev.metaKey) &&
    !!combo.shift === ev.shiftKey &&
    !!combo.alt === ev.altKey
  );
}

export function findAction(ev: KeyEventLike, map: HotkeyMap): HotkeyAction | null {
  for (const [action, combos] of Object.entries(map) as [HotkeyAction, KeyCombo[]][]) {
    if (combos.some((c) => comboMatches(ev, c))) return action;
  }
  return null;
}

/** True when the event comes from a text field, so shortcuts must not fire. */
export function isTypingTarget(ev: Event): boolean {
  // The composed path sees through shadow roots; it is empty once dispatch has finished.
  const target = ev.composedPath()[0] ?? ev.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'range', 'color', 'submit', 'reset'].includes(target.type);
  }
  return false;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Human-readable label, e.g. "Ctrl+Z" or "Shift+P". */
export function formatCombo(combo: KeyCombo): string {
  const parts: string[] = [];
  if (combo.ctrl) parts.push(isMac ? 'Cmd' : 'Ctrl');
  if (combo.alt) parts.push(isMac ? 'Option' : 'Alt');
  if (combo.shift) parts.push('Shift');
  parts.push(combo.key.length === 1 ? combo.key.toUpperCase() : combo.key === 'Escape' ? 'Esc' : combo.key);
  return parts.join('+');
}

export function formatAction(map: HotkeyMap, action: HotkeyAction): string {
  const combo = map[action][0];
  return combo ? formatCombo(combo) : '';
}
