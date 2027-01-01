import { describe, expect, it } from 'vitest';
import {
  attachmentLinks,
  HEADING_MAX_LENGTH,
  HTML_MAX_LENGTH,
  linkRefsIn,
  mentionHandlesIn,
  publishedTitleTargets,
  renderNote,
  slugify,
} from './index.js';

/** 題で指す内部リンク */
const title = (t: string) => ({ kind: 'title', title: t }) as const;
/** ID で指す内部リンク */
const byId = (id: string) => ({ kind: 'id', id }) as const;
/** 通し番号で指す内部リンク */
const byNumber = (n: number) => ({ kind: 'number', number: n }) as const;

describe('renderNote', () => {
  it(':名前: の書き方を絵文字に変えず、URL とコードを書いたまま残す', async () => {
    const { html } = await renderNote(
      ':tada: `:tada:` https://example.com/:tada:/a\n\n```yaml\nkey: :tada:\n```',
      { resolveTitle: () => undefined },
    );
    expect(html).toContain('<p>:tada: <code>:tada:</code> ');
    expect(html).toContain('href="https://example.com/:tada:/a"');
    expect(html).not.toContain('🎉');
  });

  it('番号や URL のリンクに同じ文字があっても、題のリンク先だけを引き継ぐ', async () => {
    const body = '[設計](12) と [[設計]] と [設計](/notes/n2)';
    const { html } = await renderNote(body, {
      resolveTitle: () => 'n1',
      resolveNumber: () => 'n2',
    });
    expect(publishedTitleTargets(body, html)).toEqual(new Map([['設計', 'n1']]));
  });

  it('同名の候補があるとき、同じ文字の番号リンクを以前のタイトルのリンクとして扱わない', async () => {
    const body = '[[製造用語]] と [製造用語](23)';
    const { html } = await renderNote(body, {
      resolveTitle: () => ({ reason: 'ambiguous' }),
      resolveNumber: () => 'n2',
    });
    expect(publishedTitleTargets(body, html).has('製造用語')).toBe(false);
  });

  it('以前の公開版では原文にある題を引き継ぎ、番号のリンクやコードは引き継がない', () => {
    const body = '[[設計]] と [手順](12) と `[[手順]]`';
    const html =
      '<p><a href="/notes/n1" class="wikilink">設計</a> と <a href="/notes/n2" class="wikilink">手順</a> と <code>[[手順]]</code></p>';
    expect(publishedTitleTargets(body, html)).toEqual(new Map([['設計', 'n1']]));
  });

  it('[[リンク]] を解決済みのノートへのリンクにする', async () => {
    const r = await renderNote('関連：[[検索の設計]] と [[未作成]]', {
      resolveTitle: (t) => (t === '検索の設計' ? 'n1' : undefined),
    });
    expect(r.links).toEqual([title('検索の設計'), title('未作成')]);
    expect(r.html).toContain('<a href="/notes/n1" class="wikilink wikilink-title">検索の設計</a>');
    expect(r.html).toContain('class="wikilink wikilink-missing"');
  });

  it('[[リンク]] のタイトルは前後の空白を除き、同じタイトルは 1 つにまとめる。空白だけの [[ ]] はリンクにしない', async () => {
    const seen: string[] = [];
    const r = await renderNote('[[ 設計 ]] と [[設計]] と [[ ]]', {
      resolveTitle: (t) => {
        seen.push(t);
        return 'n1';
      },
    });
    expect(r.links).toEqual([title('設計')]);
    expect(seen).not.toContain('');
    expect(r.html).toBe(
      '<p><a href="/notes/n1" class="wikilink wikilink-title">設計</a><span class="link-preview-slot" data-note-id="n1" data-label="設計"></span> と ' +
        '<a href="/notes/n1" class="wikilink wikilink-title">設計</a><span class="link-preview-slot" data-note-id="n1" data-label="設計"></span> と [[ ]]</p>',
    );
  });

  describe('[[題]] の題に、Markdown の記号や括弧があるとき', () => {
    const missing = (t: string, shown: string) =>
      `<a href="/notes/new?title=${encodeURIComponent(t).replaceAll("'", '&#x27;')}" class="wikilink wikilink-missing">${shown}</a>`;
    /** 変換と、変換の前にノートを探す linkRefsIn が、同じ題を読むことも確かめる */
    const linked = async (markdown: string) => {
      const { html, links } = await renderNote(markdown);
      expect(linkRefsIn(markdown)).toEqual(expect.arrayContaining(links));
      return { html, titles: links.map((l) => (l.kind === 'title' ? l.title : l)) };
    };

    it.each([
      ['山括弧', 'Array<string> の使い方', 'Array&#x3C;string> の使い方'],
      ['HTML の要素の名前', '<details> の書き方', '&#x3C;details> の書き方'],
      ['アンダースコア', '__init__ の説明', '__init__ の説明'],
      ['コードの印', '`pnpm check` の直し方', '`pnpm check` の直し方'],
      ['太字の印', '**重要** 手順', '**重要** 手順'],
      ['取り消し線の印', '~~旧~~ 手順', '~~旧~~ 手順'],
      ['URL', 'https://example.com の移行', 'https://example.com の移行'],
      ['メールアドレス', 'a@example.com の移行', 'a@example.com の移行'],
      ['数式の印', '$HOME$ と #12 と @sato', '$HOME$ と #12 と @sato'],
      ['角かっこの組', '第1回 [社内] 勉強会', '第1回 [社内] 勉強会'],
      ['角かっこで始まる題', '[社内] 勉強会', '[社内] 勉強会'],
      ['角かっこで終わる題', '勉強会 [社内]', '勉強会 [社内]'],
      ['空の角かっこ', '配列 [] の書き方', '配列 [] の書き方'],
      ['縦の線', 'a|b', 'a|b'],
    ])('%s があっても、書いたとおりの題のリンクにする', async (_, t, shown) => {
      const { html, titles } = await linked(`前[[${t}]]後`);
      expect(titles).toEqual([t]);
      expect(html).toBe(`<p>前${missing(t, shown)}後</p>`);
    });

    it('強調・見出し・表・リストの中でも、題の記号をまわりの記法と組にしない', async () => {
      expect((await linked('**[[a**b]]** と *[[c_d_]]*')).html).toBe(
        `<p><strong>${missing('a**b', 'a**b')}</strong> と <em>${missing('c_d_', 'c_d_')}</em></p>`,
      );
      expect((await linked('| [[a\\|b]] | [[`c`]] |\n| - | - |')).titles).toEqual(['a|b', '`c`']);
      const { headings } = await renderNote('## [[__init__]] の話');
      expect(headings[0]?.text).toBe('__init__ の話');
    });

    it('コードの中・逃がした角かっこ・行をまたぐもの・閉じていないもの・対にならない括弧は、リンクにしない', async () => {
      for (const markdown of [
        '`[[a]]`',
        '```\n[[a]]\n```',
        '\\[[a]]',
        '[[a\\]]',
        '[[a\nb]]',
        '[[a]',
        '[[a] b]]',
        '[[a [b]]',
        '[[ ]]',
        '[[&#32;]]',
      ]) {
        const { html, links } = await renderNote(markdown);
        expect(links).toEqual([]);
        expect(html).not.toContain('wikilink');
      }
      expect((await linked('[[a [[b]] c]]')).titles).toEqual(['b']);
    });

    it('行き先の付いた [[文字]](URL) と画像 ![[文字]](URL)、脚注は、これまでどおりのリンク・画像・脚注', async () => {
      const cite = await renderNote(
        '出典[[1]](https://example.com/a_(b) "題")と[[2]](<https://example.com/c d>)',
      );
      expect(cite.links).toEqual([]);
      expect(cite.html).toBe(
        '<p>出典<a href="https://example.com/a_(b)" title="題">[1]</a>と<a href="https://example.com/c%20d">[2]</a></p>',
      );
      expect((await renderNote('![[図]](/files/a.png)')).html).toBe(
        '<p><img src="/files/a.png" alt="[図]"></p>',
      );
      expect((await renderNote('注[[^1]]\n\n[^1]: 注')).html).toContain('data-footnote-ref');
      expect((await renderNote('すごい!')).html).toBe('<p>すごい!</p>');
      expect((await linked('![[a]] と [[b]](c d) と [[e]]（f）')).titles).toEqual(['a', 'b', 'e']);
    });

    it('リンクの文字と画像の説明の中では、リンクを入れ子にせず文字にする', async () => {
      const r = await renderNote('[前の[[設計]]後](/x) ![図[[設計]]](/files/a.png)');
      expect(r.links).toEqual([]);
      expect(r.html).toBe(
        '<p><a href="/x">前の[[設計]]後</a> <img src="/files/a.png" alt="図[[設計]]"></p>',
      );
    });

    it('題に HTML や属性の形を書いても、文字として出る', async () => {
      for (const t of [
        '<img src=x onerror=alert(1)>',
        '"><script>alert(1)</script>',
        "' onclick='alert(1)",
      ]) {
        const { html, titles } = await linked(`[[${t}]]`);
        expect(titles).toEqual([t]);
        expect(html).toBe(`<p>${missing(t, t.replaceAll('<', '&#x3C;'))}</p>`);
      }
    });
  });

  describe('#番号（通し番号で指す内部リンク）', () => {
    const a = '0190c3a2-1111-7000-8000-00000000000a';
    const resolveNumber = (n: number) => (n === 12 ? a : undefined);

    it('解決した #番号 は、番号の文字のままノートへのリンクにする。見つからない番号はリンクにせず書いたまま', async () => {
      const r = await renderNote('手順は #12 を、前の話は #99 を見る', { resolveNumber });
      expect(r.links).toEqual([byNumber(12), byNumber(99)]);
      expect(r.html).toBe(
        `<p>手順は <a href="/notes/${a}" class="wikilink">#12</a><span class="link-preview-slot" data-note-id="${a}" data-label="#12"></span> を、前の話は #99 を見る</p>`,
      );
    });

    it('同じ番号は 1 つにまとめ、題のリンクのあと、ID のリンクの前に出現順に集める', async () => {
      const r = await renderNote(`#3 と [x](/notes/${a}) と [[設計]] と #12 と #3`, {
        resolveNumber,
      });
      expect(r.links).toEqual([title('設計'), byNumber(3), byNumber(12), byId(a)]);
    });

    it('行の頭・括弧・句読点のあとの #番号 は読み、英数字や記号に続く #・0 で始まる番号・番号に続く英数字（1.5 のような小数も）は読まない', async () => {
      const r = await renderNote(
        [
          '#1 は行の頭',
          '（#2）、#3。',
          'C#4 と a#5 と &#6 と ##7 と #08 と #9a と #10_ と #1.5',
        ].join('\n\n'),
      );
      expect(r.links).toEqual([byNumber(1), byNumber(2), byNumber(3)]);
    });

    it('空白を挟まない日本語の文の中の #番号 も読む', async () => {
      const r = await renderNote(
        '詳しくは#12を参照。全角の＃12 と ｃ#13 は、それぞれ読まない・読む',
        {
          resolveNumber,
        },
      );
      expect(r.links).toEqual([byNumber(12), byNumber(13)]);
      expect(r.html).toContain(`詳しくは<a href="/notes/${a}" class="wikilink">#12</a>`);
    });

    it('コードの中・リンクの中・URL の中の #番号 は読まない', async () => {
      const r = await renderNote(
        [
          '`#1`',
          '```\n#2\n```',
          '[issue #3](https://example.com/issues/3)',
          'https://example.com/page#4',
          '<https://example.com/#5>',
          '[[#6]]',
        ].join('\n\n'),
        { resolveNumber: () => a },
      );
      expect(r.links.filter((l) => l.kind === 'number')).toEqual([]);
    });

    it('見出しの印の # とは取り違えない（# のあとに空白のない #1 は見出しでなく番号）', async () => {
      const r = await renderNote('# 手順\n\n#1', { resolveNumber: () => a });
      expect(r.links).toEqual([byNumber(1)]);
      expect(r.headings.map((h) => h.text)).toEqual(['手順']);
    });

    it('行き先が番号だけのリンク [文章](12) も番号で指し、解決すれば行き先をノートの URL に替える。見つからなければリンクを外して文字だけ残す', async () => {
      const r = await renderNote('[環境構築](12) と [前の話]( 99 "題") と [式](12a) と ![図](12)', {
        resolveNumber,
      });
      expect(r.links).toEqual([byNumber(12), byNumber(99)]);
      expect(r.html).toBe(
        `<p><a href="/notes/${a}" class="wikilink">環境構築</a><span class="link-preview-slot" data-note-id="${a}" data-label="環境構築"></span> と 前の話 と <a href="12a">式</a> と <img src="12" alt="図"></p>`,
      );
    });

    it('見つからない番号のリンクを外した文字は本文の文字として読むので、中の #番号 はリンクになる', async () => {
      const r = await renderNote('[#12 を見て](99)', { resolveNumber });
      expect(r.links).toEqual([byNumber(99), byNumber(12)]);
      expect(r.html).toBe(
        `<p><a href="/notes/${a}" class="wikilink">#12</a><span class="link-preview-slot" data-note-id="${a}" data-label="#12"></span> を見て</p>`,
      );
    });

    it('参照の形のリンク（[文章][r] と [r]: 12）も、行き先が番号だけなら同じ決まりで解決する', async () => {
      const r = await renderNote(
        '[環境構築][setup] と [前の話][old] と [図][fig]\n\n[setup]: 12 "題"\n[old]: <99>\n[fig]: 12a',
        {
          resolveNumber,
        },
      );
      expect(r.links).toEqual([byNumber(12), byNumber(99)]);
      expect(r.html).toBe(
        `<p><a href="/notes/${a}" title="題" class="wikilink">環境構築</a><span class="link-preview-slot" data-note-id="${a}" data-label="環境構築"></span> と 前の話 と <a href="12a">図</a></p>`,
      );
    });

    it('[文章](12) と #12 は同じ番号として 1 つにまとめる', async () => {
      const r = await renderNote('[手順](12) と #12', { resolveNumber });
      expect(r.links).toEqual([byNumber(12)]);
    });

    it('リンクのまわり（バックリンクの文）を、解決したリンク先の ID で集める', async () => {
      const r = await renderNote('## 前提\n\n先に #12 を読む。', { resolveNumber });
      expect(r.linkContexts.get(a)).toEqual({
        heading: { text: '前提', anchor: '前提' },
        sentence: '先に #12 を読む。',
      });
    });
  });

  describe('@ユーザー名（人を呼ぶメンション）', () => {
    /** どのユーザー名の人もいる。ユーザーの ID は u-{ユーザー名} */
    const anyone = (handle: string) => `u-${handle}`;
    const handles = async (markdown: string) =>
      (await renderNote(markdown, { resolveMention: anyone })).mentions.map((m) =>
        m.userId.slice('u-'.length),
      );

    it('いる人の @ユーザー名 は、書いた文字のままその人のページへのリンクにする。いない人は書いたままの文字にする', async () => {
      const r = await renderNote('@yamada と @nobody に聞く', {
        resolveMention: (handle) => (handle === 'yamada' ? 'u-1' : undefined),
      });
      expect(r.html).toBe(
        '<p><a href="/users/yamada" class="mention">@yamada</a> と @nobody に聞く</p>',
      );
      expect(r.mentions).toEqual([{ userId: 'u-1', sentence: '@yamada と @nobody に聞く' }]);
    });

    it('ノートへのリンクには数えない（links・リンクのまわり・概要の印のどれにも入れない）', async () => {
      const r = await renderNote('@yamada に聞く', { resolveMention: anyone });
      expect(r.links).toEqual([]);
      expect(r.linkContexts.size).toBe(0);
      expect(r.html).not.toContain('link-preview-slot');
    });

    it('大文字は小文字にして照合し、リンクの文字は書いたままにする。URL で意味のある文字は逃がす', async () => {
      const r = await renderNote('@Yamada+Test へ', { resolveMention: anyone });
      expect(r.mentions.map((m) => m.userId)).toEqual(['u-yamada+test']);
      expect(r.html).toContain(
        '<a href="/users/yamada%2Btest" class="mention">@Yamada+Test</a> へ',
      );
    });

    it.each([
      ['@yamada', ['yamada']],
      ['詳しくは@yamadaさんへ', ['yamada']],
      ['（@sato-m）、@k.suzuki。@taro_y: @a1,@b2', ['sato-m', 'k.suzuki', 'taro_y', 'a1', 'b2']],
      ['ask @yamada. Then @sato... and @x-', ['yamada', 'sato', 'x']],
      ['**@yamada** と _@sato_ と ~~@suzuki~~', ['yamada', 'sato', 'suzuki']],
    ])('読む書き方: %s', async (markdown, expected) => {
      expect(await handles(markdown)).toEqual(expected);
    });

    it.each([
      ['メールアドレス', 'a@example.com へ、または info+x@example.co.jp へ'],
      ['パッケージの名前', '@types/node と @foo-bar/x と @a.b.c/d'],
      ['@ が続く書き方', '@a@b と @@c と @foo-bar@example'],
      ['半角英数字か記号のあとの @', 'a@b _x@c .@d /@e +@f -@g &@h'],
      ['記号で始まる名前と、名前のない @', '@.foo @_bar @-baz @ @、'],
      ['コード', '`@a`\n\n```\n@b\n```\n\n    @c'],
      ['数式', '$@a$ と $$@b$$'],
      ['リンクの文字の中', '[@a](https://example.com) と [@b][r] と [[@c]]\n\n[r]: /x'],
      ['URL の中', 'https://example.com/@a と <https://example.com/@b>'],
      ['全角の ＠', '＠yamada'],
    ])('読まない書き方: %s', async (_, markdown) => {
      const r = await renderNote(markdown, { resolveMention: anyone });
      expect(r.mentions).toEqual([]);
      expect(r.html).not.toContain('class="mention"');
    });

    it.each([
      ['そのノートがあるとき', () => '0190c3a2-1111-7000-8000-00000000000a'],
      ['ないとき', () => undefined],
    ])(
      '#番号 のすぐあとの @ は、%sも読まない。間を空けるか、リンクの ) のあとなら読む',
      async (_, resolveNumber) => {
        const r = await renderNote('#12@sato と #12 @yamada と [#12](99)@suzuki', {
          // 99 のノートはないので、[#12](99) は外れて #12 だけが残る
          resolveNumber: (number) => (number === 99 ? undefined : resolveNumber()),
          resolveMention: anyone,
        });
        expect(r.mentions.map((m) => m.userId)).toEqual(['u-yamada', 'u-suzuki']);
      },
    );

    it('同じ人は 1 つにまとめ、本文に出てくる順に、最初に出た所の一文を添える', async () => {
      const r = await renderNote(
        [
          '## @sato の担当',
          '前置き。@Yamada と @suzuki に確かめる。そのあと進む。',
          '- @sato\n- @tanaka に頼む\n- @yamada にもう一度',
        ].join('\n\n'),
        { resolveMention: anyone },
      );
      expect(r.mentions).toEqual([
        // 見出しと、リンクだけの行では、伝える文がない
        { userId: 'u-sato', sentence: '' },
        { userId: 'u-yamada', sentence: '@Yamada と @suzuki に確かめる。' },
        { userId: 'u-suzuki', sentence: '@Yamada と @suzuki に確かめる。' },
        { userId: 'u-tanaka', sentence: '@tanaka に頼む' },
      ]);
    });

    it('@ が大量に並ぶ本文も、読める所だけをリンクにして返す', async () => {
      // 時間の上限に近づかない長さにする。長い本文での速さは index.bench.ts で測る
      const everyone = Array.from({ length: 1_000 }, (_, i) => `u${i}`);
      expect(await handles(everyone.map((handle) => `@${handle}`).join(' '))).toEqual(everyone);
      expect(await handles('@'.repeat(20_000))).toEqual([]);
      expect(await handles(`@${'a-'.repeat(10_000)}/x`)).toEqual([]);
      expect(await handles(`@a${'-'.repeat(20_000)}/x`)).toEqual([]);
      expect(await handles(`@a${'-'.repeat(20_000)}`)).toEqual(['a']);
    });
  });

  describe('\\ で逃がした始まりの記号は、文字のまま読む', () => {
    const a = '0190c3a2-1111-7000-8000-00000000000a';
    const everything = {
      resolveTitle: () => a,
      resolveNumber: () => a,
      resolveMention: (handle: string) => `u-${handle}`,
    };

    it.each([
      ['@ユーザー名', String.raw`詳しくは\@yamadaさんへ`, '詳しくは@yamadaさんへ'],
      ['#番号', String.raw`PR \#12 を読む`, 'PR #12 を読む'],
      ['[[タイトル]] の 1 つめの [', String.raw`\[[設計]] を読む`, '[[設計]] を読む'],
      ['[[タイトル]] の 2 つめの [', String.raw`[\[設計]] を読む`, '[[設計]] を読む'],
    ])('%s', async (_, markdown, text) => {
      const r = await renderNote(markdown, everything);
      expect(r).toMatchObject({ html: `<p>${text}</p>`, excerpt: text, links: [], mentions: [] });
    });

    it.each([
      ['[[\\[x]]', '[[[x]]'],
      ['[[a\\[b]]', '[[a[b]]'],
    ])(
      '[[ と ]] の間の \\[ は題に入れず、linkRefsIn と同じくリンクにしない: %s',
      async (markdown, text) => {
        const r = await renderNote(markdown);
        expect(r.html).toBe(`<p>${text}</p>`);
        expect(r.links).toEqual([]);
        expect(linkRefsIn(markdown)).toEqual([]);
      },
    );

    it('同じ段落の逃がしていないものは、これまでどおり読む', async () => {
      const r = await renderNote(String.raw`\@sato と @yamada、\#3 と #12、\[[設計]] と [[設計]]`, {
        ...everything,
        resolveNumber: () => undefined,
      });
      expect(r.mentions.map((m) => m.userId)).toEqual(['u-yamada']);
      expect(r.links).toEqual([title('設計'), byNumber(12)]);
    });

    it('題・ユーザー名・画像の説明の途中で逃がした記号は、題・名前・説明の文字のまま', async () => {
      const r = await renderNote(
        String.raw`[[C\#4 \@入門]] と @k\_suzuki と ![図\[1\] \#2 \@x](/files/a.png)`,
        everything,
      );
      expect(r.links).toEqual([title('C#4 @入門')]);
      expect(r.mentions.map((m) => m.userId)).toEqual(['u-k_suzuki']);
      expect(r.html).toContain('alt="図[1] #2 @x"');
    });

    it.each([
      [
        '行き先と題',
        String.raw`[x](https://a.example/p\#y "t\@u")`,
        'href="https://a.example/p#y" title="t@u"',
      ],
      [
        '参照の行き先と題',
        '[x][r]\n\n[r]: https://a.example/\\#z "a\\[b"',
        'href="https://a.example/#z" title="a[b"',
      ],
      [
        '画像の行き先と題',
        String.raw`![a](/files/x\#y "t\@")`,
        'src="/files/x#y" alt="a" title="t@"',
      ],
      ['コードのファイル名', '```ts:a\\@b.ts\nx\n```', 'a@b.ts'],
    ])('%sで逃がした記号も、元の文字に戻る', async (_, markdown, html) => {
      expect((await renderNote(markdown, everything)).html).toContain(html);
    });
  });

  describe('ノートの URL へのリンク（ID で指す内部リンク）', () => {
    const a = '0190c3a2-1111-7000-8000-00000000000a';
    const b = '0190c3a2-1111-7000-8000-00000000000b';
    const c = '0190c3a2-1111-7000-8000-00000000000c';
    const d = '0190c3a2-1111-7000-8000-00000000000d';

    it('説明を付けたリンク・URL だけのリンク・参照のリンクの行き先がノートなら、ID で重複なく出現順に集める。HTML は書いたままのリンク', async () => {
      const markdown = [
        `[環境構築](/notes/${a}) と [手順](/notes/${a}#手順)`,
        `<https://k.example.com/notes/${b}/> と [参照][r]`,
        `https://k.example.com/notes/${c}`,
        `[r]: http://localhost:3000/notes/${d}?x=1`,
      ].join('\n\n');
      const r = await renderNote(markdown);
      expect(r.links).toEqual([byId(a), byId(b), byId(d), byId(c)]);
      expect(r.html).toContain(
        `<p><a href="/notes/${a}">環境構築</a><span class="link-preview-slot" data-note-id="${a}" data-label="環境構築"></span> と ` +
          `<a href="/notes/${a}#%E6%89%8B%E9%A0%86">手順</a><span class="link-preview-slot" data-note-id="${a}" data-label="手順"></span></p>`,
      );
    });

    it('記号を \\ で逃がしたリンクの文字（書く画面の補完が入れる形）は、表の中でも題の文字のまま出る', async () => {
      const link = String.raw`[\[重要\] a\*b\*\_c\_ \`x\` \<y> \& \$z\$ \~w\~ \| \\](/notes/${a})`;
      const r = await renderNote(`| 関連 |\n| - |\n| ${link} |`);
      expect(r.html).toContain(
        `<td><a href="/notes/${a}">[重要] a*b*_c_ \`x\` &#x3C;y> &#x26; $z$ ~w~ | \\</a>`,
      );
      expect(r.links).toEqual([byId(a)]);
    });

    it('[[タイトル]] を解決したリンクは題で集め、ID のリンクとしては集めない', async () => {
      const r = await renderNote(`[[設計]] と [[設計]] と [設計](/notes/${a})`, {
        resolveTitle: () => a,
      });
      expect(r.links).toEqual([title('設計'), byId(a)]);
    });

    it('コードの中、画像、続きのあるパス、ルートからでない相対パス、ID でないパス、http(s) でない URL は集めない', async () => {
      const r = await renderNote(
        [
          `\`[x](/notes/${a})\``,
          `![図](/notes/${a})`,
          `[編集](/notes/${a}/edit)`,
          `[相対](notes/${a}) と [上](../notes/${a})`,
          '[x](/notes/not-a-uuid)',
          `[x](ftp://k.example.com/notes/${a})`,
        ].join('\n\n'),
      );
      expect(r.links).toEqual([]);
    });
  });

  it('本文の # は文字のまま出し、タグのリンクにしない（タグは本文ではなくノートの項目で付ける）', async () => {
    const r = await renderNote('本文 #設計 ＃全角 と C#言語');
    expect(r.html).toBe('<p>本文 #設計 ＃全角 と C#言語</p>');
  });

  it('見出しにアンカーを付け、重複には連番を振る', async () => {
    const r = await renderNote('## 概要\n\n## 概要\n\n### Next Steps');
    expect(r.headings.map((h) => h.anchor)).toEqual(['概要', '概要-1', 'next-steps']);
    expect(r.html).toContain('<h2 id="概要">');
  });

  it('長い見出しは、目次・アンカー・リンクのまわりに写す分だけを切る（本文の見出しは切らない）', async () => {
    const long = '長'.repeat(HEADING_MAX_LENGTH + 1);
    const cut = '長'.repeat(HEADING_MAX_LENGTH);
    const id = '00000000-0000-4000-8000-000000000001';
    const r = await renderNote(`## ${long}\n\n## ${long}\n\n[手順](/notes/${id}) を読む`);
    expect(r.headings).toMatchObject([
      { text: `${cut}…`, anchor: cut },
      { text: `${cut}…`, anchor: `${cut}-1` },
    ]);
    expect(r.html).toContain(`<h2 id="${cut}">${long}<a `);
    expect(r.linkContexts.get(id)?.heading).toEqual({ text: `${cut}…`, anchor: `${cut}-1` });
  });

  it('最上位の見出しに、その見出しへのリンク（読み上げでは飛ばす鎖のアイコン）を付ける', async () => {
    const r = await renderNote('## 概要\n\n> ## 引用\n');
    expect(r.html).toMatch(
      /<h2 id="概要">概要<a href="#概要" class="heading-anchor" aria-label="概要"><svg aria-hidden="true" viewBox="0 0 24 24"[^>]*>(<path d="[^"]+"><\/path>){2}<\/svg><\/a><\/h2>/,
    );
    expect(r.html).toContain('<h2 id="引用">引用</h2>');
    expect(r.headings.map((h) => h.text)).toEqual(['概要']);
  });

  it('画像の見出しは代わりの文字（alt）を見出しの文字にする。文字がなければ見出しのリンクを付けない', async () => {
    const r = await renderNote('## ![構成図](x.png)\n\n## ![](y.png)\n');
    expect(r.headings.map((h) => h.text)).toEqual(['構成図', '']);
    expect(r.html).toContain('aria-label="構成図"');
    expect(r.html).not.toContain('aria-label=""');
  });

  it('見出しの中の脚注の番号は、見出しの文字とアンカーに入れない（前に脚注を足しても、節へのリンクが切れない）', async () => {
    const heading = '## 移行の期限[^due]について\n\n[^due]: 年度末まで\n';
    const [alone, after] = await Promise.all([
      renderNote(heading),
      renderNote(`先の脚注[^x]\n\n[^x]: 注\n\n${heading}`),
    ]);
    for (const r of [alone, after]) {
      expect(r.headings).toMatchObject([
        { text: '移行の期限について', anchor: '移行の期限について' },
      ]);
      expect(r.html).toContain('aria-label="移行の期限について"');
    }
    expect(after.html).toMatch(/<h2 id="移行の期限について">移行の期限<sup><a [^>]*>2<\/a><\/sup>/);
  });

  it('連番を振ったアンカーがほかの見出しのアンカーと重なれば、空いている番号まで進める', async () => {
    const r = await renderNote('## a\n\n## a\n\n## a-1\n\n## a-1\n');
    expect(r.headings.map((h) => h.anchor)).toEqual(['a', 'a-1', 'a-1-1', 'a-1-2']);
  });

  it('アンカーは __ で始めない。id は window の同じ名前の変数を隠し、画面が動き出さなくなる', async () => {
    const r = await renderNote('## __next_f\n\n## a__b\n');
    expect(r.headings.map((h) => h.anchor)).toEqual(['h__next_f', 'a__b']);
    expect(r.html).not.toContain('id="__');
  });

  it('見出しは最上位に書いたものだけを返す。引用・リスト・脚注の定義の中の見出しは、アンカーは付けるが含めない', async () => {
    const markdown = '[^1]: # 注の見出し\n\n## A\n\n> ## 引用\n\n- ## 項目\n\n本文[^1]\n\n## B\n';
    const r = await renderNote(markdown);
    expect(r.headings.map((h) => [h.text, h.offset])).toEqual([
      ['A', markdown.indexOf('## A')],
      ['B', markdown.indexOf('## B')],
    ]);
    expect(r.html).toContain('<h2 id="引用">');
  });

  it('先頭に BOM があっても、見出しと添付のリンクの位置は原文と同じ', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const markdown = `\uFEFF# A\n\n[a](/files/${id}/a.pdf)\n\n# B\n`;
    const { headings, html } = await renderNote(markdown);
    expect(headings.map((h) => h.offset)).toEqual([1, markdown.indexOf('# B')]);
    expect(html).toBe((await renderNote(markdown.slice(1))).html);
    const [link] = attachmentLinks(markdown, 'https://example.com');
    expect(markdown.slice(link?.range?.from, link?.range?.to)).toBe(`/files/${id}/a.pdf`);
  });

  it('見出しごとに、原文で見出しが始まる位置を返す。脚注の見出しのように原文にないものは含めない', async () => {
    const markdown = '# 題\n\n本文[^1]\n\n  ## 手順\n\n設定\n===\n\n[^1]: 注\n';
    const r = await renderNote(markdown);
    expect(r.headings).toEqual([
      { depth: 1, text: '題', anchor: '題', offset: 0 },
      { depth: 2, text: '手順', anchor: '手順', offset: markdown.indexOf('## 手順') },
      { depth: 1, text: '設定', anchor: '設定', offset: markdown.indexOf('設定') },
    ]);
  });

  it('コードブロックを、色付けしてコピーのボタンを付けた入れ物に入れる', async () => {
    const r = await renderNote('```ts\nconst x = 1;\n```');
    expect(r.html).toContain('<div class="code-block">');
    expect(r.html).toContain('<pre><code class="hljs language-ts">');
    expect(r.html).toContain('<span class="hljs-keyword">const</span>');
    expect(r.html).toContain('<button type="button" class="code-copy"></button>');
    expect(r.html).not.toContain('code-filename');
  });

  it.each([
    ['powershell', 'Get-ChildItem -Path "C:\\\\"'],
    ['ps1', 'Get-ChildItem -Path "C:\\\\"'],
    ['cmd', 'echo hello'],
    ['bat', 'echo hello'],
    ['dos', 'echo hello'],
    ['cmake', 'project(sample)'],
    ['docker', 'FROM node:26'],
    ['dockerfile', 'FROM node:26'],
    ['verilog', 'module top; endmodule'],
    ['matlab', 'x = zeros(3);'],
    ['vim', 'set number'],
  ])('%s のコードに色を付ける', async (language, code) => {
    const r = await renderNote(`\`\`\`${language}\n${code}\n\`\`\``);
    expect(r.html).toContain(`<code class="hljs language-${language}">`);
    expect(r.html).toContain('<span class="hljs-');
  });

  it('言語のあとの「:」に続けて書いたファイル名を、コードの上に出す', async () => {
    const r = await renderNote('```js:src/<app>.js\nlet a;\n```');
    expect(r.html).toContain('<div class="code-filename">src/&#x3C;app>.js</div>');
    expect(r.html).toContain('<code class="hljs language-js">');
    expect(r.html).not.toContain('data-filename');
  });

  it('空白のあるファイル名も、書いたとおりに出す', async () => {
    const r = await renderNote('```ts:src/a b.ts\nlet a;\n```\n\n```:会議 メモ.txt\nx\n```');
    expect(r.html).toContain('<div class="code-filename">src/a b.ts</div>');
    expect(r.html).toContain('<div class="code-filename">会議 メモ.txt</div>');
    expect(r.html).toContain('<code class="hljs language-ts">');
  });

  it('言語のないコードと知らない言語のコードは色付けしない', async () => {
    const plain = await renderNote('```\nconst x = 1;\n```');
    expect(plain.html).toContain('<pre><code>const x = 1;\n</code></pre>');
    const unknown = await renderNote('```nosuchlang\nconst x = 1;\n```');
    expect(unknown.html).not.toContain('hljs-keyword');
    expect(unknown.html).toContain('class="code-block"');
  });

  it('http のコードは色付けしない。色を付けると、ヘッダーのあとの本文の言語を全言語で試して推測し、長い本文で時間がかかる', async () => {
    const r = await renderNote('```http\nPOST /notes HTTP/1.1\n\n{"title": "題"}\n```');
    expect(r.html).not.toContain('<span class="hljs-');
    expect(r.html).toContain('POST /notes HTTP/1.1');
  });

  it('HTML は動かさず、書いた文字のまま出す', async () => {
    const r = await renderNote('<script>alert(1)</script>\n\n<a href="javascript:alert(1)">x</a>');
    expect(r.html).toBe(
      '<p>&#x3C;script>alert(1)&#x3C;/script></p>\n<p>&#x3C;a href="javascript:alert(1)">x&#x3C;/a></p>',
    );
  });

  it.each([
    ['型の引数', '`` でない T<string> を返す', '<p>`` でない T&#x3C;string> を返す</p>'],
    ['置き換える文字', '- <token> を入れる', '<ul>\n<li>&#x3C;token> を入れる</li>\n</ul>'],
    [
      '行の頭のタグと、その中の行',
      '<div>\n箱の中\n</div>',
      '<p>&#x3C;div><br>\n箱の中<br>\n&#x3C;/div></p>',
    ],
    [
      '引用の中のタグ',
      '> <div>箱</div>',
      '<blockquote>\n<p>&#x3C;div>箱&#x3C;/div></p>\n</blockquote>',
    ],
  ])('%sは、消さずに文字のまま出す', async (_, markdown, expected) => {
    expect((await renderNote(markdown)).html).toBe(expected);
  });

  it('見出しと書き出しにも、タグの形の文字を残す', async () => {
    const r = await renderNote('## Array<string> の使い方\n\nT<string> を返す');
    expect(r.headings[0]?.text).toBe('Array<string> の使い方');
    expect(r.excerpt).toBe('T<string> を返す');
  });

  it('HTML のコメントは出さない。コメントと同じ塊に書いた文字は残す', async () => {
    const html = async (markdown: string) => (await renderNote(markdown)).html;
    expect(await html('前<!-- 注 -->後')).toBe('<p>前後</p>');
    expect(await html('<!-- 注\n\n続き -->\n\n本文')).toBe('<p>本文</p>');
    expect(await html('<!-- 注 --> 残す')).toBe('<p>残す</p>');
    expect(await html('<!-- 閉じない\n\n本文')).toBe('');
    expect(await html('<!-->残す')).toBe('<p>残す</p>');
    expect(await html('<div><!-- 注 -->残す</div>')).toBe('<p>&#x3C;div>残す&#x3C;/div></p>');
  });

  it('タグの属性と、<pre> などの中の <!-- は、コメントとせずに残す', async () => {
    const html = async (markdown: string) => (await renderNote(markdown)).html;
    expect(await html('a <b title="<!-- x -->">')).toBe(
      '<p>a &#x3C;b title="&#x3C;!-- x -->"></p>',
    );
    expect(await html('<pre>\n<!-- 例\n大事な行\n</pre>')).toBe(
      '<p>&#x3C;pre><br>\n&#x3C;!-- 例<br>\n大事な行<br>\n&#x3C;/pre></p>',
    );
    expect(await html('<div>\n<!-- 閉じない\n</div>')).toContain('&#x3C;!-- 閉じない');
  });

  it.each([
    [
      'アコーディオンの中',
      ':::details 題\n<div>a</div>\n\n<div>b</div>\n:::',
      '<p>&#x3C;div>a&#x3C;/div></p><p>&#x3C;div>b&#x3C;/div></p>',
    ],
    [
      'リストの項目の文の次の行',
      '- 説明\n  <div>x</div>',
      '<li>説明<br>\n&#x3C;div>x&#x3C;/div></li>',
    ],
    [
      'リストの項目で文が続く所',
      '- <pre>x</pre>\n  説明',
      '<li>&#x3C;pre>x&#x3C;/pre><br>\n説明</li>',
    ],
  ])('%sの HTML も、前後の文と同じ行につなげない', async (_, markdown, expected) => {
    expect((await renderNote(markdown)).html).toContain(expected);
  });

  it.each([
    ['Markdown のリンク', '[x](javascript:alert(1))', 'javascript:'],
    ['大文字と空白で崩したリンク', '[x]( JaVaScRiPt:alert(1))', 'alert'],
    ['画像', '![x](javascript:alert(1))', 'javascript:'],
    ['data: の URL', '[x](data:text/html,<script>alert(1)</script>)', 'data:'],
    ['vbscript: の URL', '[x](vbscript:msgbox(1))', 'vbscript:'],
    ['イベント属性', '<img src="x" onerror="alert(1)">', '<img'],
    ['iframe', '<iframe src="https://example.com"></iframe>', '<iframe'],
    ['style', '<style>body{display:none}</style>', '<style'],
  ])('%s から実行できる内容を出さない', async (_, markdown, forbidden) => {
    const r = await renderNote(markdown);
    expect(r.html.toLowerCase()).not.toContain(forbidden.toLowerCase());
  });

  it('文字のまま書いた URL は、日本語の手前で切っても、属性に文字を足したり別の行き先にしたりできない', async () => {
    const quoted = await renderNote('https://example.com/a"onmouseover="alert(1)を見る');
    expect(quoted.html).toBe(
      '<p><a href="https://example.com/a%22onmouseover=%22alert(1)">https://example.com/a"onmouseover="alert(1)</a>を見る</p>',
    );
    for (const markdown of ['javascript:alert(1)を', 'javascript:https://a.example/を', 'www.を']) {
      expect((await renderNote(markdown)).html).not.toMatch(/href="(?!https?:)/);
    }
  });

  it('[[リンク]] のタイトルは属性に入らず、文字として出る', async () => {
    const r = await renderNote('[[" onmouseover="alert(1)]]');
    expect(r.html).toBe(
      '<p><a href="/notes/new?title=%22%20onmouseover%3D%22alert(1)" class="wikilink wikilink-missing">" onmouseover="alert(1)</a></p>',
    );
  });

  it('貼り付けた画像（/files/{ID}/{ファイル名}）は、同じオリジンの画像として残す', async () => {
    const url = '/files/01234567-89ab-7def-8123-456789abcdef/%E5%9B%B3%201.png';
    const r = await renderNote(`![図 1](${url})`);
    expect(r.html).toBe(`<p><img src="${url}" alt="図 1"></p>`);
  });

  describe('外部の画像（読み込まずに、画像を開くリンクにする）', () => {
    const src = 'https://example.com/a.png';
    const note = '<span class="external-image-note"></span>';

    it('代わりの文字のリンクにし、わけを入れる場所を添える。代わりの文字がなければ URL を出す', async () => {
      expect((await renderNote(`![構成図](${src})`)).html).toBe(
        `<p><a href="${src}" class="external-image" data-src="${src}">構成図${note}</a></p>`,
      );
      expect((await renderNote(`![](${src})`)).html).toContain(`>${src}${note}</a>`);
      for (const other of [
        '//example.com/a.png',
        'http:example.com/a.png',
        'http:/example.com/a.png',
        'https:example.com/a.png',
      ]) {
        expect((await renderNote(`![図](${other})`)).html).not.toContain('<img');
      }
    });

    it('このサービスの添付を絶対 URL で貼った画像は、画像のまま残す', async () => {
      const own = 'https://knowledge.example.com/files/0190c3a2-1111-7000-8000-000000000001/a.png';
      expect((await renderNote(`![図](${own})`)).html).toBe(`<p><img src="${own}" alt="図"></p>`);
    });

    it('リンクの中の画像は、リンクを入れ子にせず文字にする', async () => {
      expect((await renderNote(`[![図](${src})](https://example.com/)`)).html).toBe(
        `<p><a href="https://example.com/"><span class="external-image" data-src="${src}">図${note}</span></a></p>`,
      );
    });

    it('キャプションはそのまま残し、代わりの文字の記号は逃がす', async () => {
      const { html } = await renderNote(`![<b>"](${src})\n*説明*`);
      expect(html).toContain(`>&#x3C;b>"${note}</a>`);
      expect(html).toContain('<figcaption>説明</figcaption>');
    });
  });

  describe('画像のキャプション（画像の次の行に *キャプション*）', () => {
    const url = '/files/0190c3a2-1111-7000-8000-000000000001/a.png';

    it('画像と次の行の強調だけの段落を、図とキャプションにする', async () => {
      const r = await renderNote(`![図 1](${url})\n*構成図 **全体***`);
      expect(r.html).toBe(
        `<figure><img src="${url}" alt="図 1"><figcaption>構成図 <strong>全体</strong></figcaption></figure>`,
      );
    });

    it('行末の空白 2 つで改行しても、キャプションにする', async () => {
      const r = await renderNote(`![図 1](${url})  \n*構成図*`);
      expect(r.html).toBe(
        `<figure><img src="${url}" alt="図 1"><figcaption>構成図</figcaption></figure>`,
      );
    });

    it('改行が CR だけでも CRLF でも、キャプションにする', async () => {
      for (const newline of ['\r', '\r\n']) {
        const r = await renderNote(`![図 1](${url})${newline}*構成図*`);
        expect(r.html).toBe(
          `<figure><img src="${url}" alt="図 1"><figcaption>構成図</figcaption></figure>`,
        );
      }
    });

    it('詰めたリストの項目（段落で包まれない）でも、空き行で区切ったリストと同じく図とキャプションにする', async () => {
      const figure = `<figure><img src="${url}" alt="図 1"><figcaption>構成図</figcaption></figure>`;
      expect((await renderNote(`- ![図 1](${url})\n  *構成図*`)).html).toBe(
        `<ul>\n<li>\n${figure}\n</li>\n</ul>`,
      );
      expect((await renderNote(`- ![図 1](${url})\n  *構成図*\n\n- b`)).html).toContain(
        `<li>\n${figure}\n</li>`,
      );
    });

    it('詰めたリストの項目の後ろに入れ子のリストがあっても、図とキャプションにして入れ子のリストを残す', async () => {
      const figure = `<figure><img src="${url}" alt="図 1"><figcaption>構成図</figcaption></figure>`;
      const r = await renderNote(`- ![図 1](${url})\n  *構成図*\n  - 入れ子`);
      expect(r.html).toBe(`<ul>\n<li>\n${figure}\n<ul>\n<li>入れ子</li>\n</ul>\n</li>\n</ul>`);
      const both = await renderNote(
        `- ![図 1](${url})\n  *構成図*\n  - ![図 1](${url})\n    *構成図*`,
      );
      expect(both.html).toBe(
        `<ul>\n<li>\n${figure}\n<ul>\n<li>\n${figure}\n</li>\n</ul>\n</li>\n</ul>`,
      );
    });

    it('詰めたリストの項目の後ろに引用などのブロックが続いても、図とキャプションにする', async () => {
      const figure = `<figure><img src="${url}" alt="図 1"><figcaption>構成図</figcaption></figure>`;
      const r = await renderNote(`- ![図 1](${url})\n  *構成図*\n  > 引用`);
      expect(r.html).toContain(`<li>\n${figure}\n<blockquote>`);
    });

    it('同じ行の強調、前後に文字のある段落、強調の後ろに文字のある行は、キャプションにしない', async () => {
      for (const markdown of [
        `![図 1](${url}) *強調*`,
        `前の文\n![図 1](${url})\n*強調*`,
        `![図 1](${url})\n*強調* と文`,
        `![図 1](${url})\n![図 2](${url})`,
      ]) {
        const r = await renderNote(markdown);
        expect(r.html, markdown).not.toContain('<figure>');
      }
    });
  });

  describe('日本語の文の中の URL と強調（空白を挟まずに書いても読む）', () => {
    const paragraph = async (markdown: string) => {
      const { html } = await renderNote(markdown);
      return html.replace(/^<p>|<\/p>$/g, '');
    };
    const link = (url: string) => `<a href="${url}">${url}</a>`;
    const url = 'https://example.com/a';

    it('URL のすぐ後ろの日本語の句読点・括弧・文字は、リンクに入れない', async () => {
      expect(await paragraph(`詳細は${url}。です`)).toBe(`詳細は${link(url)}。です`);
      expect(await paragraph(`（${url}）`)).toBe(`（${link(url)}）`);
      expect(await paragraph(`「${url}」を見る`)).toBe(`「${link(url)}」を見る`);
      expect(await paragraph(`${url}を見る`)).toBe(`${link(url)}を見る`);
      expect(await paragraph(`${url}、${url}/、${url}…`)).toBe(
        `${link(url)}、${link(`${url}/`)}、${link(url)}…`,
      );
      expect(await paragraph('https://example.comを開く')).toBe(
        `${link('https://example.com')}を開く`,
      );
      expect(await paragraph('http://localhost:3000を開く')).toBe(
        `${link('http://localhost:3000')}を開く`,
      );
      expect(await paragraph('（www.example.com/a）です')).toBe(
        '（<a href="http://www.example.com/a">www.example.com/a</a>）です',
      );
      expect(await paragraph(`${url}참고, ${url}😀`)).toBe(`${link(url)}참고, ${link(url)}😀`);
    });

    it.each([14, 15, 16, 17])(
      'URL 末尾の文字参照をリンクに含めない（パス %i 文字）',
      async (size) => {
        const url = `https://example.com/${'a'.repeat(size)}`;
        expect(await paragraph(`${url}&gt;。`)).toContain(`href="${url}"`);
      },
    );

    it('URL のあとの半角の記号も、日本語が続けばリンクに入れない。組になる括弧は URL に含める', async () => {
      expect(await paragraph(`${url}(参考)です`)).toBe(`${link(url)}(参考)です`);
      expect(await paragraph(`(${url})です`)).toBe(`(${link(url)})です`);
      expect(await paragraph(`${url}?です`)).toBe(`${link(url)}?です`);
      expect(await paragraph(`&lt;${url}&gt;です`)).toBe(`&#x3C;${link(url)}>です`);
      const paired = 'https://example.com/A_(B)';
      expect(await paragraph(`${paired}です`)).toBe(`${link(paired)}です`);
      const query = `${url}?b=1&#x26;c=(2)#d-e_f`;
      expect(await paragraph(`${url}?b=1&c=(2)#d-e_fです`)).toBe(`${link(query)}です`);
    });

    it('URL のあとに続く記法も読む', async () => {
      expect(await paragraph(`${url}を**太字**に`)).toBe(`${link(url)}を<strong>太字</strong>に`);
      expect(await paragraph(`**${url}**を見る`)).toBe(`<strong>${link(url)}</strong>を見る`);
      expect(await paragraph(`${url}は\`x\`です`)).toBe(`${link(url)}は<code>x</code>です`);
    });

    it('角かっこの中でも、リンクの文字でなければ URL だけをリンクにする', async () => {
      expect(await paragraph(`[参考: ${url}。]`)).toBe(`[参考: ${link(url)}。]`);
      expect(await paragraph(`[${url}を見る](/x)`)).toBe(`<a href="/x">${url}を見る</a>`);
    });

    it('日本語の続かない URL、<> で囲んだ URL、説明を付けたリンク、日本語のドメインは、これまでどおり読む', async () => {
      expect(await paragraph(`${url}, ${url}. a`)).toBe(`${link(url)}, ${link(url)}. a`);
      expect(await paragraph('https://de.example.com/wiki/Köln')).toBe(
        '<a href="https://de.example.com/wiki/K%C3%B6ln">https://de.example.com/wiki/Köln</a>',
      );
      const wiki = 'https://ja.example.com/wiki/%E6%97%A5%E6%9C%AC';
      const written = 'https://ja.example.com/wiki/日本';
      expect(await paragraph(`<${written}>を見る`)).toBe(`<a href="${wiki}">${written}</a>を見る`);
      expect(await paragraph(`[記事](${written})を見る`)).toBe(`<a href="${wiki}">記事</a>を見る`);
      expect((await renderNote('http://www.日本語.jp を見る')).html).toContain(
        '>http://www.日本語.jp</a>',
      );
      expect(await paragraph('ahttps://example.com/aを')).toBe('ahttps://example.com/aを');
      expect(await paragraph('https://a_bを')).toBe('https://a_bを');
    });

    it('スキームに大文字が混ざった URL も、押せるリンクと外部の画像にする', async () => {
      // スマートフォンの入力では、文の頭が大文字になる
      expect(await paragraph('Https://example.com/Xです')).toBe(
        '<a href="https://example.com/X">Https://example.com/X</a>です',
      );
      expect(await paragraph('[a](HTTPS://example.com)と<MAILTO:a@example.com>')).toBe(
        '<a href="https://example.com">a</a>と<a href="mailto:a@example.com">MAILTO:a@example.com</a>',
      );
      expect(await paragraph('[a][b]です\n\n[b]: HTTP://example.com')).toBe(
        '<a href="http://example.com">a</a>です',
      );
      const image = async (url: string) => (await renderNote(`![図](${url})`)).html;
      expect(await image('HTTPS://example.com/a.png')).toBe(
        await image('https://example.com/a.png'),
      );
      expect((await renderNote('[a](JavaScript:alert(1))')).html).not.toContain('href');
      const id = '0190a000-0000-7000-8000-000000000001';
      expect((await renderNote(`Https://knowledge.example.com/notes/${id}`)).links).toEqual([
        { kind: 'id', id },
      ]);
    });

    it('ノートの URL の後ろに句点を付けても、そのノートへのリンクとして数える', async () => {
      const id = '0190a000-0000-7000-8000-000000000001';
      const { links } = await renderNote(`手順はhttps://knowledge.example.com/notes/${id}。です`);
      expect(links).toEqual([{ kind: 'id', id }]);
    });

    it('太字・斜体・取り消し線は、日本語の約物が端にあっても読む', async () => {
      expect(await paragraph('**「重要」**です')).toBe('<strong>「重要」</strong>です');
      expect(await paragraph('これは**（注意）**です')).toBe('これは<strong>（注意）</strong>です');
      expect(await paragraph('**重要。**です')).toBe('<strong>重要。</strong>です');
      expect(await paragraph('これは*「斜体」*です')).toBe('これは<em>「斜体」</em>です');
      expect(await paragraph('これは~~「古い」~~です')).toBe('これは<del>「古い」</del>です');
      expect(await paragraph('**「1」**と**「2」**を**3**回')).toBe(
        '<strong>「1」</strong>と<strong>「2」</strong>を<strong>3</strong>回',
      );
      expect(await paragraph('**`code`**を')).toBe('<strong><code>code</code></strong>を');
      expect(await paragraph('は**[題](/x)**を')).toBe('は<strong><a href="/x">題</a></strong>を');
    });

    it('1 つの ~ は文字のまま残す。取り消し線は ~~ だけ', async () => {
      const text = '営業時間は10:00~12:00、13:00~17:00です。';
      expect(await paragraph(text)).toBe(text);
      expect(await paragraph('~a~ と ~~b~~')).toBe('~a~ と <del>b</del>');
    });

    it('日本語のすぐ後ろでも、ファイル名・正規表現・注の番号の * は文字のまま残す', async () => {
      for (const text of [
        '拡張子が*.logのものと*.tmpのもの',
        '正規表現は.*と.+と.*です',
        '引数は*(ポインタ)と*(参照)です',
        '※*1、*2を参照',
      ]) {
        expect(await paragraph(text)).toBe(text);
      }
    });

    it('強調でない * と _ は、文字のまま残す', async () => {
      expect(await paragraph('2 * 3 * 4')).toBe('2 * 3 * 4');
      expect(await paragraph('snake_case_name と 変数_名_前')).toBe(
        'snake_case_name と 変数_名_前',
      );
      expect(await paragraph('** 空白 **です')).toBe('** 空白 **です');
    });
  });

  describe('ノートのカード（行に URL だけを書く）', () => {
    const id = '0190c3a2-1111-7000-8000-000000000001';

    it('ノートの URL だけの段落を、カードの印にする。リンク先はこのサービスの /notes/{id}', async () => {
      for (const markdown of [
        `https://knowledge.example.com/notes/${id}`,
        `<https://knowledge.example.com/notes/${id}>`,
        `http://localhost:3000/notes/${id}/`,
        `  https://knowledge.example.com/notes/${id}  `,
        `Https://knowledge.example.com/notes/${id}`,
      ]) {
        const r = await renderNote(markdown);
        expect(r.html, markdown).toMatch(
          new RegExp(`^<p class="note-card-slot"><a href="/notes/${id}">[^<]+</a></p>$`),
        );
      }
    });

    it('別のサイトのホストを書いても、リンクはこのサービスのノートに向ける（カードと行き先を食い違わせない）', async () => {
      const r = await renderNote(`https://evil.example.com/notes/${id}`);
      expect(r.html).toBe(
        `<p class="note-card-slot"><a href="/notes/${id}">https://evil.example.com/notes/${id}</a></p>`,
      );
    });

    it('文の中の URL、説明を付けたリンク、ノートでない URL、続きのあるパスは、カードにしない', async () => {
      for (const markdown of [
        `関連: https://knowledge.example.com/notes/${id}`,
        `[設計](https://knowledge.example.com/notes/${id})`,
        'https://example.com/',
        `https://knowledge.example.com/notes/${id}/edit`,
        `https://knowledge.example.com/notes/${id}?x=1`,
        `- https://knowledge.example.com/notes/${id}`,
      ]) {
        const r = await renderNote(markdown);
        expect(r.html, markdown).not.toContain('note-card-slot');
      }
    });

    it('本文に書いた class では、カードの印を偽れない', async () => {
      const r = await renderNote(`<p class="note-card-slot"><a href="/notes/${id}">x</a></p>`);
      expect(r.html).not.toContain('<p class="note-card-slot"');
    });
  });

  describe('外のサイトのカードの印（行に URL だけを書く）', () => {
    it('外のサイトの URL だけの段落を印にする。埋められなければ、ふつうのリンクに見える', async () => {
      for (const markdown of [
        'https://example.com/a?x=1&y=2#top',
        '<https://example.com/a?x=1&y=2#top>',
      ]) {
        expect((await renderNote(markdown)).html, markdown).toBe(
          '<p class="link-card-slot"><a href="https://example.com/a?x=1&#x26;y=2#top">https://example.com/a?x=1&#x26;y=2#top</a></p>',
        );
      }
    });

    it('抜粋には、いままでどおり URL を入れる', async () => {
      expect((await renderNote('前\n\nhttps://example.com/\n\n後')).excerpt).toBe(
        '前 https://example.com/ 後',
      );
    });

    it('本文に書いた class では、印を偽れない', async () => {
      const r = await renderNote(
        '<p class="link-card-slot"><a href="https://example.com/">x</a></p>',
      );
      expect(r.html).not.toContain('<p class="link-card-slot"');
    });
  });

  describe('外部の動画の印（行に動画の URL か埋め込みコードだけを書く）', () => {
    const code =
      '<iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ?si=x&amp;start=30" title="手順の動画" frameborder="0" allowfullscreen></iframe>';

    it('YouTube の URL だけの段落を、動画のページへのリンクを持つ印にする', async () => {
      const r = await renderNote('https://youtu.be/dQw4w9WgXcQ?si=abc');
      expect(r.html).toBe(
        '<p class="external-video-slot"><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">https://www.youtube.com/watch?v=dQw4w9WgXcQ</a></p>',
      );
    });

    it('埋め込みコードは iframe を出さず、動画と名前だけを取り出す', async () => {
      const r = await renderNote(code);
      expect(r.html).toBe(
        '<p class="external-video-slot"><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ&#x26;t=30">手順の動画</a></p>',
      );
    });

    it('抜粋には入れない', async () => {
      expect((await renderNote(`前\n\n${code}\n\n後`)).excerpt).toBe('前 後');
    });

    it.each([
      ['長すぎる HTML', `<div data-x="${'a'.repeat(4000)}">${code}</div>`],
      ['タグの多い HTML', `<div>${'<b>'.repeat(10)}${code}`],
    ])('%sは、木にせず文字のまま出す', async (_, markdown) => {
      const r = await renderNote(markdown);
      expect(r.html).not.toContain('external-video-slot');
      expect(r.html).toContain('&#x3C;iframe');
    });
  });

  describe('ファイルのカードの印', () => {
    const id = '01a276cc-be02-7dd1-ab69-222824ab5565';
    const path = `/files/${id}/%E8%B3%87%E6%96%99.pdf`;

    it('段落にファイルへのリンクだけを書いたものは、リンクと文字を残したまま印の段落にする', async () => {
      const r = await renderNote(`[資料.pdf](${path})`);
      expect(r.html).toBe(`<p class="file-card-slot"><a href="${path}">資料.pdf</a></p>`);
    });

    it.each(['[_draft_.pdf][資料]', '[_draft_.pdf][]', '[_draft_.pdf]'])(
      '参照形式 %s でも実名の記号を残す',
      async (link) => {
        const url = `/files/${id}/_draft_.pdf`;
        const r = await renderNote(`${link}\n\n[資料]: ${url}\n[_draft_.pdf]: ${url}`);
        expect(r.html).toContain(`<a href="${url}">_draft_.pdf</a>`);
      },
    );

    it('実名の記号は残し、記号を除いた別名はそのまま使う', async () => {
      const url = `/files/${id}/_draft_.pdf`;
      const r = await renderNote(`[_draft_.pdf](${url})\n\n[draft.pdf](${url})`);
      expect(r.html).toContain(`<a href="${url}">_draft_.pdf</a>`);
      expect(r.html).toContain(`<a href="${url}">draft.pdf</a>`);
    });

    it('印のリンクは href と文字だけにする（title や強調は落とし、画面が属性の値を印の終わりと取り違えないようにする）', async () => {
      const r = await renderNote(`[**資料**.pdf](${path} "></a></p><img src=x onerror=alert(1)>")`);
      expect(r.html).toBe(`<p class="file-card-slot"><a href="${path}">資料.pdf</a></p>`);
    });

    it('文の中のリンク、画像、ほかのパス、続きやクエリーのあるパス、リストの中は印にしない', async () => {
      for (const markdown of [
        `資料: [資料.pdf](${path})`,
        `![図](/files/${id}/a.png)`,
        `[資料](/notes/${id})`,
        `[資料](/files/${id}/a/b.pdf)`,
        `[資料](${path}?variant=cover)`,
        `- [資料.pdf](${path})`,
      ]) {
        const r = await renderNote(markdown);
        expect(r.html, markdown).not.toContain('file-card-slot');
      }
    });

    it('本文に書いた class では、カードの印を偽れない', async () => {
      const r = await renderNote(`<p class="file-card-slot"><a href="${path}">x</a> y</p>`);
      expect(r.html).not.toContain('<p class="file-card-slot"');
    });
  });

  describe('小さくした写真', () => {
    const src = '/files/01a276cc-be02-7dd1-ab69-222824ab5565/%E9%85%8D%E7%B7%9A.jpg';
    const imageSize = { width: 4000, height: 3000 };
    const html = async (markdown: string, smallWidth: number | null) =>
      (
        await renderNote(markdown, {
          resolveFile: () => ({ kind: 'image', imageSize, smallWidth }),
        })
      ).html;

    it('幅の広い写真は、小さくした写真と本体を並べ、ブラウザーに選ばせる。src は本体のまま', async () => {
      expect(await html(`![配線](${src})`, 1600)).toBe(
        `<p><img src="${src}" alt="配線" width="4000" height="3000" loading="lazy" srcset="${src}?variant=small 1600w, ${src} 4000w" sizes="(max-width: 760px) 100vw, 760px"></p>`,
      );
    });

    it('読む画面から写した、小さくした写真のアドレスで書いても、本体として扱う', async () => {
      expect(await html(`![配線](${src}?variant=small)`, 1600)).toBe(
        await html(`![配線](${src})`, 1600),
      );
      const url = `https://knowledge.example.com${src}`;
      expect(await html(`![配線](${url}?variant=small)`, 1600)).toBe(
        await html(`![配線](${url})`, 1600),
      );
    });

    it('添付でない画像のアドレスは、同じ印が付いていても変えない', async () => {
      const other = '/icon.svg?variant=small';
      expect(await html(`![印](${other})`, 1600)).toContain(`src="${other}"`);
    });

    it('小さくしない画像には、選ばせるものを書かない', async () => {
      expect(await html(`![配線](${src})`, null)).not.toContain('srcset');
    });
  });

  describe('埋め込みの印（段落に、画像でないファイルを画像の書き方で書く）', () => {
    const id = '01a276cc-be02-7dd1-ab69-222824ab5565';
    const path = `/files/${id}/%E8%B3%87%E6%96%99.pdf`;
    /** 書いた人がアップロードした、画像でないファイル（id）だけが分かる */
    const resolveFile = (asked: string) =>
      asked === id ? ({ kind: 'file', imageSize: null } as const) : undefined;
    const slot = (href: string, text: string) =>
      `<p class="file-embed-slot"><a href="${href}">${text}</a></p>`;

    it('書いた人のファイルは、名前によらず種類で決める', async () => {
      const png = `/files/${id}/a.png`;
      expect((await renderNote(`![資料](${path})`, { resolveFile })).html).toBe(slot(path, '資料'));
      expect((await renderNote(`![資料](${png})`, { resolveFile })).html).toBe(slot(png, '資料'));
      const image = { kind: 'image', imageSize: null } as const;
      const r = await renderNote(`![図](/files/${id}/a.pdf)`, { resolveFile: () => image });
      expect(r.html).toBe(`<p><img src="/files/${id}/a.pdf" alt="図"></p>`);
    });

    it('種類の分からないファイル（ほかの人のもの、ないもの）は、名前が画像でなければ印にする', async () => {
      const other = '01a276cc-be02-7dd1-ab69-222824ab5566';
      for (const name of ['a.pdf', 'a', 'png']) {
        const href = `/files/${other}/${name}`;
        expect((await renderNote(`![資料](${href})`)).html).toBe(slot(href, '資料'));
      }
      for (const name of ['a.png', 'a.JPG', 'a.jpeg', 'a.gif', 'a.webp', 'a.drawio.svg']) {
        const href = `/files/${other}/${name}`;
        expect((await renderNote(`![図](${href})`)).html).toBe(
          `<p><img src="${href}" alt="図"></p>`,
        );
      }
    });

    it('説明がなければファイル名を、読めない名前なら書いたままの名前を、リンクの文字にする', async () => {
      expect((await renderNote(`![](${path})`)).html).toBe(slot(path, '資料.pdf'));
      expect((await renderNote(`![ ](/files/${id}/%E8.pdf)`)).html).toBe(
        slot(`/files/${id}/%E8.pdf`, '%E8.pdf'),
      );
    });

    it('印のリンクは href と文字だけにする（説明の記号は逃がす）', async () => {
      const r = await renderNote(`![a<b "c"](${path} "></a></p>")`);
      expect(r.html).toBe(slot(path, 'a&#x3C;b "c"'));
    });

    it('続けて、または 1 行ずつ並べたものは、それぞれを印にする。混ざった画像は画像のまま', async () => {
      const video = `/files/01a276cc-be02-7dd1-ab69-222824ab5566/a.mp4`;
      const png = `/files/01a276cc-be02-7dd1-ab69-222824ab5567/a.png`;
      const both = `${slot(path, '資料')}${slot(video, '操作')}`;
      for (const between of ['', ' ', '\n', '  \n']) {
        const markdown = `![資料](${path})${between}![操作](${video})`;
        expect((await renderNote(markdown)).html, markdown).toBe(both);
      }
      const image = `<img src="${png}" alt="図">`;
      expect((await renderNote(`![図](${png})\n![操作](${video})`)).html).toBe(
        `<p>${image}</p>${slot(video, '操作')}`,
      );
      // 画像だけなら分けない。文かリンクが混ざれば、文の途中と同じ
      expect((await renderNote(`![図](${png})![図](${png})`)).html).toBe(`<p>${image}${image}</p>`);
      expect((await renderNote(`![操作](${video})と![資料](${path})`)).html).not.toContain('slot');
    });

    it('1 行だけでない所の、画像でないファイルはリンクにする', async () => {
      const link = `<a href="${path}">資料</a>`;
      for (const [markdown, html] of [
        [`前の文 ![資料](${path})`, `<p>前の文 ${link}</p>`],
        [`- ![資料](${path})`, `<ul>\n<li>${link}</li>\n</ul>`],
        [`![資料](${path})\n*説明*`, `<figure>${link}<figcaption>説明</figcaption></figure>`],
      ] as const) {
        expect((await renderNote(markdown, { resolveFile })).html).toBe(html);
        // 種類の分からないファイル（ほかの人のもの、ないもの）は名前で決める
        expect((await renderNote(markdown)).html).toBe(html);
      }
      // リンクの中に、リンクを入れ子にしない
      const nested = await renderNote(`[![資料](${path})](https://example.com/)`, { resolveFile });
      expect(nested.html.match(/<a /g)).toHaveLength(1);
    });

    it('抜粋に名前を入れない', async () => {
      const r = await renderNote(`![資料](${path})\n\n本文`, { resolveFile });
      expect(r.excerpt).toBe('本文');
    });
  });

  it('GFM の表とタスクリストを描画する', async () => {
    const r = await renderNote('| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] 完了\n- [ ] まだ');
    expect(r.html).toContain('<table>');
    // 画面はこの形のまま見つけて名前を付ける（apps/web の fillBodyWords）
    expect(r.html).toContain('<input type="checkbox" checked disabled>');
    expect(r.html).toContain('<input type="checkbox" disabled>');
  });

  describe('抜粋（内部リンクの下見に出す本文の書き出し）', () => {
    it('見出し・コード・数式のブロック・画像・カードを除いた本文の文字を、空白をつめて返す', async () => {
      const r = await renderNote(
        [
          '# 概要',
          '最初に **環境** を `npm i` で整える。',
          '```sh\nrm -rf /\n```',
          '$$\nx^2\n$$',
          '![構成図](/files/0190c3a2-1111-7000-8000-00000000000f/a.png)',
          'https://k.example.com/notes/0190c3a2-1111-7000-8000-00000000000a',
          '- 手順 1\n- 手順 2',
        ].join('\n\n'),
      );
      expect(r.excerpt).toBe('最初に 環境 を npm i で整える。 手順 1 手順 2');
    });

    it('100 文字を超えたら 100 文字で切って「…」を付ける。サロゲートペアは途中で切らない', async () => {
      expect((await renderNote('あ'.repeat(120))).excerpt).toBe(`${'あ'.repeat(100)}…`);
      expect((await renderNote(`${'あ'.repeat(99)}😀い`)).excerpt).toBe(`${'あ'.repeat(99)}…`);
      expect((await renderNote('あ'.repeat(100))).excerpt).toBe('あ'.repeat(100));
    });

    it('本文の文字がなければ空', async () => {
      expect((await renderNote('# 見出しだけ\n\n```\ncode\n```')).excerpt).toBe('');
    });
  });

  describe('リンクのまわり（バックリンクに、どこでどう参照しているかを添える）', () => {
    const a = '0190c3a2-1111-7000-8000-00000000000a';
    const b = '0190c3a2-1111-7000-8000-00000000000b';
    const resolveTitle = (t: string) => (t === '設計' ? a : undefined);

    it('リンク先ごとに、リンクより前にある最後の最上位の見出しと、リンクを含む一文を返す', async () => {
      const r = await renderNote(
        [
          `冒頭で [前提](/notes/${b}) に触れる。`,
          '## 手順',
          'まず準備する。次に [[設計]] を読んで方針を決める。最後に試す。',
          '### 確認',
          `終わったら [前提](/notes/${b}) を見直す。`,
        ].join('\n\n'),
        { resolveTitle },
      );
      expect(r.linkContexts).toEqual(
        new Map([
          [b, { heading: null, sentence: `冒頭で 前提 に触れる。` }],
          [
            a,
            {
              heading: { text: '手順', anchor: '手順' },
              sentence: '次に 設計 を読んで方針を決める。',
            },
          ],
        ]),
      );
    });

    it('[[タイトル]] と ID のリンクで同じノートを指したら、本文で先に出てくるほうのまわりを返す', async () => {
      const r = await renderNote(
        `## A\n\n[x](/notes/${a}) を先に書く。\n\n## B\n\n[[設計]] を後に書く。`,
        {
          resolveTitle,
        },
      );
      expect(r.linkContexts.get(a)).toEqual({
        heading: { text: 'A', anchor: 'a' },
        sentence: 'x を先に書く。',
      });
    });

    it('一文は改行と英語の文の終わりでも区切り、画像・コードブロック・入れ子のリストの文字は含めない', async () => {
      const r = await renderNote(
        [
          `1 行目。\n![図](/files/0190c3a2-1111-7000-8000-00000000000f/a.png)[設計](/notes/${a}) is here. Next.`,
          `- 親の項目で [[設計]] を見る\n  - 子 [b](/notes/${b}) の行`,
        ].join('\n\n'),
        { resolveTitle },
      );
      expect(r.linkContexts.get(a)?.sentence).toBe('設計 is here.');
      expect(r.linkContexts.get(b)?.sentence).toBe('子 b の行');
    });

    it('長い一文は、リンクの前 30 文字ほどから 100 文字に切り、切ったところに「…」を付ける', async () => {
      const r = await renderNote(`${'前'.repeat(50)}[設計](/notes/${a})${'後'.repeat(100)}。`);
      expect(r.linkContexts.get(a)?.sentence).toBe(`…${'前'.repeat(30)}設計${'後'.repeat(68)}…`);
    });

    it('前だけが長い一文は、前だけを切って先頭にだけ「…」を付ける', async () => {
      const r = await renderNote(`${'前'.repeat(100)}[設計](/notes/${a})${'後'.repeat(10)}。`);
      expect(r.linkContexts.get(a)?.sentence).toBe(`…${'前'.repeat(30)}設計${'後'.repeat(10)}。`);
    });

    it('リンクだけの行（関連のリスト、ノートのカード）と見出しの中のリンクは、一文を空にする', async () => {
      const r = await renderNote(
        [
          '## 関連',
          `- [[設計]]`,
          `https://k.example.com/notes/${b}`,
          `## [設計](/notes/${a}) の補足`,
        ].join('\n\n'),
        { resolveTitle },
      );
      expect(r.linkContexts).toEqual(
        new Map([
          [a, { heading: { text: '関連', anchor: '関連' }, sentence: '' }],
          [b, { heading: { text: '関連', anchor: '関連' }, sentence: '' }],
        ]),
      );
      const inHeading = await renderNote(`## [設計](/notes/${a}) の補足\n\n本文`);
      expect(inHeading.linkContexts.get(a)).toEqual({
        heading: { text: '設計 の補足', anchor: '設計-の補足' },
        sentence: '',
      });
    });

    it('見つからなかった [[タイトル]]、コードの中、見出しのリンクのアイコンはリンクのまわりを返さない', async () => {
      const r = await renderNote(`## 見出し\n\n[[未作成]] と \`[x](/notes/${a})\``, {
        resolveTitle,
      });
      expect(r.linkContexts).toEqual(new Map());
    });

    it('引用・表の中のリンクも、その段落やセルの文で返し、見出しは最上位のものを使う', async () => {
      const r = await renderNote(
        ['# 上', `> 引用の中の [[設計]] です。`, `| 列 |\n| - |\n| セルの [b](/notes/${b}) |`].join(
          '\n\n',
        ),
        { resolveTitle },
      );
      expect(r.linkContexts.get(a)).toEqual({
        heading: { text: '上', anchor: '上' },
        sentence: '引用の中の 設計 です。',
      });
      expect(r.linkContexts.get(b)?.sentence).toBe('セルの b');
    });

    it('1 つの段落にリンクが大量にあっても、それぞれのまわりを切り出す', async () => {
      const count = 1_000;
      const r = await renderNote(Array.from({ length: count }, (_, i) => `#${i + 1}`).join('と'), {
        resolveNumber: (n) => `n${n}`,
      });
      expect(r.linkContexts.size).toBe(count);
      expect(r.linkContexts.get(`n${count}`)?.sentence).toBe(
        '…#994と#995と#996と#997と#998と#999と#1000',
      );
    });
  });

  describe('内部リンクの下見の印', () => {
    const a = '0190c3a2-1111-7000-8000-00000000000a';
    const b = '0190c3a2-1111-7000-8000-00000000000b';
    const resolveTitle = (t: string) => (t === '設計' ? a : undefined);
    /** 画面が読めたノートの印だけを「概要」のボタンにする */
    const slot = (id: string, label: string) =>
      `<span class="link-preview-slot" data-note-id="${id}" data-label="${label}"></span>`;

    it('[[タイトル]] と ID で指すリンク（説明を付けたもの・URL・クエリーとハッシュ付き）のすぐ後ろに、リンク先とリンクの文字を書いた印を置く', async () => {
      const r = await renderNote(
        `[[設計]] と [説明 "*x*"\n  y](/notes/${b}?revision=2#節) と https://k.example.com/notes/${a} 。`,
        { resolveTitle },
      );
      expect(r.html).toBe(
        `<p><a href="/notes/${a}" class="wikilink wikilink-title">設計</a>${slot(a, '設計')} と ` +
          `<a href="/notes/${b}?revision=2#%E7%AF%80">説明 "<em>x</em>"<br>\ny</a>${slot(b, '説明 &#x22;x&#x22; y')} と ` +
          `<a href="https://k.example.com/notes/${a}">https://k.example.com/notes/${a}</a>${slot(a, `https://k.example.com/notes/${a}`)} 。</p>`,
      );
    });

    it('見出しの中・ノートのカード・画像のリンク・コード・見つからなかった [[タイトル]]・ノートでないリンクには置かない', async () => {
      const r = await renderNote(
        [
          `## [設計](/notes/${a}) の補足`,
          `https://k.example.com/notes/${b}`,
          `[![図](/files/${a}/a.png)](/notes/${a}) \`[x](/notes/${a})\` [[未作成]] [相対](notes/${a}) [書く](/notes/${a}/edit) [外](https://e.com)`,
          `\`\`\`\n[x](/notes/${a})\n\`\`\``,
        ].join('\n\n'),
        { resolveTitle },
      );
      expect(r.html).not.toContain('link-preview-slot');
    });

    it('図（Mermaid の click）の中のリンクには、入れ子の svg（アイコンの節点）より後ろでも置かない', async () => {
      const r = await renderNote(
        `\`\`\`mermaid\nflowchart LR\n  A@{ icon: "fa:user", label: "x" } --> B\n  click B "/notes/${a}"\n\`\`\``,
      );
      expect(r.html).toContain(`href="/notes/${a}"`);
      expect(r.html).not.toContain('link-preview-slot');
    });

    it('属性の値（画像やリンクの title）に書いたリンクや印の形からは、印を置かない（本文から HTML を出させない）', async () => {
      const r = await renderNote(
        `![](i.png "<a x=") " href="/notes/${a}">p [t](https://e.com "</a><img src=x onerror=alert(1)>") ` +
          `[u](https://e.com "${slot(a, 'x').replaceAll('"', '&quot;')}")\n\n` +
          `<span class="link-preview-slot" data-note-id="${a}" data-label="x"></span>`,
      );
      expect(r.html).not.toContain('<span class="link-preview-slot"');
    });
  });
});

describe('HTML_MAX_LENGTH', () => {
  // HTML の長さは本文の長さに比例するので、小さい本文の倍率から、大きい本文の長さを見積もる
  it.each([
    {
      name: '上限（1 MiB）いっぱいの色付けしたコード',
      body: `\`\`\`json\n${'{"a": 1, "b": [true, null]}\n'.repeat(500)}\`\`\`\n`,
      size: 1024 * 1024,
    },
    { name: '数式だけの 200 KB', body: '$x^2$ '.repeat(500), size: 200_000 },
  ])('$name が収まる', async ({ body, size }) => {
    const { html } = await renderNote(body);
    expect((html.length / body.length) * size).toBeLessThan(HTML_MAX_LENGTH);
  });
});

describe('renderNote の idPrefix', () => {
  // コメントは 1 つのページにノートの本文と並ぶので、見出し・脚注・図の id が本文やほかのコメントと重ならないようにする
  const markdown = [
    '## 手順',
    '',
    '注[^1]を見る',
    '',
    '[^1]: 補足',
    '',
    '```mermaid',
    '---',
    'title: 図',
    '---',
    'flowchart LR',
    '  A --> B',
    '```',
  ].join('\n');

  it('HTML のすべての id と、それを指すページの中のリンク・読み上げの結び付けの前に付ける', async () => {
    const { html } = await renderNote(markdown, { idPrefix: 'c1-' });
    const ids = [...html.matchAll(/\sid="([^"]*)"/g)].map((m) => m[1] ?? '');
    expect(ids.length).toBeGreaterThan(3);
    for (const id of ids) expect(id.startsWith('c1-')).toBe(true);
    const refs = [
      ...[...html.matchAll(/\shref="#([^"]*)"/g)].map((m) => m[1] ?? ''),
      ...[...html.matchAll(/\saria-(?:labelledby|describedby)="([^"]*)"/g)].flatMap((m) =>
        (m[1] ?? '').split(' '),
      ),
    ];
    expect(refs.length).toBeGreaterThan(2);
    for (const ref of refs) expect(ref.startsWith('c1-')).toBe(true);
    // 脚注の参照と戻りのリンクは、付けたあとも行き先がある
    expect(html).toContain('href="#c1-user-content-fn-1"');
    expect(html).toContain('id="c1-user-content-fn-1"');
    expect(html).toContain('href="#c1-user-content-fnref-1"');
    expect(html).toContain('<h2 id="c1-手順">');
  });

  it('脚注の参照の読み上げの結び付けは、脚注の一覧の見出しを指す。同じアンカーになる見出しを書いても重ならない', async () => {
    const text = '## footnote-label\n\n注[^1]を見る\n\n[^1]: 補足';
    for (const idPrefix of ['', 'c1-']) {
      const { html } = await renderNote(text, { idPrefix });
      const describedBy = /\saria-describedby="([^"]*)"/.exec(html)?.[1];
      const list = html.slice(html.indexOf('<section'));
      expect(/<h2[^>]*\sid="([^"]*)"/.exec(list)?.[1]).toBe(describedBy);
      expect(html.split(` id="${describedBy}"`)).toHaveLength(2);
      expect(html).toContain(`<h2 id="${idPrefix}footnote-label-1">`);
    }
  });

  it('付けなければ id はそのまま', async () => {
    const { html, headings } = await renderNote(markdown);
    expect(html).toContain('<h2 id="手順">');
    // 見出しの一覧のアンカーは、付けたときも付けないときも原文の見出しのもの
    expect(headings.map((h) => h.anchor)).toEqual(['手順']);
    expect((await renderNote(markdown, { idPrefix: 'c1-' })).headings).toEqual(headings);
  });
});

describe('linkRefsIn', () => {
  const a = '0190c3a2-1111-7000-8000-00000000000a';
  const b = '0190c3a2-1111-7000-8000-00000000000b';

  it('本文の [[タイトル]] を、renderNote と同じく前後の空白を除いて重複なく出現順に返す。空白だけの [[ ]] は含めない', () => {
    expect(linkRefsIn('[[ 設計 ]] と [[運用]]\n[[設計]] と [[ ]] と [[改行\nは含まない]]')).toEqual(
      [title('設計'), title('運用')],
    );
  });

  it('ノートの URL の ID を、題のあとに重複なく出現順に返す', () => {
    expect(
      linkRefsIn(
        `[設計](/notes/${a}) と [[運用]] と https://k.example.com/notes/${b} と [再掲](/notes/${a}#a)`,
      ),
    ).toEqual([title('運用'), byId(a), byId(b)]);
  });

  it('コードの中も含めて返す（ノートの ID を探すのに使うだけなので、多めでよい）', () => {
    expect(linkRefsIn(`\`[[コード]]\`\n\n\`\`\`\n[[ブロック]]\n/notes/${a}\n\`\`\``)).toEqual([
      title('コード'),
      title('ブロック'),
      byId(a),
    ]);
  });

  it('#番号 を、題のあと・ID の前に重複なく出現順に返す。前後の境目は見ないので、renderNote が読まない C#6 も返す（#08 は番号の形でない）', () => {
    expect(linkRefsIn(`#5 と [[運用]] と /notes/${a} と C#6 と #08 と (#7) と #5`)).toEqual([
      title('運用'),
      byNumber(5),
      byNumber(6),
      byNumber(7),
      byId(a),
    ]);
  });

  it('文字参照と山括弧の中の空白で書いた番号も、renderNote と同じく解いて返す', async () => {
    const markdown = '[a](&#49;2) と [b](< 13 >) と [c](<14>) と &#35;15';
    expect(linkRefsIn(markdown)).toEqual([byNumber(12), byNumber(13), byNumber(14), byNumber(15)]);
    expect((await renderNote(markdown)).links).toEqual(linkRefsIn(markdown));
  });

  it('引用の中で行き先の番号を次の行に書いても、renderNote と同じく番号を返す', async () => {
    for (const markdown of ['> [a][r]\n>\n> [r]:\n> 12', '> [a](\n> 12)']) {
      expect(linkRefsIn(markdown)).toEqual([byNumber(12)]);
      expect((await renderNote(markdown)).links).toEqual(linkRefsIn(markdown));
    }
  });

  it('](・]: のあとに長い空白が続いても、番号の行き先を探す手間は空白の長さに比例する（数字がなければ番号はない）', () => {
    // 空白の分け方を全部試す形だと、20 万字の空白で数分かかって止まる
    expect(linkRefsIn(`](${' '.repeat(100_000)}${'\n'.repeat(100_000)}x`)).toEqual([]);
    expect(linkRefsIn(`]:${' '.repeat(200_000)}12`)).toEqual([byNumber(12)]);
  });

  it('強調や自動リンクで区切られた直後の #番号（__a__#5・a@example.com#6・_#7_）も、renderNote と同じく返す', async () => {
    const markdown = '__a__#5 と a@example.com#6 と _#7_';
    expect(linkRefsIn(markdown)).toEqual([byNumber(5), byNumber(6), byNumber(7)]);
    expect((await renderNote(markdown)).links).toEqual(linkRefsIn(markdown));
  });

  it('参照の形のリンクの行き先（[r]: 12）の番号も返す', async () => {
    const markdown = '[手順][r] と #5\n\n[r]: <7>';
    expect(linkRefsIn(markdown)).toEqual([byNumber(5), byNumber(7)]);
  });

  it('行き先が番号だけのリンク [文章](12) の番号も、#番号 と合わせて出現順に返す', async () => {
    const markdown = `[[運用]] と [手順](7) と #5 と [前]( 9 "題") と #7`;
    expect(linkRefsIn(markdown)).toEqual([title('運用'), byNumber(7), byNumber(5), byNumber(9)]);
    expect((await renderNote(markdown)).links).toEqual(linkRefsIn(markdown));
  });

  it('逃がし（\\_）と文字参照（&amp;）は、renderNote の links と同じく解いて返す', async () => {
    const markdown = `[[A\\_B]] と [[R&amp;D]] と [[\\_\\_init\\_\\_.py]] と [x](&#x2F;notes&#47;${a}) と [y](\\/notes/${b})`;
    expect(linkRefsIn(markdown)).toEqual([
      title('A_B'),
      title('R&D'),
      title('__init__.py'),
      byId(a),
      byId(b),
    ]);
    expect((await renderNote(markdown)).links).toEqual(linkRefsIn(markdown));
  });
});

describe('slugify', () => {
  it('英字は小文字にし、記号を除く', () => {
    expect(slugify('Hello, World!')).toBe('hello-world');
  });
});

describe('mentionHandlesIn', () => {
  it('変換の前に探すユーザー名を、小文字にして重複なく返す。前後の境目は見ないので、renderNote が読まないものも返す', () => {
    expect(mentionHandlesIn('@Yamada と @yamada と a@example.com と @types/node')).toEqual([
      'yamada',
      'example.com',
      'types',
    ]);
    expect(mentionHandlesIn('@ と @、だけの本文')).toEqual([]);
  });

  it('強調で区切った名前・逃がした記号・文字参照も、renderNote と同じ名前を返す', async () => {
    const markdown = '_@sato_ と __@taro_y__ と @k\\_suzuki と &#64;tanaka と a*b*@ito';
    const { mentions } = await renderNote(markdown, { resolveMention: (handle) => handle });
    const read = mentions.map((m) => m.userId);
    expect(read).toEqual(['sato', 'taro_y', 'k_suzuki', 'tanaka', 'ito']);
    expect(mentionHandlesIn(markdown)).toEqual(expect.arrayContaining(read));
  });

  it('@ と記号が大量に並ぶ本文でも、探す手間は長さに比例する', () => {
    expect(mentionHandlesIn('@'.repeat(300_000))).toEqual([]);
    expect(mentionHandlesIn(`@a${'-'.repeat(300_000)}`)).toEqual(['a']);
    expect(mentionHandlesIn(`@a${'_'.repeat(100_000)}`)).toEqual([`a${'_'.repeat(100_000)}`, 'a']);
  });
});

describe('段落の中の改行', () => {
  const html = async (markdown: string) => (await renderNote(markdown)).html;

  it('読む画面でも改行にする', async () => {
    expect(await html('1 行目\n2 行目')).toBe('<p>1 行目<br>\n2 行目</p>');
    expect(await html('- a\n  b')).toBe('<ul>\n<li>a<br>\nb</li>\n</ul>');
    expect(await html('**太字**\n次')).toBe('<p><strong>太字</strong><br>\n次</p>');
  });

  it('行の終わりの空白 2 つで書いた改行は、1 つの改行のままにする', async () => {
    expect(await html('a  \nb')).toBe('<p>a<br>\nb</p>');
  });

  it('<br> は、表のセルの中でも外でも改行にする。属性を付けたものは文字のまま出す', async () => {
    const table = (cell: string) => `| a |\n| --- |\n| ${cell} |`;
    expect(await html(table('1<br>2<BR />3'))).toContain('<td>1<br>\n2<br>\n3</td>');
    expect(await html(table('**1<br/>2**'))).toContain('<td><strong>1<br>\n2</strong></td>');
    expect(await html(table('`1<br>2`'))).toContain('<td><code>1&#x3C;br>2</code></td>');
    expect(await html(table('1<br onclick="x">2'))).toContain('<td>1&#x3C;br onclick="x">2</td>');
    expect(await html('1<br>2')).toBe('<p>1<br>\n2</p>');
    expect(await html('1<br>\n2')).toBe('<p>1<br>\n2</p>');
    expect(await html('<br>\n1')).toBe('<p><br>\n1</p>');
    expect(await html('1<br>  \n2')).toBe('<p>1<br>\n2</p>');
    expect(await html('1<br><!-- 注 -->\n2')).toBe('<p>1<br>\n2</p>');
    // 強調やリンクの終わりに書いた <br> でも、外の改行と合わせて 1 つにする
    expect(await html('**1<br>**\n2')).toBe('<p><strong>1<br>\n</strong>2</p>');
    expect(await html('***1<br>***  \n2')).toBe('<p><em><strong>1<br>\n</strong></em>2</p>');
    expect(await html('[1<br>](https://example.com)\n2')).toContain('1<br>\n</a>2</p>');
    expect(await html('**1<br>** 2\n3')).toBe('<p><strong>1<br>\n</strong> 2<br>\n3</p>');
    expect((await renderNote(table('東京<br>大阪'))).excerpt).toBe('a 東京 大阪');
  });

  it.each(['a\rb', 'a\r\nb'])('ほかの改行の文字（%j）でも改行にする', async (markdown) => {
    expect(await html(markdown)).toBe('<p>a<br>\nb</p>');
  });

  it('コードの中の改行は変えない', async () => {
    expect(await html('```\na\nb\n```')).toContain('<code>a\nb\n</code>');
  });

  it.each([
    ['*斜体*\n次', '<p><em>斜体</em><br>\n次</p>'],
    ['*斜体*\r\n次', '<p><em>斜体</em><br>\n次</p>'],
    ['*斜体*\r次', '<p><em>斜体</em><br>\n次</p>'],
    ['注意*\n次', '<p>注意*<br>\n次</p>'],
    ['*\n次', '<ul>\n<li></li>\n</ul>\n<p>次</p>'],
    ['a *\tb*\n次', '<p>a *\tb*<br>\n次</p>'],
    ['*斜体*𠮷\n次', '<p><em>斜体</em>𠮷<br>\n次</p>'],
  ])('1 つの * のすぐ後ろが改行や tab でも変換できる: %j', async (markdown, expected) => {
    expect(await html(markdown)).toBe(expected);
  });

  it('画像の次の行のキャプションは、キャプションのままにする', async () => {
    expect(await html('![図](/files/a.png)\n*説明*')).toContain('<figcaption>説明</figcaption>');
  });

  it('見出しの名前とアンカー、抜粋は変えない', async () => {
    const { headings, excerpt } = await renderNote('見出し\n続き\n===\n\n1 行目\n2 行目');
    expect(headings).toMatchObject([{ text: '見出し\n続き', anchor: '見出し-続き' }]);
    expect(excerpt).toBe('1 行目 2 行目');
  });
});
