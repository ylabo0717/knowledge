// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { MarkdownEditor } from './markdown-editor';

const LAW = '添付の仕方・対象・上限';
const WHERE = { 本文: null, コメント: 'n-1' } as const;
type Where = keyof typeof WHERE;

const attachable = (mib: number) =>
  `画像（PNG・JPEG・GIF・WebP）は 20 MB まで、動画（MP4・MOV・WebM）、PDF、Office（Word・Excel・PowerPoint）、HTML、テキスト・CSV は ${mib} MB まで添付できます。HTML は、本文の中にそのまま表示されます。`;
const limits = (mib: number) =>
  `画像は 20 MB、動画・PDF などのファイルは ${mib} MB まで添付できます。`;

oracleProperty({
  id: 'attach-guide',
  owns: ['app/notes/markdown-editor.tsx#MarkdownEditor'],
  law: {
    statement:
      '本文の欄の下には、添付のボタン・対象の種類・ほかの添付の仕方が文字で出て、「?」で形式と管理者が決めた上限が読める。コメントの欄の下には上限だけを出す。書ける欄なら、ファイルをドラッグしている間も上限を出す。添付のボタンは、書けるときだけファイルを選ぶ画面を開く',
    authority:
      '依頼「どうやって添付すればいいのか、どんなファイルが対象なのか分からない」（2027-01-02）',
    limits:
      '日本語だけ。書けない欄へのドラッグは扱わない。英語の文言がそろっていることは messages.test.ts、並びと折り返しは巡回で確かめる',
  },
  histories: (Object.keys(WHERE) as Where[]).flatMap((where) =>
    [false, true].flatMap((readOnly) => [1, 100].map((mib) => ({ where, readOnly, mib }))),
  ),
  label: ({ where, readOnly, mib }) =>
    `${where}、${readOnly ? '書けない' : '書ける'}、${mib} MB まで`,
  model: ({ where, readOnly, mib }) => ({
    右のボタンの説明: `画像やファイルを添付\n${attachable(mib)}`,
    右のボタンで開く: !readOnly,
    欄の下:
      where === '本文'
        ? 'ファイルを添付画像・動画・PDF・Office・HTML など。ドロップや貼り付けでも添付できます。'
        : limits(mib),
    欄の下のボタンで開く: where === '本文' && !readOnly,
    くわしい説明: where === '本文' ? attachable(mib) : null,
    落とす先: readOnly ? null : `ここにドロップして添付${limits(mib)}`,
  }),
  driver: async ({ where, readOnly, mib }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <MarkdownEditor
              writer="u"
              fileMaxMib={mib}
              initialDoc=""
              commentOn={WHERE[where]}
              mode="source"
              readOnly={readOnly}
              onChange={() => {}}
              onUploadsChange={() => {}}
              ref={null}
            />
          </WithMessages>,
        ),
      );
      let opened = 0;
      host.querySelector('input[type="file"]')?.addEventListener('click', () => opened++);
      const opens = async (button: HTMLElement | null | undefined) => {
        const before = opened;
        await act(async () => button?.click());
        return opened > before;
      };
      const side = host.querySelector<HTMLElement>('[aria-label="画像やファイルを添付"]');
      const below = host.lastElementChild;
      const button = [...host.querySelectorAll('button')].find(
        (b) => b.textContent === 'ファイルを添付',
      );
      const seen = {
        右のボタンの説明: side?.title,
        右のボタンで開く: await opens(side),
        欄の下: below?.textContent,
        欄の下のボタンで開く: await opens(button),
      };
      const help = host.querySelector<HTMLElement>('[aria-label="添付できるファイルと上限"]');
      await act(async () => help?.click());
      const details = document.querySelector('[data-slot="tooltip-content"]')?.textContent ?? null;
      const drag = Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), {
        dataTransfer: { types: ['Files'] },
      });
      if (!readOnly) await act(async () => void window.dispatchEvent(drag));
      const target = host.querySelector('.border-dashed')?.textContent ?? null;
      observe('案内', { ...seen, くわしい説明: details, 落とす先: target });
    } catch (error) {
      observe('案内', String(error));
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) => differs('案内', LAW, trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '上限だけが出て、添付の仕方と対象が出ない',
      history: { enumerated: '本文、書ける、100 MB まで' },
      law: LAW,
      corrupt: (trace) =>
        trace.map((step) => ({
          ...step,
          value: { ...(step.value as object), 欄の下: limits(100) },
        })),
    },
  ],
});
