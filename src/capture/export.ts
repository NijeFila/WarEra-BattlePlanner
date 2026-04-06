/**
 * Briefing-mode screenshot: hide editor chrome, capture visible tab via service worker, restore UI.
 */

import { applyBriefingCaptureRuntimeMarks } from '@/capture/briefingCaptureDom';
import { WBP_BUILD_VERSION } from '@/config/buildVersion';
import { WBP_BRIEFING_CAPTURE_DEBUG } from '@/config/overlayDebug';

export type BriefingUiController = {
  setBriefingMode(on: boolean): void;
};

export async function captureVisibleTabPng(): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'WBP_CAPTURE_VISIBLE_TAB' }, (r: unknown) => {
        const err = chrome.runtime.lastError;
        if (err) {
          console.warn('[WBP] captureVisibleTab:', err.message);
          resolve(null);
          return;
        }
        const rec = r as { ok?: boolean; dataUrl?: string } | undefined;
        if (rec?.ok && typeof rec.dataUrl === 'string') resolve(rec.dataUrl);
        else resolve(null);
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * Runs `prepare` with briefing UI on, waits for layout, captures, then restores in `finally`.
 */
export async function runBriefingCapture(
  ui: BriefingUiController,
  capture: () => Promise<string | null> = captureVisibleTabPng,
): Promise<string | null> {
  let dataUrl: string | null = null;
  if (WBP_BRIEFING_CAPTURE_DEBUG) {
    console.log('[WBP capture version]', WBP_BUILD_VERSION);
  }
  ui.setBriefingMode(true);
  const restoreRuntimeMarks = applyBriefingCaptureRuntimeMarks();
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  try {
    dataUrl = await capture();
  } finally {
    restoreRuntimeMarks();
    ui.setBriefingMode(false);
    document.documentElement.classList.remove('wbp-briefing-capture');
  }
  return dataUrl;
}

export function downloadDataUrl(dataUrl: string, filename: string): void {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  a.click();
}
