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
  read: (id: string) => Promise<string | undefined>,
) {
  if (!source) return undefined;
  // 保存時の attachmentIdsIn と同様に、リンクの装飾を問わず本文中の /files/{ID}/ を調べる。
  const markdown = await read(source).catch(() => undefined);
  return markdown?.toLowerCase().includes(`/files/${file}/`) ? source : undefined;
}
