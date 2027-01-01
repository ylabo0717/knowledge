// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import {
  type AutosaveEvent,
  type AutosaveState,
  initialAutosave,
  transition,
} from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { PublishControl } from './publish-dialog';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));

const found = (excerpt: string) => ({
  findings: [
    { ruleId: 'r', description: '鍵', place: 'body', revision: null, line: 1, excerpt } as const,
  ],
  complete: true,
});
const scans = {
  なし: { findings: [], complete: true },
  見つけた: found('保存****'),
  調べきれない: { findings: [], complete: false },
};
const answers = { 見つけた: found('公開****'), 調べきれない: { findings: [], complete: false } };
type Move = '開く' | '題にする' | keyof typeof answers;

oracleProperty({
  id: 'publish-stop',
  owns: ['app/notes/publish-dialog.tsx#Confirming', 'app/notes/publish-dialog.tsx#adoptTitle'],
  law: {
    statement:
      '確定を押して秘密情報で止められたら、警告へフォーカスを移し、続けて押したキーでは公開しない。開いただけのときと、確かめて押し直したときは移さない。見出しを題にしたら、すぐ保存して調べ直す。',
    authority: '2026-12-30 の依頼「題・タグと以前の版を直す」',
    limits:
      '未公開の非公開ノート。保存したときの検査の結果3通りと、開く・題にする・止められ方2通りの組み合わせ。止められるのは1回。キーは、フォーカスのあるボタンを押すことで表す。',
  },
  histories: (Object.keys(scans) as (keyof typeof scans)[]).flatMap((saved) =>
    (['開く', '題にする', '見つけた', '調べきれない'] as Move[]).map((move) => ({ saved, move })),
  ),
  label: ({ saved, move }) => `保存で${saved}のあと${move}`,
  model: ({ move }) => {
    const stopped = move === '見つけた' || move === '調べきれない';
    return {
      警告へ移った: stopped,
      続けて押したあとの公開: stopped ? 1 : 0,
      押し直して警告へ戻った: false,
      押し直したあとの公開: stopped ? 2 : 0,
      保存している題: move === '題にする' ? '費用' : null,
    };
  },
  driver: async ({ saved, move }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // jsdom はポップオーバーを開けず、閉じたまま（display: none）と見て、中へフォーカスを移せない
    const style = document.createElement('style');
    style.textContent = '[popover] { display: block !important; }';
    const host = document.createElement('div');
    document.body.append(style, host);
    const root = createRoot(host);
    let result: unknown;
    try {
      let state: AutosaveState = initialAutosave({
        ...note(1, '## 費用'),
        title: move === '題にする' ? '' : '題',
        visibility: 'private',
        secrets: scans[saved],
      });
      const fired: AutosaveEvent['type'][] = [];
      const publishes = () => fired.filter((type) => type === 'publish').length;
      const send = (event: AutosaveEvent) => {
        state = transition(state, event).state;
      };
      const show = () =>
        act(async () =>
          root.render(
            <WithMessages>
              <PublishControl
                state={state}
                coEditing={false}
                attachments={{ uploading: 0, failed: 0 }}
                onShowFailed={() => {}}
                onDescribe={() => null}
                renderPreview={async () => ({
                  kind: 'shown',
                  value: { html: '<h2>費用</h2>', converted: '<h2>費用</h2>', mentions: [] },
                })}
                fire={(event) => {
                  fired.push(event.type);
                  send(event);
                }}
              />
            </WithMessages>,
          ),
        );
      const press = async (name: string) => {
        const button = [...document.querySelectorAll('button')].find((b) => b.textContent === name);
        if (!button) throw new Error(name);
        await act(async () => {
          button.focus();
          button.click();
        });
        await show();
      };
      await show();
      await press('公開設定へ');
      if (move === '題にする') await press('「費用」をタイトルにする');
      else if (move !== '開く') {
        await press(saved === 'なし' ? '非公開で確定' : '確認して非公開で確定');
        send({ type: 'secretsFound', secrets: answers[move] });
        await show();
      }
      const focused = document.activeElement;
      const moved = focused?.getAttribute('role') === 'alert';
      if (move === '見つけた' || move === '調べきれない') {
        await act(async () => {
          if (focused instanceof HTMLButtonElement) focused.click();
        });
      }
      const published = publishes();
      if (moved) await press('確認して非公開で確定');
      result = {
        警告へ移った: moved,
        続けて押したあとの公開: published,
        押し直して警告へ戻った: document.activeElement?.getAttribute('role') === 'alert',
        押し直したあとの公開: publishes(),
        保存している題: state.status.kind === 'saving' ? state.status.sent.title : null,
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      await act(async () => root.unmount());
      host.remove();
      style.remove();
      vi.unstubAllGlobals();
    }
    observe('止まり方', result);
  },
  check: (_, trace, expected) =>
    differs('止まり方', '読む前に確定させない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '警告へ移らず、続けて押したキーで公開する',
      history: { enumerated: '保存でなしのあと見つけた' },
      law: '読む前に確定させない',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), 警告へ移った: false, 続けて押したあとの公開: 2 },
        })),
    },
  ],
});
