/**
 * Plan document store: CRUD for plans, layers and objects, undo/redo, and debounced persistence.
 *
 * State is split in two:
 * - the document (`plans`, `activePlanId`), which is undoable and synced across tabs;
 * - UI preferences and hotkey overrides, which are persisted but never part of undo history.
 *
 * Every mutation clones the document, so snapshots handed out by getters are never modified in place.
 */

import type { HotkeyOverrides, Layer, Plan, PlanObject, UiPrefs } from '@/model/types';
import { sanitizePlan, DEFAULT_LAYER_NAME, LIMITS, STORED_LIMITS } from '@/model/sanitize';
import { newId, nowIso } from '@/util/ids';
import { log } from '@/util/log';

/** Version of the persisted document layout. */
export const STORAGE_SCHEMA_VERSION = 1;

export const STORAGE_KEYS = {
  schemaVersion: 'wbp:schemaVersion',
  plans: 'wbp:plans',
  activePlanId: 'wbp:activePlanId',
  uiPrefs: 'wbp:uiPrefs',
  hotkeys: 'wbp:hotkeys',
} as const;

export const HISTORY_LIMIT = 200;

export const DEFAULT_LAYER_NAMES = ['Primary Attacks', 'Support', 'Defense', 'Revolts', 'Logistics / Notes'];

export const DEFAULT_UI_PREFS: UiPrefs = {
  planningMode: false,
  panelCollapsed: false,
  minimalUi: false,
  lastTool: 'select',
};

/** Minimal async key-value storage, implemented over `chrome.storage.local` in the extension. */
export interface KeyValueStorage {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<boolean>;
  /** Notifies about writes made elsewhere (other tabs). Returns an unsubscribe function. */
  watch?(onChange: (changes: Record<string, unknown>) => void): () => void;
}

/** What changed: the plan document, UI preferences, or the document via another tab. */
export type StoreChange = 'document' | 'ui' | 'external';
type Listener = (change: StoreChange) => void;

interface DocumentState {
  plans: Plan[];
  activePlanId: string | null;
}

interface PersistedPlansBlob {
  schemaVersion: number;
  plans: Plan[];
  /** Random id of the write, used to recognize our own writes in storage change events. */
  rev: string;
}

const TOOL_IDS = new Set<string>([
  'select',
  'attack_arrow',
  'support_arrow',
  'defense_line',
  'revolt_marker',
  'generic_marker',
  'note',
]);

function sanitizeUiPrefs(v: unknown): UiPrefs {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const bool = (key: keyof UiPrefs): boolean =>
    typeof o[key] === 'boolean' ? (o[key] as boolean) : (DEFAULT_UI_PREFS[key] as boolean);
  return {
    planningMode: bool('planningMode'),
    panelCollapsed: bool('panelCollapsed'),
    minimalUi: bool('minimalUi'),
    lastTool:
      typeof o.lastTool === 'string' && TOOL_IDS.has(o.lastTool)
        ? (o.lastTool as UiPrefs['lastTool'])
        : DEFAULT_UI_PREFS.lastTool,
  };
}

function sanitizePlans(v: unknown): Plan[] {
  const plans: Plan[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(v) ? v : []) {
    const plan = sanitizePlan(raw, STORED_LIMITS);
    if (plan && !seen.has(plan.meta.id)) {
      seen.add(plan.meta.id);
      plans.push(plan);
    }
  }
  return plans;
}

export function createPlan(name: string, layerNames: readonly string[] = DEFAULT_LAYER_NAMES): Plan {
  const t = nowIso();
  return {
    meta: {
      id: newId('plan'),
      name: name.trim().slice(0, LIMITS.planName) || 'Untitled plan',
      createdAt: t,
      updatedAt: t,
    },
    layers: (layerNames.length ? layerNames : [DEFAULT_LAYER_NAME]).map((layerName, order) => ({
      id: newId('layer'),
      name: layerName,
      visible: true,
      locked: false,
      order,
    })),
    objects: [],
  };
}

/** Copies a plan with fresh ids for the plan, its layers and its objects. */
function withFreshIds(src: Plan, name: string): Plan {
  const t = nowIso();
  const layerIds = new Map(src.layers.map((l) => [l.id, newId('layer')]));
  const firstLayer = layerIds.values().next().value!;
  return {
    meta: { id: newId('plan'), name: name.slice(0, LIMITS.planName), createdAt: t, updatedAt: t },
    layers: src.layers.map((l) => ({ ...l, id: layerIds.get(l.id)! })),
    objects: src.objects.map((o) => ({
      ...structuredClone(o),
      id: newId('obj'),
      layerId: layerIds.get(o.layerId) ?? firstLayer,
      createdAt: t,
      updatedAt: t,
    })),
  };
}

export class PlanStore {
  private doc: DocumentState = { plans: [], activePlanId: null };
  private ui: UiPrefs = { ...DEFAULT_UI_PREFS };
  private hotkeys: HotkeyOverrides = {};
  private undoStack: DocumentState[] = [];
  private redoStack: DocumentState[] = [];
  private listeners = new Set<Listener>();
  private gestureDepth = 0;
  private gestureRecorded = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingDoc = false;
  private pendingUi = false;
  private lastWrittenRev: string | null = null;
  /** Set when storage holds a newer schema than this build understands; nothing is written back then. */
  private readOnly = false;
  private unwatch: (() => void) | null = null;

  constructor(
    private readonly storage: KeyValueStorage,
    private readonly saveDelayMs = 150,
  ) {}

  async hydrate(): Promise<void> {
    const raw = await this.storage.get(Object.values(STORAGE_KEYS));
    const blob = raw[STORAGE_KEYS.plans] as Partial<PersistedPlansBlob> | undefined;
    const storedVersion = raw[STORAGE_KEYS.schemaVersion] ?? blob?.schemaVersion;
    if (typeof storedVersion === 'number' && storedVersion > STORAGE_SCHEMA_VERSION) {
      this.readOnly = true;
      log.warn('Saved plans use a newer format than this version supports. Changes will not be saved.');
    }

    const plans = sanitizePlans(blob?.plans);
    const storedActive = raw[STORAGE_KEYS.activePlanId];
    const activePlanId =
      typeof storedActive === 'string' && plans.some((p) => p.meta.id === storedActive)
        ? storedActive
        : (plans[0]?.meta.id ?? null);
    this.doc = { plans, activePlanId };
    this.ui = sanitizeUiPrefs(raw[STORAGE_KEYS.uiPrefs]);
    const hk = raw[STORAGE_KEYS.hotkeys];
    this.hotkeys = typeof hk === 'object' && hk !== null ? (hk as HotkeyOverrides) : {};
    this.clearHistory();

    if (!plans.length) {
      const plan = createPlan('My plan');
      this.doc = { plans: [plan], activePlanId: plan.meta.id };
      this.scheduleSave('document');
    }

    this.unwatch?.();
    this.unwatch = this.storage.watch?.((changes) => this.onExternalChange(changes)) ?? null;
    this.emit('document');
  }

  dispose(): void {
    this.unwatch?.();
    this.unwatch = null;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      void this.flush();
    }
    this.listeners.clear();
  }

  // ---------------------------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------------------------

  get plans(): readonly Plan[] {
    return this.doc.plans;
  }

  get activePlanId(): string | null {
    return this.doc.activePlanId;
  }

  getActivePlan(): Plan | null {
    return this.doc.plans.find((p) => p.meta.id === this.doc.activePlanId) ?? null;
  }

  getPlan(planId: string): Plan | null {
    return this.doc.plans.find((p) => p.meta.id === planId) ?? null;
  }

  get uiPrefs(): Readonly<UiPrefs> {
    return this.ui;
  }

  get hotkeyOverrides(): Readonly<HotkeyOverrides> {
    return this.hotkeys;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---------------------------------------------------------------------------------------------
  // UI preferences (not undoable)
  // ---------------------------------------------------------------------------------------------

  setUiPrefs(partial: Partial<UiPrefs>): void {
    const next = { ...this.ui, ...partial };
    if ((Object.keys(next) as (keyof UiPrefs)[]).every((k) => next[k] === this.ui[k])) return;
    this.ui = next;
    this.scheduleSave('ui');
    this.emit('ui');
  }

  // ---------------------------------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------------------------------

  /**
   * Groups the mutations until the matching {@link endGesture} into a single undo step (e.g. a drag).
   * Calls may nest.
   */
  beginGesture(): void {
    if (this.gestureDepth++ === 0) this.gestureRecorded = false;
  }

  endGesture(): void {
    this.gestureDepth = Math.max(0, this.gestureDepth - 1);
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(this.doc);
    this.doc = prev;
    this.afterDocumentChange();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.doc);
    this.doc = next;
    this.afterDocumentChange();
    return true;
  }

  private clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  /**
   * Applies `mutator` to a copy of the document. Returning `false` from the mutator discards the copy, so no-op
   * edits leave history untouched.
   */
  private mutate(mutator: (doc: DocumentState) => boolean | void): boolean {
    const draft = structuredClone(this.doc);
    if (mutator(draft) === false) return false;
    const recordStep = this.gestureDepth === 0 || !this.gestureRecorded;
    if (recordStep) {
      this.undoStack.push(this.doc);
      if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
      this.redoStack = [];
      if (this.gestureDepth > 0) this.gestureRecorded = true;
    }
    this.doc = draft;
    this.afterDocumentChange();
    return true;
  }

  /** Runs `fn` on a plan inside a mutation and stamps its `updatedAt`. */
  private mutatePlan(planId: string, fn: (plan: Plan) => boolean | void): boolean {
    return this.mutate((doc) => {
      const plan = doc.plans.find((p) => p.meta.id === planId);
      if (!plan || fn(plan) === false) return false;
      plan.meta.updatedAt = nowIso();
      return true;
    });
  }

  private afterDocumentChange(): void {
    this.scheduleSave('document');
    this.emit('document');
  }

  // ---------------------------------------------------------------------------------------------
  // Plans
  // ---------------------------------------------------------------------------------------------

  createPlan(name: string): Plan {
    const plan = createPlan(name);
    this.mutate((doc) => {
      doc.plans.push(plan);
      doc.activePlanId = plan.meta.id;
    });
    return plan;
  }

  renamePlan(planId: string, name: string): void {
    const trimmed = name.trim().slice(0, LIMITS.planName);
    if (!trimmed) return;
    this.mutatePlan(planId, (plan) => {
      if (plan.meta.name === trimmed) return false;
      plan.meta.name = trimmed;
      return true;
    });
  }

  duplicatePlan(planId: string): Plan | null {
    const src = this.getPlan(planId);
    if (!src) return null;
    const copy = withFreshIds(src, `${src.meta.name} (copy)`);
    this.mutate((doc) => {
      doc.plans.push(copy);
      doc.activePlanId = copy.meta.id;
    });
    return copy;
  }

  deletePlan(planId: string): void {
    this.mutate((doc) => {
      const index = doc.plans.findIndex((p) => p.meta.id === planId);
      if (index < 0) return false;
      doc.plans.splice(index, 1);
      if (doc.activePlanId === planId) {
        doc.activePlanId = doc.plans[Math.min(index, doc.plans.length - 1)]?.meta.id ?? null;
      }
      return true;
    });
  }

  /** Switching plans starts a fresh undo history. */
  setActivePlan(planId: string): void {
    if (planId === this.doc.activePlanId || !this.getPlan(planId)) return;
    this.doc = { ...this.doc, activePlanId: planId };
    this.clearHistory();
    this.afterDocumentChange();
  }

  /** Adds an imported plan (with fresh ids) and makes it active. */
  importPlan(plan: Plan): Plan {
    const copy = withFreshIds(plan, plan.meta.name);
    this.mutate((doc) => {
      doc.plans.push(copy);
      doc.activePlanId = copy.meta.id;
    });
    return copy;
  }

  // ---------------------------------------------------------------------------------------------
  // Layers
  // ---------------------------------------------------------------------------------------------

  createLayer(planId: string, name = 'New layer'): Layer | null {
    const plan = this.getPlan(planId);
    if (!plan || plan.layers.length >= LIMITS.layers) return null;
    const layer: Layer = {
      id: newId('layer'),
      name: name.trim().slice(0, LIMITS.layerName) || 'New layer',
      visible: true,
      locked: false,
      order: plan.layers.reduce((max, l) => Math.max(max, l.order + 1), 0),
    };
    this.mutatePlan(planId, (p) => {
      p.layers.push(layer);
    });
    return layer;
  }

  renameLayer(planId: string, layerId: string, name: string): void {
    const trimmed = name.trim().slice(0, LIMITS.layerName);
    if (!trimmed) return;
    this.mutatePlan(planId, (plan) => {
      const layer = plan.layers.find((l) => l.id === layerId);
      if (!layer || layer.name === trimmed) return false;
      layer.name = trimmed;
      return true;
    });
  }

  /** Moves a layer one step up (-1, drawn earlier) or down (+1) in the order. */
  moveLayer(planId: string, layerId: string, delta: -1 | 1): void {
    this.mutatePlan(planId, (plan) => {
      const sorted = [...plan.layers].sort((a, b) => a.order - b.order);
      const i = sorted.findIndex((l) => l.id === layerId);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= sorted.length) return false;
      [sorted[i], sorted[j]] = [sorted[j]!, sorted[i]!];
      sorted.forEach((l, order) => (l.order = order));
      plan.layers = sorted;
      return true;
    });
  }

  setLayerFlags(planId: string, layerId: string, flags: Partial<Pick<Layer, 'visible' | 'locked'>>): void {
    this.mutatePlan(planId, (plan) => {
      const layer = plan.layers.find((l) => l.id === layerId);
      if (!layer) return false;
      Object.assign(layer, flags);
      return true;
    });
  }

  /** Deletes a layer and moves its objects to the next remaining layer. The last layer cannot be deleted. */
  deleteLayer(planId: string, layerId: string): void {
    this.mutatePlan(planId, (plan) => {
      if (plan.layers.length <= 1 || !plan.layers.some((l) => l.id === layerId)) return false;
      plan.layers = plan.layers.filter((l) => l.id !== layerId).sort((a, b) => a.order - b.order);
      plan.layers.forEach((l, order) => (l.order = order));
      const fallback = plan.layers[0]!.id;
      for (const o of plan.objects) if (o.layerId === layerId) o.layerId = fallback;
      return true;
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Objects
  // ---------------------------------------------------------------------------------------------

  addObject(planId: string, obj: PlanObject): boolean {
    return this.mutatePlan(planId, (plan) => {
      if (plan.objects.length >= LIMITS.objects) return false;
      plan.objects.push(structuredClone(obj));
      return true;
    });
  }

  /**
   * Shallow-merges `patch` into an object. Fields set to `undefined` are removed. Returns false when nothing
   * changed.
   */
  updateObject(planId: string, objectId: string, patch: Partial<PlanObject>): boolean {
    return this.mutatePlan(planId, (plan) => {
      const index = plan.objects.findIndex((o) => o.id === objectId);
      if (index < 0) return false;
      const current = plan.objects[index]!;
      const next = { ...current, ...structuredClone(patch) } as Record<string, unknown>;
      for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
      if (JSON.stringify(next) === JSON.stringify(current)) return false;
      next.updatedAt = nowIso();
      plan.objects[index] = next as unknown as PlanObject;
      return true;
    });
  }

  deleteObject(planId: string, objectId: string): void {
    this.mutatePlan(planId, (plan) => {
      const before = plan.objects.length;
      plan.objects = plan.objects.filter((o) => o.id !== objectId);
      return plan.objects.length !== before;
    });
  }

  duplicateObject(planId: string, objectId: string): PlanObject | null {
    const src = this.getPlan(planId)?.objects.find((o) => o.id === objectId);
    if (!src) return null;
    const t = nowIso();
    const copy: PlanObject = { ...structuredClone(src), id: newId('obj'), createdAt: t, updatedAt: t };
    if (copy.label) copy.label = `${copy.label} (copy)`.slice(0, LIMITS.label);
    return this.addObject(planId, copy) ? copy : null;
  }

  // ---------------------------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------------------------

  private emit(change: StoreChange): void {
    for (const listener of this.listeners) listener(change);
  }

  private scheduleSave(part: 'document' | 'ui'): void {
    if (part === 'document') this.pendingDoc = true;
    else this.pendingUi = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, this.saveDelayMs);
  }

  /** Writes pending changes immediately. */
  async flush(): Promise<void> {
    if (this.readOnly) return;
    const items: Record<string, unknown> = {};
    if (this.pendingDoc) {
      this.lastWrittenRev = newId('rev');
      const blob: PersistedPlansBlob = {
        schemaVersion: STORAGE_SCHEMA_VERSION,
        plans: this.doc.plans,
        rev: this.lastWrittenRev,
      };
      items[STORAGE_KEYS.schemaVersion] = STORAGE_SCHEMA_VERSION;
      items[STORAGE_KEYS.plans] = blob;
      items[STORAGE_KEYS.activePlanId] = this.doc.activePlanId;
    }
    if (this.pendingUi) items[STORAGE_KEYS.uiPrefs] = this.ui;
    this.pendingDoc = false;
    this.pendingUi = false;
    if (Object.keys(items).length) await this.storage.set(items);
  }

  /**
   * Another tab saved plans: adopt them unless this tab has unsaved edits (which will then win on save).
   * The active plan is kept when it still exists.
   */
  private onExternalChange(changes: Record<string, unknown>): void {
    if (!(STORAGE_KEYS.plans in changes) || this.pendingDoc || this.readOnly) return;
    const blob = changes[STORAGE_KEYS.plans] as Partial<PersistedPlansBlob> | undefined;
    if (!blob || blob.rev === this.lastWrittenRev) return;
    const plans = sanitizePlans(blob.plans);
    const activePlanId = plans.some((p) => p.meta.id === this.doc.activePlanId)
      ? this.doc.activePlanId
      : (plans[0]?.meta.id ?? null);
    this.doc = { plans, activePlanId };
    this.clearHistory();
    this.emit('external');
  }
}
