// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { initialPdfPage } from '../lib/pdf-page';
import { SlideLink } from './slide-link';

const pages = [
  { label: '表紙', number: 1, drawn: null, failed: false, canCopy: true },
  { label: '描画中', number: 5, drawn: 4, failed: false, canCopy: false },
  { label: '未描画', number: 7, drawn: null, failed: false, canCopy: false },
  { label: '中間', number: 5, drawn: 5, failed: false, canCopy: true },
  { label: '最終', number: 7, drawn: 7, failed: false, canCopy: true },
  { label: '失敗', number: 1, drawn: null, failed: true, canCopy: false },
];

oracleProperty({
  id: 'slide-link',
  owns: ['app/slide-link.tsx#SlideLink', 'app/use-copy-link.ts#useCopyLink'],
  law: {
    statement:
      '見えているページだけを共有する。共有先に元のノートのIDは含めず、受け手の前の位置より指定ページを優先する。最後の成功を2秒間知らせ、別のページでコピー結果を表示しない。',
    authority: 'GitHub #342 N08・N09、資料だけを共有する場合の参照元の保護',
    limits:
      '表紙、5・7ページ、更新中と失敗、返信前の移動、コピー拒否。権限変更とPDFの描画は実画面で確かめる。',
  },
  histories: pages.flatMap((page) =>
    [false, true].flatMap((blocked) => [false, true].map((moved) => ({ page, blocked, moved }))),
  ),
  label: ({ page, blocked, moved }) =>
    [page.label, blocked ? '拒否' : '成功', moved ? '移動' : 'そのまま'].join('・'),
  model: ({ page, blocked, moved }) => {
    const url = `${location.origin}/attachments/report#pdf-page-${page.number}`;
    const visible = page.canCopy && !moved;
    return {
      title: 'このページのリンクをコピー',
      sent: page.canCopy ? Array(moved ? 1 : 2).fill(url) : [],
      opened: page.canCopy ? page.number : null,
      feedback: visible && !blocked ? [true, true, false] : [false, false, false],
      fallback:
        visible && blocked
          ? `コピーできませんでした。下のリンクを選択してコピーしてください。 ${url}`
          : null,
    };
  },
  driver: async ({ page, blocked, moved }, observe) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const sent: string[] = [];
    let release = () => {};
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async (url: string) => {
          sent.push(url);
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          if (blocked) throw new Error('拒否');
        },
      },
    });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const link = document.createElement('a');
    link.href = '/attachments/report?source=private#pdf-page-2';
    const show = (number: number, drawn: number | null, failed: boolean) =>
      act(async () =>
        root.render(
          <WithMessages>
            <SlideLink link={link} number={number} drawn={drawn} failed={failed} />
          </WithMessages>,
        ),
      );
    let actual: unknown;
    try {
      await show(page.number, page.drawn, page.failed);
      await act(async () => host.querySelector('button')?.click());
      if (moved) await show(3, 3, false);
      await act(async () => release());
      if (!moved) {
        await act(async () => {
          vi.advanceTimersByTime(1000);
        });
        await act(async () => host.querySelector('button')?.click());
        await act(async () => release());
      }
      const copied = () =>
        host.querySelector('[aria-live=polite]')?.textContent === 'コピーしました';
      const feedback = [copied()];
      await act(async () => {
        vi.advanceTimersByTime(1999);
      });
      feedback.push(copied());
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      feedback.push(copied());
      actual = {
        title: host.querySelector('button')?.title,
        sent,
        opened: sent[0] ? initialPdfPage(new URL(sent[0]).hash, 2, 7) : null,
        feedback,
        fallback: host.querySelector('[role=alert]')?.textContent ?? null,
      };
    } catch (error) {
      actual = { error: String(error) };
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
    observe('共有', actual);
  },
  check: (_, trace, expected) => differs('共有', '共有先と結果', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '受け手の前回のページを開く',
      history: { enumerated: '中間・成功・そのまま' },
      law: '共有先と結果',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), opened: 2 } })),
    },
  ],
});
