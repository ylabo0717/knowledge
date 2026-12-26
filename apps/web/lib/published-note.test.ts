import { describe, expect, it } from 'vitest';
import type { Note } from './api';
import { publishedNote } from './published-note';
import { tocItems } from './toc';

const note = (revision: number, overrides: Partial<Note> = {}): Note => ({
  id: 'n-1',
  published: true,
  title: `点検の手順（版 ${revision}）`,
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  author: { id: 'u-1', handle: 'bob', displayName: 'Bob', disabled: false },
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  firstPublishedAt: '2026-12-01T00:00:00.000Z',
  revision,
  headings: [{ depth: 2, text: '装置の確認', anchor: '装置の確認' }],
  likes: { count: 0, liked: false },
  bookmarked: false,
  muted: false,
  acceptsComments: true,
  successor: null,
  permissions: { edit: false, manage: false, like: true },
  ...overrides,
});

/** 呼ばれた回数を数える、決まった応答の偽物 */
function fake<A extends unknown[], T>(answer: (...args: A) => T) {
  const calls: A[] = [];
  const fn = async (...args: A) => {
    calls.push(args);
    return answer(...args);
  };
  return Object.assign(fn, { calls });
}

describe('publishedNote', () => {
  it('公開ノートは、本人の取得の版の HTML を共有のキャッシュから出し、取り直さない', async () => {
    const current = note(4, { bookmarked: true, likes: { count: 3, liked: true } });
    const cached = fake((revision: number) => `<h2 id="装置の確認">版 ${revision}</h2>`);
    const refetch = fake(() => note(4, { html: '取り直した本文' }));

    expect(await publishedNote(current, cached, refetch)).toEqual({
      ...current,
      html: '<h2 id="装置の確認">版 4</h2>',
    });
    expect(cached.calls).toEqual([[4]]);
    expect(refetch.calls).toHaveLength(0);
  });

  it('非公開ノートは共有のキャッシュを使わず、本人の Cookie で本文を取る', async () => {
    const cached = fake(() => '共有のキャッシュの本文');
    const refetch = fake(() => note(4, { visibility: 'private', html: '<p>本人が取った本文</p>' }));

    const shown = await publishedNote(note(4, { visibility: 'private' }), cached, refetch);

    expect(shown.html).toBe('<p>本人が取った本文</p>');
    expect(cached.calls).toHaveLength(0);
    expect(refetch.calls).toHaveLength(1);
  });

  it('キャッシュの版が食い違えば（その間に公開し直された）、1 回だけ取り直し、題・目次・本文をすべて取り直した版にそろえる', async () => {
    // 版 4 を受け取った直後に、見出しを「装置IDの確認」に変えた版 5 が公開された
    const v5 = note(5, {
      title: '点検の手順（版 5）',
      headings: [
        { depth: 2, text: '装置IDの確認', anchor: '装置idの確認' },
        { depth: 2, text: '記録', anchor: '記録' },
      ],
      html: '<h2 id="装置idの確認">装置IDの確認</h2><h2 id="記録">記録</h2>',
      updatedAt: '2026-12-02T00:00:00.000Z',
      bookmarked: true,
      likes: { count: 2, liked: true },
    });
    const refetch = fake(() => v5);

    const shown = await publishedNote(
      note(4),
      fake(() => null),
      refetch,
    );

    expect(shown).toEqual({ ...v5, html: v5.html });
    expect(refetch.calls).toHaveLength(1);
    // 目次のどの項目も、本文に飛び先がある
    for (const { anchor } of tocItems(shown.headings)) {
      expect(shown.html).toContain(`id="${anchor}"`);
    }
  });

  it('非公開になって共有のキャッシュから取れず、持ち主が取り直せたときは、取り直した公開範囲を出す', async () => {
    const refetch = fake(() => note(4, { visibility: 'private', html: '<p>本文</p>' }));

    const shown = await publishedNote(
      note(4),
      fake(() => null),
      refetch,
    );

    expect(shown.visibility).toBe('private');
  });

  it('取り直しで読めなければ（ゴミ箱に移った、非公開になって読めない）、そのエラーを投げて表示を止める', async () => {
    const gone = new Error('NOT_FOUND');
    const refetch = fake((): Note => {
      throw gone;
    });

    await expect(
      publishedNote(
        note(4),
        fake(() => null),
        refetch,
      ),
    ).rejects.toBe(gone);
  });
});
