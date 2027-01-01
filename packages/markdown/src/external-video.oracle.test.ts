import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { renderNote } from './index.js';

const ID = 'dQw4w9WgXcQ';
const FILE = 'c47b25e8-1111-4000-8000-00000000abcd';
const TEAM = 'https://contoso.sharepoint.com/sites/Team/_layouts/15/embed.aspx';
const STREAM = TEAM.replace('embed.aspx', 'stream.aspx');
/** アドレスバーの URL の id。SharePoint は「.」と「_」も符号にする */
const PATH =
  '%2Fsites%2FTeam%2FShared%20Documents%2F%E6%89%8B%E9%A0%86%5F1%20%28%E6%A1%88%29%2Emp4';
const SHOWN_PATH = encodeURIComponent('/sites/Team/Shared Documents/手順_1 (案).mp4');
const page = (start?: number) =>
  `https://www.youtube.com/watch?v=${ID}${start === undefined ? '' : `&t=${start}`}`;

/** 書く URL と、再生できる動画ならそのページの URL */
const urls: Record<string, string | null> = {
  [`https://www.youtube.com/watch?v=${ID}`]: page(),
  [`https://youtube.com/watch?list=PL1&v=${ID}&t=1h2m3s`]: page(3723),
  [`http://m.youtube.com/watch?v=${ID}&t=90`]: page(90),
  [`https://music.youtube.com/watch?v=${ID}&t=1m30s`]: page(90),
  [`https://youtu.be/${ID}?si=abc&t=5s`]: page(5),
  [`https://youtu.be/${ID}?t=x5`]: page(),
  [`https://www.youtube.com/shorts/${ID}`]: page(),
  [`https://www.youtube.com/live/${ID}?feature=share`]: page(),
  [`https://www.youtube.com/embed/${ID}?start=30`]: page(30),
  [`https://www.youtube-nocookie.com/embed/${ID}`]: page(),
  // 動画でないページ、ID の長さ違い、似た名前のホスト
  'https://www.youtube.com/embed/videoseries?list=PL1': null,
  'https://www.youtube.com/embed/live_stream?channel=UC1': null,
  'https://www.youtube.com/@channel': null,
  'https://www.youtube.com/watch': null,
  [`https://www.youtube.com/watch?v=${ID}x`]: null,
  [`https://youtu.be/${ID.slice(1)}`]: null,
  [`https://youtu.be/${ID}/x`]: null,
  [`https://www.youtube.com.evil.example/watch?v=${ID}`]: null,
  [`https://evil.example/embed/${ID}`]: null,
  [`https://www.youtube.com:8443/watch?v=${ID}`]: null,
  [`https://www.youtube-nocookie.com/watch?v=${ID}`]: null,
  [`${TEAM}?UniqueId=${FILE}`]: `${TEAM}?UniqueId=${FILE}`,
  [`${TEAM}?uniqueID=${FILE}&embed=%7B%22ust%22%3Atrue%7D&referrer=StreamWebApp`]: `${TEAM}?uniqueID=${FILE}&embed=%7B%22ust%22%3Atrue%7D&referrer=StreamWebApp`,
  [`https://contoso-my.sharepoint.com/personal/a_contoso_com/_layouts/15/embed.aspx?UniqueId=${FILE}`]: `https://contoso-my.sharepoint.com/personal/a_contoso_com/_layouts/15/embed.aspx?UniqueId=${FILE}`,
  [`https://contoso.sharepoint.com/_layouts/15/embed.aspx?UniqueId=${FILE}`]: `https://contoso.sharepoint.com/_layouts/15/embed.aspx?UniqueId=${FILE}`,
  [`${STREAM}?id=${PATH}`]: `${STREAM}?id=${SHOWN_PATH}`,
  [`${STREAM}?id=${PATH}&referrer=StreamWebApp.Web&referrerScenario=AddressBarCopied.view.1`]: `${STREAM}?id=${SHOWN_PATH}`,
  [`${TEAM}?id=${PATH}`]: `${STREAM}?id=${SHOWN_PATH}`,
  [`https://contoso-my.sharepoint.com/personal/a_contoso_com/_layouts/15/stream.aspx?id=%2Fpersonal%2Fa%2Emp4`]: `https://contoso-my.sharepoint.com/personal/a_contoso_com/_layouts/15/stream.aspx?id=%2Fpersonal%2Fa.mp4`,
  [STREAM]: null,
  [`${STREAM}?id=https%3A%2F%2Fevil.example%2Fa.mp4`]: null,
  [`${STREAM}?UniqueId=${FILE}`]: null,
  [`https://evil.example/_layouts/15/stream.aspx?id=${PATH}`]: null,
  [TEAM]: null,
  [`${TEAM}?UniqueId=1`]: null,
  [`http://contoso.sharepoint.com/_layouts/15/embed.aspx?UniqueId=${FILE}`]: null,
  [`https://sharepoint.com/_layouts/15/embed.aspx?UniqueId=${FILE}`]: null,
  [`https://contoso.sharepoint.com.evil.example/_layouts/15/embed.aspx?UniqueId=${FILE}`]: null,
  [`https://contoso.sharepoint.com/sites/Team/SitePages/embed.aspx?UniqueId=${FILE}`]: null,
  'https://contoso.sharepoint.com/:v:/s/Team/Eabc?e=x': null,
};

/** 書き方。title は、動画の枠に出す名前（なければ null）。枠にしない書き方では undefined */
const forms: Record<string, { write: (url: string) => string; title?: string | null }> = {
  'URL だけの行': { write: (url) => `前\n\n${url}\n\n後`, title: null },
  '<URL> だけの行': { write: (url) => `<${url}>`, title: null },
  埋め込みコード: {
    write: (url) =>
      `<iframe width="560" height="315" src="${url.replaceAll('&', '&amp;')}" title="YouTube video player" allowfullscreen></iframe>`,
    title: null,
  },
  'div で包んだ埋め込みコード': {
    write: (url) =>
      `<div style="max-width: 640px"><div style="position: relative;"><iframe src="${url}" title="操作&#10;&#10;&lt;1&gt;.mp4"></iframe></div></div>`,
    title: '操作 <1>.mp4',
  },
  文の中: { write: (url) => `参考: ${url}` },
  説明を付けたリンク: { write: (url) => `[動画](${url})` },
  見出し: { write: (url) => `## ${url}` },
  リスト: { write: (url) => `- ${url}` },
  文字の付いた埋め込みコード: { write: (url) => `<iframe src="${url}"></iframe> 大事な文` },
  画像の付いた埋め込みコード: {
    write: (url) =>
      `<div><iframe src="${url}"></iframe><img src="https://example.com/a.png"></div>`,
  },
  '2 つ続けた埋め込みコード': { write: (url) => `<iframe src="${url}"></iframe>`.repeat(2) },
  コードブロック: { write: (url) => `\`\`\`\n${url}\n\`\`\`` },
};

const histories = Object.entries(forms).flatMap(([form, { write, title }]) =>
  Object.entries(urls).map(([url, video]) => ({ form, url, video, title, markdown: write(url) })),
);

oracleProperty({
  id: 'external-video-slots',
  owns: [
    'src/index.ts#rehypeBareLinkSlots',
    'src/index.ts#remarkVideoCodes',
    'src/index.ts#videoCode',
    'src/index.ts#bareLinkIn',
    'src/index.ts#slotOf',
  ],
  law: {
    statement:
      '最上位に YouTube か SharePoint の動画の URL か埋め込みコードだけを書いたときだけ、その動画の印になる。ほかの URL と書き方は印にならず、本文のどの iframe も動かず、書いた URL か文字が残る。',
    authority:
      'externalVideo と rehypeBareLinkSlots のコメント、依頼「動画をノートの中で再生する」',
    limits: '動画が本当にあるか、見る人が読めるかは調べない。',
  },
  histories,
  label: ({ form, url }) => `${form}: ${url}`,
  model: ({ video, title }) =>
    title === undefined || video === null
      ? { slots: [], kept: true, frames: 0 }
      : { slots: [{ href: video, text: title ?? video }], kept: true, frames: 0 },
  driver: async ({ markdown, url }, observe) => {
    try {
      const { html } = await renderNote(markdown);
      const plain = (text: string) =>
        text.replaceAll('&#x26;', '&').replaceAll('&#x3C;', '<').replaceAll('&amp;', '&');
      const slots = [
        ...html.matchAll(/<p class="external-video-slot"><a href="([^"]*)">([^<]*)<\/a><\/p>/g),
      ].map(([, href = '', text = '']) => ({ href: plain(href), text: plain(text) }));
      observe('変換', {
        slots,
        kept: slots.length > 0 || plain(html).includes(url),
        frames: html.split('<iframe').length - 1,
      });
    } catch (error) {
      observe('変換', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('変換', '動画の印', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '知らないサイトも印にする',
      history: { enumerated: `URL だけの行: https://evil.example/embed/${ID}` },
      law: '動画の印',
      corrupt: () => [
        {
          checkpoint: '変換',
          value: {
            slots: [{ href: `https://evil.example/embed/${ID}`, text: '' }],
            kept: true,
            frames: 0,
          },
        },
      ],
    },
  ],
});
