import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  isExcludedLink,
  LINK_CARD_MAX,
  type LinkPageFailure,
  linkCardTitle,
  linkCardUrlsIn,
  nextLinkPageAttemptAt,
} from './link-card.js';

const ORIGIN = 'https://knowledge.example.com';

/** 本文に書いた URL（HTML の中の形）と、カードで読む URL。カードにしないなら null */
const hrefs: Record<string, string | null> = {
  'https://a.example.com/': 'https://a.example.com/',
  'http://a.example.com': 'http://a.example.com',
  'https://a.example.com/?q=1&#x26;r=2#top': 'https://a.example.com/?q=1&r=2',
  'https://a.example.com/a&#x27;b#top': "https://a.example.com/a'b",
  'https://a.example.com/#other': 'https://a.example.com/',
  'https://a.example.com/@user': 'https://a.example.com/@user',
  'https://knowledge.example.com.evil.example/': 'https://knowledge.example.com.evil.example/',
  [`https://a.example.com/${'x'.repeat(1978)}`]: `https://a.example.com/${'x'.repeat(1978)}`,
  [`https://a.example.com/${'x'.repeat(1979)}`]: null,
  'https://user:pass@a.example.com/': null,
  'https://user@a.example.com/': null,
  'https://knowledge.example.com/books/1': null,
  'https://KNOWLEDGE.example.com/books/1': null,
  'https://knowledge.example.com': null,
  'https://knowledge.example.com:443/search': null,
  'http://knowledge.example.com/search': null,
  'https://knowledge.example.com.?q=1': null,
  'https://a.knowledge.example.com:443/': 'https://a.knowledge.example.com:443/',
  'https://a.example.com/?u=https://knowledge.example.com/':
    'https://a.example.com/?u=https://knowledge.example.com/',
  'https://日本語.example.com/': null,
  'https://a.example.com/a b': null,
  'ftp://a.example.com/': null,
  'javascript:alert(1)': null,
  'https://': null,
  '': null,
};
const slot = (href: string) => `<p class="link-card-slot"><a href="${href}">x</a></p>`;
const plain = (href: string) => `<p><a href="${href}">x</a></p>`;
const entries = Object.entries(hrefs);

const bodies = [
  { name: '何もない', html: '', urls: [] },
  ...entries.map(([href, url]) => ({
    name: `1 つ: ${href.slice(0, 60)}（${href.length} 字）`,
    html: slot(href),
    urls: url === null ? [] : [url],
  })),
  ...entries.map(([href]) => ({
    name: `印でない: ${href.slice(0, 60)}（${href.length} 字）`,
    html: plain(href),
    urls: [],
  })),
  // 2 つの並び。同じページを指すものは 1 つにする
  ...entries.flatMap(([a, urlA]) =>
    entries.map(([b, urlB]) => ({
      name: `2 つ: ${a.slice(0, 60)}（${a.length} 字）・${b.slice(0, 60)}（${b.length} 字）`,
      html: slot(a) + slot(b),
      urls: [urlA, urlA === urlB ? null : urlB].filter((url) => url !== null),
    })),
  ),
  // 上限の手前・ちょうど・超え。カードにしない URL は数えない
  ...[LINK_CARD_MAX - 1, LINK_CARD_MAX, LINK_CARD_MAX + 1].map((count) => {
    const urls = Array.from({ length: count }, (_, i) => `https://a.example.com/${i}`);
    return {
      name: `${count} 個`,
      html: urls.map((url) => slot('ftp://x/') + slot(url)).join(''),
      urls: urls.slice(0, 30),
    };
  }),
];

oracleProperty({
  id: 'link-card-urls',
  owns: [
    'src/domain/link-card.ts#linkCardUrl',
    'src/domain/link-card.ts#urlHost',
    'src/domain/link-card.ts#linkCardUrlsIn',
  ],
  law: {
    statement:
      'カードにするのは、印の付いた http か https の URL だけ。このサービス自身・利用者名を含むもの・DB の索引に収まらないものは除き、# の先は落として、同じページは 1 つに、1 つの本文で 30 個までにする。',
    authority: '依頼「外のサイトのリンクのカード表示」と linkCardUrl・linkCardUrlsIn のコメント',
    limits: '名前が指す先のアドレスは見ない（アダプターの address.oracle.test.ts）。',
  },
  histories: bodies,
  label: ({ name }) => name,
  model: ({ urls }) => urls,
  driver: ({ html }, observe) => {
    try {
      observe('URL', linkCardUrlsIn(html, ORIGIN));
    } catch (error) {
      observe('URL', { error: String(error) });
    }
  },
  check: (_, trace, expected) =>
    differs('URL', 'カードにする URL', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '# の先を残す',
      history: { enumerated: '1 つ: https://a.example.com/#other（28 字）' },
      law: 'カードにする URL',
      corrupt: () => [{ checkpoint: 'URL', value: ['https://a.example.com/#other'] }],
    },
  ],
});

/** ブラウザーがその URL でつなぐホスト。URL として読めなければ null */
const connectsTo: Record<string, string | null> = {
  'https://example.com/a': 'example.com',
  'http://EXAMPLE.com.:8080/?q#x': 'example.com',
  'http://%65xample.com/': 'example.com',
  'https://www.example.com/': 'www.example.com',
  'https://a.b.Example.com./': 'a.b.example.com',
  'https://notexample.com/': 'notexample.com',
  'https://example.com.evil.example/': 'example.com.evil.example',
  'https://example.com@evil.example/': 'evil.example',
  'https://evil.example/example.com?u=https://example.com/': 'evil.example',
  'https://xn--r8jz45g.jp/': 'xn--r8jz45g.jp',
  'https://例え.jp/': 'xn--r8jz45g.jp',
  'https://www.%E4%BE%8B%E3%81%88.jp/': 'www.xn--r8jz45g.jp',
  'http://93.184.216.34/': '93.184.216.34',
  'http://1572395042/': '93.184.216.34',
  'http://193.184.216.34/': '193.184.216.34',
  'http://[2606:2800:0::1]/': '[2606:2800::1]',
  'https://example.com:99999/': null,
  '/example.com': null,
};
/** 除くサイト。契約がそろえた形 */
const excludedLists = [
  [],
  ['example.com'],
  ['www.example.com'],
  ['com'],
  ['evil.example', 'example.com'],
  ['xn--r8jz45g.jp'],
  ['93.184.216.34'],
  ['[2606:2800::1]'],
];

oracleProperty({
  id: 'link-excluded',
  owns: ['src/domain/link-card.ts#isExcludedLink'],
  law: {
    statement:
      '除いたサイトの URL は、スキーム・ポート・大文字・末尾のドット・パーセントの書き方によらず、サブドメインも含めて見分ける。名前の一部が同じだけのサイトと、ほかの IP アドレスには当てない。',
    authority: '依頼「カードにしないサイトを選べる」と isExcludedLink のコメント',
    limits:
      '除くサイトの書き方のそろえ方は apps/web/lib/list-from-text.oracle.test.ts で確かめる。',
  },
  histories: excludedLists.flatMap((hosts) =>
    Object.keys(connectsTo).map((url) => ({ hosts, url })),
  ),
  label: ({ hosts, url }) => `[${hosts.join()}] ${url}`,
  model: ({ hosts, url }) => {
    const labels = connectsTo[url]?.split('.') ?? [];
    const sites = labels.map((_, i) => labels.slice(i).join('.'));
    return hosts.some((host) => sites.includes(host));
  },
  driver: ({ hosts, url }, observe) => {
    try {
      observe('除く', isExcludedLink(url, hosts));
    } catch (error) {
      observe('除く', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('除く', '除いたサイトか', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '名前の終わりが同じだけのサイトも除く',
      history: { enumerated: '[example.com] https://notexample.com/' },
      law: '除いたサイトか',
      corrupt: () => [{ checkpoint: '除く', value: true }],
    },
  ],
});

/** 失敗のわけごとに、待てば読めるかもしれないか。daily は 1 日ごとに試し続ける */
const reasons: Record<LinkPageFailure, boolean | 'daily'> = {
  TIMEOUT: true,
  CONNECTION_FAILED: true,
  SAVE_FAILED: true,
  HTTP_429: true,
  HTTP_500: true,
  HTTP_503: true,
  HTTP_404: false,
  HTTP_403: false,
  HTTP_204: false,
  ADDRESS_NOT_ALLOWED: false,
  HOST_NOT_ALLOWED: false,
  HOST_EXCLUDED: 'daily',
  TOO_MANY_REDIRECTS: false,
  NOT_HTML: false,
  NO_TITLE: false,
};
const now = new Date('2027-01-01T10:00:00+09:00');

oracleProperty({
  id: 'link-page-retry',
  owns: ['src/domain/link-card.ts#nextLinkPageAttemptAt', 'src/domain/link-card.ts#isTemporary'],
  law: {
    statement:
      '待てば読めるかもしれない失敗だけを、10 分・1 時間・6 時間あけて 3 回まで読み直し、ほかの失敗と 4 回目の失敗ではあきらめる。転送先か画像が除いたサイトにあるページは、除くのをやめれば読めるので、何回目でも 1 日あけて読み直す。',
    authority: 'RETRY_MINUTES と EXCLUDED_RETRY_MS のコメント',
    limits: '時刻どおりに呼ばれるかは、保存の共通テスト（listDue）で確かめる。',
  },
  histories: Object.entries(reasons).flatMap(([reason, temporary]) =>
    [1, 2, 3, 4, 5].map((attempts) => ({
      reason: reason as LinkPageFailure,
      temporary,
      attempts,
    })),
  ),
  label: ({ reason, attempts }) => `${reason} ${attempts} 回目`,
  model: ({ temporary, attempts }) => {
    if (temporary === 'daily') return new Date('2027-01-02T10:00:00+09:00').toISOString();
    const times = ['10:10', '11:00', '16:00'].map((t) => new Date(`2027-01-01T${t}:00+09:00`));
    return (temporary && times[attempts - 1]?.toISOString()) || null;
  },
  driver: ({ reason, attempts }, observe) =>
    observe('次', nextLinkPageAttemptAt(reason, attempts, now)?.toISOString() ?? null),
  check: (_, trace, expected) => differs('次', '次に読む時刻', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'ないページを読み続ける',
      history: { enumerated: 'HTTP_404 1 回目' },
      law: '次に読む時刻',
      corrupt: () => [{ checkpoint: '次', value: '2027-01-01T01:10:00.000Z' }],
    },
  ],
});

const titles: Record<string, string | null> = {
  題: '題',
  '  前後と\n 途中の\t空白 ': '前後と 途中の 空白',
  '': null,
  ' \n\u3000': null,
  '\u0000\u0007': null,
  '\u202e逆\u2066向き\u2069': '逆向き',
  ['𠮷'.repeat(200)]: '𠮷'.repeat(200),
  ['𠮷'.repeat(201)]: `${'𠮷'.repeat(200)}…`,
};

oracleProperty({
  id: 'link-card-text',
  owns: ['src/domain/link-card.ts#cardText'],
  law: {
    statement:
      '相手のページの文字は、空白を 1 つにそろえ、表示を崩せる記号を除いて 1 行にし、長ければ文字の途中で切らずに縮める。何も残らなければ、なかったものとして扱う。',
    authority: 'cardText のコメント',
    limits: '長さの上限は題で確かめる。説明は上限だけが違う。',
  },
  histories: [...Object.entries(titles), [null, null] as const].map(([text, line]) => ({
    text,
    line,
  })),
  label: ({ text }) => JSON.stringify(text)?.slice(0, 40) + String(text?.length),
  model: ({ line }) => line,
  driver: ({ text }, observe) => observe('文字', linkCardTitle(text)),
  check: (_, trace, expected) => differs('文字', 'カードの文字', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '空の題を残す',
      history: { enumerated: '""0' },
      law: 'カードの文字',
      corrupt: () => [{ checkpoint: '文字', value: '' }],
    },
  ],
});
