// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { type AutosaveState, initialAutosave, newAutosave } from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { PublishControl } from './publish-dialog';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));
vi.mock('../../lib/api', () => ({
  browserApi: {
    notes: {
      get: async () => ({}),
      linkPreviews: async () => ({ notes: [] }),
      getDraftRelations: async () => ({ items: [] }),
    },
  },
}));

const written = initialAutosave(note(1, '本文'));
const states: Record<string, AutosaveState> = {
  書いた原稿: written,
  まだ作っていない原稿: {
    ...newAutosave('a'),
    draft: { ...written.draft, markdown: '初稿' },
  },
  空の原稿: initialAutosave({ ...note(1, ''), title: '' }),
  公開済みのまま: initialAutosave({
    ...note(1, '本文'),
    publishedRevision: 1,
    hasUnpublishedChanges: false,
  }),
  ほかで更新: { ...written, status: { kind: 'conflict', current: note(2, '他'), fork: null } },
};
const opens = (name: string, waiting: string) =>
  waiting === 'なし' && (name === '書いた原稿' || name === 'まだ作っていない原稿');
const pressKey = () =>
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
/** キーで開くのを押す回数。2 回目は、確認が開いたままで押す */
const presses = [1, 2];

oracleProperty({
  id: 'publish-shortcut',
  owns: ['app/notes/publish-dialog.tsx#PublishControl'],
  law: {
    statement:
      'キーで開く確認は、ボタンを押せるときだけ、ボタンで開いたときと同じに開き、下書きの保存も同じく 1 回だけ始める。開いている間にもう一度押しても何も変えない',
    authority: '書く画面のどこからでも公開できるようにする依頼',
    limits:
      '編集の状態 5 通り、添付の待ち 3 通り、キーは 1〜2 回。キーがどの欄から届くかは note-editor.test.tsx で確かめる',
  },
  histories: Object.keys(states).flatMap((name) =>
    ['なし', '途中', '失敗'].flatMap((waiting) =>
      presses.map((times) => ({ name, waiting, times })),
    ),
  ),
  label: ({ name, waiting, times }) => `${name}・添付の待ち${waiting}・${times} 回`,
  model: ({ name, waiting }) => {
    const open = opens(name, waiting);
    const result = { 確認: open, 送った出来事: open ? ['save'] : [] };
    return { ボタンを押せる: open, キー: result, ボタン: result };
  },
  driver: async ({ name, waiting, times }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const attachments = {
      uploading: waiting === '途中' ? 1 : 0,
      failed: waiting === '失敗' ? 1 : 0,
    };
    const run = async (by: 'キー' | 'ボタン') => {
      const host = document.createElement('div');
      document.body.append(host);
      const root = createRoot(host);
      const fired: string[] = [];
      try {
        await act(async () =>
          root.render(
            <WithMessages>
              <PublishControl
                state={states[name] ?? written}
                attachments={attachments}
                onShowFailed={() => {}}
                onDescribe={() => null}
                fire={(event) => fired.push(event.type)}
                renderPreview={async () => ({
                  kind: 'shown',
                  value: { html: '', converted: '', mentions: [] },
                })}
                coEditing={false}
              />
            </WithMessages>,
          ),
        );
        const button = host.querySelector<HTMLElement>('button[aria-haspopup=dialog]');
        const enabled = button !== null && button.getAttribute('aria-disabled') !== 'true';
        if (by === 'ボタン') await act(async () => button?.click());
        else for (let i = 0; i < times; i++) await act(async () => pressKey());
        const result = {
          確認: document.querySelector('[role=dialog]') !== null,
          送った出来事: fired,
        };
        return { enabled, result };
      } finally {
        await act(async () => root.unmount());
        host.remove();
      }
    };
    try {
      const key = await run('キー');
      const button = await run('ボタン');
      observe('確認', {
        ボタンを押せる: button.enabled,
        キー: key.result,
        ボタン: button.result,
      });
    } catch (error) {
      observe('確認', { 例外: String(error) });
    } finally {
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs('確認', 'キーとボタンが同じに開く', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '押せないのにキーでは開く',
      history: { enumerated: '空の原稿・添付の待ちなし・1 回' },
      law: 'キーとボタンが同じに開く',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), キー: { 確認: true, 送った出来事: ['save'] } },
        })),
    },
  ],
});
