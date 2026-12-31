import { NOTE_TITLE_MAX_LENGTH } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import type { AuthorCount, BookSummary, DraftItem, Note, SearchResult, TagCount } from './api';
import {
  loadSuggestions,
  matchingTags,
  newNoteTitle,
  readableRecent,
  retryAfterFailure,
  type Suggestions,
  suggestionLoader,
} from './header-search';
import type { ReadPosition } from './reading-marks';

const tag = (name: string, count: number): TagCount => ({ name, count });

describe('matchingTags', () => {
  const tags = [tag('CSV', 5), tag('測定', 3), tag('csv-export', 2), tag('GitHub Copilot', 1)];

  it('入力を含むタグを、一覧の並び（数の多い順）のまま limit 件まで返す', () => {
    expect(matchingTags(tags, 'csv', 5)).toEqual([tag('CSV', 5), tag('csv-export', 2)]);
    expect(matchingTags(tags, 'csv', 1)).toEqual([tag('CSV', 5)]);
  });

  it('タグの表記と同じく、全角と半角、英字の大文字と小文字を区別しない。前後の空白は除き、先頭の # も除く', () => {
    expect(matchingTags(tags, ' ＣＳＶ ', 5).map((t) => t.name)).toEqual(['CSV', 'csv-export']);
    expect(matchingTags(tags, 'github  cop', 5).map((t) => t.name)).toEqual(['GitHub Copilot']);
    expect(matchingTags(tags, '＃測定', 5).map((t) => t.name)).toEqual(['測定']);
  });

  it('何も含まなければ空', () => {
    expect(matchingTags(tags, '設計', 5)).toEqual([]);
  });

  it('# だけなら、探す文字がないので空（すべてのタグを出さない）', () => {
    expect(matchingTags(tags, '#', 5)).toEqual([]);
    expect(matchingTags(tags, ' ＃ ', 5)).toEqual([]);
  });
});

const note = (id: string): SearchResult => ({ id, title: id }) as SearchResult;
/** 検索の応答。hasIdentifierTerms は q に、頭か終わりが識別子の語があるか（API が決める） */
const page = (
  results: SearchResult[],
  hasIdentifierTerms = false,
  highlights = ['csv'],
  nextCursor: string | null = null,
) => ({ results, hasIdentifierTerms, highlights, nextCursor });
const author = (handle: string): AuthorCount =>
  ({ id: handle, handle, displayName: handle, disabled: false, count: 1 }) as AuthorCount;

describe('loadSuggestions', () => {
  it('記事・タグ・人の候補を並べて読み、それぞれ limit 件までにする。記事と人は API に件数を渡す', async () => {
    const asked: string[] = [];
    const suggestions = await loadSuggestions(
      {
        search: async (q, match, limit) => {
          asked.push(`search ${q} ${match} ${limit}`);
          return page([note('n-1')]);
        },
        drafts: async () => [],
        tags: async () => [tag('csv', 2), tag('csv-a', 1), tag('csv-b', 1)],
        books: async () => ({ books: [], nextCursor: null }),
        authors: async (q, limit) => {
          asked.push(`authors ${q} ${limit}`);
          return [author('sato-m')];
        },
      },
      'csv',
      2,
    );
    expect(asked).toEqual(['search csv partial 2', 'authors csv 2']);
    expect(suggestions).toEqual({
      q: 'csv',
      notes: {
        kind: 'shown',
        items: [note('n-1')],
        numbered: false,
        hasMore: false,
        otherNumbers: null,
        highlights: ['csv'],
      },
      drafts: { kind: 'shown', items: [] },
      tags: { kind: 'shown', items: [tag('csv', 2), tag('csv-a', 1)] },
      books: { kind: 'shown', items: [], hasMore: false },
      authors: { kind: 'shown', items: [author('sato-m')] },
    });
  });

  it('自分の下書きも記事と同じ一致のしかたで探し、記事の候補に出ているノートは除く。読めなければ下書きだけを failed にする', async () => {
    const asked: string[] = [];
    const draft = (id: string) => ({ id, title: id }) as DraftItem;
    const sources = {
      search: async () => page([note('n-1')]),
      drafts: async (q: string, match: string, limit: number) => {
        asked.push(`${q} ${match} ${limit}`);
        return [draft('n-1'), draft('n-2')];
      },
      tags: async () => [],
      books: async () => ({ books: [], nextCursor: null }),
      authors: async () => [],
    };
    expect((await loadSuggestions(sources, 'csv', 5)).drafts).toEqual({
      kind: 'shown',
      items: [draft('n-2')],
    });
    await loadSuggestions(sources, 'a b c d e f g h i', 5);
    expect(asked).toEqual(['csv partial 5', 'a b c d e f g h i literal 5']);
    const failed = await loadSuggestions(
      { ...sources, drafts: async () => Promise.reject(new Error('届かない')) },
      'csv',
      5,
    );
    expect(failed.drafts).toEqual({ kind: 'failed' });
    expect(failed.notes).toMatchObject({ kind: 'shown', items: [note('n-1')] });
  });

  it('本もノートの候補と同じ一致のしかたと件数で探す', async () => {
    const asked: string[] = [];
    const sources = {
      search: async () => page([]),
      drafts: async () => [],
      tags: async () => [],
      authors: async () => [],
      books: async (q: string, match: string, limit: number) => {
        asked.push(`${q} ${match} ${limit}`);
        return { books: [{ id: 'b-1' } as BookSummary], nextCursor: null };
      },
    };
    expect((await loadSuggestions(sources, 'csv', 5)).books).toEqual({
      kind: 'shown',
      items: [{ id: 'b-1' }],
      hasMore: false,
    });
    await loadSuggestions(sources, 'a b c d e f g h i', 5);
    expect(asked).toEqual(['csv partial 5', 'a b c d e f g h i literal 5']);
  });

  it('記事は語ごとに番号の途中にも一致させて探し、すべての語で探せる語の数を超えたら、断られないよう連続一致で探す', async () => {
    const asked: string[] = [];
    const sources = {
      search: async (_q: string, match: string) => {
        asked.push(match);
        return page([]);
      },
      drafts: async () => [],
      tags: async () => [],
      books: async () => ({ books: [], nextCursor: null }),
      authors: async () => [],
    };
    await loadSuggestions(sources, 'CSV 匿名化', 5);
    await loadSuggestions(sources, 'a b c d e f g h', 5);
    await loadSuggestions(sources, 'a b c d e f g h i', 5);
    // 濁点を別に入力した「が」は、直前の「が」と同じ語。
    await loadSuggestions(sources, 'a b c d e f g が か\u3099', 5);
    expect(asked).toEqual(['partial', 'partial', 'literal', 'partial']);
  });

  it.each(['ERR_42', 'ERR_42 復旧'])(
    '%s のように識別子の語があれば、すべての語（識別子全体で照合する）でも探し、番号が一致する記事を先に、ほかは「ほかの番号」に分ける（埋め込みを作るおすすめは呼ばない）',
    async (typed) => {
      const asked: string[] = [];
      const suggestions = await loadSuggestions(
        {
          search: async (q, match, limit) => {
            asked.push(`search ${q} ${match} ${limit}`);
            return match === 'all'
              ? page([note('A')], true, ['ERR_42 全体'])
              : page([note('B'), note('A'), note('C')], true, ['ERR_42']);
          },
          drafts: async () => [],
          tags: async () => [],
          books: async () => ({ books: [], nextCursor: null }),
          authors: async () => [],
        },
        typed,
        5,
      );
      expect(asked).toEqual([`search ${typed} partial 5`, `search ${typed} all 5`]);
      expect(suggestions.notes).toEqual({
        kind: 'shown',
        items: [note('A')],
        numbered: true,
        hasMore: false,
        otherNumbers: [note('B'), note('C')],
        highlights: ['ERR_42 全体'],
      });
    },
  );

  it('番号が一致する記事が候補の数より多ければ、ほかの番号の記事は分けない（並びの違いで、番号が一致する記事をほかの番号に入れない）', async () => {
    const suggestions = await loadSuggestions(
      {
        search: async (_q, match) =>
          match === 'all'
            ? page([note('Y1'), note('Y2')], true, ['ERR_42 全体'], 'next')
            : page([note('X'), note('Y1')], true, ['ERR_42']),
        drafts: async () => [],
        tags: async () => [],
        books: async () => ({ books: [], nextCursor: null }),
        authors: async () => [],
      },
      'ERR_42',
      2,
    );
    expect(suggestions.notes).toEqual({
      kind: 'shown',
      items: [note('Y1'), note('Y2')],
      // 分けられなくても番号で探したので、記事には抜粋と印を添える
      numbered: true,
      hasMore: true,
      otherNumbers: null,
      highlights: ['ERR_42 全体'],
    });
  });

  it.each([
    ['識別子の語がなければ', 'CSV 手順', false, 'partial'],
    ['語が多すぎて連続一致で探したら', 'ERR_42 b c d e f g h i', true, 'literal'],
  ])('%s、分けるために探し直さない', async (_when, typed, hasIdentifierTerms, match) => {
    const asked: string[] = [];
    const suggestions = await loadSuggestions(
      {
        search: async (_q, by) => {
          asked.push(by);
          return page([note('A')], hasIdentifierTerms);
        },
        drafts: async () => [],
        tags: async () => [],
        books: async () => ({ books: [], nextCursor: null }),
        authors: async () => [],
      },
      typed,
      5,
    );
    expect(asked).toEqual([match]);
    expect(suggestions.notes).toMatchObject({ items: [note('A')], otherNumbers: null });
  });

  it('番号が一致する記事を読めなければ、記事の候補を failed にする（番号が違う記事を同じ番号の結果に見せない）', async () => {
    const suggestions = await loadSuggestions(
      {
        search: async (_q, match) => {
          if (match === 'all') throw new Error('落ちた');
          return page([note('B')], true);
        },
        drafts: async () => [],
        tags: async () => [],
        books: async () => ({ books: [], nextCursor: null }),
        authors: async () => [],
      },
      'ERR_42',
      5,
    );
    expect(suggestions.notes).toEqual({ kind: 'failed' });
  });

  it('読めなかったものだけを failed にし、ほかの候補は出す', async () => {
    const suggestions = await loadSuggestions(
      {
        search: async () => {
          throw new Error('落ちた');
        },
        drafts: async () => [],
        tags: async () => {
          throw new Error('落ちた');
        },
        books: async () => ({ books: [], nextCursor: null }),
        authors: async () => [author('sato-m')],
      },
      'sato',
      5,
    );
    expect(suggestions).toEqual({
      q: 'sato',
      notes: { kind: 'failed' },
      drafts: { kind: 'shown', items: [] },
      books: { kind: 'shown', items: [], hasMore: false },
      tags: { kind: 'failed' },
      authors: { kind: 'shown', items: [author('sato-m')] },
    });
  });
});

describe('retryAfterFailure', () => {
  it('成功した結果は覚えて読み直さず、失敗したら次に呼んだときに読み直す', async () => {
    let calls = 0;
    const read = retryAfterFailure(async () => {
      calls += 1;
      if (calls === 1) throw new Error('落ちた');
      return calls;
    });
    await expect(read()).rejects.toThrow('落ちた');
    expect(await read()).toBe(2);
    expect(await read()).toBe(2);
    expect(calls).toBe(2);
  });
});

/** テストが手で進めるタイマー */
function manualTimers() {
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  return {
    setTimeout: (run: () => void, ms: number) => {
      const id = nextId++;
      pending.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (id: number) => {
      pending.delete(id);
    },
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...pending].sort(([, a], [, b]) => a.at - b.at)) {
        if (timer.at > now) continue;
        pending.delete(id);
        timer.run();
      }
    },
  };
}

/** 呼ばれた順に、テストが決めたときに返す読み込み */
function deferredLoads() {
  const calls: { q: string; resolve: (s: Suggestions) => void; reject: () => void }[] = [];
  const load = (q: string) =>
    new Promise<Suggestions>((resolve, reject) =>
      calls.push({ q, resolve, reject: () => reject(new Error('落ちた')) }),
    );
  const answer = (q: string): Suggestions => ({
    q,
    notes: {
      kind: 'shown',
      items: [],
      numbered: false,
      hasMore: false,
      otherNumbers: null,
      highlights: [],
    },
    drafts: { kind: 'shown', items: [] },
    books: { kind: 'shown', items: [], hasMore: false },
    tags: { kind: 'shown', items: [] },
    authors: { kind: 'shown', items: [] },
  });
  return { calls, load, answer };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('suggestionLoader', () => {
  it('入力が delay ミリ秒止まってから読む。止まる前に打ち直せば、最後の文字だけを読む', async () => {
    const timers = manualTimers();
    const loads = deferredLoads();
    const shown: (string | null)[] = [];
    const loader = suggestionLoader(loads.load, (s) => shown.push(s?.q ?? null), 200, timers);
    loader.typed('s', false);
    timers.advance(100);
    loader.typed('sa', false);
    timers.advance(199);
    expect(loads.calls).toEqual([]);
    timers.advance(1);
    expect(loads.calls.map((c) => c.q)).toEqual(['sa']);
    loads.calls[0]?.resolve(loads.answer('sa'));
    await settle();
    expect(shown).toEqual(['sa']);
  });

  it('変換中の文字では読まない。変換が終わって同じ文字が composing なしで届いたら読む', () => {
    const timers = manualTimers();
    const loads = deferredLoads();
    const loader = suggestionLoader(loads.load, () => {}, 200, timers);
    loader.typed('さとう', true);
    timers.advance(1000);
    expect(loads.calls).toEqual([]);
    loader.typed('佐藤', false);
    timers.advance(200);
    expect(loads.calls.map((c) => c.q)).toEqual(['佐藤']);
  });

  it('前後の空白は除いて読み、空になったら読まずに null を出す', () => {
    const timers = manualTimers();
    const loads = deferredLoads();
    const shown: (string | null)[] = [];
    const loader = suggestionLoader(loads.load, (s) => shown.push(s?.q ?? null), 200, timers);
    loader.typed(' 佐藤 ', false);
    timers.advance(200);
    loader.typed('  ', false);
    timers.advance(200);
    expect(loads.calls.map((c) => c.q)).toEqual(['佐藤']);
    expect(shown).toEqual([null]);
  });

  it('あとから読み始めたものがあれば、先に読み始めたものの応答は遅れて届いても捨てる', async () => {
    const timers = manualTimers();
    const loads = deferredLoads();
    const shown: (string | null)[] = [];
    const loader = suggestionLoader(loads.load, (s) => shown.push(s?.q ?? null), 200, timers);
    loader.typed('sa', false);
    timers.advance(200);
    loader.typed('sato', false);
    timers.advance(200);
    const [older, newer] = loads.calls;
    newer?.resolve(loads.answer('sato'));
    await settle();
    older?.resolve(loads.answer('sa'));
    await settle();
    expect(shown).toEqual(['sato']);
  });

  it('打ち直して空にしたあとに届いた応答も捨てる。止めたあとも出さない', async () => {
    const timers = manualTimers();
    const loads = deferredLoads();
    const shown: (string | null)[] = [];
    const loader = suggestionLoader(loads.load, (s) => shown.push(s?.q ?? null), 200, timers);
    loader.typed('sa', false);
    timers.advance(200);
    loader.typed('', false);
    loads.calls[0]?.resolve(loads.answer('sa'));
    await settle();
    loader.typed('sato', false);
    timers.advance(200);
    loader.stop();
    loads.calls[1]?.resolve(loads.answer('sato'));
    await settle();
    expect(shown).toEqual([null]);
    expect(loads.calls.map((c) => c.q)).toEqual(['sa', 'sato']);
  });

  it('読み込みそのものが失敗しても、何も出さずに次の入力を待つ', async () => {
    const timers = manualTimers();
    const loads = deferredLoads();
    const shown: (string | null)[] = [];
    const loader = suggestionLoader(loads.load, (s) => shown.push(s?.q ?? null), 200, timers);
    loader.typed('sa', false);
    timers.advance(200);
    loads.calls[0]?.reject();
    await settle();
    expect(shown).toEqual([]);
  });
});

const read = (noteId: string, at: number): ReadPosition => ({
  noteId,
  revision: 1,
  heading: null,
  at,
});

describe('readableRecent', () => {
  const unreadable = () => new ORPCError('NOT_FOUND', { status: 404 });
  /** 新しい順の n-1〜n-<count> を、fail が決めたものだけ失敗させて取り直す */
  async function recent(count: number, limit: number, fail: (id: string) => Error | null) {
    const asked: string[] = [];
    const notes = await readableRecent(
      Array.from({ length: count }, (_, i) => read(`n-${i + 1}`, count - i)),
      async (id) => {
        asked.push(id);
        const error = fail(id);
        if (error !== null) throw error;
        return { id } as Note;
      },
      limit,
    );
    return { asked, ids: notes.map((n) => n.id) };
  }

  it('読んだ新しい順に limit 件を読む人の権限で取り直し、同じ順に返す', async () => {
    expect(await recent(3, 2, () => null)).toEqual({ asked: ['n-1', 'n-2'], ids: ['n-1', 'n-2'] });
  });

  it('読めなくなったノートが続いても、その前に読んだノートを limit 件まで返す', async () => {
    const gone = (ids: string[]) => (id: string) => (ids.includes(id) ? unreadable() : null);
    expect((await recent(9, 3, gone(['n-1', 'n-2', 'n-3', 'n-5']))).ids).toEqual([
      'n-4',
      'n-6',
      'n-7',
    ]);
    expect((await recent(4, 3, gone(['n-1', 'n-2', 'n-3']))).ids).toEqual(['n-4']);
    expect((await recent(2, 3, gone(['n-1', 'n-2']))).ids).toEqual([]);
  });

  it('読めるかを確かめられなければ（API の不調）、そのノートを除き、先の記録まで確かめに行かない', async () => {
    const down = (id: string) => (id === 'n-2' ? new Error('届かない') : null);
    expect(await recent(9, 2, down)).toEqual({ asked: ['n-1', 'n-2'], ids: ['n-1'] });
  });
});

describe('newNoteTitle（「…」を書くの題）', () => {
  const found = (over: Partial<Suggestions> = {}): Suggestions => ({
    q: '週報',
    notes: {
      kind: 'shown',
      items: [],
      numbered: false,
      hasMore: false,
      otherNumbers: null,
      highlights: [],
    },
    drafts: { kind: 'shown', items: [] },
    books: { kind: 'shown', items: [], hasMore: false },
    tags: { kind: 'shown', items: [] },
    authors: { kind: 'shown', items: [] },
    ...over,
  });
  const notes = (items: SearchResult[], otherNumbers: SearchResult[] | null = null) => ({
    notes: {
      kind: 'shown' as const,
      items,
      numbered: false,
      hasMore: false,
      otherNumbers,
      highlights: [],
    },
  });
  const draft = (title: string) => ({ id: title, title }) as DraftItem;

  it('入力と同じ題のノートが候補になければ、入力した文字', () => {
    expect(newNoteTitle(found())).toBe('週報');
    expect(newNoteTitle(found(notes([note('週報の書き方')])))).toBe('週報');
  });

  it('同じ題の記事か自分の下書きが候補にあれば、それを開けばよいので null', () => {
    expect(newNoteTitle(found(notes([note('週報の書き方'), note('週報')])))).toBeNull();
    expect(newNoteTitle(found(notes([], [note('週報')])))).toBeNull();
    expect(newNoteTitle(found({ drafts: { kind: 'shown', items: [draft(' 週報 ')] } }))).toBeNull();
  });

  it('候補を読み込めなくても書ける', () => {
    expect(newNoteTitle(found({ notes: { kind: 'failed' }, drafts: { kind: 'failed' } }))).toBe(
      '週報',
    );
  });

  it('題の上限より長ければ、題に入れられないので null', () => {
    expect(newNoteTitle(found({ q: 'あ'.repeat(NOTE_TITLE_MAX_LENGTH) }))).not.toBeNull();
    expect(newNoteTitle(found({ q: 'あ'.repeat(NOTE_TITLE_MAX_LENGTH + 1) }))).toBeNull();
  });
});
