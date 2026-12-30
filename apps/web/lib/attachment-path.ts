export function attachmentSource(raw: string | string[] | undefined) {
  return typeof raw === 'string' && /^[a-zA-Z0-9_-]+$/.test(raw) ? raw : undefined;
}

export function attachmentPath(id: string, source?: string) {
  const path = `/attachments/${encodeURIComponent(id)}`;
  return source ? `${path}?source=${encodeURIComponent(source)}` : path;
}
