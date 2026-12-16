export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** File-system safe name derived from user text, e.g. for downloads. */
export function safeFileName(name: string, fallback = 'plan'): string {
  const cleaned = name
    .normalize('NFKC')
    .replace(/\s+/g, '_')
    .replace(/[<>:"/\\|?*\p{Cc}]+/gu, '')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}
