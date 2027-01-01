import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { decodePage, readPageMeta } from './html.js';

/** 結果を記録する。例外も結果として残す */
function observeOutcome(observe: (checkpoint: '題', value: unknown) => void, run: () => unknown) {
  try {
    observe('題', run());
  } catch (error) {
    observe('題', { error: String(error) });
  }
}

/** 題の書き方と、読み取れる題。並べたとき、先のものを優先する */
const titles = {
  'og:title': { html: '<meta property="og:title" content="共有の題">', title: '共有の題' },
  'name の og:title': { html: "<META NAME='OG:Title' CONTENT='大文字の題'>", title: '大文字の題' },
  'twitter:title': { html: '<meta name="twitter:title" content="別の題">', title: '別の題' },
  title: { html: '<title>A &amp; B</title>', title: 'A & B' },
  '空の og:title': { html: '<meta property="og:title" content=" ">', title: null },
  '中身のない og:title': { html: '<meta property="og:title">', title: null },
  'コメントの中の title': { html: '<!-- <title>偽</title> -->', title: null },
  'script の中の title': { html: '<script>"<title>偽</title>"</script>', title: null },
  'svg の中の title': { html: '<body><svg><title>偽</title></svg>', title: null },
} as const;
type Name = keyof typeof titles;
const names = Object.keys(titles) as Name[];
const rank = (name: Name) => (name === 'twitter:title' ? 1 : name === 'title' ? 2 : 0);

oracleProperty({
  id: 'link-page-title',
  owns: ['src/link-cards/html.ts#readPageMeta'],
  law: {
    statement:
      '題は、どの順に書かれていても、共有用の og:title、twitter:title、title 要素の順に選ぶ。同じ種類なら先に書かれたものを使い、空のものと、コメント・script・svg の中の題は使わない。',
    authority: 'SOURCES と readPageMeta のコメント',
    limits: '3 つまでの並び。body のあとの title 要素は題とみなさない。',
  },
  histories: names.flatMap((a) =>
    names.flatMap((b) => [[a, b], ...names.map((c) => [a, b, c])] as Name[][]),
  ),
  label: (list) => list.join(' → '),
  model: (list) => {
    const body = list.indexOf('svg の中の title');
    const usable = list.filter(
      (name, i) => titles[name].title !== null && !(name === 'title' && body >= 0 && body < i),
    );
    const [best] = usable.toSorted((a, b) => rank(a) - rank(b));
    return best === undefined ? null : titles[best].title;
  },
  driver: (list, observe) =>
    observeOutcome(
      observe,
      () => readPageMeta(list.map((name) => titles[name].html).join('\n')).title,
    ),
  check: (_, trace, expected) => differs('題', 'カードの題', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '後に書かれた title を優先する',
      history: { enumerated: 'og:title → title' },
      law: 'カードの題',
      corrupt: () => [{ checkpoint: '題', value: 'A & B' }],
    },
  ],
});

/** 「あいう題」を、それぞれの文字コードで書いたバイト列 */
const codes = {
  'utf-8': [...Buffer.from('あいう題')],
  'BOM の付いた utf-8': [...Buffer.from('あいう題')],
  shift_jis: [0x82, 0xa0, 0x82, 0xa2, 0x82, 0xa4, 0x91, 0xe8],
  'euc-jp': [0xa4, 0xa2, 0xa4, 0xa4, 0xa4, 0xa6, 0xc2, 0xea],
} as const;
type Code = keyof typeof codes;
const headers = [null, 'utf-8', 'Shift_JIS', 'euc-jp', 'unknown-1'];
const metas = [...headers, 'utf-16', 'UTF-16LE'];
const known = (label: string | null) => (label === 'unknown-1' ? null : label);
const same = (label: string | null, code: Code) => label?.toLowerCase() === code;

oracleProperty({
  id: 'link-page-charset',
  owns: ['src/link-cards/html.ts#decodePage', 'src/link-cards/html.ts#decoderNamed'],
  law: {
    statement:
      '文字コードは、BOM があればそれに、なければ Content-Type の宣言、先頭の meta の宣言の順に従い、知らない名前は宣言がないものとし、どちらもなければ中身から見分ける。meta の utf-16 は UTF-8 と読む。違う文字コードを宣言したページのほかは、題が化けない。',
    authority: 'decodePage のコメント（HTML の規格の順）',
    limits: 'UTF-16 の BOM の付いたページは html.test.ts で確かめる。',
  },
  histories: (Object.keys(codes) as Code[]).flatMap((code) =>
    headers.flatMap((header) => metas.map((meta) => ({ code, header, meta }))),
  ),
  label: ({ code, header, meta }) => `${code}・Content-Type ${header}・meta ${meta}`,
  model: ({ code, header, meta }) => {
    if (code === 'BOM の付いた utf-8') return true;
    const label = known(header) ?? known(meta);
    return label === null || same(label.replace(/^utf-16.*/i, 'utf-8'), code);
  },
  driver: ({ code, header, meta }, observe) => {
    const bytes = Buffer.concat([
      Buffer.from(code === 'BOM の付いた utf-8' ? '\ufeff' : ''),
      Buffer.from(meta === null ? '<title>' : `<meta charset="${meta}"><title>`),
      Buffer.from(codes[code]),
    ]);
    const type = header === null ? 'text/html' : `text/html; charset=${header}`;
    observeOutcome(observe, () => decodePage(bytes, type).endsWith('<title>あいう題'));
  },
  check: (_, trace, expected) => differs('題', '化けないこと', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'いつも UTF-8 とみなす',
      history: { enumerated: 'shift_jis・Content-Type Shift_JIS・meta null' },
      law: '化けないこと',
      corrupt: () => [{ checkpoint: '題', value: false }],
    },
  ],
});
