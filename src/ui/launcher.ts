/**
 * Minimal floating launcher: toggles planning mode without blocking the game when inactive.
 */

import type { PlanStore } from '@/store/planStore';

export function mountLauncher(host: HTMLElement, store: PlanStore): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.id = 'wbp-launcher';
  btn.type = 'button';
  btn.textContent = 'WBP';
  btn.title = 'WarEra Battle Planner — toggle planning (top-left)';

  const sync = (): void => {
    const root = store.getRoot();
    const on = root.uiPrefs.planningMode;
    btn.classList.toggle('wbp-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.style.display = root.uiPrefs.minimalUi ? 'none' : 'block';
  };

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const cur = store.getRoot().uiPrefs.planningMode;
    store.setUiPrefs({ planningMode: !cur });
    sync();
  });

  const unsub = store.subscribe(sync);
  host.addEventListener(
    'wbp-dispose',
    () => {
      unsub();
    },
    { once: true },
  );

  sync();
  host.appendChild(btn);
  return btn;
}
