// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { ReadingBody } from './reading-body';

// jsdom は SVG の長さを計算しない
vi.mock('../../../lib/diagram-image', () => ({
  diagramSize: () => ({ width: 1200, height: 800 }),
}));

const photo = (name: string) =>
  `<img src="/files/1/${name}.jpg" alt="${name}" width="1200" height="800">`;
/** 写真 2 枚の間に、図と、折りたたみで隠れた写真がある本文 */
const html = `<p>${photo('電源')}</p>
<div class="mermaid"><svg viewBox="0 0 1200 800"></svg></div>
<details><summary>補足</summary>${photo('隠れた写真')}</details>
<p>${photo('完了')}</p>`;
const figures = ['電源', '図', '完了'];

const steps = {
  次へ: 1,
  前へ: -1,
  'キー →': 1,
  'キー ←': -1,
  左へ払う: 1,
  右へ払う: -1,
  拡大: 0,
} as const;
type Step = keyof typeof steps;
const names = Object.keys(steps) as Step[];

const view = (dialog: Element) => {
  const disabled = (name: string) =>
    [...dialog.querySelectorAll('button')]
      .find((b) => b.textContent === name)
      ?.getAttribute('aria-disabled') === 'true';
  const [percent, position] = dialog.querySelectorAll('[role=status]');
  return {
    図: dialog.querySelector('h2')?.textContent,
    何枚目: position?.textContent,
    倍率: percent?.textContent,
    前へ移れる: !disabled('前へ'),
    次へ移れる: !disabled('次へ'),
  };
};

function take(dialog: Element, step: Step): void {
  const area = dialog.querySelector('section');
  const key = { 'キー →': 'ArrowRight', 'キー ←': 'ArrowLeft' }[step as string];
  const swipe = { 左へ払う: -100, 右へ払う: 100 }[step as string];
  if (key) area?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  else if (swipe) {
    const touch = (x: number) => [{ clientX: x, clientY: 200 }];
    for (const [type, init] of [
      ['touchstart', { touches: touch(300), changedTouches: touch(300) }],
      ['touchend', { touches: [], changedTouches: touch(300 + swipe) }],
    ] as const)
      area?.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), init));
  } else [...dialog.querySelectorAll('button')].find((b) => b.textContent === step)?.click();
}

oracleProperty({
  id: 'figure-moves',
  owns: [
    'app/notes/[id]/figure-zoom.tsx#FigureZoom',
    'app/notes/[id]/reading-body.tsx#ReadingBody',
  ],
  law: {
    statement:
      '拡大したまま、ボタン・左右の矢印のキー・指の横の動きのどれでも、本文に出てくる順に 1 つずつ前後の図へ移る。最初と最後で止まり、いま何枚目かを出す。移った図は、前の図の倍率によらず全体が収まる大きさで出る。拡大して横に隠れている間は、キーと指は図を送るのに使うので移らず、ボタンでだけ移る。折りたたみで見えていない図は数えない',
    authority: 'issue #559 の完了条件',
    limits: '図 3 つのどれから開いても、7 通りの操作を 2 手まで',
  },
  histories: figures.flatMap((_, start) =>
    [[], ...names.map((a) => [a]), ...names.flatMap((a) => names.map((b) => [a, b]))].map(
      (taken) => ({ start, taken }),
    ),
  ),
  label: ({ start, taken }) => `${figures[start]}・${taken.join('・') || 'なし'}`,
  model: ({ start, taken }) => {
    let index = start;
    let zoom = 0;
    for (const step of taken) {
      if (step === '拡大') zoom += 1;
      const button = step === '次へ' || step === '前へ';
      const by = zoom > 0 && !button ? 0 : steps[step];
      const next = Math.min(2, Math.max(0, index + by));
      if (next !== index) zoom = 0;
      index = next;
    }
    return {
      図: figures[index],
      何枚目: `${index + 1} / 3 ${figures[index]}`,
      // 1200×800 の図を 600×400 の枠に出すので、全体は 50%。次の段は 75%・100%
      倍率: ['50%', '75%', '100%'][zoom],
      前へ移れる: index > 0,
      次へ移れる: index < 2,
    };
  },
  driver: async ({ start, taken }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', async () => new Response());
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    Object.defineProperty(document, 'fonts', {
      value: { ready: Promise.resolve() },
      configurable: true,
    });
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(600);
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <ReadingBody html={html} lang="ja" previews={[]} />
          </WithMessages>,
        ),
      );
      const open = host.querySelector<HTMLElement>(
        `button[aria-label="${start === 1 ? '図 1 を拡大' : `「${figures[start]}」を拡大`}"]`,
      );
      await act(async () => open?.click());
      const dialog = document.querySelector('[role=dialog]');
      if (dialog === null) throw new Error('拡大が開かない');
      for (const step of taken) await act(async () => take(dialog, step));
      observe('拡大した画面', view(dialog));
    } catch (error) {
      observe('拡大した画面', { 例外: String(error) });
    } finally {
      await act(async () => root.unmount());
      host.remove();
      width.mockRestore();
      height.mockRestore();
      Reflect.deleteProperty(document, 'fonts');
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs('拡大した画面', '順に 1 つずつ移る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '最後の図の次で、最初へ戻る',
      history: { enumerated: '完了・次へ' },
      law: '順に 1 つずつ移る',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 図: '電源' } })),
    },
  ],
});
