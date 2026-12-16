/**
 * Small floating button that opens and closes the planner.
 */

import { h } from './dom';

export class Launcher {
  readonly element: HTMLButtonElement;

  constructor(onToggle: () => void, shortcut: string) {
    this.element = h('button', {
      text: 'Planner',
      title: `WarEra Battle Planner (${shortcut})`,
      attrs: { id: 'wbp-launcher', type: 'button', 'aria-pressed': 'false' },
      on: {
        click: (ev) => {
          ev.stopPropagation();
          onToggle();
        },
      },
    });
  }

  update(planning: boolean, hidden: boolean): void {
    this.element.setAttribute('aria-pressed', String(planning));
    this.element.classList.toggle('wbp-active', planning);
    this.element.hidden = hidden;
  }
}
