/**
 * Collapsible planning panel: plans, layers, tools, object inspector, topology/import/export hooks.
 */

import type { PlanStore } from '@/store/planStore';
import type { ToolId } from '@/model/types';
import type { RegionIndexHolder } from '@/app/regionIndex';
import type { PlanInteractions } from '@/overlay/interactions';
import { parseRegionGetByIdResponse } from '@/api/warera';
import { parsePlanExportJson } from '@/import/planImport';
import { encodeSharePayload, decodeSharePayload } from '@/util/shareCode';
import { runBriefingCapture, downloadDataUrl } from '@/capture/export';
import { WBP_OVERLAY_DEV_DEBUG } from '@/config/overlayDebug';
import { resolveHotkeyMap, findAction } from '@/input/hotkeys';

export interface PanelOptions {
  store: PlanStore;
  regionHolder: RegionIndexHolder;
  getSelectedId: () => string | null;
  setSelectedId: (id: string | null) => void;
  getTool: () => ToolId;
  setTool: (t: ToolId) => void;
  interactions: PlanInteractions;
  redraw: () => void;
  getBriefingMode: () => boolean;
  setBriefingMode: (v: boolean) => void;
  /** Re-fetch `map.getMapData` from WarEra tRPC (same source as automatic load). */
  onReloadTopology?: () => Promise<void>;
}

export function mountPanel(
  host: HTMLElement,
  opt: PanelOptions,
): { el: HTMLElement; dispose: () => void; rebuild: () => void } {
  const panel = document.createElement('aside');
  panel.id = 'wbp-panel';

  const unsubStore = opt.store.subscribe(() => rebuild());

  function activePlan() {
    return opt.store.getActivePlan();
  }

  function toolBtn(id: ToolId, label: string): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.classList.toggle('wbp-tool-on', opt.getTool() === id);
    b.addEventListener('click', () => {
      opt.setTool(id);
      opt.interactions.resetPending();
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    });
    return b;
  }

  function rebuild(): void {
    panel.innerHTML = '';
    if (opt.getBriefingMode()) {
      panel.classList.add('wbp-hidden');
      return;
    }
    const root = opt.store.getRoot();
    const planning = root.uiPrefs.planningMode;
    const minimal = root.uiPrefs.minimalUi;
    const collapsed = root.uiPrefs.panelCollapsed;

    if (!planning || minimal) {
      panel.classList.add('wbp-hidden');
      return;
    }
    panel.classList.remove('wbp-hidden');
    if (collapsed) {
      const head = document.createElement('section');
      const row = document.createElement('div');
      row.className = 'wbp-row';
      const exp = document.createElement('button');
      exp.type = 'button';
      exp.textContent = 'Expand panel';
      exp.classList.add('wbp-primary');
      exp.addEventListener('click', () => {
        opt.store.setUiPrefs({ panelCollapsed: false });
      });
      row.appendChild(exp);
      head.appendChild(row);
      panel.appendChild(head);
      return;
    }

    const plan = activePlan();

    const head = document.createElement('section');
    head.innerHTML = '<h2>Battle Planner</h2>';
    const headRow = document.createElement('div');
    headRow.className = 'wbp-row';
    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.textContent = 'Collapse';
    collapseBtn.addEventListener('click', () => opt.store.setUiPrefs({ panelCollapsed: true }));
    headRow.appendChild(collapseBtn);
    head.appendChild(headRow);
    panel.appendChild(head);

    const plansSec = document.createElement('section');
    plansSec.innerHTML = '<h2>Plans</h2>';
    const planSelect = document.createElement('select');
    for (const p of root.plans) {
      const o = document.createElement('option');
      o.value = p.meta.id;
      o.textContent = p.meta.name;
      if (p.meta.id === root.activePlanId) o.selected = true;
      planSelect.appendChild(o);
    }
    planSelect.addEventListener('change', () => {
      opt.store.setActivePlan(planSelect.value);
      opt.setSelectedId(null);
      opt.interactions.resetPending();
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    });
    plansSec.appendChild(planSelect);

    const planActions = document.createElement('div');
    planActions.className = 'wbp-row';
    const newPlan = document.createElement('button');
    newPlan.type = 'button';
    newPlan.textContent = 'New plan';
    newPlan.classList.add('wbp-primary');
    newPlan.addEventListener('click', () => {
      opt.store.createPlan('New plan');
      opt.redraw();
      rebuild();
    });
    const dupPlan = document.createElement('button');
    dupPlan.type = 'button';
    dupPlan.textContent = 'Duplicate plan';
    dupPlan.addEventListener('click', () => {
      if (root.activePlanId) opt.store.duplicatePlan(root.activePlanId);
      opt.redraw();
      rebuild();
    });
    const delPlan = document.createElement('button');
    delPlan.type = 'button';
    delPlan.textContent = 'Delete plan';
    delPlan.addEventListener('click', () => {
      if (root.activePlanId) opt.store.deletePlan(root.activePlanId);
      opt.setSelectedId(null);
      opt.redraw();
      rebuild();
    });
    planActions.append(newPlan, dupPlan, delPlan);
    plansSec.appendChild(planActions);

    const renameLbl = document.createElement('label');
    renameLbl.textContent = 'Rename active plan';
    const renameInput = document.createElement('input');
    renameInput.type = 'text';
    renameInput.value = plan?.meta.name ?? '';
    renameInput.addEventListener('change', () => {
      if (plan) opt.store.renamePlan(plan.meta.id, renameInput.value.trim() || plan.meta.name);
      rebuild();
    });
    plansSec.appendChild(renameLbl);
    plansSec.appendChild(renameInput);
    panel.appendChild(plansSec);

    if (!plan) {
      return;
    }

    function mapPickHint(): string {
      const t = opt.getTool();
      const p = opt.interactions.getPendingFromRegionId();
      if (t === 'attack_arrow') {
        return p ? 'Attack: click target region' : 'Attack: click source region';
      }
      if (t === 'support_arrow') {
        return p ? 'Support: click target region' : 'Support: click source region';
      }
      if (t === 'defense_line') {
        return p ? 'Defense: click target region' : 'Defense: click source region';
      }
      if (t === 'revolt_marker') return 'Revolt: click a region';
      if (t === 'generic_marker') return 'Marker: click a region';
      if (t === 'note') return 'Note: click a region';
      if (t === 'select') return 'Select: click a plan object. Esc → Select (clears pending).';
      return '';
    }

    const layerSec = document.createElement('section');
    layerSec.innerHTML = '<h2>Layers</h2>';
    const sortedLayers = [...plan.layers].sort((a, b) => a.order - b.order);
    for (const L of sortedLayers) {
      const row = document.createElement('div');
      row.className = 'wbp-row';
      const name = document.createElement('span');
      name.textContent = L.name;
      name.style.flex = '1';
      const vis = document.createElement('button');
      vis.type = 'button';
      vis.textContent = L.visible ? 'Hide' : 'Show';
      vis.addEventListener('click', () => {
        opt.store.setLayerFlags(plan.meta.id, L.id, { visible: !L.visible });
        opt.redraw();
        rebuild();
      });
      const lock = document.createElement('button');
      lock.type = 'button';
      lock.textContent = L.locked ? 'Unlock' : 'Lock';
      lock.addEventListener('click', () => {
        opt.store.setLayerFlags(plan.meta.id, L.id, { locked: !L.locked });
        opt.redraw();
        rebuild();
      });
      const up = document.createElement('button');
      up.type = 'button';
      up.textContent = '↑';
      up.addEventListener('click', () => {
        const ids = sortedLayers.map((l) => l.id);
        const i = ids.indexOf(L.id);
        if (i > 0) {
          const s = [...ids];
          [s[i - 1], s[i]] = [s[i]!, s[i - 1]!];
          opt.store.reorderLayers(plan.meta.id, s);
          opt.redraw();
          rebuild();
        }
      });
      const down = document.createElement('button');
      down.type = 'button';
      down.textContent = '↓';
      down.addEventListener('click', () => {
        const ids = sortedLayers.map((l) => l.id);
        const i = ids.indexOf(L.id);
        if (i >= 0 && i < ids.length - 1) {
          const s = [...ids];
          [s[i + 1], s[i]] = [s[i]!, s[i + 1]!];
          opt.store.reorderLayers(plan.meta.id, s);
          opt.redraw();
          rebuild();
        }
      });
      const ren = document.createElement('button');
      ren.type = 'button';
      ren.title = 'Rename layer';
      ren.textContent = 'Rename';
      ren.addEventListener('click', () => {
        const n = prompt('Layer name', L.name);
        if (n?.trim()) {
          opt.store.renameLayer(plan.meta.id, L.id, n.trim());
          opt.redraw();
          rebuild();
        }
      });
      const delL = document.createElement('button');
      delL.type = 'button';
      delL.title = 'Delete layer';
      delL.textContent = '×';
      delL.addEventListener('click', () => {
        if (sortedLayers.length <= 1) return;
        if (confirm(`Delete layer "${L.name}"? Objects move to another layer.`)) {
          opt.store.deleteLayer(plan.meta.id, L.id);
          opt.redraw();
          rebuild();
        }
      });
      row.append(name, vis, lock, up, down, ren, delL);
      layerSec.appendChild(row);
    }
    const addLayer = document.createElement('button');
    addLayer.type = 'button';
    addLayer.textContent = 'Add layer';
    addLayer.addEventListener('click', () => {
      opt.store.createLayer(plan.meta.id, 'New layer');
      opt.redraw();
      rebuild();
    });
    layerSec.appendChild(addLayer);
    panel.appendChild(layerSec);

    const toolSec = document.createElement('section');
    toolSec.innerHTML = '<h2>Tools</h2>';
    const trow = document.createElement('div');
    trow.className = 'wbp-row';
    trow.append(
      toolBtn('select', 'Select (V)'),
      toolBtn('attack_arrow', 'Attack'),
      toolBtn('support_arrow', 'Support'),
    );
    toolSec.appendChild(trow);
    const trow2 = document.createElement('div');
    trow2.className = 'wbp-row';
    trow2.append(
      toolBtn('defense_line', 'Defense'),
      toolBtn('revolt_marker', 'Revolt'),
      toolBtn('generic_marker', 'Marker'),
    );
    toolSec.appendChild(trow2);
    const trow3 = document.createElement('div');
    trow3.className = 'wbp-row';
    trow3.append(toolBtn('note', 'Note'));
    toolSec.appendChild(trow3);
    const mapHint = document.createElement('p');
    mapHint.className = 'wbp-map-hint';
    mapHint.textContent = mapPickHint();
    toolSec.appendChild(mapHint);
    panel.appendChild(toolSec);

    const insSec = document.createElement('section');
    insSec.innerHTML = '<h2>Inspector</h2>';
    const selId = opt.getSelectedId();
    const selObj = selId ? plan.objects.find((o) => o.id === selId) : null;
    if (!selObj) {
      insSec.appendChild(document.createTextNode('No selection.'));
    } else {
      const vis = document.createElement('button');
      vis.type = 'button';
      vis.textContent = selObj.visible ? 'Hide object' : 'Show object';
      vis.addEventListener('click', () => {
        opt.store.updateObject(plan.meta.id, selObj.id, { visible: !selObj.visible });
        opt.redraw();
        rebuild();
      });
      const lock = document.createElement('button');
      lock.type = 'button';
      lock.textContent = selObj.locked ? 'Unlock object' : 'Lock object';
      lock.addEventListener('click', () => {
        opt.store.updateObject(plan.meta.id, selObj.id, { locked: !selObj.locked });
        opt.redraw();
        rebuild();
      });
      const dup = document.createElement('button');
      dup.type = 'button';
      dup.textContent = 'Duplicate';
      dup.addEventListener('click', () => {
        opt.store.duplicateObject(plan.meta.id, selObj.id);
        opt.redraw();
        rebuild();
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = 'Delete';
      del.addEventListener('click', () => {
        opt.store.deleteObject(plan.meta.id, selObj.id);
        opt.setSelectedId(null);
        opt.redraw();
        rebuild();
      });
      const insRow = document.createElement('div');
      insRow.className = 'wbp-row';
      insRow.append(vis, lock, dup, del);
      insSec.appendChild(insRow);

      const layerLbl = document.createElement('label');
      layerLbl.textContent = 'Layer';
      const layerSel = document.createElement('select');
      for (const L of sortedLayers) {
        const o = document.createElement('option');
        o.value = L.id;
        o.textContent = L.name;
        if (L.id === selObj.layerId) o.selected = true;
        layerSel.appendChild(o);
      }
      layerSel.addEventListener('change', () => {
        opt.store.updateObject(plan.meta.id, selObj.id, { layerId: layerSel.value });
        opt.redraw();
        rebuild();
      });
      insSec.appendChild(layerLbl);
      insSec.appendChild(layerSel);

      const lbl = document.createElement('label');
      lbl.textContent = 'Label';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = selObj.label ?? '';
      inp.addEventListener('change', () => {
        opt.store.updateObject(plan.meta.id, selObj.id, { label: inp.value });
        opt.redraw();
        rebuild();
      });
      insSec.appendChild(lbl);
      insSec.appendChild(inp);

      if (selObj.type === 'note') {
        const tl = document.createElement('label');
        tl.textContent = 'Note text';
        const ta = document.createElement('textarea');
        ta.value = selObj.text;
        ta.addEventListener('change', () => {
          opt.store.updateObject(plan.meta.id, selObj.id, { text: ta.value });
          opt.redraw();
          rebuild();
        });
        insSec.appendChild(tl);
        insSec.appendChild(ta);
      }

      const cl = document.createElement('label');
      cl.textContent = 'Stroke / text color';
      const color = document.createElement('input');
      color.type = 'text';
      color.placeholder = '#rrggbb';
      const st = selObj.style && 'stroke' in selObj.style ? selObj.style.stroke : '';
      const fi = selObj.style && 'fill' in selObj.style ? selObj.style.fill : '';
      color.value = (typeof st === 'string' && st) || (typeof fi === 'string' && fi) || '';
      color.addEventListener('change', () => {
        const v = color.value.trim();
        if (selObj.type === 'note') {
          opt.store.updateObject(plan.meta.id, selObj.id, { style: { ...selObj.style, fill: v } });
        } else {
          opt.store.updateObject(plan.meta.id, selObj.id, { style: { ...selObj.style, stroke: v } });
        }
        opt.redraw();
        rebuild();
      });
      insSec.appendChild(cl);
      insSec.appendChild(color);
    }
    panel.appendChild(insSec);

    const dataSec = document.createElement('section');
    dataSec.innerHTML = '<h2>Data</h2>';
    const ex = document.createElement('button');
    ex.type = 'button';
    ex.textContent = 'Export JSON';
    ex.addEventListener('click', () => {
      const env = opt.store.exportPlan(plan.meta.id);
      if (!env) return;
      const blob = new Blob([JSON.stringify(env, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      downloadDataUrl(url, `${plan.meta.name.replace(/\s+/g, '_')}.wbp.json`);
      URL.revokeObjectURL(url);
    });
    const share = document.createElement('button');
    share.type = 'button';
    share.textContent = 'Copy share code';
    share.addEventListener('click', async () => {
      const env = opt.store.exportPlan(plan.meta.id);
      if (!env) return;
      const code = encodeSharePayload(JSON.stringify(env));
      try {
        await navigator.clipboard.writeText(code);
      } catch {
        prompt('Share code (copy manually):', code);
      }
    });
    const impLbl = document.createElement('label');
    impLbl.textContent = 'Import JSON or share code';
    const impTa = document.createElement('textarea');
    impTa.placeholder = 'Paste JSON or WBP1... share string';
    const impBtn = document.createElement('button');
    impBtn.type = 'button';
    impBtn.textContent = 'Import';
    impBtn.classList.add('wbp-primary');
    impBtn.addEventListener('click', () => {
      const raw = impTa.value.trim();
      let text = raw;
      const decoded = decodeSharePayload(raw);
      if (decoded) text = decoded;
      const env = parsePlanExportJson(text);
      if (!env) {
        alert('Invalid plan data.');
        return;
      }
      opt.store.importPlan(env);
      opt.redraw();
      rebuild();
    });
    dataSec.appendChild(ex);
    dataSec.appendChild(share);
    dataSec.appendChild(impLbl);
    dataSec.appendChild(impTa);
    dataSec.appendChild(impBtn);
    panel.appendChild(dataSec);

    if (WBP_OVERLAY_DEV_DEBUG) {
      const topoSec = document.createElement('section');
      topoSec.innerHTML = '<h2>Region topology (dev)</h2>';
      const topoStatus = document.createElement('p');
      topoStatus.style.cssText = 'margin:0 0 6px;color:#9aa3b5;font-size:11px';
      topoStatus.textContent = opt.regionHolder.get()
        ? 'Loaded from WarEra `map.getMapData` (auto on startup). Region hit-testing uses `objects.regions` + `properties.regionId`.'
        : 'Not loaded yet. Use Reload or developer paste below.';
      topoSec.appendChild(topoStatus);
      const reloadTopology = opt.onReloadTopology;
      if (reloadTopology) {
        const reload = document.createElement('button');
        reload.type = 'button';
        reload.textContent = 'Reload map topology';
        reload.classList.add('wbp-primary');
        reload.addEventListener('click', async () => {
          reload.disabled = true;
          try {
            await reloadTopology();
          } finally {
            reload.disabled = false;
            rebuild();
          }
        });
        topoSec.appendChild(reload);
      }
      const devNote = document.createElement('p');
      devNote.style.cssText = 'margin:8px 0 4px;color:#9aa3b5;font-size:11px';
      devNote.textContent =
        'Developer fallback: paste raw JSON with a Topology `map` (e.g. saved `map.getMapData` response `result.data`).';
      topoSec.appendChild(devNote);
      const topoTa = document.createElement('textarea');
      topoTa.placeholder = '{ "map": { "type": "Topology", ... } }';
      const topoBtn = document.createElement('button');
      topoBtn.type = 'button';
      topoBtn.textContent = 'Apply pasted topology JSON';
      topoBtn.addEventListener('click', () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(topoTa.value) as unknown;
        } catch {
          alert('Invalid JSON.');
          return;
        }
        let payload = parseRegionGetByIdResponse(parsed);
        if (!payload && parsed && typeof parsed === 'object' && 'result' in parsed) {
          const inner = (parsed as { result?: { data?: unknown } }).result?.data;
          payload = parseRegionGetByIdResponse(inner);
        }
        if (!payload) {
          alert('Could not parse WarEra map payload (missing Topology map).');
          return;
        }
        opt.regionHolder.setFromWareraPayload(payload);
        opt.redraw();
        rebuild();
      });
      topoSec.appendChild(topoTa);
      topoSec.appendChild(topoBtn);
      panel.appendChild(topoSec);
    }

    const capSec = document.createElement('section');
    capSec.innerHTML = '<h2>Briefing</h2>';
    const capBtn = document.createElement('button');
    capBtn.type = 'button';
    capBtn.textContent = 'HQ screenshot (PNG)';
    capBtn.classList.add('wbp-primary');
    capBtn.addEventListener('click', async () => {
      const dataUrl = await runBriefingCapture({
        setBriefingMode: (on) => {
          opt.setBriefingMode(on);
          opt.redraw();
        },
      });
      if (!dataUrl) {
        alert('Screenshot failed. Try clicking the extension icon first (activeTab), or see README.');
        return;
      }
      downloadDataUrl(dataUrl, `${plan.meta.name.replace(/\s+/g, '_')}_briefing.png`);
    });
    capSec.appendChild(capBtn);
    panel.appendChild(capSec);
  }

  rebuild();

  const onKey = (ev: KeyboardEvent): void => {
    if (!opt.store.getRoot().uiPrefs.planningMode) return;
    if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return;
    const map = resolveHotkeyMap(opt.store.getRoot().hotkeys);
    const action = findAction(ev, map);
    if (!action) return;
    ev.preventDefault();
    const plan = activePlan();
    const root = opt.store.getRoot();
    if (action === 'toggle_planning') {
      const nextPlanning = !root.uiPrefs.planningMode;
      if (!nextPlanning) opt.interactions.resetPending();
      opt.store.setUiPrefs({ planningMode: nextPlanning });
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    } else if (action === 'cancel_pending_or_select') {
      opt.interactions.resetPending();
      opt.setTool('select');
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    } else if (action === 'tool_select') {
      opt.setTool('select');
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    } else if (action === 'tool_attack_arrow') {
      opt.setTool('attack_arrow');
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    } else if (action === 'tool_support_arrow') {
      opt.setTool('support_arrow');
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    } else if (action === 'tool_defense_line') {
      opt.setTool('defense_line');
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    } else if (action === 'tool_revolt_marker') {
      opt.setTool('revolt_marker');
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    } else if (action === 'tool_generic_marker') {
      opt.setTool('generic_marker');
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    } else if (action === 'tool_note') {
      opt.setTool('note');
      opt.interactions.updateHitLayerForTool();
      opt.redraw();
      rebuild();
    } else if (action === 'delete_selected' && plan) {
      const id = opt.getSelectedId();
      if (id) {
        opt.store.deleteObject(plan.meta.id, id);
        opt.setSelectedId(null);
        opt.redraw();
        rebuild();
      }
    } else if (action === 'duplicate_selected' && plan) {
      const id = opt.getSelectedId();
      if (id) {
        const c = opt.store.duplicateObject(plan.meta.id, id);
        if (c) opt.setSelectedId(c.id);
        opt.redraw();
        rebuild();
      }
    } else if (action === 'undo') {
      opt.store.undo();
      opt.redraw();
      rebuild();
    } else if (action === 'redo') {
      opt.store.redo();
      opt.redraw();
      rebuild();
    } else if (action === 'toggle_ui_visibility') {
      opt.store.setUiPrefs({ minimalUi: !root.uiPrefs.minimalUi });
      rebuild();
    } else if (action === 'export_screenshot') {
      void (async () => {
        const p = activePlan();
        if (!p) return;
        const dataUrl = await runBriefingCapture({
          setBriefingMode: (on) => {
            opt.setBriefingMode(on);
            opt.redraw();
          },
        });
        if (dataUrl) downloadDataUrl(dataUrl, `${p.meta.name.replace(/\s+/g, '_')}_briefing.png`);
      })();
    }
  };

  window.addEventListener('keydown', onKey);

  host.appendChild(panel);

  return {
    el: panel,
    rebuild,
    dispose: () => {
      unsubStore();
      window.removeEventListener('keydown', onKey);
      panel.remove();
    },
  };
}
