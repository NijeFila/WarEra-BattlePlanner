import { describe, expect, it } from 'vitest';
import {
  decodeShareCode,
  encodeShareCode,
  parsePlanInput,
  PLAN_EXPORT_VERSION,
  toExportEnvelope,
} from '@/model/planIo';
import { createPlan } from '@/store/planStore';
import type { Plan } from '@/model/types';

function samplePlan(): Plan {
  const plan = createPlan('Operation Winter');
  const t = plan.meta.createdAt;
  plan.objects.push(
    {
      id: 'o1',
      type: 'attack_arrow',
      layerId: plan.layers[0]!.id,
      visible: true,
      locked: false,
      fromRegionId: 'r1',
      toRegionId: 'r2',
      label: 'Main push → east',
      createdAt: t,
      updatedAt: t,
    },
    {
      id: 'o2',
      type: 'note',
      layerId: plan.layers[1]!.id,
      visible: true,
      locked: false,
      text: 'Ünïcödé ✓\nsecond line',
      anchor: { kind: 'region_centroid', regionId: 'r3' },
      createdAt: t,
      updatedAt: t,
    },
  );
  return plan;
}

function toBase64Url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

describe('share codes', () => {
  it('round-trips a plan', async () => {
    const plan = samplePlan();
    const code = await encodeShareCode(plan);
    expect(code.startsWith('WBP2.')).toBe(true);
    expect(code).toMatch(/^WBP2\.[A-Za-z0-9_-]+$/);
    const result = await parsePlanInput(code);
    expect(result).toEqual({ ok: true, plan });
  });

  it('compresses repetitive plans well below their JSON size', async () => {
    const plan = samplePlan();
    for (let i = 0; i < 200; i++) plan.objects.push({ ...plan.objects[0]!, id: `copy_${i}` });
    const code = await encodeShareCode(plan);
    expect(code.length).toBeLessThan(JSON.stringify(toExportEnvelope(plan)).length / 4);
  });

  it('decodes legacy WBP1 codes', async () => {
    const plan = samplePlan();
    const legacy = `WBP1.${toBase64Url(JSON.stringify(toExportEnvelope(plan)))}`;
    expect(await parsePlanInput(legacy)).toEqual({ ok: true, plan });
  });

  it('returns null for text that is not a share code', async () => {
    expect(await decodeShareCode('{"schemaVersion":1}')).toBeNull();
  });
});

describe('parsePlanInput', () => {
  it('accepts exported JSON', async () => {
    const plan = samplePlan();
    const json = JSON.stringify(toExportEnvelope(plan), null, 2);
    expect(await parsePlanInput(`\n ${json} \n`)).toEqual({ ok: true, plan });
  });

  it.each([
    ['', 'Paste a plan file or share code first.'],
    ['   ', 'Paste a plan file or share code first.'],
    ['hello', 'Not a valid plan file or share code.'],
    ['{"plan": {}}', 'Not a Battle Planner export.'],
    ['{"schemaVersion": 1, "plan": {"meta": {}}}', 'The plan data is invalid.'],
    ['WBP2.!!!not-base64!!!', 'The share code is damaged or incomplete.'],
    ['WBP2.AAAA', 'The share code is damaged or incomplete.'],
  ])('rejects %j', async (input, error) => {
    expect(await parsePlanInput(input)).toEqual({ ok: false, error });
  });

  it('asks for an update when the export is newer than supported', async () => {
    const json = JSON.stringify({ schemaVersion: PLAN_EXPORT_VERSION + 1, plan: samplePlan() });
    const result = await parsePlanInput(json);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/newer version/);
  });

  it('sanitizes imported data', async () => {
    const plan = samplePlan();
    const envelope = toExportEnvelope({
      ...plan,
      objects: [...plan.objects, { id: 'bad', type: 'unknown' } as never],
    });
    const result = await parsePlanInput(JSON.stringify(envelope));
    expect(result.ok && result.plan.objects.map((o) => o.id)).toEqual(['o1', 'o2']);
  });
});
