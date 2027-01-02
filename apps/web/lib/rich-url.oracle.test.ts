// @vitest-environment jsdom
import { renderNote } from '@knowledge/markdown';
import { oracleProperty, pass, violation } from '@tanstack/oracles';
import { richMarkdown } from './rich-markdown';

/** URL に使える ASCII の記号。メンションと番号に見える並びも入れる */
const symbols = [...'!"#$%&\'()*+,-./:;=?@^_`{}~', '[]', '&copy;', '~~', '**', '$$'];
/** 記号を置く所。終わりは、どれも文の記号と迷わない文字にする */
const urls = symbols.flatMap((mark) => [
  `a.example/a${mark}b`,
  `a.example/${mark}b`,
  `a.example/a${mark}/b`,
  `a.example/${mark}a${mark}/b`,
  `a.example/?x=${mark}1&y=${mark}2`,
]);
const plain = ['a.example', 'a.example/', 'a.example/a', 'a.example/#12', 'a.example/@sato'];
/** < か > を含む URL。文字で書いたものはその手前で終わるので、リンクでだけ調べる */
const tagged = [
  'a.example/a<br>c',
  'a.example/<!--b-->c',
  'a.example/a<b',
  'a.example/</a>_b_',
  'a.example/a>b',
  'a.example/a>',
];
/** URL に付けたリンク */
const anchor = (url: string) =>
  `<a href="${/^www/i.test(url) ? 'http://' : ''}${url.replaceAll('"', '&quot;')}">${url}</a>`;

/** URL を文字で書いた所と、そこに見える文字 */
const places: Record<
  string,
  readonly [html: (url: string) => string, text: (url: string) => string]
> = {
  文の中: [(url) => `<p><b>参考</b> ${url} です</p>`, (url) => `参考 ${url} です`],
  日本語の間: [(url) => `<p><b>参考</b>：${url}です。</p>`, (url) => `参考：${url}です。`],
  全角の括弧の中: [(url) => `<p><b>参考</b>（${url}）</p>`, (url) => `参考（${url}）`],
  半角の括弧の中: [(url) => `<p><b>a</b> (${url}) b</p>`, (url) => `a (${url}) b`],
  角括弧の中: [(url) => `<p><b>参考</b> [注 ${url} ]</p>`, (url) => `参考 [注 ${url} ]`],
  太字: [(url) => `<p><b>${url}</b>を見る</p>`, (url) => `${url}を見る`],
  英字が続く太字: [(url) => `<p>a <b>b ${url}</b>c</p>`, (url) => `a b ${url}c`],
  取り消し線: [(url) => `<p>旧 <s>${url}</s> 新</p>`, (url) => `旧 ${url} 新`],
  見出し: [(url) => `<h2>題 ${url}</h2>`, (url) => `題 ${url}`],
  表のセルの行: [
    (url) =>
      `<table><tr><td>a</td><td>b</td></tr><tr><td>c<br>${url}<br>d</td><td>e</td></tr></table>`,
    (url) => `abc${url}de`,
  ],
  リンク: [(url) => `<p><b>a</b> ${anchor(url)} b</p>`, (url) => `a ${url} b`],
  日本語の間のリンク: [
    (url) => `<p><b>参考</b>は${anchor(url)}を見る</p>`,
    (url) => `参考は${url}を見る`,
  ],
};

/** 公開した 1 つの塊の文字と、その中のリンク */
interface Shown {
  text: string;
  links: { text: string; href: string }[];
}

const squash = (text: string) => text.replace(/\s/g, '');
/** 行き先を、% の形に直したかによらずに比べる形 */
const target = (url: string) =>
  new URL(url).href.replace(/%([\da-f]{2})/gi, (_, code: string) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  );

oracleProperty({
  id: 'pasted-text-urls',
  owns: [
    'lib/rich-phrasing.ts#bareUrl',
    'lib/rich-phrasing.ts#runsOf',
    'lib/rich-phrasing.ts#escapeLine',
    'lib/rich-markdown.ts#link',
    'lib/rich-markdown.ts#readsAlone',
  ],
  law: {
    statement:
      '書式のある文章の中に文字で書いた URL は、始まり（https:// と www.）・中の記号・書いた所によらず、公開すると同じ文字と行き先のリンクになり、前後の文字も変わらない',
    authority: 'issue #693 の完了条件「https:// でも www. でも、公開すると同じ文字と行き先になる」',
    limits:
      '文字で書いた URL の < > | と \\、対にならない角括弧、記号で終わる URL（文の記号と見分けられない）、日本語を含む URL は rich-markdown.test.ts で例を確かめる',
  },
  histories: [
    ...['https://', 'www.'].flatMap((head) =>
      Object.keys(places).map((place) => ({ head, place })),
    ),
    // 大文字と小文字は書いた所によらないので、1 か所だけで調べる
    { head: 'HTTP://', place: '文の中' },
    { head: 'WWW.', place: '文の中' },
  ].map(({ head, place }) => ({
    head,
    place,
    urls: [...plain, ...urls, ...(place.endsWith('リンク') ? tagged : [])].map((url) => head + url),
  })),
  label: ({ head, place }) => `${place}の ${head}`,
  model: ({ urls, place }) =>
    urls.map((url) => ({
      text: squash(places[place]?.[1](url) ?? ''),
      url,
      href: target(/^www/i.test(url) ? `http://${url}` : url),
    })),
  driver: async ({ urls, place }, observe) => {
    const source = document.createElement('div');
    // 1 つずつ変換すると時間がかかるので、URL ごとの塊を並べて 1 度に変換する
    source.innerHTML = urls
      .map(
        (url) =>
          places[place]?.[0](
            url.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
          ) ?? '',
      )
      .join('');
    try {
      const rich = richMarkdown(source.innerHTML, source.textContent, 'https://knowledge.example');
      const { html } = await renderNote(rich?.markdown ?? '', {
        resolveNumber: () => '0190c3a2-1111-7000-8000-00000000000a',
        resolveMention: (handle) => `u-${handle}`,
      });
      const { body } = new DOMParser().parseFromString(html, 'text/html');
      for (const mark of body.querySelectorAll('.heading-anchor')) mark.remove();
      observe(
        '公開',
        [...body.children].map((block) => ({
          text: squash(block.textContent),
          links: [...block.querySelectorAll('a')].map((a) => ({
            text: a.textContent,
            href: target(a.href),
          })),
        })) satisfies Shown[],
      );
    } catch (error) {
      observe('公開', { threw: String(error) });
    }
  },
  check: (_, trace, expected) => {
    const blocks = trace[0]?.value;
    if (!Array.isArray(blocks) || blocks.length !== expected.length)
      return violation('公開', JSON.stringify(blocks), '塊の数が同じ');
    for (const [index, { text, url, href }] of expected.entries()) {
      const shown = blocks[index] as Shown;
      if (shown.text !== text) return violation('公開', `${shown.text} ≠ ${text}`, '文字が同じ');
      const [link, ...others] = shown.links;
      if (link?.text !== url || link.href !== href || others.length > 0)
        return violation('公開', `${url} → ${JSON.stringify(shown.links)}`, '行き先が同じ');
    }
    return pass;
  },
  calibrations: [
    {
      name: '逃がす印が行き先に混ざる',
      history: { enumerated: '文の中の www.' },
      law: '行き先が同じ',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: (o.value as Shown[]).map(({ text, links }) => ({
            text,
            links: links.map((link) => ({ ...link, href: `${link.href}\\` })),
          })),
        })),
    },
    {
      name: '逃がす印が文字に混ざる',
      history: { enumerated: '文の中の www.' },
      law: '文字が同じ',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: (o.value as Shown[]).map((shown) => ({ ...shown, text: `${shown.text}\\` })),
        })),
    },
  ],
});
