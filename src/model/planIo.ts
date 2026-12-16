/**
 * Plan import/export: JSON files and compact share codes.
 *
 * Share codes are `WBP2.` + base64url(deflate-raw(JSON)). The uncompressed `WBP1.` format written by earlier
 * versions is still accepted on import.
 */

import type { Plan, PlanExportEnvelope } from './types';
import { sanitizePlan } from './sanitize';

/** Version of the export envelope (`schemaVersion` in exported JSON). */
export const PLAN_EXPORT_VERSION = 1;

const SHARE_PREFIX_V1 = 'WBP1.';
const SHARE_PREFIX_V2 = 'WBP2.';

/** Upper bound for pasted input, to keep decompression of hostile input bounded. */
const MAX_INPUT_CHARS = 2_000_000;
const MAX_DECODED_BYTES = 8_000_000;

export function toExportEnvelope(plan: Plan): PlanExportEnvelope {
  return { schemaVersion: PLAN_EXPORT_VERSION, plan };
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function pipeThrough(
  bytes: Uint8Array,
  stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(stream).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_DECODED_BYTES) {
      await reader.cancel();
      throw new Error('Share code is too large.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export async function encodeShareCode(plan: Plan): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(toExportEnvelope(plan)));
  const compressed = await pipeThrough(json, new CompressionStream('deflate-raw'));
  return SHARE_PREFIX_V2 + toBase64Url(compressed);
}

/** Decodes a share code to its JSON text; returns null when the input is not a share code. */
export async function decodeShareCode(input: string): Promise<string | null> {
  const s = input.trim();
  if (s.startsWith(SHARE_PREFIX_V2)) {
    const bytes = fromBase64Url(s.slice(SHARE_PREFIX_V2.length));
    return new TextDecoder().decode(await pipeThrough(bytes, new DecompressionStream('deflate-raw')));
  }
  if (s.startsWith(SHARE_PREFIX_V1)) {
    return new TextDecoder().decode(fromBase64Url(s.slice(SHARE_PREFIX_V1.length)));
  }
  return null;
}

export type ParseResult = { ok: true; plan: Plan } | { ok: false; error: string };

/** Parses pasted JSON or a share code into a sanitized plan. */
export async function parsePlanInput(input: string): Promise<ParseResult> {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: 'Paste a plan file or share code first.' };
  if (trimmed.length > MAX_INPUT_CHARS) return { ok: false, error: 'Input is too large.' };

  let json: string;
  try {
    json = (await decodeShareCode(trimmed)) ?? trimmed;
  } catch {
    return { ok: false, error: 'The share code is damaged or incomplete.' };
  }

  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { ok: false, error: 'Not a valid plan file or share code.' };
  }

  const envelope = data as Partial<PlanExportEnvelope> | null;
  const version = envelope?.schemaVersion;
  if (typeof version !== 'number' || version < 1) {
    return { ok: false, error: 'Not a Battle Planner export.' };
  }
  if (version > PLAN_EXPORT_VERSION) {
    return { ok: false, error: 'This plan was made with a newer version of the extension. Please update.' };
  }
  const plan = sanitizePlan(envelope?.plan);
  return plan ? { ok: true, plan } : { ok: false, error: 'The plan data is invalid.' };
}
