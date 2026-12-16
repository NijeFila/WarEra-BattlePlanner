/**
 * Briefing screenshots: hide editing UI and the game's interface, capture the tab, restore everything.
 */

import type { BackgroundRequest, CaptureResult } from '@/messages';
import { markGameUiForCapture } from './briefingCaptureDom';

export const BRIEFING_CLASS = 'wbp-briefing-capture';

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

export async function requestTabCapture(): Promise<CaptureResult> {
  try {
    const request: BackgroundRequest = { type: 'wbp:capture-visible-tab' };
    const result = (await chrome.runtime.sendMessage(request)) as CaptureResult | undefined;
    return result ?? { ok: false, reason: 'failed', message: 'No response from the extension.' };
  } catch (e) {
    return { ok: false, reason: 'failed', message: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Switches the page into briefing presentation (via `onBriefing(true)` and the {@link BRIEFING_CLASS} class),
 * waits for it to paint, captures, and always restores the page afterwards.
 */
export async function captureBriefing(onBriefing: (on: boolean) => void): Promise<CaptureResult> {
  const restoreMarks = markGameUiForCapture();
  document.documentElement.classList.add(BRIEFING_CLASS);
  onBriefing(true);
  try {
    // Two frames: one to apply styles, one to have them painted before the capture reads the surface.
    await nextFrame();
    await nextFrame();
    return await requestTabCapture();
  } finally {
    restoreMarks();
    document.documentElement.classList.remove(BRIEFING_CLASS);
    onBriefing(false);
  }
}

export function downloadUrl(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.click();
}

export function downloadText(text: string, filename: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  downloadUrl(url, filename);
  // Revoke after the download has started; revoking synchronously can cancel it.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** `2026-12-16_14-05` style stamp for file names. */
export function fileTimestamp(date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}_${p(date.getHours())}-${p(date.getMinutes())}`;
}
