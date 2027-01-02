// @vitest-environment jsdom

import type { Locale } from 'next-intl';
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../i18n/testing';
import type { AttachmentDetail } from '../lib/api';
import { fillExternalVideos } from '../lib/external-video';
import { fillFileCards } from '../lib/file-cards';
import { savePdfPage } from '../lib/pdf-page';
import { BodyHtml } from './body-html';

/** 開いた PDF。answer で開き終え、fail で失敗させる。描いたページは draws に出現順に並ぶ */
interface Opened {
  url: string;
  signal: AbortSignal;
  answer: () => Promise<void>;
  fail: () => Promise<void>;
}
interface Draw {
  url: string;
  page: number;
  size: { width: number; height?: number };
  cancelled: boolean;
  finish: () => Promise<void>;
  fail: () => Promise<void>;
}
const { opened, draws, waiting } = vi.hoisted(() => ({
  opened: [] as Opened[],
  draws: [] as Draw[],
  /** テストが決めるまで返らない約束 */
  waiting: <T,>() => {
    let resolve: (value: T) => void = () => {};
    let reject: (reason: Error) => void = () => {};
    const promise = new Promise<T>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  },
}));

vi.mock('../lib/pdf', () => ({
  openPdf: (url: string, signal: AbortSignal) => {
    const { promise, resolve, reject } = waiting<unknown>();
    opened.push({
      url,
      signal,
      answer: () =>
        act(async () =>
          resolve({ getPage: async (page: number) => ({ url, page, cleanup() {} }) }),
        ),
      fail: () => act(async () => reject(new Error('通信の失敗'))),
    });
    return promise;
  },
  pageCanvas: (page: { url: string; page: number }, size: Draw['size']) => ({
    canvas: document.createElement('canvas'),
    draw: () => {
      const { promise, resolve, reject } = waiting<void>();
      const draw: Draw = {
        ...page,
        size,
        cancelled: false,
        finish: () => act(async () => resolve()),
        fail: () => act(async () => reject(new Error('描けない'))),
      };
      draws.push(draw);
      return {
        promise,
        cancel: () => {
          draw.cancelled = true;
          reject(new Error('取り消し'));
        },
      };
    },
  }),
}));

/** 見張っている要素と、知らせる関数。jsdom は見えたことも大きさの変化も知らせない */
const near = new Map<Element, (isIntersecting: boolean) => void>();
const resized = new Map<Element, () => void>();
const approach = (frame: Element, isIntersecting = true) =>
  act(async () => near.get(frame)?.(isIntersecting));

const id = (n: number) => `0190c3a2-1111-7000-8000-${String(n).padStart(12, '0')}`;
const pathOf = (n: number) => `/files/${id(n)}/a.pdf`;
/** 公開時の変換が書く埋め込みの印を、読む画面と同じに埋めた HTML */
const embed = (n: number, pageCount = 5, locale: Locale = 'ja') =>
  fillFileCards(
    `<p class="file-embed-slot"><a href="${pathOf(n)}">資料</a></p>`,
    new Map([
      [
        id(n),
        {
          id: id(n),
          filename: `資料${n}.pdf`,
          contentType: 'application/pdf',
          size: 1024,
          url: pathOf(n),
          dimensions: null,
          content: {
            status: 'read',
            hasText: true,
            truncated: false,
            pdf: {
              pageCount,
              coverUrl: `${pathOf(n)}?variant=cover`,
              coverWidth: 480,
              coverHeight: 270,
            },
          },
          preview: null,
        } satisfies AttachmentDetail,
      ],
    ]),
    wordsIn('BodyCards', locale),
    locale,
  );

let root: Root;
let place: HTMLElement;
const show = (html: string, locale: Locale = 'ja') =>
  act(async () =>
    root.render(
      <WithMessages locale={locale}>
        <BodyHtml className="note-body" lang="ja" html={html} />
      </WithMessages>,
    ),
  );
const frames = () => [...place.querySelectorAll<HTMLElement>('.slides')];
const frameAt = (index = 0) => {
  const frame = frames()[index];
  if (frame === undefined) throw new Error(`${index + 1} つ目の資料がない`);
  return frame;
};
const button = (name: string, frame = frameAt()) => {
  const found = [...frame.querySelectorAll('button')].find((one) => one.textContent === name);
  if (found === undefined) throw new Error(`「${name}」がない`);
  return found;
};
const press = (name: string, frame = frameAt()) => act(async () => button(name, frame).click());
const key = async (target: Element, name: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await act(async () => target.dispatchEvent(event));
  return event;
};
const status = (frame = frameAt()) => frame.querySelector('[role="status"]')?.textContent;
/** 絵の出ているページ。表紙のままなら null */
const drawn = (frame = frameAt()) =>
  frame.querySelector('.slides-stage canvas')?.getAttribute('aria-label') ?? null;
const latest = <T,>(list: T[]): T => {
  const last = list.at(-1);
  if (last === undefined) throw new Error('まだない');
  return last;
};
/** 近づいて PDF を開き、1 ページ目を描き終えるまで */
async function open(frame = frameAt()) {
  await approach(frame);
  await latest(opened).answer();
  await latest(draws).finish();
}

/** 本文の中で再生する動画の枠を、読む画面と同じに埋めた HTML */
const videoEmbed = (n: number) =>
  fillFileCards(
    `<p class="file-embed-slot"><a href="/files/${id(n)}/a.mp4">操作</a></p>`,
    new Map([
      [
        id(n),
        {
          id: id(n),
          filename: `操作${n}.mp4`,
          contentType: 'video/mp4',
          size: 1024,
          url: `/files/${id(n)}/a.mp4`,
          dimensions: { width: 1920, height: 1080 },
          content: null,
          preview: null,
        } satisfies AttachmentDetail,
      ],
    ]),
    wordsIn('BodyCards'),
    'ja',
  );

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(readonly notify: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(element: Element) {
        near.set(element, (isIntersecting) => this.notify([{ isIntersecting }]));
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(readonly notify: () => void) {}
      observe(element: Element) {
        resized.set(element, this.notify);
        this.notify();
      }
      disconnect() {}
    },
  );
  vi.stubGlobal('devicePixelRatio', 2);
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(760);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(428);
  opened.length = 0;
  draws.length = 0;
  near.clear();
  resized.clear();
  place = document.createElement('div');
  document.body.append(place);
  root = createRoot(place);
});
afterEach(async () => {
  await act(async () => root.unmount());
  place.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('本文の中でめくる資料', () => {
  it('近づくまで PDF を読まず、表紙と、ページの数と操作だけを出す', async () => {
    await show(`<p>前</p>${embed(1)}`);
    expect(opened).toEqual([]);
    expect(frameAt().querySelector('.slides-cover')).not.toBeNull();
    expect(status()).toBe('1 / 5 ページ');
    await approach(frameAt());
    expect(opened.map(({ url }) => url)).toEqual([pathOf(1)]);
  });

  it('画面の画素の細かさで枠に収まる大きさに描き、名前を付ける', async () => {
    await show(embed(1));
    await open();
    expect(latest(draws).size).toEqual({ width: 1520, height: 856 });
    expect(drawn()).toBe('1 / 5 ページ');
  });

  it('「前へ」「次へ」でめくる。端では押せないが、フォーカスは残る', async () => {
    await show(embed(1, 2));
    await open();
    expect(button('前へ').getAttribute('aria-disabled')).toBe('true');
    button('次へ').focus();
    await press('次へ');
    await latest(draws).finish();
    expect([status(), drawn()]).toEqual(['2 / 2 ページ', '2 / 2 ページ']);
    expect(button('次へ').getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(button('次へ'));
    await press('次へ');
    expect(status()).toBe('2 / 2 ページ');
    await press('前へ');
    expect(status()).toBe('1 / 2 ページ');
  });

  it('PageDown と PageUp は資料の中でだけ使い、ボタンのスペースは横取りしない', async () => {
    await show(`<p>前</p>${embed(1)}`);
    const next = button('次へ');
    expect((await key(next, 'PageDown')).defaultPrevented).toBe(true);
    expect(status()).toBe('2 / 5 ページ');
    expect((await key(next, ' ')).defaultPrevented).toBe(false);
    await key(place, 'PageUp');
    expect(status()).toBe('2 / 5 ページ');
    await key(next, 'PageUp');
    expect(status()).toBe('1 / 5 ページ');
    expect(next.getAttribute('aria-keyshortcuts')).toBe('ArrowRight PageDown');
    expect(button('前へ').getAttribute('aria-keyshortcuts')).toBe('ArrowLeft PageUp');
    expect(next.title).toContain('PageDown');
  });

  it('左右の矢印のキーは、フォーカスが中にあるときだけ効く。ほかのキーと組み合わせたものは取らない', async () => {
    await show(`<p>前</p>${embed(1)}`);
    const link = frameAt().querySelector('.embed-meta a');
    if (link === null) throw new Error('「大きく表示」がない');
    expect((await key(link, 'ArrowRight')).defaultPrevented).toBe(true);
    await key(button('次へ'), 'ArrowRight');
    expect(status()).toBe('3 / 5 ページ');
    await key(button('次へ'), 'ArrowLeft');
    expect(status()).toBe('2 / 5 ページ');
    expect((await key(button('次へ'), 'ArrowLeft', { altKey: true })).defaultPrevented).toBe(false);
    expect((await key(button('次へ'), 'ArrowDown')).defaultPrevented).toBe(false);
    await key(place.querySelector('p') ?? place, 'ArrowRight');
    expect(status()).toBe('2 / 5 ページ');
  });

  it('続けて押すと、描いている途中のページをやめ、最後のページだけを出す。描き終えるまで前の絵を残す', async () => {
    await show(embed(1));
    await open();
    await press('次へ');
    const second = latest(draws);
    await press('次へ');
    await press('次へ');
    const fourth = latest(draws);
    expect(second).toMatchObject({ page: 2, cancelled: true });
    expect(drawn()).toBe('1 / 5 ページ');
    await second.finish();
    expect(drawn()).toBe('1 / 5 ページ');
    await fourth.finish();
    expect(drawn()).toBe('4 / 5 ページ');
    expect(opened).toHaveLength(1);
  });

  it('PDF を開き終える前に押しても、開いたら選んだページを出す', async () => {
    await show(embed(1));
    await approach(frameAt());
    await press('次へ');
    await latest(opened).answer();
    await latest(draws).finish();
    expect(draws.map(({ page }) => page)).toEqual([2]);
    expect(drawn()).toBe('2 / 5 ページ');
  });

  it('開けなければ知らせ、「再試行」で同じページから開き直す', async () => {
    await show(embed(1));
    await approach(frameAt());
    await press('次へ');
    await latest(opened).fail();
    expect(frameAt().querySelector('[role="alert"]')?.textContent).toContain(
      '資料を表示できませんでした。',
    );
    await press('再試行');
    expect(frameAt().querySelector('[role="alert"]')).toBeNull();
    // 押したボタンは消えるので、続けて矢印のキーでめくれる所へフォーカスを移す
    expect(document.activeElement).toBe(frameAt().querySelector('.slides-stage'));
    expect(opened).toHaveLength(2);
    await latest(opened).answer();
    await latest(draws).finish();
    expect(drawn()).toBe('2 / 5 ページ');
  });

  it('描けないページも知らせる', async () => {
    await show(embed(1));
    await open();
    await press('次へ');
    await latest(draws).fail();
    expect(frameAt().querySelector('[role="alert"]')).not.toBeNull();
    expect(latest(opened).signal.aborted).toBe(true);
  });

  it('離れると PDF を片付けて表紙に戻し、戻ると同じページを出す。片付けは失敗として知らせない', async () => {
    await show(embed(1));
    await open();
    await press('次へ');
    await approach(frameAt(), false);
    expect(latest(opened).signal.aborted).toBe(true);
    expect(latest(draws).cancelled).toBe(true);
    expect(drawn()).toBeNull();
    expect(frameAt().querySelector('[role="alert"]')).toBeNull();
    await open();
    expect(drawn()).toBe('2 / 5 ページ');
  });

  it('大きさが変わると描き直し、隠れて大きさがなくなったら描かない', async () => {
    await show(embed(1));
    await open();
    const stage = frameAt().querySelector('.slides-stage');
    const resizeTo = (width: number) => {
      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(width);
      return act(async () => stage && resized.get(stage)?.());
    };
    await resizeTo(0);
    expect(draws).toHaveLength(1);
    await resizeTo(320);
    expect(draws).toHaveLength(2);
    expect(latest(draws).size.width).toBe(640);
  });

  it('プレビューを作り直しても、同じ資料は開き直さず、見ていたページと絵を残す', async () => {
    await show(`<p>前</p>${embed(1)}`);
    await open();
    await press('次へ');
    await latest(draws).finish();
    await show(`<p>書き足した前</p><p>行</p>${embed(1)}<p>後</p>`);
    expect(frames()).toHaveLength(1);
    expect(place.querySelector('.note-body')?.children[2]).toBe(frameAt());
    expect([status(), drawn()]).toEqual(['2 / 5 ページ', '2 / 5 ページ']);
    expect(opened).toHaveLength(1);
    await press('次へ');
    expect(status()).toBe('3 / 5 ページ');
  });

  it('作り直して消えた資料は片付け、ほかの資料に替われば 1 ページ目から出す', async () => {
    await show(embed(1));
    await open();
    await press('次へ');
    await show(embed(2, 3));
    expect(opened[0]?.signal.aborted).toBe(true);
    expect(status()).toBe('1 / 3 ページ');
    await show('<p>消した</p>');
    expect(frames()).toEqual([]);
  });

  it('同じ資料を 2 つ書いても、別々にめくれる。前に同じ資料を足しても、数だけ出す', async () => {
    await show(`${embed(1)}${embed(1)}`);
    await press('次へ', frameAt(1));
    expect([status(frameAt(0)), status(frameAt(1))]).toEqual(['1 / 5 ページ', '2 / 5 ページ']);
    await show(`${embed(1)}${embed(1)}${embed(1)}`);
    expect(frames().map((frame) => frame.querySelectorAll('[role="status"]').length)).toEqual([
      1, 1, 1,
    ]);
  });

  it('全画面にでき、全画面の間は終える操作に替わる。できないブラウザーには出さない', async () => {
    await show(embed(1));
    expect([...frameAt().querySelectorAll('button')].map((one) => one.textContent)).toEqual([
      '前へ',
      '次へ',
      'このページのリンクをコピー',
    ]);
    let current: Element | null = null;
    const change = async (next: Element | null) => {
      current = next;
      document.dispatchEvent(new Event('fullscreenchange'));
    };
    vi.stubGlobal('document', document);
    Object.defineProperties(document, {
      fullscreenEnabled: { value: true, configurable: true },
      fullscreenElement: { get: () => current, configurable: true },
      exitFullscreen: { value: () => change(null), configurable: true },
    });
    try {
      await show(embed(2));
      frameAt().requestFullscreen = () => change(frameAt());
      await press('全画面');
      expect(current).toBe(frameAt());
      await press('全画面を終了');
      expect(current).toBeNull();
      expect(button('全画面')).toBeDefined();
    } finally {
      for (const name of ['fullscreenEnabled', 'fullscreenElement', 'exitFullscreen']) {
        Reflect.deleteProperty(document, name);
      }
    }
  });

  it('操作は、本文の言語が違っても画面の言語で出し、lang を付ける', async () => {
    await show(embed(1, 5, 'en'), 'en');
    expect(status()).toBe('Page 1 of 5');
    expect(button('Next').closest('[lang]')?.getAttribute('lang')).toBe('en');
  });
});

describe('幅に収まらない表・コード・数式・図', () => {
  const AREAS =
    '<table><thead><tr><th>品名</th><th>数量</th></tr></thead><tbody><tr><td>紙</td><td>1</td></tr></tbody></table>' +
    '<pre><code>a</code></pre><div class="katex-display">x</div><div class="mermaid"><svg></svg></div>';
  const areas = () => [
    ...place.querySelectorAll<HTMLElement>('table, pre, .katex-display, .mermaid'),
  ];
  let scrollWidth: number;
  beforeEach(() => {
    scrollWidth = 900;
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(() => scrollWidth);
    // jsdom は字の読み込みを知らせない
    Object.defineProperty(document, 'fonts', {
      value: { ready: Promise.resolve() },
      configurable: true,
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(document, 'fonts');
  });

  it('Tab で止まり、名前と、続きのある側が分かる。収まるようになったら外す', async () => {
    await show(AREAS);
    expect(
      areas().map((area) => [
        area.tabIndex,
        area.getAttribute('aria-label'),
        area.dataset.overflow,
      ]),
    ).toEqual([
      [0, '品名 数量', 'end'],
      [0, 'コード', 'end'],
      [0, '数式', 'end'],
      [0, '図', 'end'],
    ]);
    const [table] = areas();
    expect(
      document.getElementById(table?.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('右にスクロールできます。');

    scrollWidth = 760;
    for (const area of areas()) resized.get(area)?.();
    expect(areas().map((area) => [area.tabIndex, area.dataset.overflow])).toEqual(
      areas().map(() => [-1, undefined]),
    );
  });

  it('プレビューを作り直しても、新しい表とコードに付ける', async () => {
    await show('<p>前</p>');
    await show(AREAS);
    await show(`<p>書き足した</p>${AREAS}`);
    expect(areas().map((area) => area.tabIndex)).toEqual([0, 0, 0, 0]);
  });

  it('1 つのページに同じ名前のコードがいくつあっても、読み上げの目印（ランドマーク）を増やさない', async () => {
    await show('<pre><code>a</code></pre><pre><code>b</code></pre>');
    expect(areas().map((area) => area.getAttribute('role'))).toEqual(['group', 'group']);
  });
});

describe('本文の中の動画', () => {
  const player = () => {
    const found = place.querySelector('video');
    if (found === null) throw new Error('動画がない');
    return found;
  };
  /** 動画の読み込みの結果。jsdom は読み込まない */
  const settle = (video: HTMLVideoElement, state: object, event: string) => {
    for (const [name, value] of Object.entries(state)) {
      Object.defineProperty(video, name, { configurable: true, value });
    }
    return act(async () => video.dispatchEvent(new Event(event)));
  };
  const card = () => place.querySelector('a.file-card');
  beforeEach(() => vi.stubGlobal('MediaError', { MEDIA_ERR_NETWORK: 2 }));

  it('次の動画を再生すると先の動画だけを止める。遅れて届いた再生通知では止めない', async () => {
    await show(videoEmbed(1) + videoEmbed(2));
    const [a, b] = place.querySelectorAll('video');
    if (!a || !b) throw new Error('2件の動画が必要');
    for (const el of [a, b]) {
      Object.defineProperty(el, 'paused', { configurable: true, value: false });
      vi.spyOn(el, 'pause').mockImplementation(() => {
        Object.defineProperty(el, 'paused', { value: true });
      });
    }
    b.dispatchEvent(new Event('play'));
    expect(a.paused).toBe(true);
    a.dispatchEvent(new Event('play'));
    expect(b.paused).toBe(false);
  });

  it('再生できれば、そのまま残す。途中で通信が切れても替えない', async () => {
    await show(videoEmbed(1));
    await settle(player(), { readyState: 1, videoWidth: 1920 }, 'loadedmetadata');
    await settle(player(), { error: { code: 2 } }, 'error');
    expect(player().getAttribute('src')).toBe(`/files/${id(1)}/a.mp4`);
    expect(card()).toBeNull();
  });

  it.each([
    ['読み込めないか、形式を扱えない', { error: { code: 4 } }, 'error'],
    ['映像の形式だけを扱えず、音声だけになる', { readyState: 1, videoWidth: 0 }, 'loadedmetadata'],
  ])('%sなら、ダウンロードのカードに替える', async (_, state, event) => {
    await show(videoEmbed(1));
    await settle(player(), state, event);
    expect(place.querySelector('video')).toBeNull();
    expect(card()?.textContent).toBe('操作1.mp4操作動画 · 1.0 KB · ダウンロード');
    // 書き足してプレビューを作り直しても、カードのまま
    await show(`<p>書き足した</p>${videoEmbed(1)}`);
    expect(place.querySelector('video')).toBeNull();
    expect(card()).not.toBeNull();
  });

  it('プレビューを作り直しても、同じ動画は同じ要素のまま残し、再生を続ける', async () => {
    await show(videoEmbed(1));
    const before = player();
    await show(`<p>書き足した</p>${videoEmbed(1)}`);
    expect(player()).toBe(before);
  });
});

describe('外部の動画', () => {
  const slot = (id: string) =>
    fillExternalVideos(
      `<p class="external-video-slot"><a href="https://www.youtube.com/watch?v=${id}">手順</a></p>`,
      wordsIn('BodyCards'),
      'ja',
    );
  const players = () => [...place.querySelectorAll<HTMLIFrameElement>('.external-video iframe')];
  const plays = () => [...place.querySelectorAll<HTMLElement>('.external-video-play')];
  const pressPlay = (index = 0) => act(async () => plays()[index]?.click());

  it('押すまで外のサイトを読み込まず、押した動画だけをプレーヤーに替えて、フォーカスを移す', async () => {
    await show(slot('aaaaaaaaaaa') + slot('bbbbbbbbbbb'));
    expect(players()).toEqual([]);
    await pressPlay(1);
    const [player] = players();
    expect(players()).toHaveLength(1);
    expect(player?.getAttribute('src')).toBe(
      'https://www.youtube-nocookie.com/embed/bbbbbbbbbbb?autoplay=1&playsinline=1',
    );
    expect(player?.title).toBe('手順');
    expect(player?.referrerPolicy).toBe('strict-origin-when-cross-origin');
    expect(document.activeElement).toBe(player);
    expect(plays()).toHaveLength(1);
  });

  it('画面を離れるとボタンに戻って音が止まり、戻ってからまた押せる', async () => {
    const at = (mode: 'visible' | 'hidden') =>
      act(async () =>
        root.render(
          <WithMessages locale="ja">
            <Activity mode={mode}>
              <BodyHtml html={slot('aaaaaaaaaaa')} />
            </Activity>
          </WithMessages>,
        ),
      );
    await at('visible');
    await pressPlay();
    expect(players()).toHaveLength(1);
    await at('hidden');
    expect(players()).toEqual([]);
    await at('visible');
    await pressPlay();
    expect(players()).toHaveLength(1);
  });

  it('プレビューを作り直したらボタンに戻し、書くたびに初めから再生し始めない', async () => {
    await show(slot('aaaaaaaaaaa'));
    await pressPlay();
    await show(`<p>足した文</p>${slot('aaaaaaaaaaa')}`);
    expect(players()).toEqual([]);
    await pressPlay();
    expect(players()).toHaveLength(1);
  });
});

it('同じ表示名の資料を並べても、描き終えた5ページ目を選んだ枠から共有できる', async () => {
  const writeText = vi.fn(async (_url: string) => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await show(embed(1) + embed(2));
  const frame = frameAt(1);
  await open(frame);
  for (let n = 2; n <= 5; n++) await press('次へ', frame);
  const copy = 'このページのリンクをコピー';
  await press(copy, frame);
  expect(writeText).not.toHaveBeenCalled();
  await latest(draws).finish();
  await press(copy, frame);
  expect(writeText.mock.calls).toEqual([[`${location.origin}/attachments/${id(2)}#pdf-page-5`]]);
  await press(copy, frameAt(0));
  expect(writeText.mock.calls[1]).toEqual([`${location.origin}/attachments/${id(1)}#pdf-page-1`]);
});

it('大きく表示のリンクは資料ごとにいまのページを指す', async () => {
  await show(embed(1) + embed(2));
  await open();
  await press('次へ');
  expect(frameAt().querySelector('a[href^="/attachments/"]')?.getAttribute('href')).toContain(
    '#pdf-page-2',
  );
  expect(frameAt(1).querySelector('a[href^="/attachments/"]')?.getAttribute('href')).toContain(
    '#pdf-page-1',
  );
});

it('戻ったときは同じ資料でも大きく表示した枠だけに最後のページを戻す', async () => {
  const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  const previous = history.state;
  try {
    await show(embed(1) + embed(1));
    const link = frameAt(1).querySelector<HTMLAnchorElement>('.embed-meta a');
    link?.addEventListener('click', (e) => e.preventDefault());
    link?.click();
    savePdfPage(sessionStorage, id(1), 4);
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(status()).toBe('1 / 5 ページ');
    expect(status(frameAt(1))).toBe('4 / 5 ページ');
    expect(scroll).toHaveBeenCalledTimes(1);
  } finally {
    sessionStorage.clear();
    history.replaceState(previous, '');
  }
});

it('プレビューでもコピーの対象を図の順番で選べる', async () => {
  const diagram =
    '<div class="mermaid"><svg></svg><div class="diagram-actions"><button class="diagram-copy" data-copy="image">Copy image</button></div></div>';
  await show(diagram.repeat(3), 'en');
  expect(
    [...place.querySelectorAll('.diagram-copy')].map((b) => b.getAttribute('aria-label')),
  ).toEqual(['Copy image for figure 1', 'Copy image for figure 2', 'Copy image for figure 3']);
});

it('ページを送っても大きく表示のリンクは元のノートを保つ', async () => {
  await show(embed(1).replace(`/attachments/${id(1)}`, `/attachments/${id(1)}?source=note-1`));
  await open();
  await press('次へ');
  expect(frameAt().querySelector('a[href^="/attachments/"]')?.getAttribute('href')).toBe(
    `/attachments/${id(1)}?source=note-1#pdf-page-2`,
  );
});
