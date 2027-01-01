import { LINK_PREVIEW_MAX } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { jaBodyWords } from '../i18n/testing';
import type { CommentThread, LinkCard, LinkPreview } from './api';
import {
  type CardApi,
  sharingFiles,
  withCards,
  withCardsAndPreviews,
  withCommentCards,
} from './body-cards';
import { NOTE_CARD_MAX } from './note-cards';
import { unavailableFiles } from './unavailable-files';

type Comment = CommentThread['replies'][number];

const idOf = (n: number) => `0190c3a2-1111-7000-8000-${String(n).padStart(12, '0')}`;
const idsFrom = (start: number, length: number) =>
  Array.from({ length }, (_, i) => idOf(start + i));
const readable = idOf(1);
const unreadable = idOf(999);
/** packages/markdown が書くノートのカードの印 */
const slot = (id: string) =>
  `<p class="note-card-slot"><a href="/notes/${id}">https://knowledge.example.com/notes/${id}</a></p>`;
/** packages/markdown が書く内部リンクと、その後ろの下見の印 */
const wikilink = (id: string) =>
  `<p><a href="/notes/${id}" class="wikilink">設計</a>` +
  `<span class="link-preview-slot" data-note-id="${id}" data-label="設計"></span></p>`;

/** packages/markdown が書くファイルのカードの印 */
const fileSlot = (id: string) =>
  `<p class="file-card-slot"><a href="/files/${id}/memo.txt">memo.txt</a></p>`;

const note = (id: string): LinkPreview => ({
  id,
  published: true,
  title: `題 ${id}`,
  number: 1,
  tags: [],
  emoji: null,
  aiGenerated: false,
  author: { id: 'u1', handle: 'hanako', displayName: '山田 花子', disabled: false },
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: '2026-12-14T01:00:00.000Z',
  updatedAt: '2026-12-14T01:00:00.000Z',
  likeCount: 0,
  commentCount: 0,
  excerpt: '書き出し',
});

/**
 * 送られた要求を数える API。GET /notes/link-previews と同じく、上限を超える要求は断り、読めないノート（unreadable）は返さない。
 * ファイルは unreadable だけがない（404）。failing の ID を含む要求は、通信の失敗にする
 */
const countingApi = ({ failing }: { failing?: string } = {}) => {
  const noteRequests: string[][] = [];
  const fileRequests: string[] = [];
  const linkRequests: string[] = [];
  const nameRequests: string[][] = [];
  const api: CardApi = {
    users: {
      names: async ({ handles }) => {
        nameRequests.push(handles);
        return {
          users: handles.map((handle) => ({
            id: handle,
            handle,
            displayName: `名前 ${handle}`,
            disabled: false,
          })),
        };
      },
    },
    notes: {
      linkPreviews: async ({ ids }) => {
        noteRequests.push(ids);
        if (ids.length > LINK_PREVIEW_MAX) throw new Error('400');
        if (failing !== undefined && ids.includes(failing)) throw new Error('通信の失敗');
        return { notes: ids.filter((id) => id !== unreadable).map(note) };
      },
      linkCards: async ({ id }) => {
        linkRequests.push(id);
        return {
          cards: [
            { url: 'https://a.example.com/', title: 'A の題', description: null, image: null },
          ],
        };
      },
    },
    attachments: {
      get: async ({ id }) => {
        fileRequests.push(id);
        if (id === failing) throw new TypeError('通信の失敗');
        if (id === unreadable) throw new ORPCError('ATTACHMENT_NOT_FOUND');
        return {
          id,
          filename: 'memo.txt',
          contentType: 'text/plain',
          size: 1024,
          url: `/files/${id}/memo.txt`,
          dimensions: null,
          content: null,
          preview: null,
        };
      },
    },
  };
  return { api, noteRequests, fileRequests, linkRequests, nameRequests };
};

const comment = (id: string, html: string): Comment => ({
  id,
  deleted: false,
  parentId: null,
  author: { id: 'u1', displayName: '山田 花子', disabled: false } as Comment['author'],
  authorType: 'human',
  body: '',
  html,
  quote: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  editedAt: null,
  version: 0,
  likes: { count: 0, liked: false },
  permissions: { edit: false },
});

/** packages/markdown が書く @ユーザー名 のリンク */
const mention = (handle: string) => `<a href="/users/${handle}" class="mention">@${handle}</a>`;

/** 並んだ順の、カードになったノートの ID */
const cardedIds = (html: string) =>
  [...html.matchAll(/class="note-card" href="\/notes\/([^"]+)"/g)].map((m) => m[1]);
const htmlOf = (thread: CommentThread | undefined) =>
  thread === undefined || thread.deleted ? '' : thread.html;

describe('withCards', () => {
  it('10 件のノートのカード（ほかに重複 1 件）を 1 回でまとめて取って埋める', async () => {
    const { api, noteRequests } = countingApi();
    const ids = idsFrom(1, 10);
    const html = await withCards([...ids, readable].map(slot).join(''), api, jaBodyWords);
    expect(noteRequests).toEqual([ids]);
    expect(cardedIds(html)).toEqual([...ids, readable]);
    expect(html).toContain(`<span class="note-card-title">題 ${readable}</span>`);
  });

  it('@ユーザー名 に、いまの表示名を添える', async () => {
    const { api, nameRequests } = countingApi();
    const html = await withCards(`<p>${mention('ken')}、${mention('ken')}へ</p>`, api, jaBodyWords);
    expect(nameRequests).toEqual([['ken']]);
    expect(html.match(/@ken<span class="mention-name">（名前 ken）<\/span><\/a>/g)).toHaveLength(2);
  });

  it('カードのない本文では取りに行かない', async () => {
    const { api, noteRequests, nameRequests } = countingApi();
    expect(await withCards('<p>本文</p>', api, jaBodyWords)).toBe('<p>本文</p>');
    expect([...noteRequests, ...nameRequests]).toEqual([]);
  });

  it('読めないノートの印だけを URL のリンクのまま残す', async () => {
    const { api } = countingApi();
    const html = await withCards(slot(readable) + slot(unreadable), api, jaBodyWords);
    expect(cardedIds(html)).toEqual([readable]);
    expect(html).toContain(slot(unreadable));
  });

  it('コードのボタンなどの名前も、画面の言語で入れる', async () => {
    const { api } = countingApi();
    expect(
      await withCards('<button type="button" class="code-copy"></button>', api, jaBodyWords),
    ).toBe('<button type="button" class="code-copy" lang="ja">コピー</button>');
  });

  it('取得に失敗したら、本文を印のまま返す', async () => {
    const { api } = countingApi({ failing: readable });
    expect(await withCards(`<p>前</p>${slot(readable)}`, api, jaBodyWords)).toBe(
      `<p>前</p>${slot(readable)}`,
    );
  });
});

describe('withCardsAndPreviews', () => {
  it('@ユーザー名 に、いまの表示名を添える', async () => {
    const { api, nameRequests } = countingApi();
    const { html } = await withCardsAndPreviews(`<p>${mention('ken')}へ</p>`, api, jaBodyWords);
    expect(nameRequests).toEqual([['ken']]);
    expect(html).toContain('@ken<span class="mention-name">（名前 ken）</span></a>');
  });

  it('外のサイトのリンクのカードを待つ間も、ノートを取り始め、そろったら両方を埋める', async () => {
    const { api, noteRequests } = countingApi();
    const url = 'https://example.com/';
    let arrive: (cards: LinkCard[]) => void = () => {};
    const links = new Promise<LinkCard[]>((resolve) => {
      arrive = resolve;
    });
    const input = `<p class="link-card-slot"><a href="${url}">${url}</a></p>${slot(readable)}`;
    const shown = withCardsAndPreviews(input, api, jaBodyWords, undefined, links);
    expect(noteRequests).toEqual([[readable]]);
    arrive([{ url, title: '外のページ', description: null, image: null }]);
    const { html } = await shown;
    expect(html).toContain('外のページ');
    expect(html).toContain(`題 ${readable}`);
  });

  it('開けないリンクの表示、検索、編集者向けの一覧に元の記号を使う', async () => {
    const { api } = countingApi();
    const name = '`pnpm check`';
    const input = wikilink(unreadable).replaceAll('設計', '&#x60;pnpm check&#x60;');
    const shown = await withCardsAndPreviews(input, api, jaBodyWords);
    expect(shown.html).toContain('現在開けません。「`pnpm check`」を検索');
    expect(shown.html).toContain(encodeURIComponent(name).replace('%20', '+'));
    expect(shown.unavailableLinks[0]?.name).toBe(name);
  });

  it('読み直した時点で開けないリンクを箇所ごとに示し、戻ったら印を外す', async () => {
    const { api } = countingApi();
    const input = wikilink(unreadable) + wikilink(unreadable);
    const missing = await withCardsAndPreviews(input, api, jaBodyWords);
    expect(missing.html.match(/現在開けません/g)).toHaveLength(2);
    expect(missing.html).toContain(encodeURIComponent('設計'));
    expect(missing.unavailableLinks).toHaveLength(2);
    expect(missing.html).not.toContain('/notes/');
    expect(missing.html).toContain('<p>設計<a class="link-check"');
    api.notes.linkPreviews = async () => ({ notes: [note(unreadable)] });
    const restored = await withCardsAndPreviews(input, api, jaBodyWords);
    expect(restored.unavailableLinks).toEqual([]);
    expect(restored.html).toContain(`href="/notes/${unreadable}"`);
  });

  it('通常リンクは強調を残し、隣のリンクと照合に失敗したリンクはそのままにする', async () => {
    const { api } = countingApi();
    const input =
      wikilink(readable) +
      wikilink(unreadable).replace('class="wikilink">設計', 'title="a > b"><strong>設計</strong>');
    const shown = await withCardsAndPreviews(input, api, jaBodyWords);
    expect(shown.html).toContain(`href="/notes/${readable}"`);
    expect(shown.html).not.toContain(unreadable);
    expect(shown.html).toContain('<strong>設計</strong><a class="link-check"');
    api.notes.linkPreviews = async () => {
      throw new Error('offline');
    };
    const failed = await withCardsAndPreviews(input, api, jaBodyWords);
    expect(failed.html).toContain(`href="/notes/${unreadable}"`);
    expect(failed.unavailableLinks).toEqual([]);
  });

  it('下見の上限を超えたリンク先をカードで取得しても、参照切れにはしない', async () => {
    const { api } = countingApi();
    const html =
      slot(idOf(99)) + idsFrom(1, LINK_PREVIEW_MAX).map(wikilink).join('') + wikilink(idOf(99));
    expect((await withCardsAndPreviews(html, api, jaBodyWords)).unavailableLinks).toEqual([]);
  });
  it('カードと内部リンクの下見のノートを、重複を除いて 1 回でまとめて取る', async () => {
    const { api, noteRequests } = countingApi();
    const html = slot(idOf(1)) + slot(idOf(2)) + wikilink(idOf(2)) + wikilink(idOf(3));
    const shown = await withCardsAndPreviews(html, api, jaBodyWords);
    expect(noteRequests).toEqual([[idOf(1), idOf(2), idOf(3)]]);
    expect(cardedIds(shown.html)).toEqual([idOf(1), idOf(2)]);
    expect(shown.html.match(/<button [^>]*data-note-id="[^"]+"/g)).toHaveLength(2);
  });

  it('下見には「概要」を付けたリンク先だけを返し、カードだけのノートは含めない', async () => {
    const { api } = countingApi();
    const { previews } = await withCardsAndPreviews(
      slot(idOf(1)) + wikilink(idOf(2)),
      api,
      jaBodyWords,
    );
    expect(previews).toEqual([note(idOf(2))]);
  });

  it('入れた文言のどれにも画面の言語の lang を付け、本文が違う言語でも読み上げが正しく読めるようにする', async () => {
    const { api } = countingApi();
    const { html } = await withCardsAndPreviews(
      `<p>Hello</p><button type="button" class="code-copy"></button>${slot(readable)}${fileSlot(idOf(2))}${wikilink(idOf(3))}`,
      api,
      jaBodyWords,
    );
    expect([...html.matchAll(/ class="([^"]+)"[^>]* lang="ja"/g)].map((m) => m[1])).toEqual([
      'code-copy',
      'note-card-meta',
      'file-card-meta',
      'link-preview',
    ]);
  });

  it('合わせて上限を超えたら分けて取り、下見の回が失敗してもカードは埋める', async () => {
    const cards = idsFrom(1, NOTE_CARD_MAX);
    const { api, noteRequests } = countingApi({ failing: idOf(100) });
    const shown = await withCardsAndPreviews(
      cards.map(slot).join('') + wikilink(idOf(100)) + wikilink(idOf(101)),
      api,
      jaBodyWords,
    );
    expect(noteRequests).toEqual([cards, [idOf(100), idOf(101)]]);
    expect(cardedIds(shown.html)).toEqual(cards);
    expect(shown.previews).toEqual([]);
    expect(shown.html).toContain('class="wikilink">設計</a></p>');
  });
});

describe('withCommentCards', () => {
  it('コメントと返信で呼んだ人の名前を、まとめて 1 回で取って全部に添える', async () => {
    const { api, nameRequests } = countingApi();
    const threads: CommentThread[] = ['ken', 'mori'].map((handle) => ({
      ...comment(handle, mention(handle)),
      replies: [{ ...comment(`r-${handle}`, mention('ken')), parentId: handle }],
    }));
    const shown = await withCommentCards(threads, api, jaBodyWords, 'n-1');
    expect(nameRequests).toEqual([['ken', 'mori']]);
    expect(shown.map(htmlOf).join('')).toMatch(/（名前 ken）.*（名前 mori）/);
    for (const { replies } of shown) expect(replies[0]?.html).toContain('（名前 ken）');
  });

  it('コメントと返信の外のサイトのリンクを、まとめて 1 回で取ってカードにする', async () => {
    const { api, linkRequests } = countingApi();
    const linkSlot = (url: string) => `<p class="link-card-slot"><a href="${url}">${url}</a></p>`;
    const [a, b] = ['https://a.example.com/', 'https://b.example.com/'] as const;
    const [thread] = await withCommentCards(
      [
        {
          ...comment('c1', linkSlot(a)),
          replies: [{ ...comment('r1', linkSlot(b)), parentId: 'c1' }],
        },
      ],
      api,
      jaBodyWords,
      'n-1',
    );
    expect(linkRequests).toEqual(['n-1']);
    expect(htmlOf(thread)).toContain('A の題');
    expect(thread?.replies[0]?.html).toBe(linkSlot(b));
  });

  it('10 件のコメントと返信が同じノートを指しても、まとめて 1 回で取って全部をカードにする', async () => {
    const { api, noteRequests } = countingApi();
    const threads: CommentThread[] = Array.from({ length: 10 }, (_, i) => ({
      ...comment(`c${i}`, slot(readable)),
      replies: [{ ...comment(`r${i}`, slot(readable) + slot(idOf(2))), parentId: `c${i}` }],
    }));
    const shown = await withCommentCards(threads, api, jaBodyWords, 'n-1');
    expect(noteRequests).toEqual([[readable, idOf(2)]]);
    for (const thread of shown) {
      expect(cardedIds(htmlOf(thread))).toEqual([readable]);
      expect(cardedIds(thread.replies[0]?.html ?? '')).toEqual([readable, idOf(2)]);
    }
  });

  it('コメントと返信のコードのボタンにも、画面の言語の名前を入れる', async () => {
    const { api } = countingApi();
    const copy = '<button type="button" class="code-copy"></button>';
    const [thread] = await withCommentCards(
      [{ ...comment('c1', copy), replies: [{ ...comment('r1', copy), parentId: 'c1' }] }],
      api,
      jaBodyWords,
      'n-1',
    );
    expect(htmlOf(thread)).toContain('>コピー</button>');
    expect(thread?.replies[0]?.html).toContain('>コピー</button>');
  });

  it('全部のコメントで上限を超えたら上限ずつに分けて取り、1 回が失敗してもほかの回のカードは埋める', async () => {
    const ids = idsFrom(1, LINK_PREVIEW_MAX + 2);
    const { api, noteRequests } = countingApi({ failing: ids[0] });
    const threads = ids.map((id) => ({ ...comment(id, slot(id)), replies: [] }));
    const shown = await withCommentCards(threads, api, jaBodyWords, 'n-1');
    expect(noteRequests).toEqual([ids.slice(0, LINK_PREVIEW_MAX), ids.slice(LINK_PREVIEW_MAX)]);
    expect(shown.map((thread) => cardedIds(htmlOf(thread)))).toEqual(
      ids.map((id, i) => (i < LINK_PREVIEW_MAX ? [] : [id])),
    );
    expect(htmlOf(shown[0])).toBe(slot(ids[0] ?? ''));
  });

  it('1 件のコメントで埋めるのは先頭の NOTE_CARD_MAX 枚までで、ほかのコメントで取れたノートでも超えた分は埋めない', async () => {
    const ids = idsFrom(1, NOTE_CARD_MAX + 1);
    const over = ids[NOTE_CARD_MAX] ?? '';
    const { api } = countingApi();
    const threads = [
      { ...comment('c1', ids.map(slot).join('')), replies: [] },
      { ...comment('c2', slot(over)), replies: [] },
    ];
    const [long, short] = await withCommentCards(threads, api, jaBodyWords, 'n-1');
    expect(cardedIds(htmlOf(long))).toEqual(ids.slice(0, NOTE_CARD_MAX));
    expect(htmlOf(long)).toContain(slot(over));
    expect(cardedIds(htmlOf(short))).toEqual([over]);
  });

  it('削除したコメントは印のまま返し、返信だけカードにする', async () => {
    const { api } = countingApi();
    const threads: CommentThread[] = [
      {
        id: 'c1',
        deleted: true,
        createdAt: '2026-12-20T00:00:00.000Z',
        replies: [{ ...comment('c2', slot(readable)), parentId: 'c1' }],
      },
    ];
    const [thread] = await withCommentCards(threads, api, jaBodyWords, 'n-1');
    expect(thread).toEqual({
      id: 'c1',
      deleted: true,
      createdAt: '2026-12-20T00:00:00.000Z',
      replies: [expect.objectContaining({ id: 'c2' })],
    });
    expect(cardedIds(thread?.replies[0]?.html ?? '')).toEqual([readable]);
  });

  it('読めないノートの印は URL のリンクのまま残す', async () => {
    const { api } = countingApi();
    const threads = [{ ...comment('c1', slot(unreadable)), replies: [] }];
    expect(htmlOf((await withCommentCards(threads, api, jaBodyWords, 'n-1'))[0])).toBe(
      slot(unreadable),
    );
  });
});

describe('sharingFiles', () => {
  it('ファイルのカードと表示できない添付の確認と、コメントのカードで、同じファイルを 1 度だけ取る', async () => {
    const counting = countingApi({ failing: idOf(3) });
    const api = sharingFiles(counting.api);
    const files = [idOf(1), idOf(2), idOf(3), unreadable];
    const html = files.map(fileSlot).join('');

    const [shown, unavailable, comments] = await Promise.all([
      withCards(html, api, jaBodyWords),
      unavailableFiles(html, (id) => api.attachments.get({ id })),
      withCommentCards(
        [{ ...comment('c1', fileSlot(idOf(1))), replies: [] }],
        api,
        jaBodyWords,
        'n-1',
      ),
    ]);

    expect(counting.fileRequests.toSorted()).toEqual(files);
    expect(shown.match(/class="file-card"/g)).toHaveLength(2);
    expect(htmlOf(comments[0])).toContain('class="file-card"');
    // 取れなかったファイルはどちらもリンクのまま。表示できないと案内するのは 404 のものだけで、通信の失敗は数えない
    expect(shown).toContain(fileSlot(idOf(3)));
    expect(shown).toContain(fileSlot(unreadable));
    expect(unavailable).toEqual([{ id: unreadable, name: 'memo.txt' }]);
  });

  it('本文とコメントに外のサイトのリンクがあっても、ノートのカードを 1 度だけ取る', async () => {
    const counting = countingApi();
    const api = sharingFiles(counting.api);
    const url = 'https://a.example.com/';
    const html = `<p class="link-card-slot"><a href="${url}">${url}</a></p>`;
    const [body, comments] = await Promise.all([
      withCards(html, api, jaBodyWords, 'n-1'),
      withCommentCards([{ ...comment('c1', html), replies: [] }], api, jaBodyWords, 'n-1'),
    ]);
    expect(counting.linkRequests).toEqual(['n-1']);
    expect(body).toContain('A の題');
    expect(htmlOf(comments[0])).toContain('A の題');
  });

  it('ほかの表示とは使い回さず、表示ごとに取り直す', async () => {
    const counting = countingApi();
    for (let i = 0; i < 2; i++)
      await withCards(fileSlot(idOf(1)), sharingFiles(counting.api), jaBodyWords);
    expect(counting.fileRequests).toEqual([idOf(1), idOf(1)]);
  });
});
