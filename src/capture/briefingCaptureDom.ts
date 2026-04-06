/**
 * Runtime DOM marks for HQ briefing capture: walk from stable WarEra anchors to shared chrome parents.
 * Hiding is gated by `html.wbp-briefing-capture` + `[data-wbp-hide-during-capture='1']` in briefingCapture.css.
 */

import { WBP_BRIEFING_CAPTURE_DEBUG } from '@/config/overlayDebug';

function lowestCommonAncestor(a: HTMLElement, b: HTMLElement): HTMLElement | null {
  const chain = new Set<HTMLElement>();
  let x: HTMLElement | null = a;
  while (x) {
    chain.add(x);
    x = x.parentElement;
  }
  x = b;
  while (x) {
    if (chain.has(x)) return x;
    x = x.parentElement;
  }
  return null;
}

function lcaMany(nodes: HTMLElement[]): HTMLElement | null {
  if (nodes.length === 0) return null;
  let acc = nodes[0]!;
  for (let i = 1; i < nodes.length; i++) {
    const next = lowestCommonAncestor(acc, nodes[i]!);
    if (!next) return null;
    acc = next;
  }
  return acc;
}

/** Never mark a subtree that contains the map canvas root or WBP plan overlay. */
function isSafeChromeContainer(el: HTMLElement): boolean {
  if (el.id === 'wbp-app-host') return false;
  if (el.querySelector('#map')) return false;
  if (el.querySelector('#wbp-map-svg')) return false;
  return true;
}

function isWbpOrMapAnchor(el: HTMLElement): boolean {
  return !!el.closest('#wbp-app-host') || !!el.closest('#map');
}

function collectNavButtonAnchors(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[id$="-nav-button"]')).filter(
    (el) => !isWbpOrMapAnchor(el),
  );
}

function findBottomNavigationContainer(): HTMLElement | null {
  const anchors = collectNavButtonAnchors();
  if (anchors.length === 0) return null;

  let lca = lcaMany(anchors);
  if (!lca || !isSafeChromeContainer(lca)) return null;

  let best: HTMLElement | null = null;
  let cur: HTMLElement | null = lca;
  for (let i = 0; i < 14 && cur; i++) {
    if (!isSafeChromeContainer(cur)) break;
    const r = cur.getBoundingClientRect();
    const flushBottom = r.bottom >= window.innerHeight - 6;
    const reasonableHeight = r.height <= 220;
    if (flushBottom && reasonableHeight) best = cur;
    cur = cur.parentElement;
  }

  return best ?? lca;
}

const TOP_HUD_IDS = ['level', 'avatar', 'money', 'companies-inventory'] as const;
const ROUND_BAR_IDS = ['attacker-round-bar', 'defender-round-bar'] as const;

/**
 * Top HUD: LCA of `#level` / `#avatar` / `#money` / `#companies-inventory` when 2+ exist; otherwise walk up
 * from a single hub; then expand to an outer wrapper anchored to the top of the viewport (same idea as bottom bar).
 */
function findTopHudContainer(): HTMLElement | null {
  const hubs = TOP_HUD_IDS.map((id) => document.getElementById(id)).filter(
    (e): e is HTMLElement => e instanceof HTMLElement && !e.closest('#map') && !e.closest('#wbp-app-host'),
  );
  if (hubs.length === 0) return null;

  let seed: HTMLElement;
  if (hubs.length >= 2) {
    const lca = lcaMany(hubs);
    if (!lca || !isSafeChromeContainer(lca) || lca === document.body || lca.id === '__next') return null;
    seed = lca;
  } else {
    seed = hubs[0]!;
  }

  let best = seed;
  let cur: HTMLElement | null = seed;
  for (let i = 0; i < 14 && cur; i++) {
    if (!isSafeChromeContainer(cur)) break;
    const r = cur.getBoundingClientRect();
    if (r.top > 140) break;
    if (r.height > 320) break;
    if (r.bottom > window.innerHeight * 0.78) break;
    best = cur;
    cur = cur.parentElement;
  }
  return best;
}

/** Top battle / round counters: shared parent of `#attacker-round-bar` and `#defender-round-bar` when both exist. */
function findRoundBarBattleContainer(): HTMLElement | null {
  const bars = ROUND_BAR_IDS.map((id) => document.getElementById(id)).filter(
    (e): e is HTMLElement => e instanceof HTMLElement && !e.closest('#map') && !e.closest('#wbp-app-host'),
  );
  if (bars.length === 0) return null;
  if (bars.length === 1) {
    let cur: HTMLElement | null = bars[0]!;
    let best = cur;
    for (let i = 0; i < 10 && cur; i++) {
      const p: HTMLElement | null = cur.parentElement;
      if (!p || !isSafeChromeContainer(p)) break;
      const r = p.getBoundingClientRect();
      if (r.top > 160) break;
      if (r.height > 200) break;
      best = p;
      cur = p;
    }
    return best;
  }
  const lca = lowestCommonAncestor(bars[0]!, bars[1]!);
  if (!lca || !isSafeChromeContainer(lca) || lca === document.body || lca.id === '__next') return null;
  return lca;
}

const RAIL_HREF_SUBSTRS = [
  '/missions',
  '/mission',
  '/store',
  '/news',
  '/country',
  '/party',
  '/rankings',
  '/events',
  '/radio',
] as const;

function collectRightRailAnchors(): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  for (const sub of RAIL_HREF_SUBSTRS) {
    for (const a of document.querySelectorAll<HTMLElement>(`a[href*="${sub}"]`)) {
      if (isWbpOrMapAnchor(a)) continue;
      if (a.closest('[id$="-nav-button"]')) continue;
      seen.add(a);
    }
  }
  return [...seen];
}

function findRightRailFromAnchors(): HTMLElement | null {
  const anchors = collectRightRailAnchors();
  if (anchors.length < 2) return null;

  let lca = lcaMany(anchors);
  if (!lca || !isSafeChromeContainer(lca)) return null;
  if (lca === document.body || lca.id === '__next') return null;

  const br = lca.getBoundingClientRect();
  if (br.left < window.innerWidth * 0.28) return null;
  if (br.height < 80 && anchors.length < 4) return null;

  let best = lca;
  let cur: HTMLElement | null = lca;
  for (let i = 0; i < 10 && cur; i++) {
    if (!isSafeChromeContainer(cur)) break;
    const r = cur.getBoundingClientRect();
    if (r.left < window.innerWidth * 0.25) break;
    if (r.height >= 100) best = cur;
    cur = cur.parentElement;
  }
  return best;
}

/**
 * WarEra often places map `#map` inside a flex/grid stack; full-width chrome (top strip, right rail, etc.) appears as
 * **siblings** of map wrappers in the same parent. We only add elements that do not contain `#map` (verified anchor).
 */
function collectChromeSiblingsNearMap(): HTMLElement[] {
  const mapRoot = document.getElementById('map');
  if (!(mapRoot instanceof HTMLElement)) return [];

  const wbpHost = document.getElementById('wbp-app-host');
  const out: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  let cur: HTMLElement | null = mapRoot;
  for (let depth = 0; depth < 10 && cur; depth++) {
    const p: HTMLElement | null = cur.parentElement;
    if (!p) break;

    for (const c of p.children) {
      if (!(c instanceof HTMLElement)) continue;
      if (c === mapRoot || c.contains(mapRoot)) continue;
      if (wbpHost && (c === wbpHost || c.contains(wbpHost))) continue;
      if (!isSafeChromeContainer(c)) continue;

      const r = c.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) continue;
      const st = getComputedStyle(c);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
      if (r.width * r.height < 3500) continue;

      if (!seen.has(c)) {
        seen.add(c);
        out.push(c);
      }
    }
    cur = p;
  }
  return out;
}

function findOpenRightDrawerRoots(): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('[role="dialog"]')) {
    if (isWbpOrMapAnchor(el)) continue;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 120 || r.height < 120) continue;
    if (r.left < window.innerWidth * 0.2) continue;
    if (!isSafeChromeContainer(el)) continue;
    out.push(el);
  }
  return out;
}

function dedupeOuterContainers(candidates: HTMLElement[]): HTMLElement[] {
  return candidates.filter(
    (el) => !candidates.some((other) => other !== el && other.contains(el)),
  );
}

export function collectWareraUiContainersForCapture(): HTMLElement[] {
  const raw: HTMLElement[] = [];

  const bottom = findBottomNavigationContainer();
  if (bottom) raw.push(bottom);

  const topHud = findTopHudContainer();
  if (topHud) raw.push(topHud);

  const roundBar = findRoundBarBattleContainer();
  if (roundBar) raw.push(roundBar);

  const rail = findRightRailFromAnchors();
  if (rail) raw.push(rail);

  raw.push(...collectChromeSiblingsNearMap());

  for (const d of findOpenRightDrawerRoots()) raw.push(d);

  return dedupeOuterContainers(raw);
}

export function applyBriefingCaptureRuntimeMarks(): () => void {
  const containers = collectWareraUiContainersForCapture();

  if (WBP_BRIEFING_CAPTURE_DEBUG) {
    console.log(
      '[WBP capture hide]',
      containers.map((e) => {
        const r = e.getBoundingClientRect();
        return {
          tag: e.tagName,
          id: e.id,
          className: typeof e.className === 'string' ? e.className : '',
          rect: { x: r.x, y: r.y, width: r.width, height: r.height, top: r.top, left: r.left },
        };
      }),
    );
  }

  const marked: HTMLElement[] = [];
  for (const el of containers) {
    if (!isSafeChromeContainer(el)) continue;
    el.setAttribute('data-wbp-hide-during-capture', '1');
    marked.push(el);
  }

  return (): void => {
    for (const el of marked) {
      el.removeAttribute('data-wbp-hide-during-capture');
    }
  };
}
