/**
 * Compact share encoding: base64url(JSON) — small plans only; large plans should use file JSON.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  const b64 = btoa(bin);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Prefix so pasted strings are identifiable. */
export const SHARE_PREFIX = 'WBP1.';

export function encodeSharePayload(jsonUtf8: string): string {
  const bytes = enc.encode(jsonUtf8);
  return SHARE_PREFIX + toBase64Url(bytes);
}

export function decodeSharePayload(s: string): string | null {
  const t = s.trim();
  if (!t.startsWith(SHARE_PREFIX)) return null;
  try {
    const body = t.slice(SHARE_PREFIX.length);
    return dec.decode(fromBase64Url(body));
  } catch {
    return null;
  }
}

