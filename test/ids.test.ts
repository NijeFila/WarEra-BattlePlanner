import { describe, expect, it } from 'vitest';
import { newId, safeFileName } from '@/util/ids';

describe('safeFileName', () => {
  it.each([
    ['Operation Winter', 'Operation_Winter'],
    ['a/b\\c:d*e?f"g<h>i|j', 'abcdefghij'],
    ['  ..hidden..  ', 'hidden'],
    ['line\nbreak\ttab', 'line_break_tab'],
    ['', 'plan'],
    ['///', 'plan'],
  ])('turns %j into %j', (input, expected) => {
    expect(safeFileName(input)).toBe(expected);
  });

  it('limits the length', () => {
    expect(safeFileName('x'.repeat(300))).toHaveLength(80);
  });
});

describe('newId', () => {
  it('creates unique prefixed ids', () => {
    const a = newId('obj');
    expect(a).toMatch(/^obj_[0-9a-f-]{36}$/);
    expect(newId('obj')).not.toBe(a);
  });
});
