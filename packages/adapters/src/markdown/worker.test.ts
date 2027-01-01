import type { MentionTarget, NoteLinkRef, RenderResolvers } from '@knowledge/core';
import { afterAll, describe, expect, it } from 'vitest';
import { ManualTimers } from '../testing/manual-timers.js';
import { WorkerMarkdownRenderer } from './worker.js';

/** 内部リンクも @ユーザー名 もない本文の変換に渡す。ノートも人も探しに行かないので、呼ばれたら失敗する */
const noLinks: RenderResolvers = {
  requestedBy: 'u1',
  links: async () => {
    throw new Error('内部リンクのない本文では、ノート ID を探さない');
  },
  mentions: async () => {
    throw new Error('@ユーザー名 のない本文では、人を探さない');
  },
  files: async () => {
    throw new Error('ファイルの URL のない本文では、ファイルを探さない');
  },
};

/** 題と #番号（キーは「#12」）は targets にあればその ID に、ID は targets の値にあればその ID に解決する resolve */
const resolveFrom = (
  targets: Record<string, string>,
  asked: NoteLinkRef[][] = [],
): RenderResolvers => ({
  ...noLinks,
  links: async (refs) => {
    asked.push(refs);
    const ids = new Set(Object.values(targets));
    return refs.map((ref) => ({
      ...ref,
      targetId:
        ref.kind === 'title'
          ? (targets[ref.title] ?? null)
          : ref.kind === 'number'
            ? (targets[`#${ref.number}`] ?? null)
            : ids.has(ref.id)
              ? ref.id
              : null,
    }));
  },
});

/** 変換の代わりに、本文が BLOCK なら止められるまで返さないスレッド */
const blockingWorker = new URL('../testing/blocking-worker.ts', import.meta.url);

describe('WorkerMarkdownRenderer', () => {
  // 時間の上限は鳴らさない（変換の速さに左右されないよう、時間切れは下の別の組で確かめる）
  const renderer = new WorkerMarkdownRenderer({ threads: 2, timers: new ManualTimers() });
  afterAll(() => renderer.close());

  it('本文を HTML にし、見出しと書き出しの抜粋を取り出す', async () => {
    expect(await renderer.render('# 手順\n\n本文', noLinks)).toEqual({
      html: expect.stringContaining('<h1 id="手順">手順<a href="#手順"'),
      links: [],
      headings: [{ depth: 1, text: '手順', anchor: '手順', offset: 0 }],
      excerpt: '本文',
      linkContexts: new Map(),
      mentions: [],
    });
  });

  it('HTML が大きくなりすぎる本文は変換しきれなかったと null を返し、同じスレッドで次の本文を変換できる', async () => {
    const one = new WorkerMarkdownRenderer({ threads: 1, timers: new ManualTimers() });
    try {
      const url = `https://example.com/${'a'.repeat(100_000)}`;
      expect(await one.render(`[a]: ${url}\n\n${'[a] '.repeat(400)}`, noLinks)).toBeNull();
      expect((await one.render('本文', noLinks))?.html).toBe('<p>本文</p>');
    } finally {
      await one.close();
    }
  });

  it('idPrefix を渡すと、HTML の id とページの中のリンクの前に付ける', async () => {
    const rendered = await renderer.render('# 手順', noLinks, { idPrefix: 'c1-' });
    expect(rendered?.html).toContain('<h1 id="c1-手順">手順<a href="#c1-手順"');
  });

  it('本文に書いたファイルの ID を 1 回だけ尋ね、縦横の分かった画像に縦横と遅延読み込みを書き、画像でないファイルを埋め込みの印にする', async () => {
    const [known, unknown, pdf] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const asked: string[][] = [];
    const rendered = await renderer.render(
      `![a](/files/${known}/a.png) ![b](/files/${unknown}/b.png) ![c](/files/${known}/a.png)\n\n![d](/files/${pdf}/d.pdf)`,
      {
        ...noLinks,
        files: async (ids) => {
          asked.push(ids);
          return [
            {
              attachmentId: known,
              kind: 'image',
              imageSize: { width: 640, height: 480 },
              smallWidth: null,
            },
            { attachmentId: pdf, kind: 'file', imageSize: null, smallWidth: null },
          ];
        },
      },
    );
    expect(asked).toEqual([[known, unknown, pdf]]);
    const sized = (alt: string) =>
      `<img src="/files/${known}/a.png" alt="${alt}" width="640" height="480" loading="lazy">`;
    expect(rendered?.html).toBe(
      `<p>${sized('a')} <img src="/files/${unknown}/b.png" alt="b"> ${sized('c')}</p>\n` +
        `<p class="file-embed-slot"><a href="/files/${pdf}/d.pdf">d</a></p>`,
    );
  });

  it('リンク先の ID ごとに、本文で最初に出てくるリンクのまわり（節の見出しと一文）を返す', async () => {
    const rendered = await renderer.render(
      '## 手順\n\nまず [[設計]] を読む。次に進む。',
      resolveFrom({ 設計: 'n1' }),
    );
    expect(rendered?.linkContexts).toEqual(
      new Map([
        ['n1', { heading: { text: '手順', anchor: '手順' }, sentence: 'まず 設計 を読む。' }],
      ]),
    );
  });

  it('[[タイトル]] は、resolve で見つかったノート ID へのリンクにし、見つからなければ未作成のノートへのリンクにする', async () => {
    const asked: NoteLinkRef[][] = [];
    const rendered = await renderer.render(
      '[[設計]] と [[未作成]] と [[設計]]',
      resolveFrom({ 設計: 'n1' }, asked),
    );
    expect(asked).toEqual([
      [
        { kind: 'title', title: '設計' },
        { kind: 'title', title: '未作成' },
      ],
    ]);
    expect(rendered?.html).toBe(
      '<p><a href="/notes/n1" class="wikilink wikilink-title">設計</a><span class="link-preview-slot" data-note-id="n1" data-label="設計"></span> と ' +
        '<a href="/notes/new?title=%E6%9C%AA%E4%BD%9C%E6%88%90" class="wikilink wikilink-missing">未作成</a> と ' +
        '<a href="/notes/n1" class="wikilink wikilink-title">設計</a><span class="link-preview-slot" data-note-id="n1" data-label="設計"></span></p>',
    );
    expect(rendered?.links).toEqual([
      { kind: 'title', title: '設計', targetId: 'n1' },
      { kind: 'title', title: '未作成', targetId: null },
    ]);
  });

  it('#番号 は、resolve で見つかったノート ID へのリンクにし、見つからなければ書いたままの文字にする', async () => {
    const rendered = await renderer.render('#12 と #99', resolveFrom({ '#12': 'n1' }));
    expect(rendered?.html).toBe(
      '<p><a href="/notes/n1" class="wikilink">#12</a><span class="link-preview-slot" data-note-id="n1" data-label="#12"></span> と #99</p>',
    );
    expect(rendered?.links).toEqual([
      { kind: 'number', number: 12, targetId: 'n1' },
      { kind: 'number', number: 99, targetId: null },
    ]);
  });

  it('ノートの URL へのリンクは、resolve が決めた ID をリンク先にする。決まらなくても HTML は書いたままのリンク', async () => {
    const colleague = '0190c3a2-1111-7000-8000-00000000000a';
    const unreadable = '0190c3a2-1111-7000-8000-00000000000b';
    const rendered = await renderer.render(
      `[環境構築](/notes/${colleague}) と [[環境構築]] と [見えない](/notes/${unreadable})`,
      resolveFrom({ 環境構築: 'n-mine', x: colleague }),
    );
    expect(rendered?.html).toBe(
      `<p><a href="/notes/${colleague}">環境構築</a><span class="link-preview-slot" data-note-id="${colleague}" data-label="環境構築"></span> と ` +
        `<a href="/notes/n-mine" class="wikilink wikilink-title">環境構築</a><span class="link-preview-slot" data-note-id="n-mine" data-label="環境構築"></span> と ` +
        `<a href="/notes/${unreadable}">見えない</a><span class="link-preview-slot" data-note-id="${unreadable}" data-label="見えない"></span></p>`,
    );
    expect(rendered?.links).toEqual([
      { kind: 'title', title: '環境構築', targetId: 'n-mine' },
      { kind: 'id', id: colleague, targetId: colleague },
      { kind: 'id', id: unreadable, targetId: null },
    ]);
  });

  it('@ユーザー名 は、mentions で見つかった人へのリンクにし、呼んだ人と一文を返す。見つからなければ書いたままの文字にする', async () => {
    const asked: string[][] = [];
    const people: MentionTarget[] = [{ userId: 'u-1', handle: 'yamada', displayName: '山田' }];
    const rendered = await renderer.render('`@code` と @Yamada に聞く。@nobody にも。', {
      ...noLinks,
      mentions: async (handles) => {
        asked.push(handles);
        return people;
      },
    });
    // 解析せずに探すので、コードの中の名前も尋ねる。本文に出てくる名前を 1 回で尋ねる
    expect(asked).toEqual([['code', 'yamada', 'nobody']]);
    expect(rendered?.html).toBe(
      '<p><code>@code</code> と <a href="/users/yamada" class="mention">@Yamada</a> に聞く。@nobody にも。</p>',
    );
    expect(rendered?.mentions).toEqual([{ userId: 'u-1', sentence: '@code と @Yamada に聞く。' }]);
    expect(rendered?.links).toEqual([]);
  });

  it('リンクに返すのは本文に出るものだけで、コードの中の内部リンクは含めない', async () => {
    const id = '0190c3a2-1111-7000-8000-00000000000a';
    const rendered = await renderer.render(
      `\`[[コード]]\` と \`[x](/notes/${id})\` と [[設計]]`,
      resolveFrom({ コード: 'n1', 設計: 'n2', x: id }),
    );
    expect(rendered?.links).toEqual([{ kind: 'title', title: '設計', targetId: 'n2' }]);
  });
});

describe('WorkerMarkdownRenderer の上限', () => {
  // 上限を超えた本文を断り、次へ進むことは worker.oracle.test.ts で確かめる
  const other = { ...noLinks, requestedBy: 'u2' };

  it('本文の段落と、そのまま画面に出る所を返す。変換しきれなければ null を返し、同じスレッドで次を読める', async () => {
    const one = new WorkerMarkdownRenderer({ threads: 1, timers: new ManualTimers() });
    try {
      expect(await one.textBlocks('# 手順\n\n本文**強調**', 'u1')).toEqual({
        blocks: [{ heading: '手順', range: { start: 6, end: 14 }, plain: [{ start: 6, end: 8 }] }],
        shown: ['手順', { start: 6, end: 8 }, '強調'],
      });
      const url = `https://example.com/${'a'.repeat(100_000)}`;
      const heavy = `[a]: ${url}\n\n# ${'[a] '.repeat(400)}\n\n本文`;
      expect(await one.textBlocks(heavy, 'u1')).toBeNull();
      expect(await one.textBlocks('本文', 'u1')).not.toBeNull();
    } finally {
      await one.close();
    }
  });

  it('変換が終わらないあいだも、イベントループとほかの本文の変換は待たずに進む', async () => {
    const timers = new ManualTimers();
    const renderer = new WorkerMarkdownRenderer({
      timeoutMs: 1000,
      threads: 2,
      timers,
      workerUrl: blockingWorker,
    });
    try {
      let heavyDone = false;
      const heavy = renderer.render('BLOCK', noLinks).then((r) => {
        heavyDone = true;
        return r;
      });
      await timers.armed();
      // 止まっているのは変換のスレッドだけで、もう 1 本のスレッドの変換が返る
      expect(await renderer.render('本文', other)).toMatchObject({ links: [] });
      expect(heavyDone).toBe(false);
      timers.advance(1000);
      expect(await heavy).toBeNull();
    } finally {
      await renderer.close();
    }
  });

  it('3 本のスレッドなら、1 人の変換が終わらなくても、同じ人の 2 つ目の変換は待たずに進む', async () => {
    const timers = new ManualTimers();
    const renderer = new WorkerMarkdownRenderer({
      timeoutMs: 1000,
      threads: 3,
      timers,
      workerUrl: blockingWorker,
    });
    try {
      const heavy = renderer.render('BLOCK', noLinks);
      await timers.armed();
      expect(await renderer.render('本文', noLinks)).toMatchObject({ links: [] });
      timers.advance(1000);
      expect(await heavy).toBeNull();
    } finally {
      await renderer.close();
    }
  });

  it.each([2, 3, 4])(
    '%i 本のスレッドでは、1 人が終わらない変換をいくつ頼んでも、ほかの人の変換は待たずに進む',
    async (threads) => {
      const timers = new ManualTimers();
      const renderer = new WorkerMarkdownRenderer({
        timeoutMs: 1000,
        threads,
        timers,
        workerUrl: blockingWorker,
      });
      let left = 6;
      try {
        const heavy = Array.from({ length: left }, () =>
          renderer.render('BLOCK', noLinks).finally(() => left--),
        );
        await timers.armed();
        expect(await renderer.render('本文', other)).toMatchObject({ links: [] });
        expect(left).toBe(6);
        while (left > 0) {
          await timers.armed();
          timers.advance(1000);
          await new Promise((resolve) => setImmediate(resolve));
        }
        expect(await Promise.all(heavy)).toEqual(Array(6).fill(null));
      } finally {
        await renderer.close();
      }
    },
  );
});
