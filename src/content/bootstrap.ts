/**
 * Content script entry: detect WarEra host, mount overlay once per frame, wire store/renderer/interactions.
 */

import '@/styles/overlay.css';
import '@/styles/briefingCapture.css';
import { WBP_BUILD_VERSION } from '@/config/buildVersion';
import {
  WBP_BRIDGE_RENDER_DEBUG,
  WBP_LIVE_REDRAW_DEBUG,
  WBP_OVERLAY_DEV_DEBUG,
  WBP_PROJECTION_INSTRUMENT_DEBUG,
} from '@/config/overlayDebug';
import { MAP_VIEW_POLL_MS, WARERA_MAP_BRIDGE_MSG_SOURCE } from '@/config/constants';
import { PlanStore } from '@/store/planStore';
import { WarEraMapProjection } from '@/map/projection';
import { BridgeProjectionClient } from '@/map/bridgeProjectionClient';
import {
  collectLngLatsForRenderProjection,
  lngLatCacheKey,
} from '@/map/collectPrefetchLngLats';
import { RegionIndexHolder } from '@/app/regionIndex';
import { PlanOverlayRenderer } from '@/overlay/renderer';
import { PlanInteractions } from '@/overlay/interactions';
import { mountLauncher } from '@/ui/launcher';
import { mountPanel } from '@/ui/panel';
import type { Plan, ToolId } from '@/model/types';
import {
  fetchMapGetMapData,
  fetchRegionById,
  regionIdFromLocationPathname,
} from '@/api/warera';
import { logTopologyIndexDiagnostics } from '@/geometry/topology';
import type { WareraViewportPayload } from '@/model/wareraLiveViewport';

const MOUNT_ATTR = 'data-wbp-mounted';

/**
 * DOM roots for map resize/mutation observation — same priority as `wareraMapBridge` (`#map` first, then
 * `.maplibregl-map`, `.maplibregl-canvas-container`, else `#main-window`).
 */
function getMapDomObservationTargets(): HTMLElement[] {
  const out: HTMLElement[] = [];
  const mapById = document.getElementById('map');
  if (mapById) out.push(mapById);
  const mlMap = document.querySelector('.maplibregl-map');
  if (mlMap instanceof HTMLElement) out.push(mlMap);
  const mlCc = document.querySelector('.maplibregl-canvas-container');
  if (mlCc instanceof HTMLElement) out.push(mlCc);
  if (out.length === 0) {
    const mw = document.getElementById('main-window');
    if (mw) out.push(mw);
  }
  return out;
}

function ensureHost(): HTMLElement {
  let el = document.getElementById('wbp-app-host');
  if (!el) {
    el = document.createElement('div');
    el.id = 'wbp-app-host';
    document.body.appendChild(el);
  }
  return el;
}

/** Load `warera-map-bridge.js` into the page MAIN world (see `web_accessible_resources`). */
function injectWareraMapBridge(): void {
  const src = chrome.runtime.getURL('warera-map-bridge.js');
  const el = document.createElement('script');
  el.src = src;
  el.async = true;
  el.onload = (): void => {
    el.remove();
  };
  (document.documentElement || document.head).appendChild(el);
}

/** Wrap `history` for SPA navigations; returned function restores native methods (call on teardown). */
function patchHistoryForSpa(notify: () => void): () => void {
  const pushState = history.pushState.bind(history) as typeof history.pushState;
  const replaceState = history.replaceState.bind(history) as typeof history.replaceState;
  history.pushState = function (this: History, ...args: Parameters<typeof pushState>) {
    const ret = pushState(...args);
    notify();
    return ret;
  } as typeof history.pushState;
  history.replaceState = function (this: History, ...args: Parameters<typeof replaceState>) {
    const ret = replaceState(...args);
    notify();
    return ret;
  } as typeof history.replaceState;
  return () => {
    history.pushState = pushState;
    history.replaceState = replaceState;
  };
}

async function main(): Promise<void> {
  if (document.documentElement.getAttribute(MOUNT_ATTR) === '1') {
    return;
  }
  document.documentElement.setAttribute(MOUNT_ATTR, '1');

  if (WBP_OVERLAY_DEV_DEBUG) {
    console.log('[WBP build]', WBP_BUILD_VERSION);
  }

  const store = new PlanStore();
  await store.hydrate();
  if (!store.getRoot().plans.length) {
    store.createPlan('Default plan');
  }

  const host = ensureHost();
  host.style.position = 'fixed';
  host.style.inset = '0';
  host.style.zIndex = '2147483646';
  host.style.pointerEvents = 'none';

  const rect = (): { w: number; h: number } => ({
    w: window.innerWidth,
    h: window.innerHeight,
  });

  const proj = new WarEraMapProjection(MAP_VIEW_POLL_MS);
  const bridgeProj = new BridgeProjectionClient();
  proj.setBridgeClient(bridgeProj);
  const regionHolder = new RegionIndexHolder();

  /** Pending preview: viewport CSS pixels only (must match `lngLatToScreen`); never pageX/screenX/SVG-local. */
  let pointerClient: { x: number; y: number } | null = null;
  window.addEventListener('pointermove', (e) => {
    pointerClient = { x: e.clientX, y: e.clientY };
  });

  let lastRedrawSummaryAt = 0;
  let liveRedrawDebugLastLog = 0;
  let debugImmediateRenderCount = 0;
  let lastBridgeRenderDiagLog = 0;
  let redrawAsyncGeneration = 0;
  /** ok | failing (logged once) | silenced (≥5s continuous failure, no further logs) */
  let bridgeBatchLogPhase: 'ok' | 'failing' | 'silenced' = 'ok';
  let bridgeBatchFailSince = 0;

  let redrawMap: () => Promise<void>;

  const onBridgeMessage = (ev: MessageEvent): void => {
    if (ev.source !== window) return;
    const d = ev.data as {
      source?: string;
      type?: string;
      payload?: WareraViewportPayload | null;
      t?: number;
    };
    if (!d || d.source !== WARERA_MAP_BRIDGE_MSG_SOURCE || d.type !== 'viewport') return;
    proj.setLiveViewport(d.payload ?? null, typeof d.t === 'number' ? d.t : Date.now());
  };
  window.addEventListener('message', onBridgeMessage);

  injectWareraMapBridge();

  try {
    const topo = await fetchMapGetMapData();
    if (topo) {
      regionHolder.setFromWareraPayload(topo);
      const idx = regionHolder.get();
      if (idx) logTopologyIndexDiagnostics(idx);
    }
  } catch (e) {
    console.warn('[WBP] fetchMapGetMapData failed', e);
  }

  const prefetchRegionMeta = (pathname: string): void => {
    const rid = regionIdFromLocationPathname(pathname);
    if (rid) {
      void fetchRegionById(rid).catch(() => {
        /* optional metadata */
      });
    }
  };
  prefetchRegionMeta(window.location.pathname);

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = 'wbp-map-svg';
  svg.style.position = 'absolute';
  svg.style.inset = '0';
  svg.style.width = '100vw';
  svg.style.height = '100vh';
  svg.style.overflow = 'visible';
  svg.style.pointerEvents = 'none';
  const hitLayer = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  hitLayer.id = 'wbp-hit-layer';
  hitLayer.setAttribute('width', '100%');
  hitLayer.setAttribute('height', '100%');
  hitLayer.setAttribute('fill', 'transparent');
  hitLayer.style.pointerEvents = 'none';

  host.appendChild(svg);

  let selectedId: string | null = null;
  let tool: ToolId = store.getRoot().uiPrefs.lastTool ?? 'select';
  let briefingMode = false;

  const renderer = new PlanOverlayRenderer(svg, proj, () => regionHolder.get());

  const setTool = (t: ToolId): void => {
    tool = t;
    store.setUiPrefs({ lastTool: t });
  };

  const emptyPlan = (): Plan => ({
    meta: { id: '_empty', name: '', createdAt: '', updatedAt: '' },
    layers: [],
    objects: [],
  });

  let interactions!: PlanInteractions;

  redrawMap = async (): Promise<void> => {
    connectMapDomObservers();
    const gen = ++redrawAsyncGeneration;
    rect();
    const planning = store.getRoot().uiPrefs.planningMode;
    svg.classList.toggle('wbp-planning-on', planning);

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    svg.setAttribute('preserveAspectRatio', 'none');

    const plan = store.getActivePlan();
    const prefs = store.getRoot().uiPrefs;
    const showPlansOnMap =
      briefingMode ||
      (planning && !prefs.minimalUi && !prefs.panelCollapsed);

    proj.beginRenderFrame();
    const lp = proj.getLiveViewportPayload();
    const liveCenter = lp ? { lng: lp.longitude, lat: lp.latitude } : null;
    const prefetchPlan = plan ?? emptyPlan();
    const prefetchPts = showPlansOnMap
      ? collectLngLatsForRenderProjection(
          prefetchPlan,
          regionHolder.get(),
          interactions.getPendingFromRegionId(),
          liveCenter,
          WBP_OVERLAY_DEV_DEBUG,
        )
      : liveCenter
        ? ([[liveCenter.lng, liveCenter.lat]] as [number, number][])
        : [];

    const logBridgeRenderDiag = (phase: 'immediate' | 'afterBatch'): void => {
      if (!WBP_BRIDGE_RENDER_DEBUG) return;
      const now = Date.now();
      if (now - lastBridgeRenderDiagLog > 350) {
        lastBridgeRenderDiagLog = now;
        const mode = proj.getProjectionMode();
        const sample = prefetchPts[0];
        const sampleScreen = sample
          ? proj.lngLatToScreen(sample[0], sample[1])
          : null;
        console.log('[WBP bridge render]', {
          phase,
          activeViewportIndex: lp?.activeViewportIndex ?? null,
          liveProjectionSource: lp?.liveProjectionSource ?? null,
          pointCount: prefetchPts.length,
          mode,
          sampleGeo: sample ?? null,
          sampleScreen,
        });
      }
    };

    const renderAndHit = (): void => {
      if (gen !== redrawAsyncGeneration) return;

      renderer.render({
        plan: plan ?? emptyPlan(),
        selectedId,
        briefingMode,
        planningMode: planning,
        showPlansOnMap,
        tool,
        pendingTwoRegionFromId: interactions.getPendingFromRegionId(),
        pointerClient,
      });

      if (gen !== redrawAsyncGeneration) return;

      if (hitLayer.parentNode !== svg || hitLayer !== svg.lastElementChild) {
        svg.appendChild(hitLayer);
      }
      svg.style.pointerEvents = 'none';
      interactions.updateHitLayerForTool();

      const root = svg.querySelector('#wbp-objects');
      const childCount = root?.childElementCount ?? 0;
      const mode = proj.getProjectionMode();
      const now = Date.now();
      if (WBP_LIVE_REDRAW_DEBUG) {
        debugImmediateRenderCount++;
        if (now - liveRedrawDebugLastLog > 1200) {
          liveRedrawDebugLastLog = now;
          console.log('[WBP live-redraw]', {
            immediateRenders: debugImmediateRenderCount,
            projectionModeAfterRender: mode,
            ...proj.peekLiveRedrawDebugState(),
          });
        }
      }
      if (WBP_OVERLAY_DEV_DEBUG && planning && now - lastRedrawSummaryAt > 600) {
        lastRedrawSummaryAt = now;
        console.log('[WBP redraw]', {
          planId: plan?.meta.id ?? null,
          objectCount: plan?.objects.length ?? 0,
          renderedGroups: childCount,
          projectionMode: mode,
        });
      }
    };

    if (gen !== redrawAsyncGeneration) return;

    logBridgeRenderDiag('immediate');
    renderAndHit();

    if (WBP_PROJECTION_INSTRUMENT_DEBUG && prefetchPts.length > 0) {
      console.log('[WBP redraw]', {
        immediateRenderBeforeBatchCompletes: true,
        projectionMode: proj.getProjectionMode(),
        prefetchPointCount: prefetchPts.length,
      });
    }

    if (prefetchPts.length > 0) {
      void bridgeProj.projectBatch(prefetchPts).then(
        (batch) => {
          if (gen !== redrawAsyncGeneration) return;
          const m = new Map<string, { x: number; y: number }>();
          for (let i = 0; i < prefetchPts.length; i++) {
            m.set(lngLatCacheKey(prefetchPts[i]![0], prefetchPts[i]![1]), batch[i]!);
          }
          proj.setBridgeRenderProjectionResult(m);
          if (bridgeBatchLogPhase !== 'ok') {
            console.info('[WBP] live projection bridge recovered (render projectBatch)');
          }
          bridgeBatchLogPhase = 'ok';
          bridgeBatchFailSince = 0;
          if (WBP_PROJECTION_INSTRUMENT_DEBUG) {
            console.log('[WBP redraw]', {
              followUpRenderAfterBatchSuccess: true,
              projectionMode: proj.getProjectionMode(),
            });
          }
          if (gen !== redrawAsyncGeneration) return;
          logBridgeRenderDiag('afterBatch');
          renderAndHit();
        },
        (e) => {
          const msg = e instanceof Error ? e.message : String(e);
          const now = Date.now();
          if (bridgeBatchLogPhase === 'ok') {
            console.warn(
              '[WBP] render projectBatch failed, overlay uses reconstructed/cookie projection',
              msg,
            );
            bridgeBatchLogPhase = 'failing';
            bridgeBatchFailSince = now;
          } else if (bridgeBatchLogPhase === 'failing') {
            if (now - bridgeBatchFailSince >= 5000) {
              bridgeBatchLogPhase = 'silenced';
            }
          }
        },
      );
    }
  };

  let rebuildPanel: () => void = () => {};

  interactions = new PlanInteractions({
    store,
    proj,
    getIndex: () => regionHolder.get(),
    getPlanningMode: () => store.getRoot().uiPrefs.planningMode,
    getBriefingMode: () => briefingMode,
    getPlansVisibleOnMap: () => {
      const p = store.getRoot().uiPrefs;
      return p.planningMode && !p.minimalUi && !p.panelCollapsed;
    },
    getTool: () => tool,
    setTool,
    getSelectedId: () => selectedId,
    setSelectedId: (id) => {
      selectedId = id;
    },
    requestRedraw: () => {
      void redrawMap();
      rebuildPanel();
    },
    svg,
    hitLayer,
  });

  const launcherBtn = mountLauncher(host, store);

  const panelApi = mountPanel(host, {
    store,
    regionHolder,
    getSelectedId: () => selectedId,
    setSelectedId: (id) => {
      selectedId = id;
    },
    getTool: () => tool,
    setTool,
    interactions,
    redraw: () => {
      void redrawMap();
      rebuildPanel();
    },
    getBriefingMode: () => briefingMode,
    setBriefingMode: (v) => {
      briefingMode = v;
      document.documentElement.classList.toggle('wbp-briefing-capture', v);
      interactions.updateHitLayerForTool();
      void redrawMap();
      rebuildPanel();
    },
    onReloadTopology: async () => {
      const topo = await fetchMapGetMapData();
      if (topo) regionHolder.setFromWareraPayload(topo);
      void redrawMap();
      rebuildPanel();
    },
  });
  rebuildPanel = panelApi.rebuild;

  launcherBtn.style.pointerEvents = 'auto';
  panelApi.el.style.pointerEvents = 'auto';

  const onNav = (): void => {
    prefetchRegionMeta(window.location.pathname);
    void redrawMap();
    rebuildPanel();
  };
  const unpatchHistory = patchHistoryForSpa(onNav);
  window.addEventListener('popstate', onNav);

  const unsubProj = proj.subscribe(() => {
    void redrawMap();
  });
  const unsubStore = store.subscribe(() => {
    if (!store.getRoot().uiPrefs.planningMode) {
      interactions.resetPending();
    }
    tool = store.getRoot().uiPrefs.lastTool ?? tool;
    interactions.updateHitLayerForTool();
    void redrawMap();
    rebuildPanel();
  });

  const onResize = (): void => {
    void redrawMap();
    rebuildPanel();
  };
  window.addEventListener('resize', onResize);

  let mapRootsResizeObs: ResizeObserver | null = null;
  let mapCanvasObs: ResizeObserver | null = null;
  const mapRootsMutationObservers: MutationObserver[] = [];
  let mapMutationRedrawRaf = 0;
  let mapObsTargetsSig = '';
  let lastMapObsRescanAt = 0;

  const teardownMapDomObservers = (): void => {
    mapRootsResizeObs?.disconnect();
    mapRootsResizeObs = null;
    mapCanvasObs?.disconnect();
    mapCanvasObs = null;
    for (const mo of mapRootsMutationObservers) mo.disconnect();
    mapRootsMutationObservers.length = 0;
  };

  const attachMapCanvasResizeObserver = (): void => {
    let canvas: HTMLCanvasElement | null = null;
    for (const root of getMapDomObservationTargets()) {
      const prefer = root.querySelector('canvas.maplibregl-canvas');
      if (prefer instanceof HTMLCanvasElement) {
        canvas = prefer;
        break;
      }
      const mapbox = root.querySelector('.mapboxgl-canvas');
      if (mapbox instanceof HTMLCanvasElement) {
        canvas = mapbox;
        break;
      }
      const any = root.querySelector('canvas');
      if (any instanceof HTMLCanvasElement) {
        canvas = any;
        break;
      }
    }
    if (!canvas) {
      mapCanvasObs?.disconnect();
      mapCanvasObs = null;
      return;
    }
    mapCanvasObs?.disconnect();
    if (typeof ResizeObserver === 'undefined') return;
    mapCanvasObs = new ResizeObserver(() => {
      void redrawMap();
    });
    mapCanvasObs.observe(canvas);
  };

  const connectMapDomObservers = (): void => {
    const targets = getMapDomObservationTargets();
    const sig = targets.map((e) => `${e.tagName}#${e.id || ''}`).join('|');
    if (targets.length === 0) {
      teardownMapDomObservers();
      mapObsTargetsSig = '';
      return;
    }
    if (mapRootsResizeObs && sig === mapObsTargetsSig) return;
    const now = Date.now();
    if (mapRootsResizeObs && sig !== mapObsTargetsSig && now - lastMapObsRescanAt < 450) return;
    lastMapObsRescanAt = now;
    mapObsTargetsSig = sig;
    teardownMapDomObservers();
    if (typeof ResizeObserver === 'undefined') return;
    mapRootsResizeObs = new ResizeObserver(() => {
      void redrawMap();
    });
    for (const el of targets) {
      mapRootsResizeObs.observe(el);
    }
    attachMapCanvasResizeObserver();

    if (typeof MutationObserver !== 'undefined') {
      const onMapDomMutate = (): void => {
        attachMapCanvasResizeObserver();
        if (mapMutationRedrawRaf) return;
        mapMutationRedrawRaf = requestAnimationFrame(() => {
          mapMutationRedrawRaf = 0;
          void redrawMap();
        });
      };
      for (const el of targets) {
        const mo = new MutationObserver(onMapDomMutate);
        mo.observe(el, { childList: true, subtree: true });
        mapRootsMutationObservers.push(mo);
      }
    }
  };

  void redrawMap();
  rebuildPanel();
  interactions.updateHitLayerForTool();

  window.addEventListener('beforeunload', () => {
    document.documentElement.classList.remove('wbp-briefing-capture');
    if (mapMutationRedrawRaf) cancelAnimationFrame(mapMutationRedrawRaf);
    bridgeProj.dispose();
    proj.setBridgeClient(null);
    unsubProj();
    unsubStore();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('message', onBridgeMessage);
    window.removeEventListener('popstate', onNav);
    unpatchHistory();
    teardownMapDomObservers();
    interactions.dispose();
    panelApi.dispose();
  });
}

void main();
