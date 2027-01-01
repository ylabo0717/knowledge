// @vitest-environment jsdom
import { EXTERNAL_VIDEO_ORIGINS } from '@knowledge/contract';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import { fillExternalVideos } from './external-video';

const FILE = 'c47b25e8-1111-4000-8000-00000000abcd';
const player = `https://contoso.sharepoint.com/sites/Team/_layouts/15/embed.aspx?UniqueId=${FILE}`;

/** 印の行き先（HTML に書いた形）と、読み込む枠の URL・開くリンク・サイト。印を枠にしてはいけないものは null */
const videos = {
  youtube: {
    href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    frame: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&playsinline=1',
    page: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    site: 'YouTube',
  },
  途中から: {
    href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&#x26;t=30',
    frame: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&playsinline=1&start=30',
    page: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30',
    site: 'YouTube',
  },
  sharepoint: {
    href: `${player}&#x26;embed=%7B%22ust%22%3Atrue%7D`,
    frame: `${player}&embed=%7B%22ust%22%3Atrue%7D`,
    page: `${player}&embed=%7B%22ust%22%3Atrue%7D`,
    site: 'SharePoint',
  },
  sharepointの動画のページ: {
    href: 'https://contoso.sharepoint.com/sites/Team/_layouts/15/stream.aspx?id=%2Fsites%2FTeam%2Fa.mp4',
    frame:
      'https://contoso.sharepoint.com/sites/Team/_layouts/15/embed.aspx?id=%2Fsites%2FTeam%2Fa.mp4',
    page: 'https://contoso.sharepoint.com/sites/Team/_layouts/15/stream.aspx?id=%2Fsites%2FTeam%2Fa.mp4',
    site: 'SharePoint',
  },
  名前に記号のある動画: {
    href: 'https://contoso.sharepoint.com/sites/Team/_layouts/15/stream.aspx?id=%2Fsites%2FTeam%2Fa&#x27;b.mp4',
    frame:
      "https://contoso.sharepoint.com/sites/Team/_layouts/15/embed.aspx?id=%2Fsites%2FTeam%2Fa'b.mp4",
    page: "https://contoso.sharepoint.com/sites/Team/_layouts/15/stream.aspx?id=%2Fsites%2FTeam%2Fa'b.mp4",
    site: 'SharePoint',
  },
  知らないサイト: { href: 'https://evil.example/embed/dQw4w9WgXcQ', frame: null },
  スクリプト: { href: 'javascript:alert(1)', frame: null },
} as const;
/** 名前（HTML に書いた形）と、読める文字 */
const names = {
  なし: null,
  ふつう: { html: '操作.mp4', text: '操作.mp4' },
  記号: { html: '&#x3C;b> "a" onload="x" &#x26;', text: '<b> "a" onload="x" &' },
};

const histories = Object.entries(videos).flatMap(([kind, video]) =>
  Object.entries(names).flatMap(([named, name]) =>
    (['ja', 'en'] as const).map((locale) => ({ kind, video, named, name, locale })),
  ),
);

/** 画面の CSP の frame-src が、その URL の枠を許すか */
const allowed = (url: string) =>
  EXTERNAL_VIDEO_ORIGINS.some((origin) => {
    const [, suffix] = origin.split('*');
    return suffix === undefined
      ? new URL(url).origin === origin
      : new URL(url).origin.endsWith(suffix);
  });

oracleProperty({
  id: 'external-video-frames',
  owns: ['lib/external-video.ts#fillExternalVideos'],
  law: {
    statement:
      '外部の動画の印は、押す前には何も読み込まず、画面の CSP が許すそのサイトの枠だけを開くボタンになる。知らない行き先の印はリンクのまま残る。名前に何を書いても要素や属性は増えない。',
    authority: 'lib/external-video.ts のコメント、依頼「動画をノートの中で再生する」',
    limits: 'ボタンを押したあとの動きは app/body-html.test.tsx で確かめる。',
  },
  histories,
  label: ({ kind, named, locale }) => [kind, named, locale].join('/'),
  model: ({ video, name, locale }) => {
    const href = video.href.replaceAll('&#x26;', '&').replaceAll('&#x27;', "'");
    if (video.frame === null) {
      return { frame: null, loads: 0, link: href, title: null, name: null, handlers: 0 };
    }
    return {
      frame: { url: video.frame, allowed: true },
      loads: 0,
      link: video.page,
      title: name?.text ?? (locale === 'ja' ? `${video.site} の動画` : `${video.site} video`),
      name: name?.text ?? null,
      handlers: 0,
    };
  },
  driver: ({ video, name, locale }, observe) => {
    try {
      const root = document.createElement('div');
      root.innerHTML = fillExternalVideos(
        `<p class="external-video-slot"><a href="${video.href}">${name?.html ?? video.href}</a></p>`,
        wordsIn('BodyCards', locale),
        locale,
      );
      const button = root.querySelector('button');
      const url = button?.dataset.frameUrl;
      observe('表示', {
        frame: url === undefined ? null : { url, allowed: allowed(url) },
        loads: root.querySelectorAll('iframe, img, video, script, link').length,
        link: root.querySelector('a')?.getAttribute('href') ?? null,
        title: button?.dataset.title ?? null,
        name: root.querySelector('.embed-name')?.textContent ?? null,
        handlers: root.querySelectorAll('[onload], b').length,
      });
    } catch (error) {
      observe('表示', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('表示', '動画の枠', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '知らないサイトの枠を開く',
      history: { enumerated: '知らないサイト/なし/ja' },
      law: '動画の枠',
      corrupt: () => [
        {
          checkpoint: '表示',
          value: {
            frame: { url: 'https://evil.example/embed/dQw4w9WgXcQ', allowed: false },
            loads: 0,
            link: 'https://evil.example/embed/dQw4w9WgXcQ',
            title: null,
            name: null,
            handlers: 0,
          },
        },
      ],
    },
  ],
});
