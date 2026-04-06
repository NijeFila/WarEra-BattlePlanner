/**
 * Plan CRUD, autosave to chrome.storage.local, and undo/redo for the active plan session.
 * History is cleared when the active plan changes.
 */

import {
  STORAGE_KEYS,
  STORAGE_SCHEMA_VERSION,
  HISTORY_LIMIT,
  DEFAULT_LAYER_NAMES,
  PLAN_EXPORT_VERSION,
} from '@/config/constants';
import type { Plan, PlanObject, Layer, PlanExportEnvelope } from '@/model/types';
import type { PersistedRootV1 } from '@/storage/persisted';
import { emptyPersistedV1 } from '@/storage/persisted';
import { migratePersisted } from '@/storage/migrate';
import {
  isExtensionContextUnavailable,
  storageLocalGetSafe,
  storageLocalSetSafe,
} from '@/util/extensionContext';
import { newId, nowIso } from '@/util/ids';

type Listener = () => void;

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function sortLayers(layers: Layer[]): Layer[] {
  return [...layers].sort((a, b) => a.order - b.order);
}

function defaultLayers(): Layer[] {
  return DEFAULT_LAYER_NAMES.map((name, i) => ({
    id: newId('layer'),
    name,
    visible: true,
    locked: false,
    order: i,
  }));
}

function emptyPlan(name: string): Plan {
  const t = nowIso();
  return {
    meta: {
      id: newId('plan'),
      name,
      createdAt: t,
      updatedAt: t,
    },
    layers: defaultLayers(),
    objects: [],
  };
}

export class PlanStore {
  private root: PersistedRootV1 = emptyPersistedV1();
  private listeners = new Set<Listener>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private undoStack: PersistedRootV1[] = [];
  private redoStack: PersistedRootV1[] = [];
  private lastActivePlanId: string | null = null;

  async hydrate(): Promise<void> {
    if (isExtensionContextUnavailable()) {
      this.root = emptyPersistedV1();
      this.lastActivePlanId = this.root.activePlanId;
      this.clearHistory();
      this.emit();
      return;
    }

    const raw = await storageLocalGetSafe([
      STORAGE_KEYS.schemaVersion,
      STORAGE_KEYS.plansBlob,
      STORAGE_KEYS.activePlanId,
      STORAGE_KEYS.uiPrefs,
      STORAGE_KEYS.hotkeys,
    ]);

    const blob = raw[STORAGE_KEYS.plansBlob];
    const blobObj = blob && typeof blob === 'object' ? (blob as Record<string, unknown>) : null;
    const merged: unknown = {
      schemaVersion:
        (typeof raw[STORAGE_KEYS.schemaVersion] === 'number'
          ? raw[STORAGE_KEYS.schemaVersion]
          : blobObj && typeof blobObj.schemaVersion === 'number'
            ? blobObj.schemaVersion
            : STORAGE_SCHEMA_VERSION) ?? STORAGE_SCHEMA_VERSION,
      plans: blobObj && Array.isArray(blobObj.plans) ? blobObj.plans : [],
      activePlanId:
        typeof raw[STORAGE_KEYS.activePlanId] === 'string' || raw[STORAGE_KEYS.activePlanId] === null
          ? raw[STORAGE_KEYS.activePlanId]
          : null,
      uiPrefs: raw[STORAGE_KEYS.uiPrefs],
      hotkeys: raw[STORAGE_KEYS.hotkeys],
    };

    this.root = migratePersisted(merged);
    this.lastActivePlanId = this.root.activePlanId;
    this.clearHistory();
    this.emit();
  }

  getRoot(): PersistedRootV1 {
    return this.root;
  }

  getActivePlan(): Plan | null {
    const id = this.root.activePlanId;
    if (!id) return null;
    return this.root.plans.find((p) => p.meta.id === id) ?? null;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }

  private clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  private touchHistoryIfPlanSwitched(): void {
    if (this.root.activePlanId !== this.lastActivePlanId) {
      this.lastActivePlanId = this.root.activePlanId;
      this.clearHistory();
    }
  }

  private pushHistory(): void {
    this.touchHistoryIfPlanSwitched();
    const snap = clone(this.root);
    this.undoStack.push(snap);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  }

  private commit(mutator: (draft: PersistedRootV1) => void): void {
    this.pushHistory();
    const draft = clone(this.root);
    mutator(draft);
    this.root = draft;
    this.scheduleSave();
    this.emit();
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flushSave();
    }, 120);
  }

  private async flushSave(): Promise<void> {
    if (isExtensionContextUnavailable()) return;
    const r = this.root;
    await storageLocalSetSafe({
      [STORAGE_KEYS.schemaVersion]: r.schemaVersion,
      [STORAGE_KEYS.plansBlob]: {
        schemaVersion: r.schemaVersion,
        plans: r.plans,
      },
      [STORAGE_KEYS.activePlanId]: r.activePlanId,
      [STORAGE_KEYS.uiPrefs]: r.uiPrefs,
      [STORAGE_KEYS.hotkeys]: r.hotkeys,
    });
  }

  undo(): void {
    if (!this.undoStack.length) return;
    const prev = this.undoStack.pop()!;
    this.redoStack.push(clone(this.root));
    this.root = prev;
    this.lastActivePlanId = this.root.activePlanId;
    void this.flushSave();
    this.emit();
  }

  redo(): void {
    if (!this.redoStack.length) return;
    const next = this.redoStack.pop()!;
    this.undoStack.push(clone(this.root));
    this.root = next;
    this.lastActivePlanId = this.root.activePlanId;
    void this.flushSave();
    this.emit();
  }

  setUiPrefs(partial: Partial<PersistedRootV1['uiPrefs']>): void {
    this.commit((d) => {
      d.uiPrefs = { ...d.uiPrefs, ...partial };
    });
  }

  setHotkeys(partial: PersistedRootV1['hotkeys']): void {
    this.commit((d) => {
      d.hotkeys = { ...d.hotkeys, ...partial };
    });
  }

  createPlan(name?: string): Plan {
    const plan = emptyPlan(name?.trim() || 'Untitled plan');
    this.commit((d) => {
      d.plans.push(plan);
      d.activePlanId = plan.meta.id;
    });
    this.lastActivePlanId = plan.meta.id;
    return plan;
  }

  renamePlan(planId: string, name: string): void {
    this.commit((d) => {
      const p = d.plans.find((x) => x.meta.id === planId);
      if (!p) return;
      p.meta.name = name;
      p.meta.updatedAt = nowIso();
    });
  }

  duplicatePlan(planId: string): Plan | null {
    const src = this.root.plans.find((p) => p.meta.id === planId);
    if (!src) return null;
    const copy = clone(src);
    const t = nowIso();
    copy.meta = {
      ...copy.meta,
      id: newId('plan'),
      name: `${copy.meta.name} (copy)`,
      createdAt: t,
      updatedAt: t,
    };
    copy.layers = copy.layers.map((l) => ({ ...l, id: newId('layer') }));
    const layerMap = new Map<string, string>();
    src.layers.forEach((old, i) => {
      layerMap.set(old.id, copy.layers[i]!.id);
    });
    copy.objects = copy.objects.map((o) => {
      const no = clone(o);
      no.id = newId('obj');
      no.layerId = layerMap.get(o.layerId) ?? copy.layers[0]!.id;
      no.createdAt = t;
      no.updatedAt = t;
      return no;
    });
    this.commit((d) => {
      d.plans.push(copy);
      d.activePlanId = copy.meta.id;
    });
    this.lastActivePlanId = copy.meta.id;
    return copy;
  }

  deletePlan(planId: string): void {
    this.commit((d) => {
      d.plans = d.plans.filter((p) => p.meta.id !== planId);
      if (d.activePlanId === planId) {
        d.activePlanId = d.plans[0]?.meta.id ?? null;
        this.lastActivePlanId = d.activePlanId;
      }
    });
  }

  setActivePlan(planId: string | null): void {
    this.commit((d) => {
      d.activePlanId = planId;
    });
    this.lastActivePlanId = planId;
    this.clearHistory();
  }

  /** Reserved: no-op until an archive list and UI are defined. */
  archivePlan(_planId: string): void {
    void _planId;
  }

  createLayer(planId: string, name?: string): Layer | null {
    const plan = this.root.plans.find((p) => p.meta.id === planId);
    if (!plan) return null;
    const order = plan.layers.length ? Math.max(...plan.layers.map((l) => l.order)) + 1 : 0;
    const layer: Layer = {
      id: newId('layer'),
      name: name?.trim() || 'New layer',
      visible: true,
      locked: false,
      order,
    };
    this.commit((d) => {
      const p = d.plans.find((x) => x.meta.id === planId);
      if (!p) return;
      p.layers.push(layer);
      p.meta.updatedAt = nowIso();
    });
    return layer;
  }

  renameLayer(planId: string, layerId: string, name: string): void {
    this.commit((d) => {
      const p = d.plans.find((x) => x.meta.id === planId);
      if (!p) return;
      const L = p.layers.find((l) => l.id === layerId);
      if (!L) return;
      L.name = name;
      p.meta.updatedAt = nowIso();
    });
  }

  reorderLayers(planId: string, orderedIds: string[]): void {
    this.commit((d) => {
      const p = d.plans.find((x) => x.meta.id === planId);
      if (!p) return;
      const map = new Map(p.layers.map((l) => [l.id, l] as const));
      orderedIds.forEach((id, i) => {
        const L = map.get(id);
        if (L) L.order = i;
      });
      p.layers = sortLayers(p.layers);
      p.meta.updatedAt = nowIso();
    });
  }

  setLayerFlags(
    planId: string,
    layerId: string,
    flags: Partial<Pick<Layer, 'visible' | 'locked'>>,
  ): void {
    this.commit((d) => {
      const p = d.plans.find((x) => x.meta.id === planId);
      if (!p) return;
      const L = p.layers.find((l) => l.id === layerId);
      if (!L) return;
      Object.assign(L, flags);
      p.meta.updatedAt = nowIso();
    });
  }

  deleteLayer(planId: string, layerId: string): void {
    this.commit((d) => {
      const p = d.plans.find((x) => x.meta.id === planId);
      if (!p) return;
      if (p.layers.length <= 1) return;
      const fallback = p.layers.find((l) => l.id !== layerId)?.id;
      if (!fallback) return;
      p.objects = p.objects.map((o) =>
        o.layerId === layerId ? { ...o, layerId: fallback } : o,
      );
      p.layers = p.layers.filter((l) => l.id !== layerId);
      p.meta.updatedAt = nowIso();
    });
  }

  addObject(planId: string, obj: PlanObject): void {
    this.commit((d) => {
      const p = d.plans.find((x) => x.meta.id === planId);
      if (!p) return;
      p.objects.push(obj);
      p.meta.updatedAt = nowIso();
    });
  }

  updateObject(planId: string, objectId: string, patch: Partial<PlanObject>): void {
    this.commit((d) => {
      const p = d.plans.find((x) => x.meta.id === planId);
      if (!p) return;
      const idx = p.objects.findIndex((o) => o.id === objectId);
      if (idx < 0) return;
      const cur = p.objects[idx]!;
      p.objects[idx] = { ...cur, ...patch, updatedAt: nowIso() } as PlanObject;
      p.meta.updatedAt = nowIso();
    });
  }

  deleteObject(planId: string, objectId: string): void {
    this.commit((d) => {
      const p = d.plans.find((x) => x.meta.id === planId);
      if (!p) return;
      p.objects = p.objects.filter((o) => o.id !== objectId);
      p.meta.updatedAt = nowIso();
    });
  }

  duplicateObject(planId: string, objectId: string): PlanObject | null {
    const p = this.root.plans.find((x) => x.meta.id === planId);
    if (!p) return null;
    const src = p.objects.find((o) => o.id === objectId);
    if (!src) return null;
    const t = nowIso();
    const copy = clone(src);
    copy.id = newId('obj');
    copy.createdAt = t;
    copy.updatedAt = t;
    if ('label' in copy && copy.label) copy.label = `${copy.label} (copy)`;
    this.addObject(planId, copy);
    return copy;
  }

  exportPlan(planId: string): PlanExportEnvelope | null {
    const p = this.root.plans.find((x) => x.meta.id === planId);
    if (!p) return null;
    return { schemaVersion: PLAN_EXPORT_VERSION, plan: clone(p) };
  }

  importPlan(envelope: PlanExportEnvelope): Plan | null {
    if (!envelope?.plan?.meta?.id) return null;
    const t = nowIso();
    const plan = clone(envelope.plan);
    plan.meta.id = newId('plan');
    plan.meta.createdAt = t;
    plan.meta.updatedAt = t;
    plan.layers = plan.layers.map((l) => ({ ...l, id: newId('layer') }));
    const layerMap = new Map<string, string>();
    envelope.plan.layers.forEach((old, i) => {
      layerMap.set(old.id, plan.layers[i]!.id);
    });
    plan.objects = plan.objects.map((o) => {
      const no = clone(o);
      no.id = newId('obj');
      no.layerId = layerMap.get(o.layerId) ?? plan.layers[0]!.id;
      no.createdAt = t;
      no.updatedAt = t;
      return no;
    });
    this.commit((d) => {
      d.plans.push(plan);
      d.activePlanId = plan.meta.id;
    });
    this.lastActivePlanId = plan.meta.id;
    this.clearHistory();
    return plan;
  }
}
