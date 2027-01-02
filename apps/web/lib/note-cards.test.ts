import { describe, expect, it } from 'vitest';
import { jaNoteWords } from '../i18n/testing';
import { fillNoteCards, NOTE_CARD_MAX, noteCardIds } from './note-cards';

const a = '0190c3a2-1111-7000-8000-00000000000a';
const b = '0190c3a2-1111-7000-8000-00000000000b';
/** packages/markdown が公開時に書く、ノートのカードの印 */
const slot = (id: string, url = `https://knowledge.example.com/notes/${id}`) =>
  `<p class="note-card-slot"><a href="/notes/${id}">${url}</a></p>`;

const card = {
  title: '検索の設計',
  author: { displayName: '山田 花子', disabled: false },
  updatedAt: '2026-12-14T01:00:00.000Z',
  visibility: 'public' as const,
  status: 'normal' as const,
};

describe('noteCardIds', () => {
  it('本文のカードの印のノート ID を、重複なく出現順に返す', () => {
    const html = `<p>前</p>${slot(b)}${slot(a)}<p>${slot(a)}</p>`;
    expect(noteCardIds(html)).toEqual([b, a]);
  });

  it('先頭の NOTE_CARD_MAX 件まで', () => {
    const ids = Array.from(
      { length: NOTE_CARD_MAX + 5 },
      (_, n) => `0190c3a2-1111-7000-8000-${String(n).padStart(12, '0')}`,
    );
    expect(noteCardIds(ids.map((id) => slot(id)).join(''))).toEqual(ids.slice(0, NOTE_CARD_MAX));
  });

  it('印のない本文は空', () => {
    expect(noteCardIds(`<p><a href="/notes/${a}">リンク</a></p>`)).toEqual([]);
  });
});

describe('fillNoteCards', () => {
  it('読めたノートの印を、題・書いた人・更新日時のカードにする', () => {
    const html = fillNoteCards(`<p>前</p>${slot(a)}`, new Map([[a, card]]), jaNoteWords);
    expect(html).toBe(
      `<p>前</p><p class="note-card-slot"><a class="note-card" href="/notes/${a}">` +
        '<span class="note-card-title">検索の設計</span>' +
        '<span class="note-card-meta" lang="ja">山田 花子 · 2026/12/14 10:00 JST</span></a></p>',
    );
  });

  it('非公開のノート（読めるのは持ち主だけ）は、日時の後ろに「非公開」と出す', () => {
    const html = fillNoteCards(
      slot(a),
      new Map([[a, { ...card, visibility: 'private' as const }]]),
      jaNoteWords,
    );
    expect(html).toContain(
      '<span class="note-card-meta" lang="ja">山田 花子 · 2026/12/14 10:00 JST · 非公開</span>',
    );
  });

  it('書いた人が「この情報は古い」としたノートは、最後に「古い情報」と出す', () => {
    const outdated = { ...card, visibility: 'restricted' as const, status: 'outdated' as const };
    expect(fillNoteCards(slot(a), new Map([[a, outdated]]), jaNoteWords)).toContain(
      '山田 花子 · 2026/12/14 10:00 JST · 指定した人だけ · 古い情報</span>',
    );
  });

  it('読めなかったノート（非公開・ゴミ箱・ない）の印は、URL のリンクのまま残す', () => {
    const html = `${slot(a)}${slot(b)}`;
    expect(fillNoteCards(html, new Map([[a, card]]), jaNoteWords)).toContain(slot(b));
  });

  it('題と名前の記号はエスケープし、空の題は「無題」、無効のユーザーは「利用を終了したユーザー」にする', () => {
    const html = fillNoteCards(
      slot(a),
      new Map([
        [
          a,
          {
            ...card,
            title: '<img src=x onerror=alert(1)> & "q"',
            author: { displayName: '<b>x</b>', disabled: false },
          },
        ],
      ]),
      jaNoteWords,
    );
    expect(html).toContain(
      '<span class="note-card-title">&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot;</span>',
    );
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(fillNoteCards(slot(a), new Map([[a, { ...card, title: ' ' }]]), jaNoteWords)).toContain(
      '<span class="note-card-title">無題</span>',
    );
    expect(
      fillNoteCards(
        slot(a),
        new Map([[a, { ...card, author: { displayName: '山田', disabled: true } }]]),
        jaNoteWords,
      ),
    ).toContain('利用を終了したユーザー · ');
  });
});
