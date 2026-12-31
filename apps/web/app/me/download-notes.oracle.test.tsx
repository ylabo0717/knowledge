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
  browserApi: {
    notes: {
      getDraft: async () => {
        throw new Error('通信断');
      },
    },
    me: { notes: { list } },
  },
}));

oracleProperty({
  id: 'filtered-export-selection',
  owns: ['app/me/download-notes.tsx#DownloadForm', 'lib/note-display.ts#refusedText'],
  law: {
    statement:
      '書き出しの条件を切り替えても、選択済みの原稿が一覧から消えず、改訂を検出した原稿だけは選び直す。',
    authority: '#351 P20・P14',
    limits:
      '初回選択後に絞り込み、同じ原稿・対象外・改訂・取得失敗・語数上限を比較する。語数を超えたら対象を全件に戻して再選択する。',
  },
  histories: [
    '同じ',
    '誤入力後の続き',
    '対象外',
    '改訂',
    '失敗',
    '検索のみ',
    'タグのみ',
    '公開状況のみ',
    '解除する',
    '読み直す',
    '削除',
    '上限',
    '超過',
    '長すぎる',
    '濁点',
  ].flatMap((change) => [false, true].map((clear) => ({ change, clear }))),
  label: ({ change, clear }) => change + (clear ? '解除' : '絞る'),
  model: ({ change, clear }) => {
    const empty = change === '対象外' || change.endsWith('のみ') || change === '解除する';
    const missing = !clear && change === '削除';
    const remove = missing || (!clear && change === '解除する');
    const request = [
      change === 'タグのみ' || change === '公開状況のみ' ? '' : '離島',
      change === '検索のみ' || change === '公開状況のみ' ? '' : '見積',
      change === '検索のみ' || change === 'タグのみ' ? 'all' : 'private',
      'partial',
    ];
    if (change === '上限') request[0] = 'a b c d e f g h';
    if (change === '超過') request[0] = 'a b c d e f g h i';
    if (change === '長すぎる') request[0] = '長'.repeat(201);
    if (change === '濁点') request[0] = 'a b c d e f g が か\u3099';
    const more = !clear && (change === '誤入力後の続き' || change === '失敗');
    const all = ['', '', 'all', 'partial', ''];
    const requests = change === '超過' || change === '長すぎる' ? [all] : [all, [...request, '']];
    if ((clear && change !== '超過') || change === '読み直す' || change === '削除')
      requests.push(all);
    else if (change === '同じ' || change === '誤入力後の続き') requests.push([...request, 'next']);
    else if (change === '失敗') requests.push([...request, '']);
    return {
      requests,
      posted: remove || change === '改訂' ? [] : ['a', '1'],
      checked: !remove && change !== '改訂',
      extra: !remove && !clear && (empty || change === '失敗') ? '見積 (ID 末尾 a)' : null,
      missing,
      issue: missing || more || (!clear && (change === '長すぎる' || change === '超過')),
      long: !clear && change === '長すぎる',
      refused: more || (!clear && change === '超過'),
      noMatch: !clear && empty,
      search: more
        ? 'a b c d e f g h i'
        : missing || clear || change === '読み直す'
          ? ''
          : request[0],
      intermediate: !clear && (change === '同じ' || change === '誤入力後の続き'),
      label: true,
    };
  },
  driver: async ({ change, clear }, observe) => {
    const item = {
      id: 'a',
      title: '見積',
      version: 1,
      tags: [],
      publishedRevision: null,
      updatedAt: '2026-12-01T00:00:00Z',
    };
    const requests: string[][] = [];
    let resume: (() => void) | undefined;
    list.mockImplementation(async ({ q, tag, state, match, cursor }) => {
      requests.push([q ?? '', tag ?? '', state, match, cursor ?? '']);
      if (cursor)
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
      if (q && change === '失敗') throw new Error('通信断');
      return {
        notes:
          cursor ||
          (change === '削除' && !clear && requests.length === 3) ||
          ((q || tag || state !== 'all') &&
            (change === '対象外' || change.endsWith('のみ') || change === '解除する'))
            ? []
            : [{ ...item, version: q && change === '改訂' ? 2 : 1 }],
        nextCursor:
          q && (change === '同じ' || change === '誤入力後の続き') && !cursor ? 'next' : null,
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
      const labels = ['タイトルと本文', 'タグ', '公開状況', 'すべて', '絞り込む'];
      const label =
        labels.every((name) =>
          document.querySelector('form[aria-label]')?.textContent.includes(name),
        ) && [...document.querySelectorAll('button')].some((b) => b.textContent === 'キャンセル');
      async function tooMany() {
        await act(async () => {
          const input = document.querySelector<HTMLInputElement>('input[name=q]');
          if (!input?.form) throw new Error('検索欄がない');
          input.value = 'a b c d e f g h i';
          input.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        });
      }
      if (change === '上限') await tooMany();
      await act(async () => {
        const form = document.querySelector<HTMLFormElement>('form[aria-label="絞り込む"]');
        const input = form?.elements.namedItem('q');
        if (!form || !(input instanceof HTMLInputElement)) throw new Error('条件を設定できない');
        if (change !== 'タグのみ' && change !== '公開状況のみ') input.value = '離島';
        if (change === '上限') input.value = 'a b c d e f g h';
        if (change === '長すぎる') input.value = '長'.repeat(201);
        if (change === '濁点') input.value = 'a b c d e f g が か\u3099';
        if (change === '超過') input.value = 'a b c d e f g h i';
        const tag = form.elements.namedItem('tag');
        const state = form.elements.namedItem('state');
        if (!(tag instanceof HTMLInputElement) || !state || !('value' in state))
          throw new Error('条件がない');
        if (change !== '検索のみ' && change !== '公開状況のみ') tag.value = '見積';
        if (change !== 'タグのみ' && change !== '検索のみ') state.value = 'private';
        if (form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
          throw new Error('フォームが送られた');
      });
      if (!clear && (change === '誤入力後の続き' || change === '失敗' || change === '読み直す'))
        await tooMany();
      let intermediate = false;
      if (clear && change === '超過') {
        await click('label', 'すべてのノート');
        await click('label', 'ノートを選ぶ');
      } else if (clear) await click('button', '条件をクリア');
      else if (change === '読み直す' || change === '削除') {
        await click('button', '本文を確認');
        await click('button', '一覧を再読み込み');
      } else if (change === '同じ' || change === '誤入力後の続き') {
        await click('button', '続きを表示');
        intermediate = !!document.querySelector('ul [role=checkbox][aria-checked=true]');
        await act(async () => {
          document
            .querySelector('form[aria-label]')
            ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          resume?.();
        });
      } else if (change === '解除する') await click('label', 'ID 末尾');
      else if (change === '失敗') await click('button', '再読み込み');
      const posted = document.querySelector<HTMLFormElement>('form[action]');
      if (!posted) throw new Error('書き出し先がない');
      answer = {
        missing:
          document.body.textContent.includes('一覧で見つからなかった 1 件') &&
          document.body.textContent.includes('ノートはまだありません。'),
        long: document.body.textContent.includes(
          'タイトルと本文の検索は 200 文字以内にしてください。',
        ),
        refused: document.body.textContent.includes('検索する語を 8 語以内に減らしてください。'),
        intermediate,
        requests,
        posted: [...new FormData(posted).values()].slice(1),
        checked: !!document.querySelector('[role=checkbox][aria-checked=true]'),
        extra: document.body.textContent.includes('いまの一覧にない')
          ? document.querySelector('[role=checkbox]')?.closest('label')?.textContent
          : null,
        noMatch: document.body.textContent.includes('条件に合うノートはありません。'),
        search: document.querySelector<HTMLInputElement>('input[name=q]')?.value,
        label,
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
      corrupt: (trace) =>
        trace.map((entry) => ({
          ...entry,
          value: { ...(entry.value as object), posted: [], checked: false, extra: null },
        })),
    },
  ],
});
