import type { NoteSummary } from './api';

type Selection = Pick<NoteSummary, 'id' | 'title' | 'updatedAt'>;

export async function changedSelection(
  notes: readonly Selection[],
  original: readonly string[],
  read: (id: string) => Promise<{ updatedAt: string }>,
) {
  for (const note of notes) {
    if (original.includes(note.id)) continue;
    const latest = await read(note.id).catch(() => null);
    if (latest?.updatedAt !== note.updatedAt) return note;
  }
  return null;
}
