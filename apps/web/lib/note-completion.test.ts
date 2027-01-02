import { describe, expect, it, vi } from 'vitest';
import { jaNoteWords } from '../i18n/testing';
import type { DraftItem, NoteSummary } from './api';
import { type CompletionApi, noteCompletionSources } from './note-completion';
import { complete } from './testing/complete';

function note(title: string, overrides: Partial<NoteSummary> = {}): NoteSummary {
  return {
    id: title,
    published: true,
    title,
    number: 1,
    tags: [],
    emoji: null,
    aiGenerated: false,
    author: { id: 'u1', handle: 'alice', displayName: '佐藤 アリス', disabled: false },
    visibility: 'public',
    status: 'normal',
    createdByType: 'human',
    lastEditedByType: 'human',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    likeCount: 0,
    commentCount: 0,
    ...overrides,
  };
}

function searchResult(title: string, overrides: Partial<NoteSummary> = {}) {
  return {
    ...note(title, overrides),
    url: `/notes/${title}`,
    revision: 1,
    excerpt: '',
    matchedIn: 'title' as const,
    coverage: 'title' as const,
  };
}

/** ノートの本文を書く画面の補完 */
const sourcesFor = (api: CompletionApi) =>
  noteCompletionSources(api, { id: () => 'n-editing' }, jaNoteWords);

function draftItem(title: string, overrides: Partial<DraftItem> = {}): DraftItem {
  return {
    id: title,
    number: 1,
    title,
    provisionalTitle: null,
    excerpt: null,
    publishedRevision: null,
    aiGenerated: false,
    lastEditedByType: 'human',
    updatedAt: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

/** 偽の API。渡さなかった口は何も返さない */
function fakeApi({
  recent = [],
  found = [],
  excerpts = {},
  drafts = [],
}: {
  recent?: NoteSummary[];
  found?: ReturnType<typeof searchResult>[];
  /** 内部リンクの下見で返す、ノートの ID ごとの書き出し。null なら下見の API が失敗する */
  excerpts?: Record<string, string> | null;
  /** 自分の下書き。null なら読めない */
  drafts?: DraftItem[] | null;
} = {}) {
  return {
    me: {
      drafts: vi.fn<CompletionApi['me']['drafts']>(async () => {
        if (drafts === null) throw new Error('下書きを読めない');
        return { drafts, nextCursor: null, highlights: [] };
      }),
    },
    search: vi.fn<CompletionApi['search']>(async () => ({
      results: found,
      nextCursor: null,
      paraphrases: [],
      highlights: [],
      hasIdentifierTerms: false,
    })),
    notes: {
      list: vi.fn<CompletionApi['notes']['list']>(async () => ({
        notes: recent.map((note) => ({ ...note, publishedRevision: note.published ? 1 : null })),
        nextCursor: null,
      })),
      linkPreviews: vi.fn<CompletionApi['notes']['linkPreviews']>(async ({ ids }) => {
        if (excerpts === null) throw new Error('下見を読めない');
        return {
          notes: recent
            .filter((n) => ids.includes(n.id))
            .map((n) => ({ ...n, excerpt: excerpts[n.id] ?? null })),
        };
      }),
    },
  };
}

describe('[[ でノートの題を補完する', () => {
  it('[[ だけなら新しい順のノートを出し、自分のまだ公開していないノートには「未公開」と添える', async () => {
    const api = fakeApi({
      recent: [
        note('設計メモ'),
        note('下書きだけ', { published: false }),
        note('週報', {
          author: { id: 'u2', handle: 'bob', displayName: '鈴木 ボブ', disabled: false },
        }),
      ],
    });
    const completed = await complete(sourcesFor(api), '見て [[«»');
    expect(api.notes.list).toHaveBeenCalledWith({ limit: 20 });
    expect(api.search).not.toHaveBeenCalled();
    expect(completed?.options).toEqual([
      ['設計メモ', '佐藤 アリス'],
      ['下書きだけ', '未公開 · 2026/11/01 9:00 JST'],
      ['週報', '鈴木 ボブ'],
    ]);
  });

  it('書いた人が「この情報は古い」としたノートは、選ぶ前に分かるよう、題の前に「古い情報」と出す', async () => {
    const old = { status: 'outdated' as const };
    const api = fakeApi({
      recent: [note('手順', old)],
      found: [searchResult('手順', old), searchResult('手順', { id: '新' })],
    });
    const shown = async (input: string) =>
      (await complete(sourcesFor(api), input))?.result.options.map(
        ({ label, displayLabel = label }) => displayLabel,
      );
    expect(await shown('[[«»')).toEqual(['古い情報 · #1 手順']);
    expect(await shown('[[手順«»')).toEqual(['古い情報 · #1 手順', '#1 手順']);
    expect(await shown('#手順«»')).toEqual(['古い情報 · #1 手順', '#1 手順']);
  });

  it('打った文字を含む自分の未公開のノートも、題に含むものを先にして出す。公開したことのあるノートの下書きは求めない', async () => {
    const api = fakeApi({
      found: [searchResult('設計資料')],
      drafts: [
        draftItem('週報のメモ', { id: 'd-body' }),
        draftItem('設計の下調べ', { id: 'd-title' }),
        draftItem(' ', { provisionalTitle: '設計の思いつき' }),
      ],
    });
    const completed = await complete(sourcesFor(api), '[[設計«»');
    expect(api.me.drafts).toHaveBeenCalledWith({
      q: '設計',
      match: 'literal',
      state: 'unpublished',
      limit: 20,
    });
    expect(completed?.options).toEqual([
      ['設計の下調べ', '未公開 · 2026/11/01 9:00 JST'],
      ['設計資料', '佐藤 アリス'],
      ['週報のメモ', '未公開 · 2026/11/01 9:00 JST'],
    ]);
    expect(completed?.pick('設計の下調べ')).toBe('[設計の下調べ](/notes/d-title)«»');
  });

  it('題が濁点を分けて書いてある下書きも、題に含むものとして先に出す', async () => {
    const api = fakeApi({
      found: [searchResult('ガイドの資料')],
      drafts: [draftItem('ガイドの下調べ'.normalize('NFD'))],
    });
    const labels = (await complete(sourcesFor(api), '[[ガイド«»'))?.options.map(([label]) => label);
    expect(labels?.map((label) => label.normalize('NFC'))).toEqual([
      'ガイドの下調べ',
      'ガイドの資料',
    ]);
  });

  it('書いているノート自身は、まだ公開していなければ出さない（書きかけの [[ が自動保存されて一致するため）', async () => {
    const api = fakeApi({
      recent: [note('書いている', { id: 'n-editing', published: false }), note('設計メモ')],
      drafts: [draftItem('設計を書いている', { id: 'n-editing' })],
      found: [searchResult('設計資料')],
    });
    expect((await complete(sourcesFor(api), '[[«»'))?.options.map(([label]) => label)).toEqual([
      '設計メモ',
    ]);
    expect((await complete(sourcesFor(api), '[[設計«»'))?.options.map(([label]) => label)).toEqual([
      '設計資料',
    ]);
  });

  it('下書きを読めなくても、公開済みのノートの候補は出す', async () => {
    const api = fakeApi({ found: [searchResult('設計資料')], drafts: null });
    expect((await complete(sourcesFor(api), '[[設計«»'))?.options).toEqual([
      ['設計資料', '佐藤 アリス'],
    ]);
  });

  it('コメントの欄では、自分の未公開のノートを出さない', async () => {
    const api = fakeApi({
      recent: [note('設計メモ'), note('下書きだけ', { published: false })],
      found: [searchResult('設計資料')],
      drafts: [draftItem('設計の下調べ')],
    });
    const sources = noteCompletionSources(api, null, jaNoteWords);
    expect((await complete(sources, '[[«»'))?.options.map(([label]) => label)).toEqual([
      '設計メモ',
    ]);
    expect((await complete(sources, '[[設計«»'))?.options.map(([label]) => label)).toEqual([
      '設計資料',
    ]);
    expect(api.me.drafts).not.toHaveBeenCalled();
  });

  it('空白だけを打っても、新しい順のノートを出す', async () => {
    const api = fakeApi({ recent: [note('設計メモ')] });
    const completed = await complete(sourcesFor(api), '[[ «»');
    expect(api.search).not.toHaveBeenCalled();
    expect(completed?.options).toEqual([['設計メモ', '佐藤 アリス']]);
  });

  it('[[ のあとに打った文字で検索し、検索の並び（題に含むものが先）のまま出す', async () => {
    const api = fakeApi({ found: [searchResult('設計メモ'), searchResult('本文に設計とある')] });
    const completed = await complete(sourcesFor(api), '[[設計«»');
    expect(api.search).toHaveBeenCalledWith({ q: '設計', limit: 20 });
    expect(api.notes.list).not.toHaveBeenCalled();
    expect(completed?.options.map(([label]) => label)).toEqual(['設計メモ', '本文に設計とある']);
    // 並べ替えも絞り込みもエディターにさせない
    expect(completed?.result.filter).toBe(false);
  });

  it('利用を終了した人のノートは、書いた人を「利用を終了したユーザー」と添える', async () => {
    const api = fakeApi({
      found: [
        searchResult('設計メモ', {
          author: { id: 'u3', handle: 'carol', displayName: '高橋 キャロル', disabled: true },
        }),
      ],
    });
    const completed = await complete(sourcesFor(api), '[[設«»');
    expect(completed?.options).toEqual([['設計メモ', '利用を終了したユーザー']]);
  });

  it('改行を含む題と、空白だけの題（リンクの文字が見えない）のノートは出さない', async () => {
    const api = fakeApi({
      found: [searchResult('設計\n2 行目'), searchResult('  '), searchResult('設計メモ')],
    });
    const completed = await complete(sourcesFor(api), '[[設«»');
    expect(completed?.options.map(([label]) => label)).toEqual(['設計メモ']);
  });

  it('選ぶと [[ から、選んだノートの ID を指すリンク [題](/notes/{ID}) に置き換え、カーソルをそのあとに置く', async () => {
    const api = fakeApi({ found: [searchResult('設計メモ', { id: 'n-1' })] });
    const completed = await complete(sourcesFor(api), '見て [[設«» ほか');
    expect(completed?.pick('設計メモ')).toBe('見て [設計メモ](/notes/n-1)«» ほか');
  });

  it('同じ題のノートがいくつあっても、選んだノートの ID を入れる', async () => {
    const bob = { id: 'u2', handle: 'bob', displayName: '鈴木 ボブ', disabled: false };
    const api = fakeApi({
      found: [
        searchResult('環境構築', { id: 'n-mine' }),
        searchResult('環境構築', { id: 'n-bob', author: bob }),
      ],
    });
    const completed = await complete(sourcesFor(api), '[[環境«»');
    expect(completed?.options).toEqual([
      ['環境構築', '佐藤 アリス'],
      ['環境構築', '鈴木 ボブ'],
    ]);
    expect(completed?.pick('環境構築', '鈴木 ボブ')).toBe('[環境構築](/notes/n-bob)«»');
  });

  it('題、書いた人、日時、書き出しが同じ候補でも、表示した番号に対応するノートの ID を入れる', async () => {
    const notes = [
      searchResult('製造用語', { id: 'polish', number: 32 }),
      searchResult('製造用語', { id: 'mold', number: 16 }),
    ];
    const api = fakeApi({ recent: notes, found: notes });
    for (const input of ['[[«»', '[[製造用語«»]]']) {
      const result = await complete(sourcesFor(api), input);
      expect(
        result?.result.options.map(({ displayLabel, apply }) => [displayLabel, apply]),
      ).toEqual([
        ['#32 製造用語', '[製造用語](/notes/polish)'],
        ['#16 製造用語', '[製造用語](/notes/mold)'],
      ]);
    }
  });

  it('題と書いた人が同じ候補にだけ、タグと更新日時を添え、選ぶ前に書き出しを見せる', async () => {
    const api = fakeApi({
      found: [
        {
          ...searchResult('環境設定', {
            id: 'n-win',
            tags: ['GitHub Copilot', '手順'],
            updatedAt: '2026-11-02T00:00:00Z',
          }),
          excerpt: 'Windows の PATH を通す',
        },
        {
          ...searchResult('環境設定', {
            id: 'n-mac',
            updatedAt: '2026-11-03T01:30:00Z',
          }),
          excerpt: 'brew を入れる',
        },
        searchResult('設計メモ', { id: 'n-1', tags: ['設計'] }),
      ],
    });
    const completed = await complete(sourcesFor(api), '[[環境«»');
    expect(completed?.options).toEqual([
      ['環境設定', '佐藤 アリス · #GitHub Copilot、#手順 · 2026/11/02 9:00 JST'],
      ['環境設定', '佐藤 アリス · 2026/11/03 10:30 JST'],
      ['設計メモ', '佐藤 アリス'],
    ]);
    expect(completed?.result.options.map((o) => o.info)).toEqual([
      'Windows の PATH を通す',
      'brew を入れる',
      undefined,
    ]);
    expect(completed?.pick('環境設定', '佐藤 アリス · 2026/11/03 10:30 JST')).toBe(
      '[環境設定](/notes/n-mac)«»',
    );
  });

  it('題を打つ前の新しい順の候補でも、題と書いた人が同じ候補にだけ、内部リンクの下見の書き出しを見せる。下見を読めなくても候補は出す', async () => {
    const recent = [
      note('環境設定', { id: 'n-win', tags: ['Windows'] }),
      note('環境設定', { id: 'n-mac', tags: ['Mac'] }),
      note('設計メモ', { id: 'n-1' }),
    ];
    const api = fakeApi({
      recent,
      excerpts: { 'n-win': 'Windows の PATH を通す', 'n-mac': 'brew を入れる' },
    });
    const completed = await complete(sourcesFor(api), '[[«»');
    expect(completed?.result.options.map((o) => o.info)).toEqual([
      'Windows の PATH を通す',
      'brew を入れる',
      undefined,
    ]);
    expect(api.notes.linkPreviews).toHaveBeenCalledWith({ ids: ['n-win', 'n-mac'] });

    const failing = fakeApi({ recent, excerpts: null });
    const fallback = await complete(sourcesFor(failing), '[[«»');
    expect(fallback?.options).toEqual([
      ['環境設定', '佐藤 アリス · #Windows · 2026/11/01 9:00 JST'],
      ['環境設定', '佐藤 アリス · #Mac · 2026/11/01 9:00 JST'],
      ['設計メモ', '佐藤 アリス'],
    ]);
    expect(fallback?.result.options.map((o) => o.info)).toEqual([undefined, undefined, undefined]);

    const unique = fakeApi({ recent: [note('設計メモ', { id: 'n-1' })] });
    await complete(sourcesFor(unique), '[[«»');
    expect(unique.notes.linkPreviews).not.toHaveBeenCalled();
  });

  it('題に Markdown の記号があれば、\\ で逃がして題のまま見せる。角かっこや前後の空白のある題もリンクにできる', async () => {
    const api = fakeApi({
      found: [
        searchResult('[重要] a*b*_c_ `x` <y> & $z$ ~w~ | \\', { id: 'n-1' }),
        searchResult(' 設計 ', { id: 'n-2' }),
      ],
    });
    const completed = await complete(sourcesFor(api), '[[設«»');
    expect(completed?.pick('[重要] a*b*_c_ `x` <y> & $z$ ~w~ | \\')).toBe(
      '[\\[重要\\] a\\*b\\*\\_c\\_ \\`x\\` \\<y> \\& \\$z\\$ \\~w\\~ \\| \\\\](/notes/n-1)«»',
    );
    expect(completed?.pick(' 設計 ')).toBe('[ 設計 ](/notes/n-2)«»');
  });

  it('カーソルのすぐあとに ]] があれば、]] も置き換える', async () => {
    const api = fakeApi({ found: [searchResult('設計メモ', { id: 'n-1' })] });
    const completed = await complete(sourcesFor(api), '[[設«»]] ほか');
    expect(completed?.pick('設計メモ')).toBe('[設計メモ](/notes/n-1)«» ほか');
  });

  it('閉じたリンクの題の途中で選ぶと、カーソルのあとの題と ]] も置き換える', async () => {
    const api = fakeApi({ found: [searchResult('設計資料', { id: 'n-2' })] });
    const completed = await complete(sourcesFor(api), '[[設計資«»メモ]] ほか');
    expect(completed?.pick('設計資料')).toBe('[設計資料](/notes/n-2)«» ほか');
  });

  it('閉じていないリンクでは、カーソルのあとの文字を残す', async () => {
    const api = fakeApi({ found: [searchResult('設計資料', { id: 'n-2' })] });
    const completed = await complete(sourcesFor(api), '[[設計資«»メモ ほか');
    expect(completed?.pick('設計資料')).toBe('[設計資料](/notes/n-2)«»メモ ほか');
  });

  it('題の中の角かっこの組も、題として読む', async () => {
    const api = fakeApi({ found: [searchResult('第1回 [社内] 勉強会', { id: 'n-1' })] });
    for (const input of ['[[第1回 [社«»', '[[第1回 [社内]«»', '[[第1回 [社«»内] 勉強会]] ほか']) {
      const completed = await complete(sourcesFor(api), input);
      expect(completed?.options.map(([label]) => label)).toEqual(['第1回 [社内] 勉強会']);
    }
    expect(api.search).toHaveBeenLastCalledWith(expect.objectContaining({ q: '第1回 [社' }));
    const replaced = await complete(sourcesFor(api), '[[第1回 [社«»内] 勉強会]] ほか');
    expect(replaced?.pick('第1回 [社内] 勉強会')).toBe(
      '[第1回 \\[社内\\] 勉強会](/notes/n-1)«» ほか',
    );
  });

  it('[[ のない所、閉じたリンクのあとでは補完しない', async () => {
    const api = fakeApi({ found: [searchResult('設計メモ')] });
    const sources = sourcesFor(api);
    expect(await complete(sources, '[設«»')).toBeNull();
    expect(await complete(sources, '[[設計]] «»')).toBeNull();
    expect(await complete(sources, '[[設計]«»')).toBeNull();
    expect(api.search).not.toHaveBeenCalled();
    expect(api.notes.list).not.toHaveBeenCalled();
  });

  it('![[ のあとでは補完しない（選ぶと ! のあとのリンクが画像になるため）', async () => {
    const api = fakeApi({ found: [searchResult('設計メモ')] });
    expect(await complete(sourcesFor(api), '![[設«»')).toBeNull();
    expect(api.search).not.toHaveBeenCalled();
  });

  it('[[ の中の # もリンクの題として補完する', async () => {
    const api = fakeApi({ found: [searchResult('C# の設計')] });
    const completed = await complete(sourcesFor(api), '[[C# の«»');
    expect(api.search).toHaveBeenCalledWith({ q: 'C# の', limit: 20 });
    expect(completed?.options.map(([label]) => label)).toEqual(['C# の設計']);
  });

  it('ノートを取れなければ補完を出さない', async () => {
    const api = fakeApi();
    api.search.mockRejectedValue(new Error('通信できない'));
    api.notes.list.mockRejectedValue(new Error('通信できない'));
    const sources = sourcesFor(api);
    expect(await complete(sources, '[[設«»')).toBeNull();
    expect(await complete(sources, '[[«»')).toBeNull();
  });
});

describe('# でノートの通し番号を補完する', () => {
  const alice = note('設計メモ', { id: 'n-1', number: 12 });

  it('# だけなら新しい順の公開したノートを「#番号 題」で出し、選ぶと #番号 を入れる', async () => {
    const api = fakeApi({
      recent: [
        alice,
        note('下書きだけ', { published: false, number: 13 }),
        note('', { number: 7 }),
      ],
    });
    const completed = await complete(sourcesFor(api), '見て #«»');
    expect(api.notes.list).toHaveBeenCalledWith({ limit: 20 });
    expect(completed?.options).toEqual([
      ['#12 設計メモ', '佐藤 アリス'],
      ['#7 無題', '佐藤 アリス'],
    ]);
    expect(completed?.pick('#12 設計メモ')).toBe('見て #12«»');
  });

  it('# のあとに打った文字で検索し、# から打った文字までを #番号 に置き換える。空白を挟まない日本語の文の中でも出す', async () => {
    const api = fakeApi({ found: [searchResult('設計メモ', { number: 12 })] });
    const completed = await complete(sourcesFor(api), '詳しくは#設«»を参照');
    expect(api.search).toHaveBeenCalledWith({ q: '設', limit: 20 });
    expect(completed?.pick('#12 設計メモ')).toBe('詳しくは#12«»を参照');
  });

  it('番号として読まない所（英数字・&・#・/ のあと）、数字だけを打っている所、行の頭の # だけ（見出しを書いている）、全角の ＃ では補完しない', async () => {
    const api = fakeApi({ recent: [alice], found: [searchResult('設計メモ')] });
    const sources = sourcesFor(api);
    for (const input of [
      'C#«»',
      'C#de«»',
      '&#«»',
      '##«»',
      'a/#«»',
      '見て #12«»',
      '#«»',
      '＃de«»',
      '# 見出«»',
    ]) {
      expect(await complete(sources, input), input).toBeNull();
    }
    expect(api.search).not.toHaveBeenCalled();
    expect(api.notes.list).not.toHaveBeenCalled();
  });

  it('行の頭でも、# のあとに文字を打てば補完する（# のあとに空白がなければ見出しではない）', async () => {
    const api = fakeApi({ found: [searchResult('設計メモ', { number: 12 })] });
    const completed = await complete(sourcesFor(api), '#設«»');
    expect(completed?.pick('#12 設計メモ')).toBe('#12«»');
  });

  it('[[ の中の # は、[[ の補完だけを出す', async () => {
    const api = fakeApi({ found: [searchResult('C# の設計')] });
    const completed = await complete(sourcesFor(api), '[[見て #設«»');
    expect(completed?.options.map(([label]) => label)).toEqual(['C# の設計']);
  });
});

describe('コードの中では補完しない', () => {
  it('行の中のコード、コードブロックの中では補完しない', async () => {
    const api = fakeApi({ recent: [note('設計メモ')] });
    const sources = sourcesFor(api);
    for (const input of [
      '見て `[[設«»`',
      '```\n[[«»\n```',
      '```\n書きかけ [[設«»',
      '    [[設«»',
      '見て `#設«»`',
      '```\n見て #«»\n```',
    ]) {
      expect(await complete(sources, input), input).toBeNull();
    }
    expect(api.search).not.toHaveBeenCalled();
    expect(api.notes.list).not.toHaveBeenCalled();
  });

  it('コードを閉じたあとでは補完する', async () => {
    const api = fakeApi({ recent: [note('設計メモ')] });
    const sources = sourcesFor(api);
    expect(await complete(sources, '`code` [[«»')).not.toBeNull();
    expect(await complete(sources, '```\ncode\n```\n[[«»')).not.toBeNull();
  });
});
