// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { type AutosaveState, initialAutosave } from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { PublishControl } from './publish-dialog';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));

const written = initialAutosave(note(1, '本文'));
const states: Record<string, AutosaveState> = {
  書いた原稿: written,
  空の原稿: initialAutosave({ ...note(1, ''), title: '' }),
  公開済みのまま: initialAutosave({
    ...note(1, '本文'),
    publishedRevision: 1,
    hasUnpublishedChanges: false,
  }),
  ほかで更新: { ...written, status: { kind: 'conflict', current: note(2, '他'), fork: null } },
};
/** 押せないわけのうち、失敗のほか（失敗は画面の文字で出すので、ボタンの説明には出さない） */
const otherReason = (name: string, uploading: number) => {
  if (name === '空の原稿') return 'タイトルか本文を入力すると、公開設定に進めます';
  return name === '書いた原稿' && uploading > 0 ? '添付をアップロード中（残り 1 件）' : '';
};
const failedText = 'アップロードできなかった添付があります。再試行するか、取り消してください。';

oracleProperty({
  id: 'failed-attachment-notice',
  owns: ['app/notes/publish-dialog.tsx#PublishControl'],
  law: {
    statement:
      '送れなかった添付が残っている間は、原稿の状態や送っている途中の添付の数によらず、公開へ進めないわけと、その添付へ移るボタンが画面の文字で見え、わけはボタンの説明にもなる。残っていなければ出さず、ほかのわけで押せないときは、押すとそのわけを出す',
    authority: 'issue #532 の完了条件（V05）',
    limits:
      '編集の状態 4 通りと、送っている途中 0〜1 件・送れなかった 0〜2 件。移った先は note-editor.test.tsx で確かめる',
  },
  histories: Object.keys(states).flatMap((name) =>
    [0, 1].flatMap((uploading) => [0, 1, 2].map((failed) => ({ name, uploading, failed }))),
  ),
  label: ({ name, uploading, failed }) => `${name}・途中${uploading}・失敗${failed}`,
  model: ({ name, uploading, failed }) => ({
    画面のわけ: failed > 0,
    ボタンの説明がそのわけ: failed > 0,
    移った回数: failed > 0 ? 1 : 0,
    押せる: failed === 0 && uploading === 0 && name === '書いた原稿',
    ほかのわけ: failed > 0 ? '' : otherReason(name, uploading),
  }),
  driver: async ({ name, uploading, failed }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      let moved = 0;
      await act(async () =>
        root.render(
          <WithMessages>
            <PublishControl
              state={states[name] ?? written}
              attachments={{ uploading, failed }}
              onShowFailed={() => moved++}
              onDescribe={() => null}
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
      const open = host.querySelector('button[aria-haspopup=dialog]');
      const described = document.getElementById(open?.getAttribute('aria-describedby') ?? '');
      const jump = [...host.querySelectorAll('button')].find(
        (b) => b.textContent === '失敗した添付へ移動',
      );
      await act(async () => jump?.click());
      const closed = open?.getAttribute('aria-disabled') === 'true';
      if (closed) await act(async () => (open as HTMLElement).click());
      const tip = document.querySelector('[role=tooltip]');
      observe('公開のボタンのまわり', {
        画面のわけ: [...host.querySelectorAll('p')].some((p) => p.textContent === failedText),
        ボタンの説明がそのわけ: described?.textContent === failedText,
        移った回数: moved,
        押せる: open !== null && !closed,
        ほかのわけ: tip?.textContent ?? '',
      });
    } catch (error) {
      observe('公開のボタンのまわり', { 例外: String(error) });
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    differs('公開のボタンのまわり', '失敗のわけを見せる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'わけを読み上げの説明だけに入れる',
      history: { enumerated: '書いた原稿・途中0・失敗1' },
      law: '失敗のわけを見せる',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 画面のわけ: false } })),
    },
  ],
});
