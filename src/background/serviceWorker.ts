/**
 * Service worker: toolbar button, keyboard command and tab screenshots.
 *
 * `chrome.tabs.captureVisibleTab` needs the `activeTab` grant, which Chrome only gives after the user invokes
 * the extension through browser UI (toolbar button or keyboard command). Both entry points below grant it for
 * the current tab before asking the content script to act.
 */

import type { CaptureResult, ContentCommand } from '@/messages';
import { isBackgroundRequest } from '@/messages';

const WARERA_URL = 'https://app.warera.io/';

function isWareraTab(tab: chrome.tabs.Tab | undefined): tab is chrome.tabs.Tab & { id: number } {
  return typeof tab?.id === 'number' && typeof tab.url === 'string' && tab.url.startsWith(WARERA_URL);
}

async function sendToTab(tabId: number, command: ContentCommand): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, command);
  } catch {
    // The page has no content script yet (still loading, or opened before the extension was installed).
  }
}

chrome.action.onClicked.addListener((tab) => {
  if (isWareraTab(tab)) void sendToTab(tab.id, { type: 'wbp:toggle-planning' });
  else void chrome.tabs.create({ url: WARERA_URL });
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'capture-briefing' && isWareraTab(tab)) {
    void sendToTab(tab.id, { type: 'wbp:capture-briefing' });
  }
});

async function captureTab(windowId: number): Promise<CaptureResult> {
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    return { ok: true, dataUrl };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const permission = /activeTab|all_urls|permission/i.test(message);
    return { ok: false, reason: permission ? 'permission' : 'failed', message };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isBackgroundRequest(message)) return false;
  const windowId = sender.tab?.windowId;
  if (windowId === undefined) {
    sendResponse({ ok: false, reason: 'failed', message: 'Request did not come from a tab.' });
    return false;
  }
  void captureTab(windowId).then(sendResponse);
  return true;
});
