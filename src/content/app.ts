/**
 * Content-script application: owns the state that is not persisted (selection, briefing mode, active layer),
 * connects the store, map projection, overlay, interactions, panel and keyboard, and implements every user
 * action in one place so the panel, hotkeys and toolbar button behave identically.
 */

import type { ConnectorObject, HotkeyAction, HotkeyMap, Plan, PlanObject, ToolId } from '@/model/types';
import { OBJECT_KINDS, primaryColor } from '@/model/objectKinds';
import { encodeShareCode, parsePlanInput, toExportEnvelope } from '@/model/planIo';
import type { RegionIndex } from '@/geometry/topology';
import { buildRegionIndex } from '@/geometry/topology';
import { fetchMapTopology } from '@/api/warera';
import { MapProjection } from '@/map/projection';
import { CONTENT_SOURCE, isCameraMessage } from '@/map/camera';
import type { PlanStore, StoreChange } from '@/store/planStore';
import { DEFAULT_LAYER_NAMES } from '@/store/planStore';
import { OverlayRenderer } from '@/overlay/renderer';
import { PlanInteractions } from '@/overlay/interactions';
import { findAction, formatAction, GLOBAL_ACTIONS, isTypingTarget, resolveHotkeys } from '@/input/hotkeys';
import { captureBriefing, downloadText, downloadUrl, fileTimestamp } from '@/capture/export';
import { Panel, type PanelHost, type PanelState, type TopologyStatus } from '@/ui/panel';
import { Launcher } from '@/ui/launcher';
import { isContentCommand } from '@/messages';
import { isExtensionContextLost } from '@/util/chromeStorage';
import { safeFileName } from '@/util/ids';
import { log } from '@/util/log';

const SVG_NS = 'http://www.w3.org/2000/svg';
const TOPOLOGY_RETRY_DELAYS_MS = [2_000, 5_000, 15_000];
/** How long a screenshot waits for the map and regions when the planner was not open yet. */
const CAPTURE_READY_TIMEOUT_MS = 10_000;

/** Default layer (by name) that each tool selects, for plans that still use the default layer names. */
const TOOL_DEFAULT_LAYER: Partial<Record<ToolId, string>> = {
  attack_arrow: DEFAULT_LAYER_NAMES[0],
  support_arrow: DEFAULT_LAYER_NAMES[1],
  defense_line: DEFAULT_LAYER_NAMES[2],
  revolt_marker: DEFAULT_LAYER_NAMES[3],
  generic_marker: DEFAULT_LAYER_NAMES[4],
  note: DEFAULT_LAYER_NAMES[4],
};

export class PlannerApp implements PanelHost {
  private readonly projection = new MapProjection();
  private readonly host: HTMLElement;
  private readonly svg: SVGSVGElement;
  private readonly renderer: OverlayRenderer;
  private readonly interactions: PlanInteractions;
  private readonly panel: Panel;
  private readonly launcher: Launcher;

  private index: RegionIndex | null = null;
  private topology: TopologyStatus = 'loading';
  private topologyRequested = false;
  private bridgeInjected = false;
  private selectedId: string | null = null;
  private briefing = false;
  private capturing = false;
  private readonly activeLayerByPlan = new Map<string, string>();
  private hotkeys: HotkeyMap;
  private renderQueued = false;
  private panelQueued = false;

  constructor(private readonly store: PlanStore) {
    this.hotkeys = resolveHotkeys(store.hotkeyOverrides);

    this.host = document.createElement('div');
    this.host.id = 'wbp-app-host';
    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.id = 'wbp-map-svg';
    this.svg.setAttribute('aria-hidden', 'true');
    this.renderer = new OverlayRenderer(this.svg, this.projection);

    this.interactions = new PlanInteractions({
      store,
      projection: this.projection,
      svg: this.svg,
      getIndex: () => this.index,
      canEdit: () => this.canEdit(),
      getTool: () => this.tool,
      getSelectedId: () => this.selectedId,
      select: (id, keepTool) => this.select(id, keepTool),
      getTargetLayerId: () => this.targetLayerId(),
      requestRender: () => this.requestRender(),
      notify: (message, tone) => this.panel.notify(message, tone),
      onNoteCreated: () => this.panel.focusNoteText(),
    });

    this.panel = new Panel(this);
    this.launcher = new Launcher(
      () => this.setPlanningMode(!this.store.uiPrefs.planningMode),
      formatAction(this.hotkeys, 'toggle_planning'),
    );
    this.host.append(this.svg, this.launcher.element, this.panel.element);
  }

  mount(): void {
    document.body.appendChild(this.host);
    this.store.subscribe((change) => this.onStoreChange(change));
    window.addEventListener('message', (ev) => {
      if (ev.source !== window || !isCameraMessage(ev.data)) return;
      const wasReady = this.projection.ready;
      if (this.projection.setCamera(ev.data.camera)) this.requestRender();
      if (wasReady !== this.projection.ready) this.requestPanel();
    });
    window.addEventListener('keydown', (ev) => this.onKeyDown(ev), true);
    try {
      chrome.runtime.onMessage.addListener((message) => {
        if (!isContentCommand(message)) return;
        if (message.type === 'wbp:toggle-planning') this.setPlanningMode(!this.store.uiPrefs.planningMode);
        else void this.captureBriefing();
      });
    } catch {
      // Extension context already gone; the toolbar button simply will not reach this tab.
    }
    if (this.store.uiPrefs.planningMode) this.activate();
    this.updateChrome();
    this.renderNow();
    this.panel.update();
  }

  // ---------------------------------------------------------------------------------------------
  // Lazy start-up: map data and the page bridge are only loaded once the planner is first used
  // ---------------------------------------------------------------------------------------------

  private activate(): void {
    this.injectBridge();
    void this.loadTopology();
  }

  private injectBridge(): void {
    if (this.bridgeInjected || isExtensionContextLost()) return;
    this.bridgeInjected = true;
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('warera-map-bridge.js');
    script.onload = () => {
      script.remove();
      window.postMessage({ source: CONTENT_SOURCE, type: 'request-camera' }, window.location.origin);
    };
    (document.head ?? document.documentElement).appendChild(script);
  }

  private async loadTopology(force = false): Promise<void> {
    if (this.topologyRequested && !force) return;
    this.topologyRequested = true;
    this.topology = 'loading';
    this.requestPanel();
    for (let attempt = 0; ; attempt++) {
      try {
        this.index = buildRegionIndex(await fetchMapTopology());
        this.topology = 'ready';
        log.debug(`loaded ${this.index.regions.length} regions`);
        break;
      } catch (e) {
        const delay = TOPOLOGY_RETRY_DELAYS_MS[attempt];
        if (delay === undefined) {
          log.warn('Could not load map regions:', e);
          this.topology = 'error';
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    this.requestRender();
    this.requestPanel();
  }

  reloadTopology(): void {
    void this.loadTopology(true);
  }

  // ---------------------------------------------------------------------------------------------
  // Derived state
  // ---------------------------------------------------------------------------------------------

  private get tool(): ToolId {
    return this.store.uiPrefs.lastTool;
  }

  private get plan(): Plan | null {
    return this.store.getActivePlan();
  }

  private get selected(): PlanObject | null {
    return this.plan?.objects.find((o) => o.id === this.selectedId) ?? null;
  }

  private canEdit(): boolean {
    return this.store.uiPrefs.planningMode && !this.briefing && this.projection.ready && !!this.index;
  }

  private isSelectedEditable(): boolean {
    const obj = this.selected;
    const layer = obj && this.plan?.layers.find((l) => l.id === obj.layerId);
    return !!obj && !obj.locked && !layer?.locked;
  }

  private activeLayerId(plan: Plan): string | null {
    const stored = this.activeLayerByPlan.get(plan.meta.id);
    if (stored && plan.layers.some((l) => l.id === stored)) return stored;
    return [...plan.layers].sort((a, b) => a.order - b.order)[0]?.id ?? null;
  }

  /** Layer for new objects: the active layer, or the first unlocked one if it is locked. */
  private targetLayerId(): string | null {
    const plan = this.plan;
    if (!plan) return null;
    const active = plan.layers.find((l) => l.id === this.activeLayerId(plan));
    if (active && !active.locked) return active.id;
    return [...plan.layers].sort((a, b) => a.order - b.order).find((l) => !l.locked)?.id ?? null;
  }

  getPanelState(): PanelState {
    const plan = this.plan;
    return {
      plans: this.store.plans,
      plan,
      tool: this.tool,
      selected: this.selected,
      activeLayerId: plan ? this.activeLayerId(plan) : null,
      pendingFromRegionId: this.interactions.pendingFromRegionId,
      index: this.index,
      topology: this.topology,
      mapReady: this.projection.ready,
      canUndo: this.store.canUndo(),
      canRedo: this.store.canRedo(),
      collapsed: this.store.uiPrefs.panelCollapsed,
      hotkeys: this.hotkeys,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------------------------

  private onStoreChange(change: StoreChange): void {
    if (change === 'external') this.panel.notify('Plans were updated in another tab.');
    if (this.selectedId && !this.selected) this.selectedId = null;
    if (!this.store.uiPrefs.planningMode) this.interactions.reset();
    this.updateChrome();
    this.requestRender();
    this.requestPanel();
  }

  /** Visibility of the launcher, panel and placement cursor. */
  private updateChrome(): void {
    const { planningMode, minimalUi } = this.store.uiPrefs;
    this.launcher.update(planningMode, minimalUi);
    this.panel.element.hidden = !planningMode || minimalUi;
    document.documentElement.classList.toggle('wbp-placing', planningMode && this.tool !== 'select');
  }

  requestRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.renderNow();
    });
  }

  private requestPanel(): void {
    if (this.panelQueued) return;
    this.panelQueued = true;
    requestAnimationFrame(() => {
      this.panelQueued = false;
      this.panel.update();
    });
  }

  private renderNow(): void {
    const visible = this.store.uiPrefs.planningMode || this.briefing;
    this.svg.style.display = visible ? '' : 'none';
    if (!visible) {
      this.renderer.clear();
      return;
    }
    const editing = !this.briefing;
    const tool = this.tool;
    const pending = this.interactions.pendingFromRegionId;
    const pointer = this.interactions.pointerPosition;
    const hovered = this.interactions.hoveredRegion;
    this.renderer.render({
      plan: this.plan,
      index: this.index,
      selectedId: this.selectedId,
      interactive: this.canEdit() && tool === 'select',
      editing,
      preview:
        editing && pending && tool !== 'select' && OBJECT_KINDS[tool].twoRegions
          ? { fromRegionId: pending, type: tool as ConnectorObject['type'], pointer }
          : null,
      hover: editing && tool !== 'select' && hovered && pointer ? { name: hovered.name, pointer } : null,
      caption: this.briefing ? this.briefingCaption() : null,
    });
  }

  private briefingCaption(): {
    title: string;
    subtitle: string;
    legend: { color: string; label: string }[];
  } | null {
    const plan = this.plan;
    if (!plan) return null;
    const layers = new Map(plan.layers.map((l) => [l.id, l]));
    const legend = new Map<string, { color: string; label: string }>();
    for (const obj of plan.objects) {
      if (!obj.visible || layers.get(obj.layerId)?.visible === false) continue;
      const label = OBJECT_KINDS[obj.type].label;
      const color = primaryColor(obj);
      legend.set(`${label}|${color}`, { color, label });
    }
    return {
      title: plan.meta.name,
      subtitle: new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
      legend: [...legend.values()],
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Actions (panel, hotkeys and toolbar all go through these)
  // ---------------------------------------------------------------------------------------------

  setPlanningMode(on: boolean): void {
    if (on) {
      this.activate();
      this.store.setUiPrefs({ planningMode: true, minimalUi: false });
    } else {
      this.interactions.reset();
      this.store.setUiPrefs({ planningMode: false });
    }
  }

  setCollapsed(collapsed: boolean): void {
    this.store.setUiPrefs({ panelCollapsed: collapsed });
  }

  setTool(tool: ToolId): void {
    this.interactions.cancelPending();
    const plan = this.plan;
    const layerName = TOOL_DEFAULT_LAYER[tool];
    const layer = layerName && plan?.layers.find((l) => l.name === layerName && !l.locked);
    if (plan && layer) this.activeLayerByPlan.set(plan.meta.id, layer.id);
    this.store.setUiPrefs({ lastTool: tool });
    this.updateChrome();
    this.requestRender();
    this.requestPanel();
  }

  select(id: string | null, keepTool = false): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    // Picking an object from the panel switches to the select tool so its handles can be dragged.
    if (id && !keepTool && this.tool !== 'select') {
      this.interactions.cancelPending();
      this.store.setUiPrefs({ lastTool: 'select' });
    }
    this.updateChrome();
    this.requestRender();
    this.requestPanel();
  }

  undo(): void {
    this.store.undo();
  }

  redo(): void {
    this.store.redo();
  }

  newPlan(): void {
    this.store.createPlan(`Plan ${this.store.plans.length + 1}`);
    this.selectedId = null;
  }

  duplicatePlan(): void {
    const plan = this.plan;
    if (plan) this.store.duplicatePlan(plan.meta.id);
    this.selectedId = null;
  }

  renamePlan(name: string): void {
    const plan = this.plan;
    if (plan) this.store.renamePlan(plan.meta.id, name);
  }

  deletePlan(): void {
    const plan = this.plan;
    if (!plan) return;
    this.store.deletePlan(plan.meta.id);
    this.selectedId = null;
    this.panel.notify(`Deleted "${plan.meta.name}". Undo to restore it.`);
  }

  setActivePlan(id: string): void {
    this.interactions.cancelPending();
    this.selectedId = null;
    this.store.setActivePlan(id);
  }

  addLayer(): void {
    const plan = this.plan;
    const layer = plan && this.store.createLayer(plan.meta.id, `Layer ${plan.layers.length + 1}`);
    if (plan && layer) this.setActiveLayer(layer.id);
  }

  renameLayer(id: string, name: string): void {
    const plan = this.plan;
    if (plan) this.store.renameLayer(plan.meta.id, id, name);
  }

  toggleLayer(id: string, flag: 'visible' | 'locked'): void {
    const plan = this.plan;
    const layer = plan?.layers.find((l) => l.id === id);
    if (plan && layer) this.store.setLayerFlags(plan.meta.id, id, { [flag]: !layer[flag] });
  }

  moveLayer(id: string, delta: -1 | 1): void {
    const plan = this.plan;
    if (plan) this.store.moveLayer(plan.meta.id, id, delta);
  }

  deleteLayer(id: string): void {
    const plan = this.plan;
    if (plan) this.store.deleteLayer(plan.meta.id, id);
  }

  setActiveLayer(id: string): void {
    const plan = this.plan;
    if (!plan) return;
    this.activeLayerByPlan.set(plan.meta.id, id);
    this.requestPanel();
  }

  updateSelected(patch: Partial<PlanObject>): void {
    const plan = this.plan;
    const obj = this.selected;
    if (!plan || !obj) return;
    // Visibility, lock and layer can always change; content only when the object is editable.
    const metaOnly = Object.keys(patch).every((k) => k === 'visible' || k === 'locked' || k === 'layerId');
    if (!metaOnly && !this.isSelectedEditable()) return;
    this.store.updateObject(plan.meta.id, obj.id, patch);
  }

  deleteSelected(): void {
    const plan = this.plan;
    const obj = this.selected;
    if (!plan || !obj || !this.isSelectedEditable()) return;
    this.store.deleteObject(plan.meta.id, obj.id);
    this.selectedId = null;
  }

  duplicateSelected(): void {
    const plan = this.plan;
    const obj = this.selected;
    if (!plan || !obj) return;
    if (plan.layers.find((l) => l.id === obj.layerId)?.locked) {
      this.panel.notify('The layer is locked. Unlock it to add objects.', 'error');
      return;
    }
    const copy = this.store.duplicateObject(plan.meta.id, obj.id);
    if (copy) this.select(copy.id);
  }

  beginEdit(): void {
    this.store.beginGesture();
  }

  endEdit(): void {
    this.store.endGesture();
  }

  exportFile(): void {
    const plan = this.plan;
    if (!plan) return;
    downloadText(JSON.stringify(toExportEnvelope(plan), null, 2), `${safeFileName(plan.meta.name)}.wbp.json`);
  }

  async copyShareCode(): Promise<void> {
    const plan = this.plan;
    if (!plan) return;
    const code = await encodeShareCode(plan);
    try {
      await navigator.clipboard.writeText(code);
      this.panel.notify(`Share code copied (${code.length.toLocaleString()} characters).`);
    } catch {
      this.panel.notify('Could not access the clipboard. Use "Download file" instead.', 'error');
    }
  }

  async importText(text: string): Promise<boolean> {
    const result = await parsePlanInput(text);
    if (!result.ok) {
      this.panel.notify(result.error, 'error');
      return false;
    }
    this.interactions.cancelPending();
    this.selectedId = null;
    const plan = this.store.importPlan(result.plan);
    this.panel.notify(`Imported "${plan.meta.name}" with ${plan.objects.length} objects.`);
    return true;
  }

  async captureBriefing(): Promise<void> {
    const plan = this.plan;
    if (this.capturing || !plan) return;
    this.capturing = true;
    try {
      // The browser shortcut can fire before the planner was ever opened in this tab.
      this.activate();
      if (!(await this.waitUntilMapReady(CAPTURE_READY_TIMEOUT_MS))) {
        this.reportError('The map is not ready yet, so the screenshot was not taken. Try again in a moment.');
        return;
      }
      const result = await captureBriefing((on) => {
        this.briefing = on;
        this.renderNow();
      });
      if (result.ok) {
        downloadUrl(result.dataUrl, `${safeFileName(plan.meta.name)}_${fileTimestamp()}.png`);
        this.panel.notify('Briefing screenshot saved.');
      } else if (result.reason === 'permission') {
        this.reportError(
          'Chrome needs your permission to capture this tab: click the Battle Planner button in the browser toolbar (or press Alt+Shift+S), then try again.',
        );
      } else {
        this.reportError(`Screenshot failed: ${result.message}`);
      }
    } finally {
      this.capturing = false;
      this.requestRender();
    }
  }

  /** Resolves once regions are loaded and the map camera is known, or false after `timeoutMs`. */
  private async waitUntilMapReady(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!(this.index && this.projection.ready)) {
      if (this.topology === 'error' || Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return true;
  }

  /** Shows an error in the panel, opening the planner first if it is closed so the message is seen. */
  private reportError(message: string): void {
    if (!this.store.uiPrefs.planningMode || this.store.uiPrefs.minimalUi) this.setPlanningMode(true);
    this.panel.notify(message, 'error');
  }

  // ---------------------------------------------------------------------------------------------
  // Keyboard
  // ---------------------------------------------------------------------------------------------

  private onKeyDown(ev: KeyboardEvent): void {
    if (isTypingTarget(ev)) return;
    const action = findAction(ev, this.hotkeys);
    if (!action || (ev.repeat && action !== 'undo' && action !== 'redo')) return;
    if (!this.store.uiPrefs.planningMode && !GLOBAL_ACTIONS.has(action)) return;
    if (this.runAction(action)) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }

  /** Runs a hotkey action; returns false when it did not apply, so the key goes to the game instead. */
  private runAction(action: HotkeyAction): boolean {
    switch (action) {
      case 'toggle_planning':
        this.setPlanningMode(!this.store.uiPrefs.planningMode);
        return true;
      case 'toggle_ui_visibility':
        this.store.setUiPrefs({ minimalUi: !this.store.uiPrefs.minimalUi });
        return true;
      case 'cancel':
        if (this.interactions.cancelPending()) return true;
        if (this.selectedId) {
          this.select(null);
          return true;
        }
        if (this.tool !== 'select') {
          this.setTool('select');
          return true;
        }
        return false;
      case 'delete_selected':
        if (!this.selectedId || !this.isSelectedEditable()) return false;
        this.deleteSelected();
        return true;
      case 'duplicate_selected':
        if (!this.selectedId) return false;
        this.duplicateSelected();
        return true;
      case 'undo':
        this.undo();
        return true;
      case 'redo':
        this.redo();
        return true;
      case 'export_screenshot':
        void this.captureBriefing();
        return true;
      default: {
        const tool = action.replace(/^tool_/, '') as ToolId;
        this.setTool(tool);
        return true;
      }
    }
  }
}
