/**
 * `chrome.storage.local` adapter for {@link PlanStore}.
 *
 * After the extension is reloaded or updated, content scripts already running in open tabs lose their
 * connection to the extension and every `chrome.*` call throws "Extension context invalidated". The adapter
 * detects that once, stops touching storage and reports it, instead of surfacing unhandled rejections.
 */

import type { KeyValueStorage } from '@/store/planStore';
import { log } from '@/util/log';

let contextLost = false;

function isContextLostError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.includes('Extension context invalidated');
}

/** True once the extension was reloaded underneath this content script. */
export function isExtensionContextLost(): boolean {
  if (contextLost) return true;
  try {
    contextLost = !chrome.runtime?.id;
  } catch {
    contextLost = true;
  }
  return contextLost;
}

function handleError(op: string, e: unknown): void {
  if (isContextLostError(e)) {
    if (!contextLost) log.warn('The extension was reloaded. Reload this tab to keep saving plans.');
    contextLost = true;
  } else {
    log.warn(`chrome.storage.local.${op} failed`, e);
  }
}

export const chromeLocalStorage: KeyValueStorage = {
  async get(keys) {
    if (isExtensionContextLost()) return {};
    try {
      return await chrome.storage.local.get(keys);
    } catch (e) {
      handleError('get', e);
      return {};
    }
  },

  async set(items) {
    if (isExtensionContextLost()) return false;
    try {
      await chrome.storage.local.set(items);
      return true;
    } catch (e) {
      handleError('set', e);
      return false;
    }
  },

  watch(onChange) {
    if (isExtensionContextLost()) return () => {};
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
      if (area !== 'local') return;
      const values: Record<string, unknown> = {};
      for (const [key, change] of Object.entries(changes)) values[key] = change.newValue;
      onChange(values);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => {
      try {
        chrome.storage.onChanged.removeListener(listener);
      } catch {
        // Context already gone; nothing to remove.
      }
    };
  },
};
