/**
 * Messages exchanged between the service worker and the content script via `chrome.runtime` / `chrome.tabs`.
 */

/** Service worker → content script. */
export type ContentCommand = { type: 'wbp:toggle-planning' } | { type: 'wbp:capture-briefing' };

/** Content script → service worker. */
export type BackgroundRequest = { type: 'wbp:capture-visible-tab' };

export type CaptureResult =
  | { ok: true; dataUrl: string }
  /** `permission`: the tab has not granted capture access (see README, "Briefing screenshots"). */
  | { ok: false; reason: 'permission' | 'failed'; message: string };

export function isContentCommand(v: unknown): v is ContentCommand {
  const type = (v as { type?: unknown } | null)?.type;
  return type === 'wbp:toggle-planning' || type === 'wbp:capture-briefing';
}

export function isBackgroundRequest(v: unknown): v is BackgroundRequest {
  return (v as { type?: unknown } | null)?.type === 'wbp:capture-visible-tab';
}
