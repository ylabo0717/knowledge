// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { ReaderSuggestion } from '../../../lib/api';
import { showPopoversInJsdom } from '../../../lib/testing/shown-popovers';

const readerSuggestions = vi.hoisted(() => ({ list: vi.fn(), withdraw: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { readerSuggestions } }));

import { SentSuggestions } from './sent-suggestions';

showPopoversInJsdom();

const STATUS = {
  open: '確認待ち',
  applied: '下書きに反映されました',
  declined: '見送られました',
  handled: '対応済みになりました',
  withdrawn: '取り下げました',
} as const;
type Status = keyof typeof STATUS;
const statuses = Object.keys(STATUS) as Status[];
const FAILED = '送った修正提案を読み込めませんでした。再読み込み';
const UNSETTLED =
  '取り下げられたかどうかを確認できませんでした。通信状況を確認して、もう一度試してください。';
const FORBIDDEN = 'この操作を行う権限がありません';

/** 取り下げの応答。状態の名前なら、書き手がもうそう決めていた */
type Answer = '届く' | '断られる' | '分からない' | Exclude<Status, 'open' | 'withdrawn'>;
const ANSWERS: Answer[] = ['届く', '断られる', '分からない', 'applied', 'declined', 'handled'];

interface Given {
  /** 送った案の状態 */
  listed: readonly Status[];
  /** 開いたときの読み込みが 1 度失敗する */
  fails: boolean;
  /** 先頭の案を取り下げたときの、押した順の応答 */
  answers: readonly Answer[];
}
const settles = (answer: Answer) => answer !== '断られる' && answer !== '分からない';
const HISTORIES: Given[] = [
  { listed: [], fails: false, answers: [] },
  { listed: [], fails: true, answers: [] },
  { listed: statuses, fails: false, answers: [] },
  { listed: statuses, fails: true, answers: [] },
  ...ANSWERS.flatMap((first) => [
    { listed: ['open', 'open'] as const, fails: false, answers: [first] },
    ...(settles(first)
      ? []
      : ANSWERS.map((next) => ({
          listed: ['open', 'open'] as const,
          fails: false,
          answers: [first, next],
        }))),
  ]),
];

const REPLY = '意図した表記です。';
const replyOf = (status: Status) => (status === 'declined' ? REPLY : null);
const row = (status: Status, failure: string | null = null) => ({
  状態: STATUS[status],
  返事: replyOf(status),
  取り下げられる: status === 'open',
  わけ: failure,
});
const outcomeOf = (answer: Answer): Status =>
  answer === '届く'
    ? 'withdrawn'
    : answer === '断られる' || answer === '分からない'
      ? 'open'
      : answer;
const reasonOf = (answer: Answer) =>
  answer === '断られる' ? FORBIDDEN : answer === '分からない' ? UNSETTLED : null;

function model({ listed, fails, answers }: Given) {
  const last = answers.at(-1);
  return {
    失敗の案内: fails ? FAILED : null,
    一覧: listed.length === 0 ? '送った修正提案はありません' : listed.map((status) => row(status)),
    送った: answers.map(() => ({ id: 'n-1', suggestionId: 's0', writer: 'u-1' })),
    取り下げたあと: answers.map((answer) => ({
      行: [row(outcomeOf(answer), reasonOf(answer)), row('open')],
      // 取り下げると結果へ、断られたら押したボタンに残る
      フォーカス: settles(answer) ? STATUS[outcomeOf(answer)] : '取り下げる：文0',
    })),
    // 開き直すと読み直し、書き手が決めた結果を出す
    開き直した:
      listed.length === 0
        ? '送った修正提案はありません'
        : listed.map((status, index) =>
            row(index === 0 && last !== undefined ? outcomeOf(last) : status),
          ),
  };
}

async function run({ listed, fails, answers }: Given) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const FRAME = 16;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] });
  const settle = async (change: () => void) => {
    await act(async () => change());
    await act(async () => void vi.advanceTimersByTime(FRAME));
  };
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const server = listed.map(
    (status, index): ReaderSuggestion => ({
      id: `s${index}`,
      status,
      original: `文${index}`,
      replacement: `直した文${index}`,
      reason: index === 0 ? null : '理由',
      revision: 1,
      createdAt: '2027-01-01T00:00:00.000Z',
      closedAt: null,
      reply: replyOf(status),
    }),
  );
  let failing = fails;
  readerSuggestions.list.mockReset().mockImplementation(async () => {
    if (failing) {
      failing = false;
      throw new TypeError('Failed to fetch');
    }
    return { suggestions: server.map((suggestion) => ({ ...suggestion })) };
  });
  const sent: unknown[] = [];
  let answer = (_: Answer) => {};
  readerSuggestions.withdraw.mockReset().mockImplementation(
    (input: { suggestionId: string }, { context }: { context: { writer: string } }) =>
      new Promise((resolve, reject) => {
        sent.push({ ...input, writer: context.writer });
        answer = (kind) => {
          const target = server.find(({ id }) => id === input.suggestionId) as ReaderSuggestion;
          target.status = outcomeOf(kind);
          target.reply = replyOf(target.status);
          if (kind === '届く') resolve({ ...target });
          else if (kind === '断られる')
            reject(new ORPCError('FORBIDDEN', { defined: true, status: 403 }));
          else if (kind === '分からない') reject(new TypeError('Failed to fetch'));
          else
            reject(
              new ORPCError('SUGGESTION_CLOSED', {
                defined: true,
                status: 409,
                data: { suggestion: { ...target } },
              }),
            );
        };
      }),
  );
  const dialog = () => document.querySelector<HTMLElement>('[role=dialog]');
  const press = (name: string, within: ParentNode | null = document) =>
    settle(() =>
      [...(within?.querySelectorAll('button') ?? [])]
        .find(({ textContent }) => textContent === name)
        ?.click(),
    );
  const rows = () => {
    const items = [...(dialog()?.querySelectorAll('li') ?? [])];
    if (items.length === 0) return dialog()?.querySelector('[role=status]')?.textContent ?? null;
    return items.map((item) => ({
      状態: statuses
        .map((status) => STATUS[status])
        .filter((text) => item.textContent?.includes(text))
        .join(),
      返事:
        [...item.querySelectorAll('p')]
          .find(({ textContent }) => textContent?.startsWith('返事：'))
          ?.textContent?.slice('返事：'.length) ?? null,
      取り下げられる: item.querySelector('button') !== null,
      わけ: item.querySelector('[role=alert]')?.textContent ?? null,
    }));
  };
  try {
    await settle(() =>
      root.render(
        <WithMessages>
          <SentSuggestions noteId="n-1" writer="u-1" />
        </WithMessages>,
      ),
    );
    await press('送った修正提案');
    const failed = dialog()?.querySelector('[role=alert]')?.textContent ?? null;
    if (failed) await press('再読み込み');
    const opened = rows();
    const after: unknown[] = [];
    for (const kind of answers) {
      const button = dialog()?.querySelector<HTMLElement>('li button');
      button?.focus();
      await settle(() => button?.click());
      // 送っている間にもう一度押しても、送らない
      await settle(() => button?.click());
      await settle(() => answer(kind));
      const at = document.activeElement;
      after.push({ 行: rows(), フォーカス: at?.getAttribute('aria-label') ?? at?.textContent });
    }
    await press('閉じる');
    await press('送った修正提案');
    return {
      失敗の案内: failed,
      一覧: opened,
      送った: sent,
      取り下げたあと: after,
      開き直した: rows(),
    };
  } finally {
    await settle(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  }
}

type Result = Awaited<ReturnType<typeof run>>;

oracleProperty({
  id: 'sent-suggestions',
  owns: ['app/notes/[id]/sent-suggestions.tsx'],
  law: {
    statement:
      '送った案のいまの結果を、開くたびに読んで見せ、まだ決められていない案だけを取り下げられる。取り下げたと言うのは API が確かめたときだけで、書き手がもう決めていれば、その結果と返事を出す。断られたか分からなければ、わけを出して、もう一度押せる。',
    authority: 'knowledge の issue #207（送った人が、自分の案の状態を見て、取り下げられる）',
    limits: '取り下げるのは 2 件のうちの 1 件で、応答は 2 回まで。サーバーは写し。',
  },
  histories: HISTORIES,
  label: ({ listed, fails, answers }) =>
    [`${listed.length} 件`, ...(fails ? ['読み込みに失敗'] : []), ...answers].join('、'),
  model,
  driver: async (given, observe) => {
    let result: unknown;
    try {
      result = await run(given);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('送った案', result);
  },
  check: (_, trace, expected) =>
    differs('送った案', '結果と取り下げ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '結果が分からないのに、取り下げたと見せる',
      history: { enumerated: '2 件、分からない' },
      law: '結果と取り下げ',
      corrupt: (trace: readonly Observation[]): Observation[] =>
        trace.map((o) => ({
          ...o,
          value: {
            ...(o.value as Result),
            取り下げたあと: [{ 行: [row('withdrawn'), row('open')], フォーカス: STATUS.withdrawn }],
          },
        })),
    },
  ],
});
