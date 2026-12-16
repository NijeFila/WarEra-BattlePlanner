import { describe, expect, it } from 'vitest';
import type { KeyValueStorage } from '@/store/planStore';
import { DEFAULT_LAYER_NAMES, HISTORY_LIMIT, PlanStore, STORAGE_KEYS } from '@/store/planStore';
import type { MarkerObject } from '@/model/types';

/** In-memory storage that can also simulate writes from another tab. */
class MemoryStorage implements KeyValueStorage {
  data: Record<string, unknown> = {};
  writes = 0;
  private listeners = new Set<(changes: Record<string, unknown>) => void>();

  async get(keys: string[]): Promise<Record<string, unknown>> {
    return Object.fromEntries(
      keys.filter((k) => k in this.data).map((k) => [k, structuredClone(this.data[k])]),
    );
  }

  async set(items: Record<string, unknown>): Promise<boolean> {
    this.writes++;
    Object.assign(this.data, structuredClone(items));
    for (const l of this.listeners) l(structuredClone(items));
    return true;
  }

  watch(onChange: (changes: Record<string, unknown>) => void): () => void {
    this.listeners.add(onChange);
    return () => this.listeners.delete(onChange);
  }

  /** A write made by a different tab (different store instance). */
  external(items: Record<string, unknown>): void {
    Object.assign(this.data, structuredClone(items));
    for (const l of this.listeners) l(structuredClone(items));
  }
}

async function setup(storage = new MemoryStorage()): Promise<{ store: PlanStore; storage: MemoryStorage }> {
  const store = new PlanStore(storage, 0);
  await store.hydrate();
  return { store, storage };
}

function marker(id: string, layerId: string, regionId = 'r1'): MarkerObject {
  const t = '2026-01-01T00:00:00.000Z';
  return {
    id,
    type: 'generic_marker',
    layerId,
    regionId,
    visible: true,
    locked: false,
    createdAt: t,
    updatedAt: t,
  };
}

function planOf(store: PlanStore) {
  const plan = store.getActivePlan();
  if (!plan) throw new Error('no active plan');
  return plan;
}

describe('PlanStore', () => {
  describe('hydrate', () => {
    it('creates a default plan with the default layers on first run', async () => {
      const { store } = await setup();
      expect(store.plans).toHaveLength(1);
      expect(planOf(store).layers.map((l) => l.name)).toEqual(DEFAULT_LAYER_NAMES);
      expect(store.canUndo()).toBe(false);
    });

    it('round-trips through storage', async () => {
      const { store, storage } = await setup();
      const plan = planOf(store);
      store.addObject(plan.meta.id, marker('m1', plan.layers[0]!.id));
      store.setUiPrefs({ planningMode: true, lastTool: 'note' });
      await store.flush();

      const { store: reloaded } = await setup(storage);
      expect(reloaded.getActivePlan()).toEqual(store.getActivePlan());
      expect(reloaded.uiPrefs).toMatchObject({ planningMode: true, lastTool: 'note' });
    });

    it('sanitizes stored data and falls back to a valid active plan', async () => {
      const storage = new MemoryStorage();
      storage.data[STORAGE_KEYS.plans] = {
        schemaVersion: 1,
        plans: [
          { meta: { id: 'p1', name: 'Kept' }, layers: [], objects: [{ id: 'junk' }] },
          { meta: {}, layers: [], objects: [] },
        ],
      };
      storage.data[STORAGE_KEYS.activePlanId] = 'deleted-plan';
      storage.data[STORAGE_KEYS.uiPrefs] = { planningMode: 'yes', lastTool: 'laser' };
      const { store } = await setup(storage);
      expect(store.plans.map((p) => p.meta.name)).toEqual(['Kept']);
      expect(store.activePlanId).toBe('p1');
      expect(planOf(store).objects).toEqual([]);
      expect(store.uiPrefs).toMatchObject({ planningMode: false, lastTool: 'select' });
    });

    it('keeps long text written by older versions', async () => {
      const storage = new MemoryStorage();
      const text = 'Orders: '.repeat(1000);
      storage.data[STORAGE_KEYS.plans] = {
        schemaVersion: 1,
        plans: [
          {
            meta: { id: 'p1', name: 'Legacy' },
            layers: [{ id: 'L', name: 'L', visible: true, locked: false, order: 0 }],
            objects: [
              {
                id: 'n',
                type: 'note',
                layerId: 'L',
                visible: true,
                locked: false,
                text,
                anchor: { kind: 'lng_lat', lng: 1, lat: 2 },
              },
            ],
          },
        ],
      };
      const { store } = await setup(storage);
      const note = planOf(store).objects[0];
      expect(note?.type === 'note' && note.text).toBe(text);
    });

    it('never writes over data saved by a newer version', async () => {
      const storage = new MemoryStorage();
      storage.data[STORAGE_KEYS.schemaVersion] = 99;
      storage.data[STORAGE_KEYS.plans] = { schemaVersion: 99, plans: [] };
      const { store } = await setup(storage);
      store.createPlan('Local only');
      await store.flush();
      expect(storage.writes).toBe(0);
    });
  });

  describe('history', () => {
    it('undoes and redoes document changes', async () => {
      const { store } = await setup();
      const plan = planOf(store);
      store.addObject(plan.meta.id, marker('m1', plan.layers[0]!.id));
      store.addObject(plan.meta.id, marker('m2', plan.layers[0]!.id));
      expect(store.undo()).toBe(true);
      expect(planOf(store).objects.map((o) => o.id)).toEqual(['m1']);
      expect(store.redo()).toBe(true);
      expect(planOf(store).objects.map((o) => o.id)).toEqual(['m1', 'm2']);
      expect(store.redo()).toBe(false);
    });

    it('does not record UI preference changes', async () => {
      const { store } = await setup();
      store.setUiPrefs({ planningMode: true });
      store.setUiPrefs({ lastTool: 'attack_arrow' });
      expect(store.canUndo()).toBe(false);
    });

    it('does not record no-op edits', async () => {
      const { store } = await setup();
      const plan = planOf(store);
      store.renamePlan(plan.meta.id, plan.meta.name);
      store.updateObject(plan.meta.id, 'missing', { label: 'x' });
      store.moveLayer(plan.meta.id, plan.layers[0]!.id, -1);
      expect(store.canUndo()).toBe(false);
    });

    it('groups a gesture into a single undo step', async () => {
      const { store } = await setup();
      const plan = planOf(store);
      store.addObject(plan.meta.id, marker('m1', plan.layers[0]!.id));
      store.beginGesture();
      for (const regionId of ['r2', 'r3', 'r4']) store.updateObject(plan.meta.id, 'm1', { regionId });
      store.endGesture();
      store.undo();
      expect(planOf(store).objects[0]).toMatchObject({ regionId: 'r1' });
    });

    it('starts fresh history when switching plans', async () => {
      const { store } = await setup();
      const first = planOf(store).meta.id;
      store.createPlan('Second');
      expect(store.canUndo()).toBe(true);
      store.setActivePlan(first);
      expect(store.canUndo()).toBe(false);
    });

    it(`keeps at most ${HISTORY_LIMIT} steps`, async () => {
      const { store } = await setup();
      const plan = planOf(store);
      for (let i = 0; i <= HISTORY_LIMIT + 5; i++) store.renamePlan(plan.meta.id, `Name ${i}`);
      let steps = 0;
      while (store.undo()) steps++;
      expect(steps).toBe(HISTORY_LIMIT);
    });
  });

  describe('plans', () => {
    it('duplicates with fresh ids and remapped layers', async () => {
      const { store } = await setup();
      const src = planOf(store);
      store.addObject(src.meta.id, marker('m1', src.layers[2]!.id));
      const copy = store.duplicatePlan(src.meta.id)!;
      expect(copy.meta.name).toBe('My plan (copy)');
      expect(copy.meta.id).not.toBe(src.meta.id);
      expect(copy.objects[0]!.id).not.toBe('m1');
      expect(copy.objects[0]!.layerId).toBe(copy.layers[2]!.id);
      expect(store.activePlanId).toBe(copy.meta.id);
    });

    it('imports a plan as a new active plan', async () => {
      const { store } = await setup();
      const src = planOf(store);
      const imported = store.importPlan(src);
      expect(store.plans).toHaveLength(2);
      expect(imported.meta.id).not.toBe(src.meta.id);
      expect(store.activePlanId).toBe(imported.meta.id);
    });

    it('activates a neighbouring plan when the active one is deleted', async () => {
      const { store } = await setup();
      const a = planOf(store).meta.id;
      const b = store.createPlan('B').meta.id;
      store.deletePlan(b);
      expect(store.activePlanId).toBe(a);
      store.deletePlan(a);
      expect(store.activePlanId).toBeNull();
      store.undo();
      expect(store.activePlanId).toBe(a);
    });
  });

  describe('layers', () => {
    it('moves objects to a remaining layer when their layer is deleted', async () => {
      const { store } = await setup();
      const plan = planOf(store);
      const [first, second] = plan.layers;
      store.addObject(plan.meta.id, marker('m1', first!.id));
      store.deleteLayer(plan.meta.id, first!.id);
      const after = planOf(store);
      expect(after.layers.map((l) => l.order)).toEqual([0, 1, 2, 3]);
      expect(after.objects[0]!.layerId).toBe(second!.id);
    });

    it('keeps the last layer', async () => {
      const { store } = await setup();
      const plan = planOf(store);
      for (const layer of plan.layers) store.deleteLayer(plan.meta.id, layer.id);
      expect(planOf(store).layers).toHaveLength(1);
    });

    it('reorders layers', async () => {
      const { store } = await setup();
      const plan = planOf(store);
      store.moveLayer(plan.meta.id, plan.layers[0]!.id, 1);
      const names = [...planOf(store).layers].sort((a, b) => a.order - b.order).map((l) => l.name);
      expect(names.slice(0, 2)).toEqual([DEFAULT_LAYER_NAMES[1], DEFAULT_LAYER_NAMES[0]]);
    });
  });

  describe('objects', () => {
    it('removes fields patched to undefined', async () => {
      const { store } = await setup();
      const plan = planOf(store);
      store.addObject(plan.meta.id, { ...marker('m1', plan.layers[0]!.id), label: 'Old' });
      store.updateObject(plan.meta.id, 'm1', { label: undefined });
      expect('label' in planOf(store).objects[0]!).toBe(false);
    });

    it('duplicates objects with a new id and a "(copy)" label', async () => {
      const { store } = await setup();
      const plan = planOf(store);
      store.addObject(plan.meta.id, { ...marker('m1', plan.layers[0]!.id), label: 'Hold' });
      const copy = store.duplicateObject(plan.meta.id, 'm1');
      expect(copy?.id).not.toBe('m1');
      expect(copy?.label).toBe('Hold (copy)');
      expect(planOf(store).objects).toHaveLength(2);
    });

    it('does not share state with callers', async () => {
      const { store } = await setup();
      const plan = planOf(store);
      const obj = marker('m1', plan.layers[0]!.id);
      store.addObject(plan.meta.id, obj);
      obj.regionId = 'mutated';
      expect(planOf(store).objects[0]).toMatchObject({ regionId: 'r1' });
    });
  });

  describe('cross-tab sync', () => {
    it('adopts plans saved by another tab', async () => {
      const storage = new MemoryStorage();
      const { store: tabA } = await setup(storage);
      await tabA.flush();
      const { store: tabB } = await setup(storage);
      const plan = planOf(tabA);
      const changes: string[] = [];
      tabB.subscribe((change) => changes.push(change));

      tabA.addObject(plan.meta.id, marker('m1', plan.layers[0]!.id));
      await tabA.flush();

      expect(changes).toContain('external');
      expect(planOf(tabB).objects.map((o) => o.id)).toEqual(['m1']);
      expect(tabB.canUndo()).toBe(false);
    });

    it('ignores its own writes', async () => {
      const { store } = await setup();
      const changes: string[] = [];
      store.subscribe((change) => changes.push(change));
      store.createPlan('Mine');
      await store.flush();
      expect(changes).not.toContain('external');
    });

    it('keeps local unsaved edits over incoming ones', async () => {
      const storage = new MemoryStorage();
      const { store } = await setup(storage);
      const plan = planOf(store);
      store.addObject(plan.meta.id, marker('local', plan.layers[0]!.id));
      storage.external({ [STORAGE_KEYS.plans]: { schemaVersion: 1, plans: [], rev: 'other' } });
      expect(planOf(store).objects.map((o) => o.id)).toEqual(['local']);
    });
  });
});
