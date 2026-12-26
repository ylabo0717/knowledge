import { LINK_PREVIEW_MAX } from '@knowledge/contract';
import { describe, expect, it, vi } from 'vitest';
import { wordsIn } from '../i18n/testing';
import type { LinkPreview } from './api';
import { addLinkPreviewButtons, fetchLinkPreviews, linkPreviewIds } from './link-previews';

const t = wordsIn('BodyCards');

const a = '0190c3a2-1111-7000-8000-00000000000a';
const b = '0190c3a2-1111-7000-8000-00000000000b';
const c = '0190c3a2-1111-7000-8000-00000000000c';

/** packages/markdown が公開時に内部リンクの後ろに置く下見の印（リンクの文字は属性の値として逃がしてある） */
const slot = (id: string, label = '設計') =>
  `<span class="link-preview-slot" data-note-id="${id}" data-label="${label}"></span>`;

/** packages/markdown が公開時に書く内部リンク（[[タイトル]] を解決したもの）と、その後ろの印 */
const wikilink = (id: string, text = '設計') =>
  `<a href="/notes/${id}" class="wikilink">${text}</a>${slot(id, text)}`;

/** 印を消した内部リンク（読めなかったノート） */
const plain = (id: string, text = '設計') => `<a href="/notes/${id}" class="wikilink">${text}</a>`;

/**
 * 本文 `![](i.png "<a x=") " href="/notes/{ID}">p [t](https://e.com "</a><img src=x onerror=alert(1)>")` を公開時に変換した HTML。
 * 属性の値の中の < > と本文の " は逃がされないので、HTML の形を文字列で探すと属性の中から偽のリンクを読む
 */
const forged = (id: string) =>
  `<p><img src="i.png" alt="" title="<a x="> " href="/notes/${id}">p ` +
  `<a href="https://e.com" title="</a><img src=x onerror=alert(1)>">t</a></p>`;

const preview = (id: string): LinkPreview => ({
  id,
  published: true,
  title: `題 ${id.slice(-1)}`,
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

/** 読めたノートに付ける「概要」のボタン */
const button = (id: string, text: string) =>
  `<button type="button" class="link-preview" lang="ja" data-note-id="${id}" aria-haspopup="dialog" aria-expanded="false" aria-label="「${text}」の概要">概要</button>`;

describe('linkPreviewIds', () => {
  it('本文の下見の印のリンク先を、重複なく出現順に返す', () => {
    const html = `<p>先に ${wikilink(b)} を読む。${wikilink(a, '説明 &#x22;x&#x22; > y')} と ${wikilink(b)}</p>`;
    expect(linkPreviewIds(html)).toEqual([b, a]);
  });

  it('印のないリンク（ノートでないリンク・見出し・カード・図の中など、公開時に印を置かなかったもの）は数えない', () => {
    const html =
      `<h2 id="x">${plain(a)}</h2>` +
      `<p class="note-card-slot"><a href="/notes/${b}">https://kb.example/notes/${b}</a></p>` +
      `<div class="mermaid"><svg><a href="/notes/${c}"><text>A</text></a></svg></div>`;
    expect(linkPreviewIds(html)).toEqual([]);
  });

  it('属性の値の中のリンクや印の形は数えない', () => {
    const inTitle = `<p><a href="https://e.com" title="${slot(a).replaceAll('"', '&#x22;')}">t</a></p>`;
    expect(linkPreviewIds(forged(a))).toEqual([]);
    expect(linkPreviewIds(inTitle)).toEqual([]);
  });

  it(`リンク先は先頭の ${LINK_PREVIEW_MAX} 件まで`, () => {
    const ids = Array.from(
      { length: LINK_PREVIEW_MAX + 2 },
      (_, i) => `0190c3a2-1111-7000-8000-${String(i).padStart(12, '0')}`,
    );
    expect(linkPreviewIds(`<p>${ids.map((id) => wikilink(id)).join('')}</p>`)).toEqual(
      ids.slice(0, LINK_PREVIEW_MAX),
    );
  });
});

describe('addLinkPreviewButtons', () => {
  it('読めたノートの印を「概要」のボタンにし、読めなかったノートの印は消してリンクを書いたままにする', () => {
    const html = `<p>${wikilink(a)} と ${wikilink(b, '検索')}。${wikilink(a, '設計（再）')}</p>`;
    expect(addLinkPreviewButtons(html, [preview(a)], t, 'ja')).toBe(
      `<p>${plain(a)}${button(a, '設計')} と ${plain(b, '検索')}。` +
        `${plain(a, '設計（再）')}${button(a, '設計（再）')}</p>`,
    );
    expect(addLinkPreviewButtons(html, [], t, 'ja')).toBe(
      `<p>${plain(a)} と ${plain(b, '検索')}。${plain(a, '設計（再）')}</p>`,
    );
  });

  it('ボタンの名前は、印に書いたリンクの文字（逃がしたまま）から作る', () => {
    const html = `<p>${wikilink(a, '説明 &#x22;x&#x22; > y')}</p>`;
    expect(addLinkPreviewButtons(html, [preview(a)], t, 'ja')).toContain(
      'aria-label="「説明 &#x22;x&#x22; > y」の概要"',
    );
  });

  it('属性の値の中のリンクの形からは、読めても何も足さない（本文から HTML を出させない）', () => {
    expect(addLinkPreviewButtons(forged(a), [preview(a)], t, 'ja')).toBe(forged(a));
  });

  it('印のないリンク（見出し・カード・図の中）には、読めても付けない', () => {
    const html =
      `<h2 id="x">${plain(a)}</h2>` +
      `<p class="note-card-slot"><a href="/notes/${a}">https://kb.example/notes/${a}</a></p>` +
      `<div class="mermaid"><svg><svg class="pele-icon"></svg><a href="/notes/${a}"><text>A</text></a></svg></div>`;
    expect(addLinkPreviewButtons(html, [preview(a)], t, 'ja')).toBe(html);
  });
});

describe('fetchLinkPreviews', () => {
  const idsOf = (length: number) =>
    Array.from({ length }, (_, i) => `0190c3a2-1111-7000-8000-${String(i).padStart(12, '0')}`);

  it('重複を除き、上限までなら 1 回でまとめて取る', async () => {
    const find = vi.fn(async (ids: string[]) => ids.map(preview));
    expect(await fetchLinkPreviews([a, b, a], find)).toEqual([preview(a), preview(b)]);
    expect(find.mock.calls).toEqual([[[a, b]]]);
  });

  it('上限を超えたら上限ずつに分けて取り、失敗した回のノートだけを除く', async () => {
    const ids = idsOf(LINK_PREVIEW_MAX * 2 + 1);
    const find = vi.fn(async (chunk: string[]) => {
      if (chunk[0] === ids[LINK_PREVIEW_MAX]) throw new Error('API の不調');
      return chunk.map(preview);
    });
    expect((await fetchLinkPreviews(ids, find)).map((p) => p.id)).toEqual([
      ...ids.slice(0, LINK_PREVIEW_MAX),
      ...ids.slice(LINK_PREVIEW_MAX * 2),
    ]);
    expect(find.mock.calls.map(([chunk]) => chunk.length)).toEqual([
      LINK_PREVIEW_MAX,
      LINK_PREVIEW_MAX,
      1,
    ]);
  });

  it('ノートがなければ取らない', async () => {
    const find = vi.fn(async () => []);
    expect(await fetchLinkPreviews([], find)).toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });
});
