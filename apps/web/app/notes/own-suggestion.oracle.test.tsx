// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { ListedSuggestion } from '../../lib/api';
import { initialAutosave } from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';

const { suggestions, readerSuggestions, peerReviews, notes } = vi.hoisted(() => ({
  suggestions: { list: vi.fn(), close: vi.fn() },
  readerSuggestions: { withdraw: vi.fn() },
  peerReviews: { withdraw: vi.fn() },
  notes: { getDraft: vi.fn() },
}));
vi.mock('../../lib/api', () => ({
  browserApi: { suggestions, readerSuggestions, peerReviews, notes },
}));

import { NoteSuggestions } from './note-suggestions';

showPopoversInJsdom();

const NAME = '自分の表示名';
/** 一緒に並ぶ、利用を終了したほかの読者の案 */
const OTHER = 'やめた人の表示名';
const PRIVATE_NOTE = 'ノートを非公開にしている間は、読者からの修正提案を反映できません';
const ANSWERS = {
  届く: '取り下げました',
  /** ほかの書き手が先に決めていた */
  反映されていた: '下書きに反映しました',
  見送られていた: '見送りました',
  対応済みだった: '対応済みにしました',
  断られる: null,
  分からない: null,
} as const;
type Answer = keyof typeof ANSWERS;
const answers = Object.keys(ANSWERS) as Answer[];
const DECIDED = {
  反映されていた: 'applied',
  見送られていた: 'declined',
  対応済みだった: 'handled',
} as const;
const REPLY = '意図した表記です。';
const REASONS: Partial<Record<Answer, string>> = {
  断られる: 'この操作を行う権限がありません',
  分からない:
    '操作が完了したかどうかを確認できませんでした。通信状況を確認して、もう一度試してください。',
};

interface Given {
  /** 読者として送ったか、頼まれた原稿の確認で返したか */
  from: 'reader' | 'peer';
  /** 直す所がいまの下書きにあるか */
  state: 'ready' | 'needs_review';
  visibility: 'public' | 'private';
  /** 「取り下げる」を押した順の応答 */
  taps: readonly Answer[];
}
const HISTORIES: Given[] = (['reader', 'peer'] as const).flatMap((from) =>
  (['ready', 'needs_review'] as const).flatMap((state) =>
    (['public', 'private'] as const).flatMap((visibility) => [
      { from, state, visibility, taps: [] },
      ...answers.flatMap((first): Given[] => [
        { from, state, visibility, taps: [first] },
        ...(ANSWERS[first] === null
          ? answers.map((next) => ({ from, state, visibility, taps: [first, next] }))
          : []),
      ]),
    ]),
  ),
);

const WITHDRAW = '取り下げる：ア';
const AGENT_CONFIRM = '自分が送った修正提案を取り下げる';
const openRow = {
  操作: [{ 名前: WITHDRAW, 文字: '取り下げる', 確認: AGENT_CONFIRM }],
  結果: null,
  わけ: null as string | null,
};

function expected({ from, visibility, taps }: Given) {
  const last = taps.at(-1);
  const settled = last !== undefined && ANSWERS[last] !== null;
  return {
    開いた: openRow,
    送った: taps.map(() => ({
      ...(from === 'reader' ? { id: 'n1' } : { reviewId: 'p1' }),
      ...{ suggestionId: 's1', writer: 'me' },
    })),
    待つ間に重ねて送れない: taps.map(() => true),
    押したあと: taps.map((answer) => {
      const result = ANSWERS[answer];
      return result === null
        ? { ...openRow, わけ: REASONS[answer], フォーカス: WITHDRAW }
        : { 操作: [], 結果: result, わけ: null, フォーカス: result };
    }),
    残りの件数: settled ? '修正提案（1 件）' : '修正提案（2 件）',
    送った人: [NAME, '利用を終了したユーザー'],
    反映できないわけ: [null, visibility === 'private' ? PRIVATE_NOTE : null],
    見送りとして送った回数: 0,
  };
}

async function run({ from, state, visibility, taps }: Given) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] });
  const settle = async (change: () => void) => {
    await act(async () => change());
    await act(async () => void vi.advanceTimersByTime(16));
  };
  const mine: ListedSuggestion = {
    id: 's1',
    status: 'open',
    content: {
      kind: 'text',
      headingText: '節',
      paragraph: '一ア',
      start: 1,
      original: 'ア',
      replacement: 'あ',
    },
    reason: null,
    category: null,
    priority: null,
    evidence: null,
    origin: {
      ...{ displayName: NAME, disabled: false },
      ...(from === 'reader'
        ? { kind: from, revision: 1 }
        : { kind: from, reviewId: 'p1', baseVersion: 1, byAgent: false }),
    },
    own: true,
    createdAt: '2027-01-01T00:00:00.000Z',
    closedAt: null,
    reply: null,
    appliedVersion: null,
    relation: null,
    state,
    at: state === 'ready' ? 1 : null,
  };
  const current = { ...note(1, '一ア'), id: 'n1', visibility };
  const other: ListedSuggestion = {
    ...mine,
    id: 's2',
    own: false,
    origin: { kind: 'reader', displayName: OTHER, disabled: true, revision: 1 },
  };
  suggestions.list.mockReset().mockResolvedValue({ version: 1, suggestions: [mine, other] });
  suggestions.close.mockReset().mockResolvedValue({});
  notes.getDraft.mockReset().mockResolvedValue(current);
  const sent: unknown[] = [];
  let answer = (_: Answer) => {};
  // 送る先を取り違えると、応答が来ない
  readerSuggestions.withdraw.mockReset().mockReturnValue(new Promise(() => {}));
  peerReviews.withdraw.mockReset().mockReturnValue(new Promise(() => {}));
  (from === 'reader' ? readerSuggestions : peerReviews).withdraw.mockImplementation(
    (input: object, { context }: { context: object }) =>
      new Promise((resolve, reject) => {
        sent.push({ ...input, ...context });
        answer = (by) => {
          if (by === '届く') resolve({ id: 's1', status: 'withdrawn', reply: null });
          else if (by === '断られる')
            reject(new ORPCError('FORBIDDEN', { defined: true, status: 403 }));
          else if (by === '分からない') reject(new TypeError('Failed to fetch'));
          else {
            const status = DECIDED[by];
            const reply = status === 'declined' ? REPLY : null;
            const data = { suggestion: { id: 's1', status, reply } };
            reject(new ORPCError('SUGGESTION_CLOSED', { defined: true, status: 409, data }));
          }
        };
      }),
  );
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const trigger = () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('修正提案（'));
  const rows = () => [...document.querySelectorAll('[role=dialog] li')];
  const row = () => rows()[0];
  const seen = () => ({
    操作: [...(row()?.querySelectorAll('button') ?? [])].map((b) => ({
      名前: b.getAttribute('aria-label'),
      文字: b.textContent,
      確認: b.closest('[data-agent-confirm]')?.getAttribute('data-agent-confirm'),
    })),
    結果: row()?.querySelector('p[tabindex]')?.textContent ?? null,
    わけ: row()?.querySelector('[role=alert]')?.textContent ?? null,
  });
  const press = (button: Element | null | undefined) =>
    settle(() => {
      (button as HTMLElement).focus();
      (button as HTMLElement).click();
    });
  const withdraw = () => row()?.querySelector(`[aria-label="${WITHDRAW}"]`);
  try {
    await settle(() =>
      root.render(
        <WithMessages>
          <NoteSuggestions
            state={initialAutosave(current)}
            writer="me"
            disabled={false}
            arrived={null}
            uploading={false}
            fire={() => {}}
            finalFocus={() => null}
          />
        </WithMessages>,
      ),
    );
    await press(trigger());
    const opened = seen();
    const 送った人 = rows().map((li) => [...li.querySelectorAll(':scope > p')].at(-1)?.textContent);
    const 反映できないわけ = rows().map(
      (li) => li.querySelector(':scope > p.text-danger')?.textContent ?? null,
    );
    const locked: boolean[] = [];
    const after: unknown[] = [];
    for (const tap of taps) {
      await press(withdraw());
      const count = sent.length;
      await press(withdraw());
      locked.push(sent.length === count);
      await settle(() => answer(tap));
      const at = document.activeElement;
      after.push({ ...seen(), フォーカス: at?.getAttribute('aria-label') ?? at?.textContent });
    }
    return {
      開いた: opened,
      送った: sent,
      待つ間に重ねて送れない: locked,
      押したあと: after,
      残りの件数: trigger()?.textContent ?? null,
      送った人,
      反映できないわけ,
      見送りとして送った回数: suggestions.close.mock.calls.length,
    };
  } finally {
    await settle(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  }
}

oracleProperty({
  id: 'own-suggestion',
  owns: ['app/notes/note-suggestions.tsx'],
  law: {
    statement:
      '書き手が自分で送った修正提案は、読者として送ったものも、頼まれた原稿の確認で返したものも、いまの下書きに合うかにも公開範囲にもよらず「取り下げる」だけができ、反映できないわけは出さない。取り下げるか、ほかの書き手が先に決めていれば、その結果に替わって件数が減る。断られたか結果が分からなければ、わけを出してもう一度押せる。',
    authority:
      'issue #698 の完了条件（書ける人に見える開いている提案には、片付け方が 1 つ以上ある）',
    limits:
      '自分の案と、利用を終了したほかの読者の案を 1 件ずつ並べる。その人の名前は「利用を終了したユーザー」とする。並びと読み直しは note-suggestions で、API が取り下げを受けることは core の suggestion-exit で確かめる。',
  },
  histories: HISTORIES,
  label: ({ from, state, visibility, taps }) => [from, state, visibility, ...taps].join('・'),
  model: expected,
  driver: async (given, observe) => {
    let result: unknown;
    try {
      result = await run(given);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('自分の提案', result);
  },
  check: (_, trace, model) => differs('自分の提案', '片付けられる', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '自分の提案に操作を出さない',
      history: { enumerated: 'reader・ready・public' },
      law: '片付けられる',
      corrupt: (trace) =>
        trace.map((seen) => ({
          ...seen,
          value: { ...(seen.value as object), 開いた: { ...openRow, 操作: [] } },
        })),
    },
  ],
});
