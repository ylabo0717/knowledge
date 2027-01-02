// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { loadedFonts } from '../lib/testing/loaded-fonts';
import { BodyHtml } from './body-html';

/**
 * 本文に置く領域。名前は読み上げるもの、width は中身の幅（jsdom は幅を測らないので、ここで決める）。
 * pinFrom は、表の先頭列を固定できる本文の幅の下限（先頭列の幅は本文の 4 割まで。項目名がそろっていなければ、どの幅でも固定しない）
 */
const AREAS = {
  表: {
    html: '<table data-w="900"><thead><tr><th>品名</th><th>数量</th></tr></thead><tbody><tr><td>紙</td><td>1</td></tr></tbody></table>',
    name: '品名 数量',
    role: null,
    width: 900,
    pinFrom: 0,
  },
  項目名の欠けた表: {
    html: '<table data-w="900"><thead><tr><th>品名</th><th>数量</th></tr></thead><tbody><tr><td>紙</td><td>1</td></tr><tr><td></td><td>2</td></tr></tbody></table>',
    name: '品名 数量',
    role: null,
    width: 900,
    pinFrom: Number.POSITIVE_INFINITY,
  },
  先頭列の広い表: {
    html: '<table data-w="900"><thead><tr><th data-column="200">型番</th><th>数量</th></tr></thead><tbody><tr><td>紙</td><td>1</td></tr></tbody></table>',
    name: '型番 数量',
    role: null,
    width: 900,
    pinFrom: 500,
  },
  見出しのない表: {
    html: '<table data-w="900"><tbody><tr><td>紙</td></tr></tbody></table>',
    name: null,
    role: null,
    width: 900,
    pinFrom: 0,
  },
  コード: {
    html: '<pre data-w="600"><code>a</code></pre>',
    name: 'コード',
    role: 'group',
    width: 600,
  },
  名前のあるコード: {
    html: '<div class="code-filename">a.ts</div><pre data-w="600"><code>a</code></pre>',
    name: 'コード a.ts',
    role: 'group',
    width: 600,
  },
  数式: {
    html: '<span class="katex-display" data-w="600">x</span>',
    name: '数式',
    role: 'group',
    width: 600,
  },
  図: { html: '<div class="mermaid" data-w="900"></div>', name: '図', role: 'group', width: 900 },
} as const;
type Area = keyof typeof AREAS;

/** 本文。同じ領域が 2 つあるもの、領域のないものも含む */
const BODIES: Record<string, Area[]> = {
  文だけ: [],
  全種類: [
    '表',
    '項目名の欠けた表',
    '先頭列の広い表',
    '見出しのない表',
    'コード',
    '名前のあるコード',
    '数式',
    '図',
  ],
  同じコードが2つ: ['コード', 'コード'],
};
const WIDTHS = { 狭い: 300, 中くらい: 700, 広い: 1000 } as const;
/** 先頭・途中・末尾まで送る */
const SCROLLS = ['先頭へ', '途中へ', '末尾へ'] as const;

type Step = string;
const STEPS: Step[] = [...Object.keys(BODIES), ...Object.keys(WIDTHS), ...SCROLLS];

const sequences = (length: number): Step[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((done) => STEPS.map((step) => [...done, step]));

oracleProperty({
  id: 'body-scroll-areas',
  owns: ['app/body-html.tsx#BodyHtml', 'lib/body-scroll-areas.ts#watchScrollAreas'],
  law: {
    statement:
      '本文をどの順で差し替え、幅を変え、横に送っても、いま出ている本文の、幅に収まらない表・コード・数式・図だけが、Tab で止まり、名前と、続きのある側を持つ。表の説明は続きのある向きを伝え、項目名のそろった細い先頭列だけを固定する。差し替えた前の本文は見張らない',
    authority: 'issue #564 の完了条件',
    limits:
      '本文 3 通り・幅 3 通り・送る位置 3 通りを 3 手まで。本当の幅と、矢印キーで送る動きはブラウザーに任せ、全ページの巡回で確かめる',
  },
  histories: [0, 1, 2, 3].flatMap(sequences),
  label: (steps) => steps.join('・') || 'なし',
  model: (steps) => {
    let body = '全種類';
    let width = 300;
    // 差し替えた本文は先頭から始まる。同じ本文なら、送った位置が残る
    let at = '先頭へ';
    for (const step of steps) {
      if (step in BODIES) {
        if (step !== body) at = '先頭へ';
        body = step;
      } else if (step in WIDTHS) {
        width = WIDTHS[step as keyof typeof WIDTHS];
        at = '先頭へ';
      } else at = step;
    }
    const sides = { 先頭へ: 'end', 途中へ: 'start end', 末尾へ: 'start' }[at];
    const direction = { 先頭へ: '右', 途中へ: '左右', 末尾へ: '左' }[at];
    const shown = BODIES[body] ?? [];
    const 領域 = shown.map((area) => {
      const { name, role, width: content, ...table } = AREAS[area];
      if (content <= width)
        return { Tab: false, 名前: null, 役割: null, 続き: null, 説明: null, 固定: false };
      return {
        Tab: true,
        名前: name,
        役割: role,
        続き: sides,
        説明: role === null ? `${direction}にスクロールできます。` : null,
        固定: 'pinFrom' in table && width >= table.pinFrom,
      };
    });
    return { 領域, 見張り: shown.length > 0 ? 1 : 0 };
  },
  driver: async (steps, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // 見張りをやめていない（前の本文の）知らせ先だけが残る
    const watching = new Set<() => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(readonly notify: () => void) {}
        observe() {
          watching.add(this.notify);
        }
        disconnect() {
          watching.delete(this.notify);
        }
      },
    );
    const restoreFonts = loadedFonts();
    let width = 300;
    const contentOf = (element: Element) => Number((element as HTMLElement).dataset.w ?? 0);
    const client = vi
      .spyOn(Element.prototype, 'clientWidth', 'get')
      .mockImplementation(() => width);
    const scroll = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (
      this: Element,
    ) {
      return Math.max(width, contentOf(this));
    });
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return new DOMRect(0, 0, Number((this as HTMLElement).dataset.column ?? 0), 0);
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const areas = () => [...host.querySelectorAll<HTMLElement>('[data-w]')];
    const show = (body: string) =>
      act(async () =>
        root.render(
          <WithMessages>
            <BodyHtml
              html={`<p>${body}</p>${(BODIES[body] ?? []).map((a) => AREAS[a].html).join('')}`}
            />
          </WithMessages>,
        ),
      );
    const scrollTo = (place: string) => {
      for (const area of areas()) {
        const end = Math.max(0, contentOf(area) - width);
        area.scrollLeft = { 先頭へ: 0, 途中へ: end / 2, 末尾へ: end }[place] ?? 0;
        area.dispatchEvent(new Event('scroll'));
      }
    };
    try {
      await show('全種類');
      for (const step of steps) {
        if (step in BODIES) await show(step);
        else if (step in WIDTHS) {
          width = WIDTHS[step as keyof typeof WIDTHS];
          // 幅が変わると、ブラウザーが送った位置を戻す
          for (const area of areas()) area.scrollLeft = 0;
          for (const notify of watching) notify();
        } else scrollTo(step);
      }
      observe('本文', {
        領域: areas().map((area) => ({
          Tab: area.tabIndex === 0,
          名前: area.getAttribute('aria-label'),
          役割: area.getAttribute('role'),
          続き: area.getAttribute('data-overflow'),
          説明:
            document.getElementById(area.getAttribute('aria-describedby') ?? '')?.textContent ??
            null,
          固定: area.hasAttribute('data-pin-first'),
        })),
        見張り: watching.size,
      });
    } catch (error) {
      observe('本文', { 例外: String(error) });
    } finally {
      await act(async () => root.unmount());
      host.remove();
      client.mockRestore();
      scroll.mockRestore();
      rect.mockRestore();
      restoreFonts();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs('本文', '収まらない領域だけに印が付く', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '差し替えた本文に印を付け忘れる',
      history: { enumerated: '同じコードが2つ' },
      law: '収まらない領域だけに印が付く',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: {
            領域: [1, 2].map(() => ({
              Tab: false,
              名前: null,
              役割: null,
              続き: null,
              説明: null,
              固定: false,
            })),
            見張り: 1,
          },
        })),
    },
  ],
});
