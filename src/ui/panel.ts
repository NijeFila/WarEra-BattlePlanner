/**
 * Planning panel: plans, tools, layers, objects, inspector, sharing and briefing screenshots.
 *
 * The panel is re-rendered from app state on every relevant change. While the user is typing in one of its
 * text fields, re-renders are deferred until the field loses focus, so typing is never interrupted.
 */

import type { HotkeyMap, Layer, Plan, PlanObject, ToolId } from '@/model/types';
import { isConnector } from '@/model/types';
import {
  OBJECT_KINDS,
  TOOL_ORDER,
  primaryColor,
  primaryColorPatch,
  toolHotkey,
  toolLabel,
} from '@/model/objectKinds';
import { LIMITS } from '@/model/sanitize';
import type { RegionIndex } from '@/geometry/topology';
import { regionName } from '@/geometry/topology';
import { formatAction } from '@/input/hotkeys';
import { button, h, icon, isTextEntry, type IconName } from './dom';

export type TopologyStatus = 'loading' | 'ready' | 'error';

export interface PanelState {
  plans: readonly Plan[];
  plan: Plan | null;
  tool: ToolId;
  selected: PlanObject | null;
  activeLayerId: string | null;
  pendingFromRegionId: string | null;
  index: RegionIndex | null;
  topology: TopologyStatus;
  mapReady: boolean;
  canUndo: boolean;
  canRedo: boolean;
  collapsed: boolean;
  hotkeys: HotkeyMap;
}

/** Operations the panel can trigger; implemented by the app. */
export interface PanelHost {
  getPanelState(): PanelState;
  setTool(tool: ToolId): void;
  select(id: string | null): void;
  setPlanningMode(on: boolean): void;
  setCollapsed(collapsed: boolean): void;
  undo(): void;
  redo(): void;
  newPlan(): void;
  duplicatePlan(): void;
  renamePlan(name: string): void;
  deletePlan(): void;
  setActivePlan(id: string): void;
  addLayer(): void;
  renameLayer(id: string, name: string): void;
  toggleLayer(id: string, flag: 'visible' | 'locked'): void;
  moveLayer(id: string, delta: -1 | 1): void;
  deleteLayer(id: string): void;
  setActiveLayer(id: string): void;
  updateSelected(patch: Partial<PlanObject>): void;
  deleteSelected(): void;
  duplicateSelected(): void;
  beginEdit(): void;
  endEdit(): void;
  exportFile(): void;
  copyShareCode(): void;
  importText(text: string): Promise<boolean>;
  captureBriefing(): void;
  reloadTopology(): void;
}

const SWATCHES = ['#ff4d4d', '#ff9f43', '#ffcc33', '#4cd964', '#2dd4bf', '#4da3ff', '#b05cff', '#f2f2f2'];

function describe(obj: PlanObject, index: RegionIndex | null): string {
  if (isConnector(obj))
    return `${regionName(index, obj.fromRegionId)} → ${regionName(index, obj.toRegionId)}`;
  if (obj.type === 'note') {
    const firstLine = obj.text.trim().split('\n')[0];
    return firstLine || '(empty note)';
  }
  return regionName(index, obj.regionId);
}

function withIcon(b: HTMLButtonElement, name: IconName): HTMLButtonElement {
  b.append(icon(name));
  return b;
}

function toHexColor(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  if (/^#[0-9a-f]{3}$/i.test(color)) return `#${[...color.slice(1)].map((c) => c + c).join('')}`;
  return '#ffffff';
}

export class Panel {
  readonly element: HTMLElement;
  private readonly toast: HTMLElement;
  private readonly content: HTMLElement;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private deferred = false;
  private renamingPlan = false;
  private renamingLayerId: string | null = null;
  private confirmingDelete = false;
  private importDraft = '';
  private focusAfterRender: string | null = null;
  private editOpen = false;

  constructor(private readonly host: PanelHost) {
    this.toast = h('div', { class: 'wbp-toast', attrs: { role: 'status', 'aria-live': 'polite' } });
    this.content = h('div', { class: 'wbp-panel-content' });
    this.element = h(
      'aside',
      { attrs: { id: 'wbp-panel', 'aria-label': 'Battle Planner' } },
      this.content,
      this.toast,
    );
    // Esc leaves a text field, so the planner's shortcuts work again right away.
    this.element.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && isTextEntry(ev.target as Element)) (ev.target as HTMLElement).blur();
    });
    this.element.addEventListener('focusout', () => {
      // Run after focus has moved, so `document.activeElement` is the new target.
      setTimeout(() => {
        if (this.isEditingField()) return;
        this.closeEdit();
        if (this.deferred) this.update();
      });
    });
  }

  /** Shows a transient message below the panel content. */
  notify(message: string, tone: 'info' | 'error' = 'info'): void {
    this.toast.textContent = message;
    this.toast.dataset.tone = tone;
    this.toast.classList.add('wbp-visible');
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(
      () => this.toast.classList.remove('wbp-visible'),
      tone === 'error' ? 7000 : 4000,
    );
  }

  /** Focuses the note text field once the panel has re-rendered. */
  focusNoteText(): void {
    this.focusAfterRender = 'note-text';
  }

  /**
   * True while a field the user is actively editing has focus: a text field, or the color input (whose native
   * chooser closes if the input is re-rendered).
   */
  private isEditingField(): boolean {
    const active = document.activeElement;
    const editing = isTextEntry(active) || (active instanceof HTMLInputElement && active.type === 'color');
    return editing && this.element.contains(active);
  }

  /** Re-renders the panel from current state (deferred while a field is being edited). */
  update(): void {
    if (this.isEditingField()) {
      this.deferred = true;
      return;
    }
    this.deferred = false;
    const scrollTop = this.content.scrollTop;
    const state = this.host.getPanelState();
    if (!state.plan) this.confirmingDelete = false;
    this.content.replaceChildren(...this.renderAll(state));
    this.content.scrollTop = scrollTop;
    if (this.focusAfterRender) {
      const target = this.content.querySelector<HTMLElement>(`[data-key="${this.focusAfterRender}"]`);
      this.focusAfterRender = null;
      target?.focus();
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Editing sessions: one undo step per focused field
  // ---------------------------------------------------------------------------------------------

  private openEdit(): void {
    if (this.editOpen) return;
    this.editOpen = true;
    this.host.beginEdit();
  }

  private closeEdit(): void {
    if (!this.editOpen) return;
    this.editOpen = false;
    this.host.endEdit();
  }

  // ---------------------------------------------------------------------------------------------
  // Sections
  // ---------------------------------------------------------------------------------------------

  private renderAll(s: PanelState): Node[] {
    const header = this.renderHeader(s);
    if (s.collapsed) return [header];
    return [
      header,
      this.renderStatus(s),
      this.renderPlans(s),
      s.plan && this.renderTools(s),
      s.plan && this.renderLayers(s, s.plan),
      s.plan && this.renderObjects(s, s.plan),
      s.plan && s.selected && this.renderInspector(s, s.plan, s.selected),
      s.plan && this.renderShare(),
      s.plan && this.renderBriefing(),
      this.renderHelp(s.hotkeys),
    ].filter((n): n is HTMLElement => !!n);
  }

  private renderHeader(s: PanelState): HTMLElement {
    const k = (action: Parameters<typeof formatAction>[1]): string => formatAction(s.hotkeys, action);
    return h(
      'header',
      { class: 'wbp-header' },
      h('h2', { text: 'Battle Planner' }),
      h(
        'div',
        { class: 'wbp-header-actions' },
        button('↶', () => this.host.undo(), {
          class: 'wbp-icon',
          title: `Undo (${k('undo')})`,
          ariaLabel: 'Undo',
          disabled: !s.canUndo,
        }),
        button('↷', () => this.host.redo(), {
          class: 'wbp-icon',
          title: `Redo (${k('redo')})`,
          ariaLabel: 'Redo',
          disabled: !s.canRedo,
        }),
        button(s.collapsed ? '▾' : '▴', () => this.host.setCollapsed(!s.collapsed), {
          class: 'wbp-icon',
          title: s.collapsed ? 'Expand panel' : 'Collapse panel',
          ariaLabel: s.collapsed ? 'Expand panel' : 'Collapse panel',
        }),
        button('✕', () => this.host.setPlanningMode(false), {
          class: 'wbp-icon',
          title: `Close planner (${k('toggle_planning')})`,
          ariaLabel: 'Close planner',
        }),
      ),
    );
  }

  private renderStatus(s: PanelState): HTMLElement | null {
    if (s.topology === 'error') {
      return h(
        'p',
        { class: 'wbp-alert' },
        'Could not load the map regions. ',
        button('Retry', () => this.host.reloadTopology(), { class: 'wbp-link' }),
      );
    }
    if (s.topology === 'loading') return h('p', { class: 'wbp-note', text: 'Loading map regions…' });
    if (!s.mapReady) {
      return h('p', {
        class: 'wbp-alert',
        text: 'Waiting for the map. Open the world map to place objects.',
      });
    }
    return null;
  }

  private renderPlans(s: PanelState): HTMLElement {
    const plan = s.plan;
    const section = h('section', {}, h('h3', { text: 'Plan' }));

    if (plan && this.renamingPlan) {
      const input = h('input', {
        attrs: {
          type: 'text',
          'data-key': 'plan-name',
          maxlength: LIMITS.planName,
          'aria-label': 'Plan name',
        },
        on: {
          keydown: (ev) => {
            if (ev.key === 'Enter') input.blur();
            if (ev.key === 'Escape') {
              input.value = plan.meta.name;
              input.blur();
            }
          },
          blur: () => {
            this.renamingPlan = false;
            if (input.value.trim() && input.value !== plan.meta.name) this.host.renamePlan(input.value);
            else this.update();
          },
        },
      });
      input.value = plan.meta.name;
      this.focusAfterRender = 'plan-name';
      section.append(input);
    } else {
      const select = h('select', {
        attrs: { 'aria-label': 'Active plan', disabled: s.plans.length === 0 },
        on: { change: () => this.host.setActivePlan(select.value) },
      });
      for (const p of s.plans) {
        const option = h('option', { text: p.meta.name, attrs: { value: p.meta.id } });
        option.selected = p.meta.id === plan?.meta.id;
        select.append(option);
      }
      section.append(select);
    }

    if (this.confirmingDelete && plan) {
      section.append(
        h(
          'div',
          { class: 'wbp-confirm' },
          h('span', { text: `Delete "${plan.meta.name}"?` }),
          button(
            'Delete',
            () => {
              this.confirmingDelete = false;
              this.host.deletePlan();
            },
            { class: 'wbp-danger' },
          ),
          button('Cancel', () => {
            this.confirmingDelete = false;
            this.update();
          }),
        ),
      );
    } else {
      section.append(
        h(
          'div',
          { class: 'wbp-row' },
          button('New', () => this.host.newPlan(), { title: 'Create an empty plan' }),
          button('Duplicate', () => this.host.duplicatePlan(), { disabled: !plan }),
          button(
            'Rename',
            () => {
              this.renamingPlan = true;
              this.update();
            },
            { disabled: !plan },
          ),
          button(
            'Delete',
            () => {
              this.confirmingDelete = true;
              this.update();
            },
            { disabled: !plan, class: 'wbp-danger-text' },
          ),
        ),
      );
    }
    return section;
  }

  private renderTools(s: PanelState): HTMLElement {
    const grid = h('div', { class: 'wbp-tools', attrs: { role: 'toolbar', 'aria-label': 'Tools' } });
    for (const tool of TOOL_ORDER) {
      const color = tool === 'select' ? '#cfd6e6' : OBJECT_KINDS[tool].color;
      const b = button('', () => this.host.setTool(tool), {
        class: 'wbp-tool',
        pressed: s.tool === tool,
        title: `${toolLabel(tool)} (${formatAction(s.hotkeys, toolHotkey(tool))})`,
      });
      b.append(
        h('span', { class: 'wbp-swatch', style: { background: color } }),
        h('span', { text: toolLabel(tool) }),
        h('kbd', { text: formatAction(s.hotkeys, toolHotkey(tool)) }),
      );
      grid.append(b);
    }

    let hint: string;
    if (s.tool === 'select') hint = 'Click an object to select it. Drag its handles to move it.';
    else if (s.pendingFromRegionId) {
      hint = `From ${regionName(s.index, s.pendingFromRegionId)}: now click the target region. Esc cancels.`;
    } else hint = OBJECT_KINDS[s.tool].hint;
    if (s.tool !== 'select') hint += ' Drag to pan the map.';

    return h('section', {}, h('h3', { text: 'Tools' }), grid, h('p', { class: 'wbp-hint', text: hint }));
  }

  private renderLayers(s: PanelState, plan: Plan): HTMLElement {
    const list = h('ul', { class: 'wbp-list', attrs: { 'aria-label': 'Layers' } });
    const sorted = [...plan.layers].sort((a, b) => a.order - b.order);
    sorted.forEach((layer, i) => list.append(this.renderLayerRow(s, layer, i, sorted.length)));
    return h(
      'section',
      {},
      h(
        'div',
        { class: 'wbp-section-head' },
        h('h3', { text: 'Layers' }),
        button('+ Add', () => this.host.addLayer(), {
          class: 'wbp-link',
          disabled: plan.layers.length >= LIMITS.layers,
        }),
      ),
      list,
      h('p', {
        class: 'wbp-hint',
        text: 'New objects go to the highlighted layer. Double-click a name to rename.',
      }),
    );
  }

  private renderLayerRow(s: PanelState, layer: Layer, i: number, count: number): HTMLElement {
    const active = layer.id === s.activeLayerId;
    let name: HTMLElement;
    if (this.renamingLayerId === layer.id) {
      const input = h('input', {
        attrs: {
          type: 'text',
          'data-key': `layer-name-${layer.id}`,
          maxlength: LIMITS.layerName,
          'aria-label': 'Layer name',
        },
        on: {
          keydown: (ev) => {
            if (ev.key === 'Enter') input.blur();
            if (ev.key === 'Escape') {
              input.value = layer.name;
              input.blur();
            }
          },
          blur: () => {
            this.renamingLayerId = null;
            if (input.value.trim() && input.value !== layer.name)
              this.host.renameLayer(layer.id, input.value);
            else this.update();
          },
        },
      });
      input.value = layer.name;
      this.focusAfterRender = `layer-name-${layer.id}`;
      name = input;
    } else {
      name = button(layer.name, () => this.host.setActiveLayer(layer.id), {
        class: 'wbp-row-name',
        pressed: active,
        title: layer.locked ? 'Locked: unlock to add or edit objects' : 'Make this the active layer',
      });
      name.addEventListener('dblclick', () => {
        this.renamingLayerId = layer.id;
        this.update();
      });
    }
    return h(
      'li',
      { class: `wbp-layer${active ? ' wbp-active' : ''}${layer.visible ? '' : ' wbp-muted'}` },
      withIcon(
        button('', () => this.host.toggleLayer(layer.id, 'visible'), {
          class: 'wbp-icon',
          title: layer.visible ? 'Hide layer' : 'Show layer',
          ariaLabel: `${layer.visible ? 'Hide' : 'Show'} layer ${layer.name}`,
          pressed: layer.visible,
        }),
        layer.visible ? 'eye' : 'eyeOff',
      ),
      withIcon(
        button('', () => this.host.toggleLayer(layer.id, 'locked'), {
          class: `wbp-icon${layer.locked ? ' wbp-on' : ''}`,
          title: layer.locked ? 'Unlock layer' : 'Lock layer',
          ariaLabel: `${layer.locked ? 'Unlock' : 'Lock'} layer ${layer.name}`,
          pressed: layer.locked,
        }),
        layer.locked ? 'lock' : 'unlock',
      ),
      name,
      button('↑', () => this.host.moveLayer(layer.id, -1), {
        class: 'wbp-icon',
        title: 'Move up (draw on top)',
        ariaLabel: `Move layer ${layer.name} up`,
        disabled: i === 0,
      }),
      button('↓', () => this.host.moveLayer(layer.id, 1), {
        class: 'wbp-icon',
        title: 'Move down',
        ariaLabel: `Move layer ${layer.name} down`,
        disabled: i === count - 1,
      }),
      button('×', () => this.host.deleteLayer(layer.id), {
        class: 'wbp-icon',
        title: 'Delete layer (its objects move to another layer)',
        ariaLabel: `Delete layer ${layer.name}`,
        disabled: count <= 1,
      }),
    );
  }

  private renderObjects(s: PanelState, plan: Plan): HTMLElement {
    const section = h('section', {}, h('h3', { text: `Objects (${plan.objects.length})` }));
    if (!plan.objects.length) {
      section.append(
        h('p', { class: 'wbp-hint', text: 'Nothing planned yet. Pick a tool and click the map.' }),
      );
      return section;
    }
    const layers = new Map(plan.layers.map((l) => [l.id, l]));
    const list = h('ul', { class: 'wbp-list wbp-objects-list', attrs: { 'aria-label': 'Objects' } });
    const sorted = [...plan.objects].sort(
      (a, b) => (layers.get(a.layerId)?.order ?? 0) - (layers.get(b.layerId)?.order ?? 0),
    );
    for (const obj of sorted) {
      const hidden = !obj.visible || layers.get(obj.layerId)?.visible === false;
      const row = button('', () => this.host.select(obj.id === s.selected?.id ? null : obj.id), {
        class: 'wbp-object-row',
        pressed: obj.id === s.selected?.id,
      });
      row.append(
        h('span', { class: 'wbp-swatch', style: { background: primaryColor(obj) } }),
        h('span', { class: 'wbp-object-type', text: obj.label || OBJECT_KINDS[obj.type].label }),
        h('span', { class: 'wbp-object-desc', text: describe(obj, s.index) }),
      );
      list.append(h('li', { class: hidden ? 'wbp-muted' : '' }, row));
    }
    section.append(list);
    return section;
  }

  private renderInspector(s: PanelState, plan: Plan, obj: PlanObject): HTMLElement {
    const layer = plan.layers.find((l) => l.id === obj.layerId);
    const readOnly = obj.locked || !!layer?.locked;
    const section = h(
      'section',
      { class: 'wbp-inspector' },
      h(
        'div',
        { class: 'wbp-section-head' },
        h('h3', { text: OBJECT_KINDS[obj.type].label }),
        button('Deselect', () => this.host.select(null), { class: 'wbp-link' }),
      ),
      h('p', { class: 'wbp-hint', text: describe(obj, s.index) }),
    );
    if (readOnly) {
      section.append(
        h('p', { class: 'wbp-note', text: obj.locked ? 'This object is locked.' : 'Its layer is locked.' }),
      );
    }

    const field = (key: string, label: string, control: HTMLElement): HTMLElement =>
      h('label', { class: 'wbp-field', attrs: { for: `wbp-${key}` } }, h('span', { text: label }), control);

    if (obj.type === 'note') {
      const text = h('textarea', {
        attrs: {
          id: 'wbp-note-text',
          'data-key': 'note-text',
          maxlength: LIMITS.noteText,
          rows: 3,
          disabled: readOnly,
        },
        on: {
          focus: () => this.openEdit(),
          input: () => this.host.updateSelected({ text: text.value }),
        },
      });
      text.value = obj.text;
      text.placeholder = 'What should the team know here?';
      section.append(field('note-text', 'Text', text));
    }

    const label = h('input', {
      attrs: {
        id: 'wbp-label',
        type: 'text',
        'data-key': 'label',
        maxlength: LIMITS.label,
        disabled: readOnly,
      },
      on: {
        focus: () => this.openEdit(),
        input: () => this.host.updateSelected({ label: label.value || undefined }),
      },
    });
    label.value = obj.label ?? '';
    label.placeholder = obj.type === 'note' ? 'Optional title' : 'Shown on the map, e.g. "Main push"';
    section.append(field('label', 'Label', label));

    const current = primaryColor(obj);
    const swatches = h('div', { class: 'wbp-swatches' });
    for (const color of SWATCHES) {
      const b = button('', () => this.host.updateSelected({ style: primaryColorPatch(obj, color) }), {
        class: 'wbp-swatch-button',
        title: color,
        ariaLabel: `Color ${color}`,
        pressed: current.toLowerCase() === color,
        disabled: readOnly,
      });
      b.style.background = color;
      swatches.append(b);
    }
    const picker = h('input', {
      attrs: { id: 'wbp-color', type: 'color', 'aria-label': 'Custom color', disabled: readOnly },
      on: {
        input: () => {
          this.openEdit();
          this.host.updateSelected({ style: primaryColorPatch(obj, picker.value) });
        },
        change: () => this.closeEdit(),
      },
    });
    picker.value = toHexColor(current);
    swatches.append(picker);
    section.append(h('div', { class: 'wbp-field' }, h('span', { text: 'Color' }), swatches));

    const layerSelect = h('select', {
      attrs: { id: 'wbp-layer', disabled: obj.locked },
      on: { change: () => this.host.updateSelected({ layerId: layerSelect.value }) },
    });
    for (const l of [...plan.layers].sort((a, b) => a.order - b.order)) {
      const option = h('option', { text: l.name, attrs: { value: l.id } });
      option.selected = l.id === obj.layerId;
      layerSelect.append(option);
    }
    section.append(field('layer', 'Layer', layerSelect));

    section.append(
      h(
        'div',
        { class: 'wbp-row' },
        button(obj.visible ? 'Hide' : 'Show', () => this.host.updateSelected({ visible: !obj.visible })),
        button(obj.locked ? 'Unlock' : 'Lock', () => this.host.updateSelected({ locked: !obj.locked })),
        button('Duplicate', () => this.host.duplicateSelected(), {
          title: `Duplicate (${formatAction(s.hotkeys, 'duplicate_selected')})`,
        }),
        button('Delete', () => this.host.deleteSelected(), {
          class: 'wbp-danger-text',
          title: `Delete (${formatAction(s.hotkeys, 'delete_selected')})`,
          disabled: readOnly,
        }),
      ),
    );
    return section;
  }

  private renderShare(): HTMLElement {
    const text = h('textarea', {
      attrs: { 'data-key': 'import', rows: 2, 'aria-label': 'Plan file contents or share code' },
      on: { input: () => (this.importDraft = text.value) },
    });
    text.value = this.importDraft;
    text.placeholder = 'Paste a share code (WBP2.…) or plan JSON';

    const file = h('input', {
      attrs: { type: 'file', accept: '.json,application/json', hidden: true },
      on: {
        change: async () => {
          const f = file.files?.[0];
          if (f && (await this.host.importText(await f.text()))) this.importDraft = '';
          file.value = '';
        },
      },
    });

    return h(
      'section',
      {},
      h('h3', { text: 'Share' }),
      h(
        'div',
        { class: 'wbp-row' },
        button('Copy share code', () => this.host.copyShareCode(), { class: 'wbp-primary' }),
        button('Download file', () => this.host.exportFile()),
      ),
      text,
      h(
        'div',
        { class: 'wbp-row' },
        button('Import', async () => {
          if (await this.host.importText(this.importDraft)) {
            this.importDraft = '';
            this.update();
          }
        }),
        button('Open file…', () => file.click()),
        file,
      ),
    );
  }

  private renderBriefing(): HTMLElement {
    return h(
      'section',
      {},
      h('h3', { text: 'Briefing' }),
      button('Save screenshot', () => this.host.captureBriefing(), { class: 'wbp-primary' }),
      h('p', {
        class: 'wbp-hint',
        text: 'Saves a PNG of the map and plan without the game interface.',
      }),
    );
  }

  private renderHelp(hotkeys: HotkeyMap): HTMLElement {
    const rows: [string, Parameters<typeof formatAction>[1]][] = [
      ['Open / close planner', 'toggle_planning'],
      ['Hide / show panel', 'toggle_ui_visibility'],
      ['Cancel / deselect', 'cancel'],
      ['Delete selected', 'delete_selected'],
      ['Duplicate selected', 'duplicate_selected'],
      ['Undo', 'undo'],
      ['Redo', 'redo'],
      ['Briefing screenshot', 'export_screenshot'],
    ];
    const table = h('table', { class: 'wbp-keys' });
    for (const [label, action] of rows) {
      table.append(
        h('tr', {}, h('td', { text: label }), h('td', {}, h('kbd', { text: formatAction(hotkeys, action) }))),
      );
    }
    return h(
      'section',
      { class: 'wbp-footer' },
      h(
        'details',
        {},
        h('summary', { text: 'Keyboard shortcuts' }),
        table,
        h('p', { class: 'wbp-hint', text: 'Tools: number keys 1–6, V for select.' }),
      ),
      h('p', { class: 'wbp-version', text: `v${__WBP_VERSION__}` }),
    );
  }
}
