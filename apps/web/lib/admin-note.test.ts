import { describe, expect, it } from 'vitest';
import { noteIdOf } from './admin-note';

describe('noteIdOf', () => {
  const id = '01a276cc-be02-7dd1-ab69-222824ab5565';

  it('ID そのもの、読む画面の URL、前後の空白から ID を取り出し、小文字にそろえる', () => {
    for (const input of [
      id,
      ` ${id} `,
      `https://knowledge.example.com/notes/${id}#見出し`,
      id.toUpperCase(),
    ]) {
      expect(noteIdOf(input)).toBe(id);
    }
  });

  it('ID がなければ null', () => {
    expect(noteIdOf('')).toBeNull();
    expect(noteIdOf('https://knowledge.example.com/notes/abc')).toBeNull();
  });
});
