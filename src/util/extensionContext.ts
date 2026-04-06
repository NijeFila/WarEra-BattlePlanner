/**
 * Chrome extension lifecycle: after reload/uninstall, `chrome.*` APIs throw
 * "Extension context invalidated". Swallow and stop persisting instead of uncaught rejections.
 */

let extensionContextGone = false;
let loggedContextGone = false;

export function isExtensionContextDeadError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return (
    msg.includes('Extension context invalidated') ||
    msg.includes('message port closed') ||
    msg.includes('Receiving end does not exist')
  );
}

export function markExtensionContextInvalidated(): void {
  extensionContextGone = true;
  if (!loggedContextGone) {
    loggedContextGone = true;
    console.warn(
      '[WBP] Extension context invalidated — storage is disabled until you reload this tab (after reloading the extension).',
    );
  }
}

export function isExtensionContextUnavailable(): boolean {
  if (extensionContextGone) return true;
  try {
    return !chrome.runtime?.id;
  } catch {
    return true;
  }
}

export async function storageLocalGetSafe(
  keys: string | string[] | Record<string, unknown> | null,
): Promise<Record<string, unknown>> {
  if (isExtensionContextUnavailable()) return {};
  try {
    return await chrome.storage.local.get(keys);
  } catch (e) {
    if (isExtensionContextDeadError(e)) markExtensionContextInvalidated();
    else console.warn('[WBP] chrome.storage.local.get failed', e);
    return {};
  }
}

export async function storageLocalSetSafe(items: Record<string, unknown>): Promise<boolean> {
  if (isExtensionContextUnavailable()) return false;
  try {
    await chrome.storage.local.set(items);
    return true;
  } catch (e) {
    if (isExtensionContextDeadError(e)) markExtensionContextInvalidated();
    else console.warn('[WBP] chrome.storage.local.set failed', e);
    return false;
  }
}
