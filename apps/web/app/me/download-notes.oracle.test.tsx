// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { DownloadNotes } from './download-notes';

const list = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({
  API_PREFIX: '/api/v1',
  browserApi: { me: { notes: { list } } },
}));

oracleProperty({
  id: 'filtered-export-selection',
  owns: ['app/me/download-notes.tsx#DownloadForm'],
  law: {
    statement:
      '書き出しの条件を切り替えても、選択済みの原稿が一覧から消えず、改訂を検出した原稿だけは選び直す。',
    authority: '#351 P20・P14',
    limits: '初回選択後に絞り込み、同じ原稿・対象外・改訂・取得失敗と条件の解除を比較する。',
  },
  histories: ['同じ', '対象外', '改訂', '失敗'].flatMap((change) =>
    [false, true].map((clear) => ({ change, clear })),
  ),
  label: ({ change, clear }) => change + (clear ? '解除' : '絞る'),
  model: ({ change, clear }) => ({
    requests: clear ? ['', '離島', ''] : ['', '離島'],
    posted: change === '改訂' ? [] : ['a', '1'],
    checked: change !== '改訂',
    elsewhere: !clear && (change === '対象外' || change === '失敗'),
    issue: !clear && change === '失敗',
  }),
  driver: async ({ change, clear }, observe) => {
    const item = {
      id: 'a',
      title: '見積',
      version: 1,
      tags: [],
      publishedRevision: null,
      updatedAt: '2026-12-01T00:00:00Z',
    };
    const requests: string[] = [];
    list.mockImplementation(async ({ q, cursor }) => {
      if (cursor) throw new Error('前の検索の続き');
      requests.push(q ?? '');
      if (q && change === '失敗') throw new Error('通信断');
      return {
        notes:
          q && change === '対象外' ? [] : [{ ...item, version: q && change === '改訂' ? 2 : 1 }],
        nextCursor: 'next',
      };
    });
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const click = (selector: string, name: string) =>
      act(async () => {
        const button = Array.from(document.querySelectorAll<HTMLElement>(selector)).find((b) =>
          b.textContent?.includes(name),
        );
        if (!button) throw new Error(name);
        (button.querySelector<HTMLElement>('[role=radio],[role=checkbox]') ?? button).click();
      });
    let answer: unknown;
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <DownloadNotes />
          </WithMessages>,
        ),
      );
      await click('button', '自分のノートをダウンロード');
      await click('label', 'ノートを選ぶ');
      await click('label', '見積');
      await act(async () => {
        const form = document.querySelector<HTMLFormElement>('form[aria-label="絞り込む"]');
        const input = form?.elements.namedItem('q');
        if (!form || !(input instanceof HTMLInputElement)) throw new Error('条件を設定できない');
        input.value = '離島';
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      if (clear) await click('button', '条件をクリア');
      const posted = document.querySelector<HTMLFormElement>('form[action]');
      if (!posted) throw new Error('書き出し先がない');
      answer = {
        requests,
        posted: [...new FormData(posted).values()].slice(1),
        checked: !!document.querySelector('[role=checkbox][aria-checked=true]'),
        elsewhere: document.body.textContent.includes('いまの一覧にない'),
        issue: !!document.querySelector('[role=alert]'),
      };
    } catch (error) {
      answer = String(error);
    } finally {
      await act(async () => root.unmount());
      document.body.replaceChildren();
      vi.unstubAllGlobals();
    }
    observe('確定前', answer);
  },
  check: (_, trace, expected) => differs('確定前', '選択と送信', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '一覧外の原稿も解除',
      history: { enumerated: '対象外絞る' },
      law: '選択と送信',
      corrupt: () => [
        {
          checkpoint: '確定前',
          value: {
            requests: ['', '離島'],
            posted: [],
            checked: false,
            elsewhere: false,
            issue: false,
          },
        },
      ],
    },
  ],
});
