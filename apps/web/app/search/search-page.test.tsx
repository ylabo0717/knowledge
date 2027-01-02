import { renderToReadableStream } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';
import ja from '../../messages/ja.json';

const nothing = {
  results: [],
  notes: [],
  drafts: [],
  books: [],
  pages: [],
  tags: [],
  authors: [],
  highlights: [],
  paraphrases: [],
  nextCursor: null,
};
type Query = {
  q?: string | undefined;
  match?: string | undefined;
  author?: string | undefined;
  tag?: string | undefined;
  aiGenerated?: 'hide' | undefined;
  cursor?: string | undefined;
};
/** 一致するノートが何もない API */
const search = vi.fn(async (_query: Query) => nothing);
const listNotes = vi.fn(async (_query: Query) => nothing);
const drafts = vi.fn(async () => nothing);
/** 1 件だけ一致した応答 */
const one = {
  ...nothing,
  results: [{ id: 'found' }],
  notes: [{ id: 'found' }],
} as unknown as typeof nothing;
const list = async () => nothing;
const api = {
  search,
  notes: { list: listNotes },
  me: { drafts },
  books: { list },
  manual: { list },
  tags: { list },
  authors: { list },
  users: { get: async () => ({ handle: 'bob', displayName: 'Bob', disabled: false }) },
};
vi.mock('server-only', () => ({}));
const settlesWithin = vi.hoisted(() => vi.fn<(work: Promise<unknown>) => Promise<boolean>>());
vi.mock('../../lib/settles-within', () => ({ settlesWithin }));
vi.mock('../../lib/api-server', async (original) => ({
  ...(await original<typeof import('../../lib/api-server')>()),
  serverApi: async () => api,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: Parameters<typeof wordsIn>[0]) => wordsIn(namespace),
  getLocale: async () => 'ja',
  getTimeZone: async () => 'Asia/Tokyo',
  getMessages: async () => ja,
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh() {} }),
}));

import SearchPage from './page';

beforeEach(() => {
  for (const read of [search, listNotes, drafts]) read.mockReset().mockResolvedValue(nothing);
  // 中身が終わるまで待つ
  settlesWithin.mockReset().mockImplementation((work) =>
    work.then(
      () => true,
      () => true,
    ),
  );
});

const page = (query: Record<string, string>) => (
  <WithMessages>
    <SearchPage searchParams={Promise.resolve(query)} />
  </WithMessages>
);

async function htmlOf(query: Record<string, string>) {
  const { prelude } = await prerender(page(query));
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

/** 「AI 生成を除く」の切り替えのリンク */
const toggle = (html: string) =>
  [...html.matchAll(/<a[^>]*>(?:(?!<\/a>).)*AI 生成を除く<\/a>/gs)].map(([link]) => link);

it.each([
  ['言葉の検索', { q: '設計', match: 'all' }, search],
  ['言葉なしで書いた人で絞った一覧', { q: '', author: 'bob' }, listNotes],
] as const)(
  '%s は、押すと先頭から AI 生成を除き、もう一度押すと戻る。検索し直しても除いたまま',
  async (_name, query, read) => {
    const [off] = toggle(await htmlOf({ ...query, cursor: 'c2' }));
    expect(off).toContain('aiGenerated=hide');
    expect(off).not.toContain('cursor=');
    expect(off).not.toContain('aria-current');
    expect(read.mock.lastCall?.[0].aiGenerated).toBeUndefined();
    read.mockClear();
    // 印のあるノートだけが一致する
    read.mockImplementation(async ({ q, aiGenerated }) =>
      aiGenerated || (q ?? '') !== query.q ? nothing : one,
    );
    const html = await htmlOf({ ...query, aiGenerated: 'hide' });
    const [on] = toggle(html);
    expect(on).not.toContain('aiGenerated=hide');
    expect(on).toContain('aria-current="true"');
    expect(read.mock.calls[0]?.[0].aiGenerated).toBe('hide');
    expect(html).toContain('<input type="hidden" name="aiGenerated" value="hide"/>');
    // 除いたから 0 件なのだと分かり、その場で戻せる
    expect(html).toContain('「AI 生成を除く」の絞り込みを外す');
  },
);

it('除いているときは、AI 生成かどうかで絞れない自分の下書きを混ぜない', async () => {
  await htmlOf({ q: '設計' });
  expect(drafts).toHaveBeenCalled();
  drafts.mockClear();
  await htmlOf({ q: '設計', aiGenerated: 'hide' });
  expect(drafts).not.toHaveBeenCalled();
});

it('長すぎる言葉の URL を開くと、API を呼ばずに短くするよう案内し、直らない「再読み込み」は出さない', async () => {
  const html = await htmlOf({ q: 'が'.repeat(201), match: 'hybrid' });
  expect(html).toContain('検索できるのは 200 文字までです。検索する言葉を短くしてください。');
  expect(html).not.toContain('再読み込み');
  expect(search).not.toHaveBeenCalled();
  expect(drafts).not.toHaveBeenCalled();
});

describe('0 件のときの「条件を 1 つ変えて検索」', () => {
  const heading = '条件を 1 つ変えて検索';
  /** 勧めたリンク先の検索の条件 */
  const suggested = (html: string) => {
    const [, block] = html.split(heading);
    const links = block?.match(/<ul aria-labelledby="search-retries".*?<\/ul>/s)?.[0] ?? '';
    return [...links.matchAll(/href="([^"]+)"/g)].map(([, href = '']) =>
      Object.fromEntries(new URL(href.replaceAll('&amp;', '&'), 'http://localhost').searchParams),
    );
  };

  it('助詞を除いても 0 件なら、除いた言葉を勧めず、欄も出さない（#533）', async () => {
    const html = await htmlOf({
      q: '有給の取り方',
      match: 'hybrid',
      target: 'withAttachments',
    });
    expect(html).toContain('一致するノートはありません。');
    expect(search.mock.calls.map(([query]) => query.q)).toEqual(['有給の取り方', '有給 取り方']);
    expect(html).not.toContain(heading);
  });

  it('変えると見つかる条件だけを勧める。確かめられなかった条件は勧めず、ほかの提案は残す', async () => {
    search.mockImplementation(async ({ q, author, tag }) => {
      if (author === undefined) throw new Error('一時的な失敗');
      return q === '有給 取り方' && tag === '人事' ? one : nothing;
    });
    const html = await htmlOf({ q: '有給の取り方', match: 'all', author: 'bob', tag: '人事' });
    expect(suggested(html)).toEqual([
      { q: '有給 取り方', match: 'all', author: 'bob', tag: '人事' },
    ]);
  });

  it('先頭のページが 0 件でも、続きのページで見つかる条件は勧める。続きも 0 件なら勧めない', async () => {
    const more = { ...nothing, nextCursor: 'c2' } as unknown as typeof nothing;
    search.mockImplementation(async ({ q, tag, cursor }) => {
      if (q === '有給の取り方' && tag === '人事') return nothing;
      if (cursor === undefined) return more;
      return tag === undefined ? nothing : one;
    });
    const html = await htmlOf({ q: '有給の取り方', match: 'all', tag: '人事' });
    expect(suggested(html)).toEqual([{ q: '有給 取り方', match: 'all', tag: '人事' }]);
  });

  it('候補を確かめる検索が終わらなくても、0 件の案内は先に出し、終わったら見つかる条件を足す', async () => {
    // 時間を待たずに、すぐには終わらないことにする（150ms の境目は skeleton-when-slow.test.tsx で確かめる）
    settlesWithin.mockResolvedValue(false);
    let finish = (_found: typeof nothing) => {};
    const probe = new Promise<typeof nothing>((resolve) => {
      finish = resolve;
    });
    search.mockImplementation(({ q }) => (q === '有給の取り方' ? Promise.resolve(nothing) : probe));
    const stream = await renderToReadableStream(
      page({ q: '有給の取り方', match: 'all', target: 'withAttachments' }),
    );
    const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
    let html = '';
    const readUntil = async (text: string) => {
      while (!html.includes(text)) {
        const { done, value } = await reader.read();
        if (done) throw new Error(`「${text}」が出ないまま終わった`);
        html += value;
      }
    };
    await readUntil('一致するノートはありません。');
    await readUntil('自分のノート');
    // 候補の場所に出す、読み込み中の形（rows）
    await readUntil('<div class="border-t border-t-border py-3">');
    expect(html).not.toContain(heading);
    finish(one);
    await readUntil(heading);
  });

  it('言葉なしで絞った一覧でも、外すと見つかる絞り込みだけを勧める', async () => {
    listNotes.mockImplementation(async ({ author }) => (author === 'bob' ? one : nothing));
    listNotes.mockResolvedValueOnce(nothing);
    const html = await htmlOf({ q: '', author: 'bob', tag: '人事' });
    expect(suggested(html)).toEqual([expect.objectContaining({ author: 'bob' })]);
    expect(suggested(html)[0]).not.toHaveProperty('tag');
    expect(search).not.toHaveBeenCalled();
  });

  it('1 語を外すと見つかる検索を、外した語と件数とともに勧める。後ろの語を外すものから 3 件まで', async () => {
    search.mockImplementation(async ({ q }) => (/^\S+ \S+ \S+$/.test(q ?? '') ? one : nothing));
    const html = await htmlOf({ q: '経費 精算　締め切り いつ', match: 'all', tag: '人事' });
    expect(suggested(html)).toEqual(
      ['経費 精算 締め切り', '経費 精算 いつ', '経費 締め切り いつ'].map((q) => ({
        q,
        match: 'all',
        tag: '人事',
      })),
    );
    expect(html).toContain('「いつ」を外して「経費 精算 締め切り」で検索（ノート 1 件）');
  });

  it('1 語を外した検索が 1 件でも見つかれば、それだけを勧め、1 語だけの検索は確かめない', async () => {
    search.mockImplementation(async ({ q }) =>
      q === '経費 精算' || !q?.includes(' ') ? one : nothing,
    );
    const html = await htmlOf({ q: '経費 精算 いつ', match: 'all' });
    expect(suggested(html).map(({ q }) => q)).toEqual(['経費 精算']);
    expect(search.mock.calls.map(([{ q }]) => q)).not.toContain('経費');
  });

  it('1 語を外しても 0 件なら、1 語だけで見つかる検索を勧める。確かめられなかったものは勧めない', async () => {
    search.mockImplementation(async ({ q }) => {
      if (q === '精算') throw new Error('一時的な失敗');
      return q?.includes(' ') ? nothing : one;
    });
    const html = await htmlOf({ q: '経費 精算 いつ', match: 'hybrid', target: 'withAttachments' });
    expect(suggested(html).map(({ q }) => q)).toEqual(['経費', 'いつ']);
    expect(html).toContain('「経費」だけで検索（ノート 1 件）');
  });

  it('探した言葉を題に入れて、ノートを書き始められる。同じ題の自分の下書きが出ていれば出さない', async () => {
    const write = 'href="/notes/new?title=C%2B%2B+%26+%E8%A8%AD%E8%A8%88"';
    const q = 'C++ & 設計';
    expect(await htmlOf({ q })).toContain(write);
    // 濁点が分かれた文字は、検索と同じくまとめて数えないと、題の上限を超えて空の題で開く
    expect(await htmlOf({ q: 'か\u3099'.repeat(150) })).toContain(
      `title=${encodeURIComponent('が'.repeat(150))}"`,
    );
    expect(await htmlOf({ q: '', author: 'bob' })).not.toContain('/notes/new');
    drafts.mockResolvedValue({
      ...nothing,
      drafts: [{ id: 'd', title: q, excerpt: '', tags: [], updatedAt: '2027-01-01T00:00:00Z' }],
    } as unknown as typeof nothing);
    expect(await htmlOf({ q })).not.toContain(write);
  });

  it.each([
    ['か\u3099', 'が'],
    ['が', 'か\u3099'],
  ])(
    '濁点の分かれ方が違っても、同じ題の下書きが出ていれば書き始めるリンクを出さない',
    async (q, title) => {
      drafts.mockResolvedValue({
        ...nothing,
        drafts: [{ id: 'd', title, excerpt: '', tags: [], updatedAt: '2027-01-01T00:00:00Z' }],
      } as unknown as typeof nothing);
      expect(await htmlOf({ q })).not.toContain('/notes/new?title=');
    },
  );

  it('まだ 0 件と決まっていない（続きのページがある）ときは、ほかの条件を確かめない', async () => {
    search.mockResolvedValue({ ...nothing, nextCursor: 'c2' } as unknown as typeof nothing);
    await htmlOf({ q: '有給の取り方', match: 'all' });
    expect(search).toHaveBeenCalledTimes(1);
  });
});
