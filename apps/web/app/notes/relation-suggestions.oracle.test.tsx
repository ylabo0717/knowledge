// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { ListedSuggestion, NoteDraft } from '../../lib/api';
import {
  type AutosaveEvent,
  type AutosaveState,
  initialAutosave,
  type SaveRequest,
  transition,
} from '../../lib/autosave';
import { draft, note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';

const { suggestions } = vi.hoisted(() => ({ suggestions: { list: vi.fn(), close: vi.fn() } }));
vi.mock('../../lib/api', () => ({ browserApi: { suggestions } }));

import { NoteSuggestions } from './note-suggestions';

showPopoversInJsdom();

type Problem = NonNullable<NonNullable<ListedSuggestion['relation']>['problem']>;
/** 採用できない理由と、その見せ方 */
const PROBLEMS: Record<Problem, string> = {
  self: 'この関係は付けられません',
  target_not_found: '相手のノートが見つからないか、公開されていません',
  target_changed: 'この関係は付けられません',
  source_evidence_not_found: '根拠の文が、このノートの本文にありません',
  source_evidence_ambiguous: '根拠の文が、このノートのいくつかの節にあります',
  target_evidence_not_found: '根拠の文が、相手のノートにありません',
  target_evidence_ambiguous: '根拠の文が、相手のノートのいくつかの節にあります',
  condition_required: 'この関係は付けられません',
  duplicate: '同じ関係がすでに付いています',
  too_complex: '本文が長すぎるか複雑すぎるため、根拠の文を確認できません',
};
const KINDS = {
  exception_to: '「相手」の例外',
  supplements: '「相手」の補足',
  depends_on: '「相手」が前提',
  resolves: '「相手」の対策',
} as const;
type Kind = keyof typeof KINDS;

const ANSWERS = {
  採用する: [
    '届く',
    '断られる',
    '書き足してから断られる',
    '修正提案に移ってから断られる',
    '分からない',
    '分からず、保存し直しても付いていない',
  ],
  見送る: ['届く', '取り下げられていた', '断られる'],
} as const;
interface Given {
  kind: Kind;
  condition: string | null;
  /** 相手の根拠の文がある節。最初の見出しより前なら null */
  heading: string | null;
  problem: Problem | null;
  published: boolean;
  move: { action: keyof typeof ANSWERS; answer: string } | null;
}
const READY: Given = {
  kind: 'exception_to',
  condition: '共有しているとき',
  heading: '手順',
  problem: null,
  published: true,
  move: null,
};
const HISTORIES: Given[] = [
  ...(Object.keys(KINDS) as Kind[]).flatMap((kind) =>
    [null, '共有しているとき'].flatMap((condition) =>
      [null, '手順'].map((heading) => ({ ...READY, kind, condition, heading })),
    ),
  ),
  ...(Object.keys(PROBLEMS) as Problem[]).flatMap((problem) => [
    { ...READY, problem },
    { ...READY, problem, move: { action: '見送る', answer: '届く' } as const },
  ]),
  ...(Object.keys(ANSWERS) as (keyof typeof ANSWERS)[]).flatMap((action) =>
    ANSWERS[action].flatMap((answer) =>
      [true, false].map((published) => ({ ...READY, published, move: { action, answer } })),
    ),
  ),
];

const SERVED = {
  status: 'open',
  reason: '理由',
  category: null,
  priority: null,
  evidence: null,
  origin: { kind: 'token', tokenName: 'AI', baseVersion: 1 },
  createdAt: '2027-01-01T00:00:00.000Z',
  closedAt: null,
  reply: null,
  appliedVersion: null,
  own: false,
} as const;
/** いつも混ざっている本文の修正提案。別のボタンから開く */
const TEXT: ListedSuggestion = {
  ...SERVED,
  id: 't1',
  content: {
    kind: 'text',
    headingText: null,
    paragraph: '本文',
    start: 0,
    original: '本',
    replacement: '文',
  },
  state: 'ready',
  at: 0,
  relation: null,
};
const REFUSED = '提案は断られた';
const UNCONFIRMED =
  '関係の提案を採用できたか確認できませんでした。提案が残っていれば、もう一度採用してください。';
const FORBIDDEN = 'この操作を行う権限がありません';

const textOf = ({ kind, condition }: Given) =>
  condition === null ? KINDS[kind] : `${KINDS[kind]}：${condition}`;

function expected(given: Given) {
  const { heading, problem, published, move } = given;
  const unknown = move?.answer.startsWith('分から') ?? false;
  const moved = move?.answer === '修正提案に移ってから断られる';
  const settled = move !== null && ['届く', '取り下げられていた'].includes(move.answer);
  const buttons = problem === null ? ['採用する', '見送る'] : ['見送る'];
  const shows = (decided: string | null) =>
    decided ?? { buttons, problem: problem && PROBLEMS[problem], review: problem !== null };
  const adopted = published
    ? '下書きに付けました。次に公開すると読者に表示されます。'
    : '下書きに付けました。公開すると読者に表示されます。';
  const outcome = !settled
    ? null
    : move.action === '採用する'
      ? adopted
      : move.answer === '届く'
        ? '見送りました'
        : '提案元が取り下げていました';
  return {
    開くボタン: ['修正提案（1 件）', '関係の提案（1 件）'],
    題: '関係の提案',
    見出し: textOf(given),
    根拠: ['このノートの文「自分の文」', '相手のノートの文「相手の文」'],
    相手へのリンク:
      heading === null
        ? '/notes/n2'
        : `/notes/n2?revision=3&heading=${encodeURIComponent(heading)}`,
    理由と提案元: ['理由', 'AI 経由'],
    行: shows(null),
    送った:
      move === null
        ? null
        : move.action === '採用する'
          ? { kind: 'applySuggestion', id: 'r1', version: 1, markdown: '本文' }
          : { id: 'n1', suggestionId: 'r1', outcome: 'declined', reply: null },
    // 結果が分からなければ、保存の失敗の案内を出すので、ダイアログを閉じる
    決めたあと: move === null || unknown || moved ? null : shows(outcome),
    わけ:
      move === null || settled || move.answer === '分からない'
        ? null
        : move.action === '見送る'
          ? FORBIDDEN
          : unknown
            ? UNCONFIRMED
            : REFUSED,
    残りのボタン: ['修正提案（1 件）', ...(settled ? [] : ['関係の提案（1 件）'])],
    本文: move?.answer === '書き足してから断られる' ? '本文。' : '本文',
  };
}

async function run(given: Given) {
  const { kind, condition, heading, problem, published, move } = given;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const relation: ListedSuggestion = {
    ...SERVED,
    id: 'r1',
    content: {
      kind: 'relation',
      relation: {
        kind,
        condition,
        source: { heading: null, evidence: '自分の文' },
        target: { heading, evidence: '相手の文', noteId: 'n2', revision: 3 },
      },
    },
    state: problem === null ? 'ready' : 'needs_review',
    at: null,
    relation: {
      note: {
        id: 'n2',
        number: 2,
        title: '相手',
        author: { id: 'u2', username: 'bob', displayName: 'bob', iconUrl: null },
      } as never,
      problem,
    },
  };
  let open = [TEXT, relation];
  let version = 1;
  suggestions.list.mockReset().mockImplementation(async () => ({ version, suggestions: open }));
  let answerClose = () => {};
  let sent: unknown = null;
  suggestions.close.mockReset().mockImplementation(
    (input: unknown) =>
      new Promise((resolve, reject) => {
        sent = input;
        answerClose = () => {
          if (move?.answer !== '断られる') open = [TEXT];
          if (move?.answer === '届く') resolve({ status: 'declined', reply: null });
          else if (move?.answer === '取り下げられていた') {
            const data = { suggestion: { id: 'r1', status: 'withdrawn', reply: null } };
            reject(new ORPCError('SUGGESTION_CLOSED', { defined: true, status: 409, data }));
          } else reject(new ORPCError('FORBIDDEN', { defined: true, status: 403 }));
        };
      }),
  );
  const current = (version: number, relationIds: string[]): NoteDraft => ({
    ...note(version, '本文'),
    publishedRevision: published ? 1 : null,
    relationIds,
  });
  let state: AutosaveState = initialAutosave(current(1, []));
  let request: SaveRequest | null = null;
  const fire = (event: AutosaveEvent) => {
    const next = transition(state, event);
    state = next.state;
    request = next.save ?? request;
    render();
  };
  const render = () =>
    root.render(
      <WithMessages>
        <NoteSuggestions
          state={state}
          writer="me"
          disabled={false}
          arrived={null}
          uploading={false}
          fire={fire}
          finalFocus={() => null}
        />
      </WithMessages>,
    );
  const triggers = () =>
    [...host.querySelectorAll('button')]
      .map(({ textContent }) => textContent ?? '')
      .filter((text) => text.includes('提案（'));
  const dialog = () => document.querySelector('[role=dialog]');
  const row = () => dialog()?.querySelector('li');
  const texts = (selector: string) =>
    [...(row()?.querySelectorAll(selector) ?? [])].map(({ textContent }) => textContent ?? '');
  const buttonIn = (from: ParentNode | null | undefined, text: string) =>
    [...(from?.querySelectorAll('button') ?? [])].find(({ textContent }) =>
      textContent?.startsWith(text),
    );
  const shows = () => {
    const buttons = texts('button');
    if (buttons.length === 0) return texts('p[tabindex]')[0] ?? null;
    return {
      buttons,
      problem: texts('p').find((text) => Object.values(PROBLEMS).includes(text)) ?? null,
      review: texts('span').includes('要確認'),
    };
  };
  try {
    await act(async () => render());
    const before = triggers();
    await act(async () => buttonIn(host, '関係の提案')?.click());
    const seen = {
      開くボタン: before,
      題: dialog()?.querySelector('h2')?.textContent ?? null,
      見出し: texts('h3')[0],
      根拠: texts('dl > div'),
      相手へのリンク: row()?.querySelector('a')?.getAttribute('href') ?? null,
      理由と提案元: texts('p').filter((text) => ['理由', 'AI 経由'].includes(text)),
      行: shows(),
    };
    if (move) {
      await act(async () => buttonIn(row(), move.action)?.click());
      const asked = request as SaveRequest | null;
      if (asked?.kind === 'applySuggestion') {
        sent = {
          kind: asked.kind,
          id: asked.suggestionId,
          version: asked.version,
          markdown: asked.draft.markdown,
        };
        if (move.answer === '書き足してから断られる')
          await act(async () => fire({ type: 'edited', draft: draft('本文。') }));
        if (move.answer === '届く') {
          open = [TEXT];
          version = 2;
        }
        if (move.answer === '修正提案に移ってから断られる') {
          await act(async () => buttonIn(dialog(), '閉じる')?.click());
          await act(async () => buttonIn(host, '修正提案')?.click());
        }
        await act(async () =>
          fire(
            move.answer === '届く'
              ? { type: 'saved', current: current(2, ['added']) }
              : move.answer.startsWith('分から')
                ? { type: 'failed', message: '失敗', unknown: true }
                : { type: 'suggestionRefused', message: REFUSED, current: null },
          ),
        );
        if (move.answer === '分からず、保存し直しても付いていない') {
          await act(async () => fire({ type: 'saveNow' }));
          await act(async () => fire({ type: 'saved', current: current(2, []) }));
        }
      } else await act(async () => answerClose());
    }
    const alerts = [...document.querySelectorAll('[role=alert]')].map((found) => found.textContent);
    return {
      ...seen,
      送った: sent,
      決めたあと:
        move && dialog()?.querySelector('h2')?.textContent === '関係の提案' ? shows() : null,
      わけ: alerts.length > 1 ? alerts : (alerts[0] ?? null),
      残りのボタン: triggers(),
      本文: state.draft.markdown,
    };
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
}

type Result = Awaited<ReturnType<typeof run>>;

oracleProperty({
  id: 'relation-suggestions',
  owns: ['app/notes/note-suggestions.tsx'],
  law: {
    statement:
      '関係の提案は、修正提案とは別のボタンと件数で開き、関係を 1 文にしたもの・2 つのノートの根拠の文・理由・提案元を見せる。採用すると、本文を変えずにその 1 件だけを送り、付いたら公開後に読者に見えると伝える。いまの下書きに付けられなければ、わけを見せて採用させない。断られたら、決めたとは言わずにわけを出す。',
    authority: 'knowledge の issue #250（関係の提案は書き手が 1 件ずつ採否を決める）',
    limits:
      '関係の提案 1 件と修正提案 1 件。続けて決めるとき、読み込みの失敗、ほかの画面で書かれたときは、同じ部品を note-suggestions.oracle.test.tsx で調べる。',
  },
  histories: HISTORIES,
  label: ({ kind, condition, heading, problem, published, move }) =>
    [
      kind,
      condition ? '条件あり' : '条件なし',
      heading ? '節あり' : '節なし',
      problem ?? '付けられる',
      published ? '公開中' : '未公開',
      move ? `${move.action}と${move.answer}` : '見るだけ',
    ].join('・'),
  model: expected,
  driver: async (given, observe) => {
    let result: unknown;
    try {
      result = await run(given);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('提案', result);
  },
  check: (_, trace, model) => differs('提案', '見せる内容と結果', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '断られたのに、採用したと見せる',
      history: {
        enumerated: 'exception_to・条件あり・節あり・付けられる・公開中・採用すると断られる',
      },
      law: '見せる内容と結果',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as Result), 決めたあと: '下書きに付けました。', わけ: null },
        })),
    },
  ],
});
