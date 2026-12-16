// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HOTKEYS,
  findAction,
  formatCombo,
  isTypingTarget,
  resolveHotkeys,
  type KeyEventLike,
} from '@/input/hotkeys';

const key = (k: string, mods: Partial<Omit<KeyEventLike, 'key'>> = {}): KeyEventLike => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe('findAction', () => {
  const map = resolveHotkeys({});

  it.each([
    [key('P', { shiftKey: true }), 'toggle_planning'],
    [key('1'), 'tool_attack_arrow'],
    [key('v'), 'tool_select'],
    [key('Escape'), 'cancel'],
    [key('Delete'), 'delete_selected'],
    [key('Backspace'), 'delete_selected'],
    [key('z', { ctrlKey: true }), 'undo'],
    [key('z', { metaKey: true }), 'undo'],
    [key('Z', { ctrlKey: true, shiftKey: true }), 'redo'],
    [key('y', { ctrlKey: true }), 'redo'],
  ] as const)('maps %j to %s', (ev, action) => {
    expect(findAction(ev, map)).toBe(action);
  });

  it('requires exact modifiers', () => {
    expect(findAction(key('p'), map)).toBeNull();
    expect(findAction(key('1', { altKey: true }), map)).toBeNull();
    expect(findAction(key('z'), map)).toBeNull();
  });
});

describe('resolveHotkeys', () => {
  it('applies single and multiple overrides', () => {
    const map = resolveHotkeys({ undo: { key: 'u' }, redo: [{ key: 'r' }, { key: 'y', alt: true }] });
    expect(findAction(key('u'), map)).toBe('undo');
    expect(findAction(key('y', { altKey: true }), map)).toBe('redo');
    expect(findAction(key('z', { ctrlKey: true }), map)).toBeNull();
  });

  it('ignores unknown actions and malformed combos', () => {
    const map = resolveHotkeys({ launch: { key: 'l' }, undo: { nope: true } } as never);
    expect(map).toEqual(DEFAULT_HOTKEYS);
  });
});

describe('formatCombo', () => {
  it('formats modifiers and special keys', () => {
    expect(formatCombo({ key: 'p', shift: true })).toBe('Shift+P');
    expect(formatCombo({ key: 'Escape' })).toBe('Esc');
    expect(formatCombo({ key: 's', ctrl: true, shift: true })).toMatch(/^(Ctrl|Cmd)\+Shift\+S$/);
  });
});

describe('isTypingTarget', () => {
  /** Evaluates `isTypingTarget` for a keydown dispatched from `el`, as a window listener would see it. */
  const typingFrom = (el: HTMLElement): boolean => {
    document.body.append(el);
    let result = false;
    const listener = (e: Event): void => {
      result = isTypingTarget(e);
    };
    window.addEventListener('keydown', listener, true);
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true }));
    window.removeEventListener('keydown', listener, true);
    el.remove();
    return result;
  };

  it('detects text fields', () => {
    expect(typingFrom(Object.assign(document.createElement('input'), { type: 'text' }))).toBe(true);
    expect(typingFrom(document.createElement('textarea'))).toBe(true);
    const editable = document.createElement('div');
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    expect(typingFrom(editable)).toBe(true);
  });

  it('ignores buttons and toggles', () => {
    expect(typingFrom(document.createElement('button'))).toBe(false);
    expect(typingFrom(Object.assign(document.createElement('input'), { type: 'checkbox' }))).toBe(false);
  });
});
