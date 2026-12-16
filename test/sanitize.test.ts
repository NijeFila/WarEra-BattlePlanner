import { describe, expect, it } from 'vitest';
import { IMPORT_LIMITS, sanitizeColor, sanitizePlan, STORED_LIMITS } from '@/model/sanitize';

const T = '2026-01-01T00:00:00.000Z';

function rawPlan(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    meta: { id: 'plan_1', name: 'Operation', createdAt: T, updatedAt: T },
    layers: [
      { id: 'L1', name: 'Attacks', visible: true, locked: false, order: 0 },
      { id: 'L2', name: 'Notes', visible: false, locked: true, order: 1 },
    ],
    objects: [],
    ...overrides,
  };
}

const base = { layerId: 'L1', visible: true, locked: false, createdAt: T, updatedAt: T };

describe('sanitizePlan', () => {
  it('keeps a valid plan intact', () => {
    const objects = [
      { ...base, id: 'o1', type: 'attack_arrow', fromRegionId: 'r1', toRegionId: 'r2', label: 'Push' },
      { ...base, id: 'o2', type: 'revolt_marker', regionId: 'r3', style: { fill: '#b05cff' } },
      { ...base, id: 'o3', type: 'note', text: 'Hold', anchor: { kind: 'lng_lat', lng: 10, lat: 20 } },
    ];
    const plan = sanitizePlan(rawPlan({ objects }));
    expect(plan?.meta).toEqual({ id: 'plan_1', name: 'Operation', createdAt: T, updatedAt: T });
    expect(plan?.layers).toHaveLength(2);
    expect(plan?.objects).toEqual(objects);
  });

  it('rejects input that is not a plan', () => {
    expect(sanitizePlan(null)).toBeNull();
    expect(sanitizePlan('plan')).toBeNull();
    expect(sanitizePlan({ meta: {} })).toBeNull();
    expect(sanitizePlan({ meta: { id: '   ' } })).toBeNull();
  });

  it('drops objects that are malformed or of unknown type', () => {
    const plan = sanitizePlan(
      rawPlan({
        objects: [
          { ...base, id: 'ok', type: 'generic_marker', regionId: 'r1' },
          { ...base, id: 'no-to', type: 'attack_arrow', fromRegionId: 'r1' },
          { ...base, id: 'no-anchor', type: 'note', text: 'x' },
          {
            ...base,
            id: 'bad-anchor',
            type: 'note',
            text: 'x',
            anchor: { kind: 'lng_lat', lng: 'a', lat: 1 },
          },
          { ...base, id: 'alien', type: 'nuke', regionId: 'r1' },
          { ...base, type: 'generic_marker', regionId: 'r1' },
          'not an object',
        ],
      }),
    );
    expect(plan?.objects.map((o) => o.id)).toEqual(['ok']);
  });

  it('removes duplicate ids', () => {
    const marker = { ...base, id: 'dup', type: 'generic_marker', regionId: 'r1' };
    const plan = sanitizePlan(
      rawPlan({
        layers: [
          { id: 'L1', name: 'A', visible: true, locked: false, order: 0 },
          { id: 'L1', name: 'B', visible: true, locked: false, order: 1 },
        ],
        objects: [marker, { ...marker, regionId: 'r2' }],
      }),
    );
    expect(plan?.layers).toHaveLength(1);
    expect(plan?.objects).toHaveLength(1);
  });

  it('reassigns objects that reference a missing layer', () => {
    const plan = sanitizePlan(
      rawPlan({ objects: [{ ...base, id: 'o', layerId: 'ghost', type: 'generic_marker', regionId: 'r' }] }),
    );
    expect(plan?.objects[0]?.layerId).toBe('L1');
  });

  it('creates a layer when none survive and normalizes layer order', () => {
    expect(sanitizePlan(rawPlan({ layers: [] }))?.layers).toHaveLength(1);
    const plan = sanitizePlan(
      rawPlan({
        layers: [
          { id: 'x', name: 'X', visible: true, locked: false, order: 40 },
          { id: 'y', name: 'Y', visible: true, locked: false, order: -3 },
        ],
      }),
    );
    expect(plan?.layers.map((l) => [l.id, l.order])).toEqual([
      ['y', 0],
      ['x', 1],
    ]);
  });

  const longNote = (overrides: Record<string, unknown> = {}) =>
    rawPlan({
      meta: { id: 'p', name: 'x'.repeat(5000), createdAt: T, updatedAt: T },
      objects: [
        {
          ...base,
          id: 'n',
          type: 'note',
          text: 'line 1\nline\u0007 2\u0000' + 'z'.repeat(30_000),
          label: 'y'.repeat(5000),
          anchor: { kind: 'region_centroid', regionId: 'r' },
          ...overrides,
        },
      ],
    });

  it('caps imported text, strips control characters and keeps newlines', () => {
    const plan = sanitizePlan(longNote());
    expect(plan?.meta.name).toHaveLength(IMPORT_LIMITS.planName);
    const note = plan?.objects[0];
    expect(note?.type === 'note' && note.text.startsWith('line 1\nline 2z')).toBe(true);
    expect(note?.type === 'note' && note.text).toHaveLength(IMPORT_LIMITS.noteText);
    expect(note?.label).toHaveLength(IMPORT_LIMITS.label);
  });

  it('never truncates stored plans', () => {
    const plan = sanitizePlan(longNote(), STORED_LIMITS);
    expect(plan?.meta.name).toHaveLength(5000);
    const note = plan?.objects[0];
    expect(note?.type === 'note' && note.text).toHaveLength('line 1\nline 2'.length + 30_000);
    expect(note?.label).toHaveLength(5000);
  });

  it('rejects overlong ids instead of truncating them', () => {
    expect(sanitizePlan(longNote({ id: 'i'.repeat(IMPORT_LIMITS.id + 1) }))?.objects).toEqual([]);
  });

  it('defaults invalid timestamps and clamps numbers', () => {
    const plan = sanitizePlan(
      rawPlan({
        meta: { id: 'p', name: 'P', createdAt: 'yesterday', updatedAt: 42 },
        objects: [
          {
            ...base,
            id: 'a',
            type: 'defense_line',
            fromRegionId: 'r1',
            toRegionId: 'r2',
            style: { strokeWidth: 999, opacity: -1, fontSize: Number.NaN },
          },
        ],
      }),
    );
    expect(Number.isNaN(Date.parse(plan!.meta.createdAt))).toBe(false);
    expect(plan?.objects[0]?.style).toEqual({ strokeWidth: 24, opacity: 0 });
  });
});

describe('sanitizeColor', () => {
  it.each(['#abc', '#a1b2c3', '#a1b2c3d4', 'red', 'rgba(255, 0, 0, 0.5)', 'hsl(120deg 50% 50%)'])(
    'accepts %s',
    (color) => expect(sanitizeColor(color)).toBe(color),
  );

  it.each(['url(#x)', 'red; fill: blue', 'expression(alert(1))', '#ggg', '', 42, null, 'a'.repeat(100)])(
    'rejects %s',
    (color) => expect(sanitizeColor(color)).toBeUndefined(),
  );
});
