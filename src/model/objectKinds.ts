/**
 * Per-type presentation: display names, default styles and placement behavior.
 */

import type { HotkeyAction, ObjectStyle, PlanObject, PlanObjectType, ToolId } from './types';

export interface ObjectKind {
  /** Name shown in the panel. */
  label: string;
  /** Short description of how to place it. */
  hint: string;
  /** Default color used when the object has no explicit style. */
  color: string;
  defaultStyle: ObjectStyle;
  /** Placed by picking two regions (from → to) instead of one. */
  twoRegions: boolean;
  hotkey: HotkeyAction;
}

export const OBJECT_KINDS: Record<PlanObjectType, ObjectKind> = {
  attack_arrow: {
    label: 'Attack',
    hint: 'Click the attacking region, then the target.',
    color: '#ff4d4d',
    defaultStyle: { stroke: '#ff4d4d', strokeWidth: 3 },
    twoRegions: true,
    hotkey: 'tool_attack_arrow',
  },
  support_arrow: {
    label: 'Support',
    hint: 'Click the supporting region, then the one it supports.',
    color: '#4da3ff',
    defaultStyle: { stroke: '#4da3ff', strokeWidth: 3 },
    twoRegions: true,
    hotkey: 'tool_support_arrow',
  },
  defense_line: {
    label: 'Defense',
    hint: 'Click two regions to draw a defensive line between them.',
    color: '#ffcc33',
    defaultStyle: { stroke: '#ffcc33', strokeWidth: 5 },
    twoRegions: true,
    hotkey: 'tool_defense_line',
  },
  revolt_marker: {
    label: 'Revolt',
    hint: 'Click a region to mark a revolt.',
    color: '#b05cff',
    defaultStyle: { fill: '#b05cff' },
    twoRegions: false,
    hotkey: 'tool_revolt_marker',
  },
  generic_marker: {
    label: 'Marker',
    hint: 'Click a region to place a marker.',
    color: '#e6e6e6',
    defaultStyle: { stroke: '#e6e6e6' },
    twoRegions: false,
    hotkey: 'tool_generic_marker',
  },
  note: {
    label: 'Note',
    hint: 'Click anywhere on the map to pin a note, then type its text in the panel.',
    color: '#f2f2f2',
    defaultStyle: { fill: '#f2f2f2', fontSize: 14 },
    twoRegions: false,
    hotkey: 'tool_note',
  },
};

export const TOOL_ORDER: ToolId[] = [
  'select',
  'attack_arrow',
  'support_arrow',
  'defense_line',
  'revolt_marker',
  'generic_marker',
  'note',
];

export function toolLabel(tool: ToolId): string {
  return tool === 'select' ? 'Select' : OBJECT_KINDS[tool].label;
}

export function toolHotkey(tool: ToolId): HotkeyAction {
  return tool === 'select' ? 'tool_select' : OBJECT_KINDS[tool].hotkey;
}

/** The object's main color: stroke for lines and outlines, fill for filled shapes and text. */
export function primaryColor(obj: PlanObject): string {
  const kind = OBJECT_KINDS[obj.type];
  const usesFill = obj.type === 'revolt_marker' || obj.type === 'note';
  return (usesFill ? obj.style?.fill : obj.style?.stroke) ?? kind.color;
}

/** Style patch that sets the object's main color (see {@link primaryColor}). */
export function primaryColorPatch(obj: PlanObject, color: string): ObjectStyle {
  const usesFill = obj.type === 'revolt_marker' || obj.type === 'note';
  return usesFill ? { ...obj.style, fill: color } : { ...obj.style, stroke: color };
}
