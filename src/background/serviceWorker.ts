/**
 * MV3 service worker: screenshot capture and future extension events.
 */

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;
  if ((message as { type?: string }).type === 'WBP_CAPTURE_VISIBLE_TAB') {
    chrome.tabs
      .captureVisibleTab(chrome.windows.WINDOW_ID_CURRENT, { format: 'png' })
      .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
      .catch((e) => {
        console.warn('[WBP] captureVisibleTab failed', e);
        sendResponse({ ok: false });
      });
    return true;
  }
  return false;
});
