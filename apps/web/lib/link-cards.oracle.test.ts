// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { LinkCard } from './api';
import { fillLinkCards, findLinkCards } from './link-cards';

/** 書いた URL と、packages/markdown が公開時に書く印の中の形（& を &#x26;、' を &#x27; にする） */
const hrefs = {
  ふつう: 'https://a.example.com/x',
  'クエリーと # の先': 'https://a.example.com/x?a=1&b=2#c',
  "' と # の先": "https://a.example.com/a'b&c#d",
  ポート: 'https://a.example.com:443/%E5%9B%B3',
} as const;
const slotOf = (href: string) => {
  const written = href.replaceAll('&', '&#x26;').replaceAll("'", '&#x27;');
  return `<p class="link-card-slot"><a href="${written}">${written}</a></p>`;
};
/** 相手のページが決める文字。HTML として読ませない */
const HOSTILE = '<img src=x onerror="alert(1)"> & $& "題"';
const sizes = {
  なし: null,
  横長: [1200, 630],
  ちょうど横長: [130, 100],
  少し横長: [129, 100],
  正方形: [400, 400],
  縦長: [600, 1200],
} as const;
/** カードを取りに行った結果。ほかのカードは、本文にない URL のカードだけが返ったとき */
const answers = ['カード', '説明なし', 'ほかのカード', '空', '失敗'] as const;

oracleProperty({
  id: 'outside-link-cards',
  owns: [
    'lib/link-cards.ts#isWide',
    'lib/link-cards.ts#findLinkCards',
    'lib/link-cards.ts#fillLinkCards',
  ],
  law: {
    statement:
      '外のサイトのリンクの印は、そのノートのカードがあるものだけをカードにし、題・説明・サイトの名前・画像を見せる。リンク先は書いた URL（# の先も）のまま。横が縦の 1.3 倍以上の画像だけを大きく出す。相手のページの文字は、そのままの文字として見せる。カードがないか取れなければ、URL のリンクのまま。印がなければ取りに行かない。本文のほかの所は変えない。',
    authority: '依頼「画像付きで作る」、findLinkCards と fillLinkCards のコメント',
    limits: '1 つの本文に印は同じ URL の 2 つまで。見た目は画面を開いて確かめる。',
  },
  histories: [
    ...Object.keys(hrefs).flatMap((href) =>
      answers.flatMap((answer) =>
        Object.keys(sizes).map((size) => ({
          href: href as keyof typeof hrefs,
          answer,
          size: size as keyof typeof sizes,
          marked: true,
        })),
      ),
    ),
    { href: 'ふつう' as const, answer: 'カード' as const, size: 'なし' as const, marked: false },
  ],
  label: ({ href, answer, size, marked }) =>
    `${href}・${answer}・画像${size}${marked ? '' : '・印なし'}`,
  model: ({ href, answer, size, marked }) => {
    const url = hrefs[href];
    const filled = marked && (answer === 'カード' || answer === '説明なし');
    const image = sizes[size];
    const link = !filled
      ? { href: url, texts: [url], image: null }
      : {
          href: url,
          texts: [HOSTILE, ...(answer === 'カード' ? [HOSTILE] : []), 'a.example.com'],
          image: image && {
            kind:
              size.endsWith('横長') && size !== '少し横長' ? 'link-card-image' : 'link-card-icon',
            src: '/link-cards/i-1',
            alt: '',
            size: image.map(String),
          },
        };
    return {
      asked: marked ? ['n-1'] : [],
      links: marked ? [link, link] : [link],
      rest: '前中後',
      images: filled && image ? 2 : 0,
    };
  },
  driver: async ({ href, answer, size, marked }, observe) => {
    const url = hrefs[href];
    const image = sizes[size];
    const card: LinkCard = {
      url: answer === 'ほかのカード' ? 'https://b.example.com/' : (url.split('#')[0] ?? ''),
      title: HOSTILE,
      description: answer === '説明なし' ? null : HOSTILE,
      image: image && { url: '/link-cards/i-1', width: image[0], height: image[1] },
    };
    const asked: string[] = [];
    const linkCards = (async ({ id }: { id: string }) => {
      asked.push(id);
      if (answer === '失敗') throw new Error('届かない');
      return { cards: answer === '空' ? [] : [card] };
    }) as unknown as Parameters<typeof findLinkCards>[1]['linkCards'];
    const html = marked
      ? `<p>前</p>${slotOf(url)}<p>中</p>${slotOf(url)}<p>後</p>`
      : `<p>前中後</p><p><a href="${url}">${url}</a></p>`;
    const shown = await findLinkCards(html, { linkCards }, 'n-1')
      .then((cards) => fillLinkCards(html, cards))
      .catch((error) => `落ちた: ${error}`);
    const { body } = new DOMParser().parseFromString(shown, 'text/html');
    const links = [...body.querySelectorAll('a')].map((a) => {
      const img = a.querySelector('img');
      const texts = [...a.querySelectorAll('.link-card-text > span')].map((s) => s.textContent);
      return {
        href: a.getAttribute('href'),
        texts: texts.length > 0 ? texts : [a.textContent],
        image: img && {
          kind: img.className,
          src: img.getAttribute('src'),
          alt: img.getAttribute('alt'),
          size: [img.getAttribute('width'), img.getAttribute('height')],
        },
      };
    });
    const images = body.querySelectorAll('img').length;
    for (const a of body.querySelectorAll('a')) a.remove();
    observe('本文', { asked, links, rest: body.textContent, images });
  },
  check: (_, trace, expected) => differs('本文', '本文のカード', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'カードがなくてもリンクを消す',
      history: { enumerated: 'ふつう・空・画像なし' },
      law: '本文のカード',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), links: [] } })),
    },
  ],
});
