import { describe, expect, it } from 'vitest';
import type { CommentThread, NoteComment } from './api';
import { withOpenForms } from './comment-forms';

/** minute 分に書いたコメント */
const comment = (id: string, minute: number, over: Partial<NoteComment> = {}): NoteComment => ({
  id,
  deleted: false,
  parentId: null,
  author: { id: 'u1', handle: 'bob', displayName: 'ボブ', disabled: false },
  authorType: 'human',
  body: id,
  html: `<p>${id}</p>`,
  quote: null,
  createdAt: `2026-12-24T10:0${minute}:00Z`,
  editedAt: null,
  version: 0,
  likes: { count: 0, liked: false },
  permissions: { edit: true },
  ...over,
});
const thread = (id: string, minute: number, replies: NoteComment[] = []): CommentThread => ({
  ...comment(id, minute),
  replies,
});
const mark = (id: string, minute: number, replies: NoteComment[] = []): CommentThread => ({
  id,
  deleted: true,
  createdAt: `2026-12-24T10:0${minute}:00Z`,
  replies,
});

describe('書く欄を開いたままの一覧（withOpenForms）', () => {
  const [a, c] = [thread('a', 1), thread('c', 3)];
  const b = comment('b', 2);
  const reply = comment('r', 4, { parentId: 'b' });

  it('開いた欄のコメントが一覧にあれば、一覧をそのまま返す', () => {
    const listed = [a, { ...b, replies: [reply] }, c];
    const forms = [
      { kind: 'reply' as const, comment: b },
      { kind: 'edit' as const, comment: b },
      { kind: 'edit' as const, comment: reply },
    ];
    expect(withOpenForms(listed, forms)).toEqual(listed);
    expect(withOpenForms(listed, [])).toEqual(listed);
  });

  it('返信を書いているコメントが消えたら、削除した印にして元の順番に残す', () => {
    expect(withOpenForms([a, c], [{ kind: 'reply', comment: b }])).toEqual([a, mark('b', 2), c]);
    expect(withOpenForms([], [{ kind: 'reply', comment: b }])).toEqual([mark('b', 2)]);
    // 返信が残っていて印になっていれば、そのまま
    const marked = [a, mark('b', 2, [reply]), c];
    expect(withOpenForms(marked, [{ kind: 'reply', comment: b }])).toEqual(marked);
  });

  it('編集しているコメントが消えるか印になったら、編集を始めたときの内容で残す。いまの返信は落とさない', () => {
    const editing = [{ kind: 'edit' as const, comment: b }];
    expect(withOpenForms([a, c], editing)).toEqual([a, { ...b, replies: [] }, c]);
    expect(withOpenForms([a, mark('b', 2, [reply]), c], editing)).toEqual([
      a,
      { ...b, replies: [reply] },
      c,
    ]);
  });

  it('編集している返信が消えたら、返信先の中の元の順番に残す。返信先も消えていれば、返信先を印にして残す', () => {
    const [before, after] = [
      comment('q', 3, { parentId: 'b' }),
      comment('s', 5, { parentId: 'b' }),
    ];
    const editing = [{ kind: 'edit' as const, comment: reply }];
    expect(withOpenForms([{ ...b, replies: [before, after] }], editing)).toEqual([
      { ...b, replies: [before, reply, after] },
    ]);
    expect(withOpenForms([a], editing)).toEqual([a, mark('b', 4, [reply])]);
  });

  it('同じスレッドで返信と編集を開いたまま消えても、スレッドは 1 つのまま、どちらの欄も残す', () => {
    const forms = [
      { kind: 'reply' as const, comment: b },
      { kind: 'edit' as const, comment: reply },
    ];
    const both = [mark('b', 2, [reply])];
    expect(withOpenForms([], forms)).toEqual(both);
    expect(withOpenForms([], [{ kind: 'edit', comment: b }, ...forms])).toEqual([
      { ...b, replies: [reply] },
    ]);
  });
});
