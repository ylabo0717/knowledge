// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { editorBody } from '../../lib/editor-body';
import { MarkdownEditor } from './markdown-editor';

const { list } = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../lib/api', () => ({ browserApi: { users: { list } } }));

const WHERE = { 本文: null, コメント: 'n-1' } as const;
type Where = keyof typeof WHERE;
const LAW = '人の候補と、読めない人の印';

oracleProperty({
  id: 'mention-in-editor',
  owns: ['app/notes/markdown-editor.tsx#MarkdownEditor'],
  law: {
    statement:
      '書く欄で @ を打つと、人の候補だけが、長い名前を折り返す見た目で出る。コメントの欄では、そのノートを読めない人に「ノートを読めません」と付く。本文の欄では、ノートを尋ねず、印も付けない',
    authority: 'issue #547 の完了条件「ノートを読めない人が分かる」',
    limits: '候補は 2 人まで。言葉での絞り込みは mention-readable で確かめる',
  },
  histories: (Object.keys(WHERE) as Where[]).flatMap((where) =>
    [[], [true], [false], [true, false]].map((canRead) => ({ where, canRead })),
  ),
  label: ({ where, canRead }) =>
    `${where}で、${canRead.map((read) => (read ? '読める人' : '読めない人')).join('と') || '候補なし'}`,
  model: ({ where, canRead }) => ({
    尋ねたノート: WHERE[where],
    候補: canRead.map((read, i) => ({
      文字: `佐藤@u${i}${where === 'コメント' && !read ? ' · ノートを読めません' : ''}`,
      見た目: 'mention',
    })),
  }),
  driver: async ({ where, canRead }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // 補完は打ってから少し待って尋ねるので、時計を進めて待つ
    vi.useFakeTimers();
    Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
    list.mockReset().mockResolvedValue({
      users: canRead.map((read, i) => ({
        id: `${i}`,
        handle: `u${i}`,
        displayName: '佐藤',
        disabled: false,
        affiliation: '',
        canRead: read,
      })),
    });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const body = editorBody();
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <MarkdownEditor
              writer="u"
              fileMaxMib={50}
              initialDoc=""
              body={body}
              commentOn={WHERE[where]}
              mode="source"
              readOnly={false}
              onChange={() => {}}
              onUploadsChange={() => {}}
              ref={null}
            />
          </WithMessages>,
        ),
      );
      await act(async () => {
        body.view?.focus();
        body.view?.dispatch({
          changes: { from: 0, insert: '@' },
          selection: { anchor: 1 },
          userEvent: 'input.type',
        });
        await vi.advanceTimersByTimeAsync(1000);
      });
      observe('候補', {
        尋ねたノート: list.mock.calls[0]?.[0].noteId ?? null,
        候補: [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((option) => ({
          文字: option.textContent,
          見た目: option.className,
        })),
      });
    } catch (error) {
      observe('候補', String(error));
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) => differs('候補', LAW, trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読めない人に印が付かない',
      history: { enumerated: 'コメントで、読めない人' },
      law: LAW,
      corrupt: () => [
        {
          checkpoint: '候補',
          value: { 尋ねたノート: 'n-1', 候補: [{ 文字: '佐藤@u0', 見た目: 'mention' }] },
        },
      ],
    },
  ],
});
