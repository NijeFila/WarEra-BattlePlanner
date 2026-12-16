/**
 * Console logging with a shared `[WBP]` prefix.
 *
 * Debug output is off by default. Enable it from the DevTools console on app.warera.io with
 * `localStorage.setItem('wbp:debug', '1')` and reload; both the content script and the page-world bridge
 * read the same flag because they share the page's `localStorage`.
 */

const PREFIX = '[WBP]';

function readDebugFlag(): boolean {
  try {
    return globalThis.localStorage?.getItem('wbp:debug') === '1';
  } catch {
    return false;
  }
}

const debugEnabled = readDebugFlag();

export const log = {
  debugEnabled,
  debug(...args: unknown[]): void {
    if (debugEnabled) console.debug(PREFIX, ...args);
  },
  info(...args: unknown[]): void {
    console.info(PREFIX, ...args);
  },
  warn(...args: unknown[]): void {
    console.warn(PREFIX, ...args);
  },
};
