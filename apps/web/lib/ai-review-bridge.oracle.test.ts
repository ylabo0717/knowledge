// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';
import { askExtension } from './ai-review-bridge';

const ASKS = {
  hello: { type: 'hello' },
  agents: { type: 'agents' },
  review: { type: 'review', reviewId: 'r1', secret: 's1' },
  stop: { type: 'stop', reviewId: 'r1' },
} as const;
type Kind = keyof typeof ASKS;

/** 届く答えと、それを受け取ってよい頼み */
const ANSWERS: { name: string; given: unknown; fits: Kind[] }[] = [
  { name: '約束の版', given: { ok: true, protocol: 1 }, fits: ['hello', 'review', 'stop'] },
  {
    name: 'CLI の一覧',
    given: { ok: true, agents: [{ agent: 'codex', installed: true }], preferred: 'codex' },
    fits: ['agents', 'review', 'stop'],
  },
  {
    name: 'CLI が 1 つもない一覧',
    given: { ok: true, agents: [], preferred: null },
    fits: ['agents', 'review', 'stop'],
  },
  { name: '済んだ', given: { ok: true }, fits: ['review', 'stop'] },
  ...['host_missing', 'host_outdated', 'origin_refused', 'host_failed'].map((trouble) => ({
    name: trouble,
    given: { ok: false, trouble },
    fits: ['hello', 'agents', 'review', 'stop'] as Kind[],
  })),
  { name: '知らないわけ', given: { ok: false, trouble: 'other' }, fits: [] },
  {
    name: '知らない CLI',
    given: { ok: true, agents: [{ agent: 'other', installed: true }], preferred: null },
    fits: ['review', 'stop'],
  },
  { name: '答えがない（画面の頼みそのもの）', given: undefined, fits: [] },
  { name: '空', given: null, fits: [] },
];

/** ページの中の枠。枠を作ると jsdom がタイマーを使うので、先に作っておく */
const frame = document.body.appendChild(document.createElement('iframe'));

/** 本物の答えと違う所 */
const FORGERIES = [
  'なし',
  '別の窓',
  '別のサイト',
  '別の頼みの番号',
  '別の用事',
  '中身がない',
  '待つのをやめたあと',
] as const;

oracleProperty({
  id: 'ai-review-bridge',
  owns: ['lib/ai-review-bridge.ts#askExtension'],
  law: {
    statement:
      '自分の頼みへの、形の合う答えだけを受け取る。ほかの窓・サイト・頼みの番号のものは受け取らず、待つ時間が過ぎるか、頼んだ側が待つのをやめれば「だれも答えない」とし、タイマーも聞き手も残さない。',
    authority: '#503 と、親の #207「連携時の権限と送信範囲」',
    limits:
      '1 つの頼みに、1 つの知らせが届く。続けて頼んだときの取り違えは ai-review-bridge.test.ts で確かめる。拡張との本物のやりとりは、ブラウザーで動かして確かめる。',
  },
  histories: (Object.keys(ASKS) as Kind[]).flatMap((kind) =>
    ANSWERS.flatMap((answer) => FORGERIES.map((forgery) => ({ kind, answer, forgery }))),
  ),
  label: ({ kind, answer, forgery }) => [kind, answer.name, `違い: ${forgery}`].join('・'),
  model: ({ kind, answer, forgery }) => {
    const fits = answer.fits.includes(kind) && forgery === 'なし';
    return {
      まだ待つ: !fits && forgery !== '待つのをやめたあと',
      答え: fits ? known(kind, answer.given) : null,
      聞き続けている: false,
    };
  },
  driver: async ({ kind, answer, forgery }, observe) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const listeners = new Set<unknown>();
    const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    try {
      const stop = new AbortController();
      const stops = forgery === '待つのをやめたあと';
      const asked = askExtension(ASKS[kind], stops ? stop.signal : undefined);
      stop.abort();
      const [message, target] = posted.mock.calls[0] as unknown as [{ id: number }, string];
      observe('送った頼み', { ...message, id: typeof message.id, target });
      const arrived = new MessageEvent('message', {
        source: forgery === '別の窓' ? frame.contentWindow : window,
        origin: forgery === '別のサイト' ? 'https://evil.example' : location.origin,
        data:
          forgery === '中身がない'
            ? null
            : {
                knowledge: forgery === '別の用事' ? 'other' : 'ai-review',
                id: forgery === '別の頼みの番号' ? message.id + 1 : message.id,
                answer: answer.given,
              },
      });
      // 窓から届けると、受け取る側の例外がここに伝わらない
      for (const [, listen] of added.mock.calls) (listen as EventListener)(arrived);
      const まだ待つ = vi.getTimerCount() > 0;
      vi.runAllTimers();
      for (const [, listen] of added.mock.calls) listeners.add(listen);
      for (const [, listen] of removed.mock.calls) listeners.delete(listen);
      observe('結果', { まだ待つ, 答え: await asked, 聞き続けている: listeners.size > 0 });
    } catch (error) {
      observe('結果', String(error));
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  },
  check: ({ kind }, trace, expected) =>
    differs('送った頼み', '頼みの形', trace[0]?.value, {
      knowledge: 'ai-review',
      id: 'number',
      ask: ASKS[kind],
      target: location.origin,
    }) ??
    differs('結果', '受け取る答え', trace[1]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: '枠の中の偽の答えを受け取る',
      history: { enumerated: 'review・済んだ・違い: 別の窓' },
      law: '受け取る答え',
      corrupt: ([sent]) => [
        ...(sent ? [sent] : []),
        {
          checkpoint: '結果',
          value: { まだ待つ: false, 答え: { ok: true }, 聞き続けている: false },
        },
      ],
    },
  ],
});

/** 約束にある欄だけを渡す（足された欄に、画面が頼らないようにする） */
function known(kind: Kind, given: unknown) {
  const answer = given as { ok: boolean };
  return (kind === 'review' || kind === 'stop') && answer.ok ? { ok: true } : given;
}
