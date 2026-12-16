/**
 * Content script entry point for app.warera.io.
 */

import '@/styles/overlay.css';
import '@/styles/briefingCapture.css';
import { PlanStore } from '@/store/planStore';
import { chromeLocalStorage } from '@/util/chromeStorage';
import { log } from '@/util/log';
import { PlannerApp } from './app';

const MOUNTED_FLAG = 'wbpMounted';

async function main(): Promise<void> {
  // Chrome can inject the script again into a page that already runs it (e.g. after an extension update).
  if (document.documentElement.dataset[MOUNTED_FLAG]) return;
  document.documentElement.dataset[MOUNTED_FLAG] = '1';

  const store = new PlanStore(chromeLocalStorage);
  await store.hydrate();
  new PlannerApp(store).mount();
  log.debug(`Battle Planner ${__WBP_VERSION__} ready`);
}

main().catch((e) => log.warn('Failed to start:', e));
