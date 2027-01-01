// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { initialAutosave } from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';
import { PublishControl } from './publish-dialog';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));

const PHOTO = '/files/01a6b7c2-3456-4789-8abc-0123456789ab/IMG_1001.jpg';
const state = initialAutosave(note(1, `![IMG_1001](${PHOTO})`));
const ways = ['キャンセル', 'IMG_1001'] as const;
const fields = ['なし', 'タイトル'] as const;

/** 確認を続けて開き、1 回ごとに違う閉じ方をする */
const histories = fields.flatMap((wrote) =>
  ways.flatMap((first) => ways.map((second) => ({ wrote, closes: [first, second] }))),
);

oracleProperty({
  id: 'describe-image-focus',
  owns: ['app/notes/publish-dialog.tsx#PublishControl'],
  law: {
    statement:
      '公開の確認で説明のない画像を選んだら、閉じたあとのフォーカスは本文に置く。やめて閉じたときは、前に画像を選んでいても、最後に書いていた欄に戻す',
    authority: 'issue #555 の完了条件（V06）',
    limits:
      '書いていた欄がない・タイトルの 2 通りと、続けて 2 回の閉じ方。本文のどこを選ぶかは note-editor.test.tsx で確かめる',
  },
  histories,
  label: ({ wrote, closes }) => `${wrote}・${closes.join('→')}`,
  model: ({ wrote, closes }) =>
    closes.map((way) =>
      way === 'IMG_1001' ? '本文' : wrote === 'タイトル' ? 'タイトル' : '公開設定へ',
    ),
  driver: async ({ wrote, closes }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    showPopoversInJsdom();
    Element.prototype.scrollIntoView = () => {};
    const host = document.body.appendChild(document.createElement('main'));
    const title = host.appendChild(document.createElement('input'));
    title.ariaLabel = 'タイトル';
    const body = host.appendChild(document.createElement('textarea'));
    body.ariaLabel = '本文';
    const root = createRoot(host.appendChild(document.createElement('div')));
    const press = (name: string) =>
      act(async () =>
        [...document.querySelectorAll('button')].find((b) => b.textContent === name)?.click(),
      );
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <PublishControl
              state={state}
              attachments={{ uploading: 0, failed: 0 }}
              onShowFailed={() => {}}
              onDescribe={() => body}
              fire={() => {}}
              renderPreview={async () => ({
                kind: 'shown',
                value: { html: '', converted: '', mentions: [] },
              })}
              coEditing={false}
            />
          </WithMessages>,
        ),
      );
      if (wrote === 'タイトル')
        title.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
      for (const way of closes) {
        const opener = host.querySelector<HTMLElement>('button[aria-haspopup=dialog]');
        opener?.focus();
        await press('公開設定へ');
        await press(way);
        const { activeElement: focused } = document;
        observe('フォーカス', focused?.ariaLabel || focused?.textContent);
      }
    } catch (error) {
      observe('フォーカス', String(error));
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs(
      'フォーカス',
      '閉じたあとの行き先',
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '画像を選んだことを、次に閉じるときまで覚えている',
      history: { enumerated: 'タイトル・IMG_1001→キャンセル' },
      law: '閉じたあとの行き先',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '本文' })),
    },
  ],
});
