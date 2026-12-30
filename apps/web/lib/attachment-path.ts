export function attachmentSource(raw: string | string[] | undefined) {
  return typeof raw === 'string' && /^[a-zA-Z0-9_-]+$/.test(raw) ? raw : undefined;
}

export function attachmentPath(id: string, source?: string) {
  const path = `/attachments/${encodeURIComponent(id)}`;
  return source ? `${path}?source=${encodeURIComponent(source)}` : path;
}

export async function returnNote(
  file: string,
  source: string | undefined,
  listed: (id: string) => Promise<string[]>,
) {
  if (!source) return undefined;
  const ids = await listed(source).catch(() => null);
  return ids?.includes(file) ? source : undefined;
}
