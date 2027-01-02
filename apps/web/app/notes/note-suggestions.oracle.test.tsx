// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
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

const { suggestions, notes } = vi.hoisted(() => ({
  suggestions: { list: vi.fn(), close: vi.fn() },
  notes: { getDraft: vi.fn() },
}));
vi.mock('../../lib/api', () => ({ browserApi: { suggestions, notes } }));

import { NoteSuggestions } from './note-suggestions';

showPopoversInJsdom();

/** 下書きの段落。1 つめと 2 つめは提案のとおりに残り、3 つめは提案のあとで変わっている */
const BODY = '一ア\n\n二イ\n\n三変';
const SUGGESTED = {
  s1: { paragraph: '一ア', original: 'ア', replacement: 'あ' },
  s2: { paragraph: '二イ', original: 'イ', replacement: 'い' },
  s3: { paragraph: '三ウ', original: 'ウ', replacement: 'う' },
} as const;
const SERVED = {
  status: 'open',
  reason: '理由',
  category: null,
  priority: null,
  evidence: null,
  origin: { kind: 'token', tokenName: 'AI', baseVersion: 0 },
  own: false,
  createdAt: '2027-01-01T00:00:00.000Z',
  closedAt: null,
  reply: null,
  appliedVersion: null,
  relation: null,
} as const;
const place = { heading: null, evidence: '一ア' };
/** 一覧にいつも混ざっている、ほかのノートとの関係の提案。別のボタンから開くので、数にも並びにも出ない（relation-suggestions.oracle.test.tsx） */
const RELATION: ListedSuggestion = {
  ...SERVED,
  id: 'r1',
  content: {
    kind: 'relation',
    relation: {
      kind: 'supplements',
      condition: null,
      source: place,
      target: { ...place, noteId: 'n2', revision: 1 },
    },
  },
  state: 'ready',
  at: null,
};
/** ほかの画面が足した段落 */
const ELSEWHERE = '\n\n四';
/** 読者が送った案と、原稿の確認を頼んだ人が返した案。ほかは AI の案 */
const FROM_READER = 's2';
const FROM_PEER = 's3';
const REPLY = '意図した表記です。';
type Id = keyof typeof SUGGESTED;
const IDS = Object.keys(SUGGESTED) as Id[];
/** 人の案には、見送るときに返事を書ける */
const fromPerson = (id: Id) => id === FROM_READER || id === FROM_PEER;

/** 操作と、その応答。分からないは、届いたかどうかも分からない */
const ANSWERS = {
  反映: ['届く', '断られる', '取り下げられていた', 'ほかで書かれていた', '分からない'],
  見送る: ['届く', '断られる', '取り下げられていた', '分からない'],
  返事して見送る: [
    '届く',
    '断られる',
    '取り下げられていた',
    '書く間に取り下げられていた',
    '違う返事で見送られていた',
    '分からない',
  ],
  対応済み: ['届く'],
} as const;
type Action = keyof typeof ANSWERS;
interface Move {
  id: Id;
  action: Action;
  answer: (typeof ANSWERS)[Action][number];
}
interface Given {
  /** 開いたときに、保存していない入力がある */
  typed: boolean;
  /** 添付を送っている */
  uploading: boolean;
  /** 開いたあとの一覧の読み込みが 1 度失敗する */
  fails: boolean;
  /** 一覧の間に AI が登録し、画面に戻ったときに届く */
  late: boolean;
  /** 開く前に、ほかの画面が下書きを書いていた。合わせる下書きを、1 度目で読めるか */
  behind: '読める' | '1 度読めない' | null;
  /** 開く前に、どの提案も取り下げられていた */
  emptied: boolean;
  /** 確認を頼んだ人の案は、その人の AI が返した */
  byAgent: boolean;
  /** s1 を出した AI。トークンでつないだものか、編集画面から頼んだレビュー */
  reviewed: boolean;
  /** ノートを非公開にしている。読者の案は、サーバーが要確認にする */
  hidden: boolean;
  moves: readonly Move[];
}
interface CloseInput {
  suggestionId: Id;
  outcome: 'declined' | 'handled';
  reply: string | null;
}
const NAMES: Record<Action, string> = {
  反映: '下書きに反映',
  見送る: '見送る',
  返事して見送る: '見送る',
  対応済み: '対応済みにする',
};

const ALL: Move[] = IDS.flatMap((id) =>
  (Object.keys(ANSWERS) as Action[])
    .filter((action) => id !== 's3' || action !== '反映')
    .filter((action) => fromPerson(id) || action !== '返事して見送る')
    .flatMap((action) => ANSWERS[action].map((answer) => ({ id, action, answer }))),
);
const QUIET: Given = {
  typed: false,
  uploading: false,
  fails: false,
  late: false,
  behind: null,
  emptied: false,
  byAgent: false,
  reviewed: false,
  hidden: false,
  moves: [],
};
const withdrawn = (answer: Move['answer']) =>
  answer === '取り下げられていた' || answer === '書く間に取り下げられていた';
/** 送ったあとに、もう決める操作が残っていない組は除く */
const settles = ({ answer }: Move) =>
  answer === '届く' || withdrawn(answer) || answer === '違う返事で見送られていた';
/** 反映の結果が分からなければ、保存の失敗の案内を出すので、ダイアログを閉じる */
const closesDialog = ({ action, answer }: Move) => action === '反映' && answer === '分からない';
const HISTORIES: Given[] = [
  QUIET,
  { ...QUIET, uploading: true },
  { ...QUIET, behind: '読める' },
  { ...QUIET, behind: '1 度読めない' },
  { ...QUIET, emptied: true },
  { ...QUIET, byAgent: true },
  { ...QUIET, reviewed: true },
  { ...QUIET, hidden: true },
  ...IDS.map((id) => ({
    ...QUIET,
    hidden: true,
    moves: [{ id, action: '見送る', answer: '届く' } as const],
  })),
  ...[false, true].flatMap((typed) =>
    [false, true].flatMap((fails) =>
      [false, true].map((late) => ({ ...QUIET, typed, fails, late })),
    ),
  ),
  ...ALL.flatMap((first): Given[] => [
    { ...QUIET, moves: [first] },
    // 分からない反映では閉じるので、続けて決めない
    ...(closesDialog(first)
      ? []
      : ALL.filter(
          (next) =>
            next.answer === '届く' &&
            next.action !== '対応済み' &&
            !(next.id === first.id && settles(first)),
        ).map((next) => ({ ...QUIET, moves: [first, next] }))),
  ]),
];

const OUTCOME = {
  反映: '下書きに反映しました',
  見送る: '見送りました',
  返事して見送る: '見送りました',
  対応済み: '対応済みにしました',
  取り下げ: '提案元が取り下げていました',
} as const;
const REFUSED = '反映を断られた';
const CHANGED = 'ほかの画面で書かれていた';
const FORBIDDEN = 'この操作を行う権限がありません';
const UNSETTLED =
  '操作が完了したかどうかを確認できませんでした。通信状況を確認して、もう一度試してください。';
const REPLY_UNSENT = 'この修正提案の結果はすでに決まっていたため、返事は送っていません。';
const OTHER_REPLY = 'ほかの人の返事';
const FAILED = '修正提案を読み込めませんでした。再読み込み';
const NONE = '確認が必要な修正提案はありません';
const PRIVATE_NOTE = 'ノートを非公開にしている間は、読者からの修正提案を反映できません';

interface Row {
  id: Id;
  /** 押せる操作。決めたあとは結果の文 */
  shows: string | readonly string[];
  /** 書きかけの返事か、決めたあとなら届いた返事 */
  reply: string | null;
  failure: string | null;
}
interface Seen {
  trigger: string | null;
  /** ダイアログに並ぶ提案。閉じていれば null */
  rows: readonly Row[] | null;
  /** 一覧の上の知らせ */
  notice: string | null;
  focus: string;
}
const triggerOf = (count: number) => (count === 0 ? null : `修正提案（${count} 件）`);
const actionsOf = (id: Id, { uploading, hidden }: Given) =>
  id === 's3' || (hidden && id === FROM_READER)
    ? ['修正案をコピー', NAMES.見送る, NAMES.対応済み]
    : [...(uploading ? [] : [NAMES.反映]), NAMES.見送る, NAMES.対応済み];

function expected(given: Given) {
  const { typed, fails, late, behind, emptied, byAgent, reviewed, hidden, moves } = given;
  const outcomes = new Map<Id, string>();
  /** 読み直した一覧から消えた */
  const gone = new Set<Id>(emptied ? IDS : []);
  const closeFailures = new Map<Id, string>();
  let applyFailure: { id: Id; message: string } | null = null;
  const steps: Seen[] = [];
  const sent: string[] = [];
  /** 返事の欄を開いている案と、書いた返事 */
  const writing = new Map<Id, string>();
  const replied = new Map<Id, string>();
  const openRow = (id: Id) => ({
    shows: writing.has(id) ? ['見送る', 'キャンセル'] : actionsOf(id, given),
    reply: writing.get(id) ?? null,
  });
  let body = behind ? `${BODY}${ELSEWHERE}` : BODY;
  const left = () => IDS.filter((id) => !outcomes.has(id) && !gone.has(id));
  const opened = left();
  for (const move of moves) {
    const { id, action, answer } = move;
    const reply = action === '返事して見送る' ? REPLY : '';
    if (fromPerson(id)) {
      if (NAMES[action] === '見送る') writing.set(id, reply);
      else writing.delete(id);
    }
    sent.push(`${NAMES[action]} ${id}${reply && `：${reply}`}`);
    if (action === '反映') {
      applyFailure = null;
      closeFailures.delete(id);
      const { original, replacement } = SUGGESTED[id];
      if (answer === '届く') {
        outcomes.set(id, OUTCOME.反映);
        body = body.replace(original, replacement);
      } else if (answer === '取り下げられていた') {
        gone.add(id);
        applyFailure = { id, message: REFUSED };
      } else if (answer === 'ほかで書かれていた') {
        body += ELSEWHERE;
        applyFailure = { id, message: CHANGED };
      } else if (answer === '断られる') applyFailure = { id, message: REFUSED };
      // 結果が分からなければ、保存と同じく、反映したあとの本文を残して保存し直す
      else body = body.replace(original, replacement);
    } else if (answer === '届く') {
      outcomes.set(id, OUTCOME[action]);
      if (reply) replied.set(id, reply);
    } else if (withdrawn(answer) || answer === '違う返事で見送られていた') {
      const declined = answer === '違う返事で見送られていた';
      outcomes.set(id, declined ? OUTCOME.見送る : OUTCOME.取り下げ);
      if (declined) replied.set(id, OTHER_REPLY);
      // 書いた返事は、ほかの結果に替わっても、届いたと思わせない
      if (reply) closeFailures.set(id, REPLY_UNSENT);
    } else closeFailures.set(id, answer === '分からない' ? UNSETTLED : FORBIDDEN);
    const open = !closesDialog(move);
    const failureOf = (row: Id) =>
      closeFailures.get(row) ?? (applyFailure?.id === row ? applyFailure.message : null);
    const unsentOf = (row: Id) => (closeFailures.get(row) === REPLY_UNSENT ? REPLY_UNSENT : null);
    steps.push({
      trigger: triggerOf(left().length),
      rows: open
        ? IDS.filter((row) => !gone.has(row)).map((row) => {
            const outcome = outcomes.get(row);
            return {
              id: row,
              ...(outcome ? { shows: outcome, reply: replied.get(row) ?? null } : openRow(row)),
              failure: outcome ? unsentOf(row) : failureOf(row),
            };
          })
        : null,
      notice: open && applyFailure && gone.has(applyFailure.id) ? applyFailure.message : null,
      focus: open
        ? // 決めたら結果へ、断られたら押したボタンに残る。消えた提案のあとは、ダイアログの中ならどこでもよい
          (outcomes.get(id) ?? (gone.has(id) ? '' : `${NAMES[action]}：${SUGGESTED[id].original}`))
        : (triggerOf(left().length) as string),
    });
  }
  return {
    閉じている: triggerOf(late ? 0 : 3),
    戻ったあと: triggerOf(3),
    入力を保存してから: typed,
    失敗の案内: fails ? FAILED : null,
    下書きを読めない知らせ: behind === '1 度読めない' ? FAILED : null,
    下書きを読んだ回数: behind === null ? 0 : behind === '読める' ? 1 : 2,
    空の案内: emptied ? NONE : null,
    提案した側: emptied
      ? []
      : [`${reviewed ? 'Codex CLI' : 'AI'} 経由`, '読者', byAgent ? '頼んだ人（AI）' : '頼んだ人'],
    // 反映できないのは読者の案だけ。決めたあとは、もう知らせない
    非公開の知らせ: [opened, left()].map((ids) => ids.filter((id) => hidden && id === FROM_READER)),
    開いた: opened.map((id) => ({
      id,
      shows: actionsOf(id, given),
      reply: null,
      failure: null,
    })),
    送っている間は押せない: moves.map(() => true),
    送った: sent,
    決めたあと: steps,
    本文: typed ? `${BODY}。` : body,
    開き直した: moves.some(closesDialog)
      ? null
      : left().map((id) => ({
          id,
          ...openRow(id),
          failure: null,
        })),
  };
}

async function run(given: Given) {
  const { typed, uploading, fails, late, behind, emptied, byAgent, reviewed, hidden, moves } =
    given;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const FRAME = 16;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] });
  const settle = async (change: () => void) => {
    await act(async () => change());
    await act(async () => void vi.advanceTimersByTime(FRAME));
  };
  const host = document.body.appendChild(document.createElement('div'));
  const text = document.body.appendChild(document.createElement('textarea'));
  const root = createRoot(host);
  const server = { version: 1, body: BODY, open: late ? [] : [...IDS] };
  const current = (): NoteDraft => ({
    ...note(server.version, server.body),
    ...(hidden && { visibility: 'private' }),
  });
  let failing = false;
  suggestions.list.mockReset().mockImplementation(async () => {
    if (failing) {
      failing = false;
      throw new Error('offline');
    }
    return {
      version: server.version,
      suggestions: [
        RELATION,
        ...server.open.map((id): ListedSuggestion => {
          const { paragraph, original, replacement } = SUGGESTED[id];
          const at = server.body.indexOf(paragraph);
          return {
            ...SERVED,
            id,
            ...(id === 's1' &&
              reviewed && {
                origin: { kind: 'review' as const, agent: 'codex', baseVersion: 0 },
              }),
            ...(id === FROM_READER && {
              origin: {
                kind: 'reader' as const,
                displayName: '読者',
                disabled: false,
                revision: 1,
              },
            }),
            ...(id === FROM_PEER && {
              origin: {
                ...{
                  kind: 'peer' as const,
                  displayName: '頼んだ人',
                  disabled: false,
                  reviewId: 'p1',
                },
                ...{ baseVersion: 0, byAgent },
              },
            }),
            content: {
              kind: 'text',
              headingText: '節',
              paragraph,
              start: 1,
              original,
              replacement,
            },
            ...(at < 0 || (hidden && id === FROM_READER)
              ? { state: 'needs_review', at: null }
              : { state: 'ready', at: at + 1 }),
          };
        }),
      ],
    };
  });
  let answerDraft = (_: boolean) => {};
  notes.getDraft.mockReset().mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        answerDraft = (reads) => (reads ? resolve(current()) : reject(new Error('offline')));
      }),
  );
  let answerClose = (_: Move['answer']) => {};
  const sent: string[] = [];
  const drop = (id: Id) => {
    server.open = server.open.filter((other) => other !== id);
  };
  suggestions.close.mockReset().mockImplementation(
    (
      { suggestionId: id, outcome, reply }: CloseInput,
      { context: { writer } }: { context: { writer?: string } },
    ) =>
      new Promise((resolve, reject) => {
        const action = outcome === 'declined' ? '見送る' : '対応済み';
        // 書き手を付けて送らないと、ほかのタブで別の人がログインし直していても気づけない
        if (writer !== 'me') sent.push(`書き手が違う: ${writer}`);
        sent.push(`${NAMES[action]} ${id}${reply === null ? '' : `：${reply}`}`);
        answerClose = (answer) => {
          if (answer === '届く') {
            drop(id);
            resolve({ id, status: outcome, reply });
          } else if (withdrawn(answer) || answer === '違う返事で見送られていた') {
            drop(id);
            const closed = withdrawn(answer)
              ? { status: 'withdrawn', reply: null }
              : { status: 'declined', reply: OTHER_REPLY };
            const data = { suggestion: { id, ...closed } };
            reject(new ORPCError('SUGGESTION_CLOSED', { defined: true, status: 409, data }));
          } else if (answer === '断られる')
            reject(new ORPCError('FORBIDDEN', { defined: true, status: 403 }));
          else reject(new TypeError('Failed to fetch'));
        };
      }),
  );
  let state: AutosaveState = initialAutosave(current());
  let request: SaveRequest | null = null;
  const fire = (event: AutosaveEvent) => {
    const next = transition(state, event);
    state = next.state;
    if (next.save) request = next.save;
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
          uploading={uploading}
          fire={fire}
          finalFocus={() => text}
        />
      </WithMessages>,
    );
  const dialog = () => document.querySelector<HTMLElement>('[role=dialog]');
  const trigger = () =>
    [...host.querySelectorAll('button')].find(({ textContent }) =>
      textContent?.startsWith('修正提案（'),
    );
  const enabled = (button: Element) => button.getAttribute('aria-disabled') !== 'true';
  const idOf = (row: Element) =>
    IDS.find((id) => row.querySelector('ins')?.textContent === SUGGESTED[id].replacement) as Id;
  const rowsNow = (): Row[] | null =>
    dialog() &&
    [...(dialog()?.querySelectorAll('li') ?? [])].map((row) => {
      const buttons = [...row.querySelectorAll('button')];
      return {
        id: idOf(row),
        shows:
          buttons.length === 0
            ? (row.querySelector('p[tabindex]')?.textContent ?? '')
            : buttons.filter(enabled).map((button) => button.textContent),
        reply:
          row.querySelector('textarea')?.value ??
          [...row.querySelectorAll('p')]
            .find(({ textContent }) => textContent?.startsWith('返事：'))
            ?.textContent?.slice('返事：'.length) ??
          null,
        failure: row.querySelector('[role=alert]')?.textContent ?? null,
      };
    });
  const hiddenNotices = () =>
    [...(dialog()?.querySelectorAll('li') ?? [])].flatMap((row) =>
      row.textContent?.includes(PRIVATE_NOTE) ? [idOf(row)] : [],
    );
  const notice = () =>
    [...(dialog()?.querySelectorAll('[role=alert]') ?? [])].find((at) => !at.closest('li'))
      ?.textContent ?? null;
  const seen = (): Seen => {
    const at = document.activeElement;
    const inRow = at?.closest('li') ?? null;
    return {
      trigger: trigger()?.textContent ?? null,
      rows: rowsNow(),
      notice: notice(),
      focus: dialog() && !inRow ? '' : (at?.getAttribute('aria-label') ?? at?.textContent ?? ''),
    };
  };
  const press = (button: Element | null | undefined) =>
    settle(() => (button as HTMLElement).click());
  try {
    await settle(render);
    const closed = trigger()?.textContent ?? null;
    server.open = [...IDS];
    if (late) await settle(() => window.dispatchEvent(new Event('focus')));
    const returned = trigger()?.textContent ?? null;
    if (typed) {
      await settle(() => fire({ type: 'edited', draft: draft(`${BODY}。`) }));
      request = null;
    }
    if (behind) {
      server.version++;
      server.body += ELSEWHERE;
    }
    if (emptied) server.open = [];
    failing = fails;
    trigger()?.focus();
    await press(trigger());
    const saves = (request as SaveRequest | null)?.kind === 'update';
    if (saves) {
      server.version++;
      server.body = `${BODY}。`;
      await settle(() => fire({ type: 'saved', current: current() }));
    }
    const retry = () => press(dialog()?.querySelector('[role=alert] button'));
    const failed = notice();
    if (failed) await retry();
    let unread: string | null = null;
    if (behind === '1 度読めない') {
      await settle(() => answerDraft(false));
      unread = notice();
      await retry();
    }
    await settle(() => answerDraft(true));
    const opened = rowsNow();
    const empty = dialog()?.querySelector('[role=status]')?.textContent ?? null;
    // 決める前の行の、最後の段落
    const senders = [...(dialog()?.querySelectorAll('li') ?? [])].map(
      (row) => [...row.querySelectorAll('p')].at(-1)?.textContent,
    );
    const hiddenBefore = hiddenNotices();
    const locked: boolean[] = [];
    const steps: Seen[] = [];
    for (const { id, action, answer } of moves) {
      const row = [...(dialog()?.querySelectorAll('li') ?? [])].find((at) => idOf(at) === id);
      const buttons = () => [...(row?.querySelectorAll('button') ?? [])];
      const named = (name: string) => buttons().find(({ textContent }) => textContent === name);
      const field = () => row?.querySelector('textarea');
      if (fromPerson(id)) {
        if (NAMES[action] !== '見送る') {
          if (field()) await press(named('キャンセル'));
        } else {
          if (!field()) await press(named('見送る'));
          await settle(() => {
            const value = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
            value?.set?.call(field(), action === '返事して見送る' ? REPLY : '');
            field()?.dispatchEvent(new Event('input', { bubbles: true }));
          });
        }
      }
      // ほかの画面を見て戻ると、一覧を読み直す。そこにもうなくても、書いた返事は消えない
      if (answer === '書く間に取り下げられていた') {
        drop(id);
        await settle(() => window.dispatchEvent(new Event('focus')));
      }
      const button = named(NAMES[action]);
      button?.focus();
      request = null;
      await press(button);
      const asked = request as SaveRequest | null;
      if (asked?.kind === 'applySuggestion') sent.push(`${NAMES.反映} ${asked.suggestionId}`);
      // 応答を待つ間は、同じ提案を重ねて決められない
      const count = sent.length;
      for (const other of buttons()) {
        if (other.textContent !== '修正案をコピー') await press(other);
      }
      locked.push(
        sent.length === count &&
          buttons().every((b) => !enabled(b) || b.textContent === '修正案をコピー') &&
          field()?.readOnly !== false,
      );
      if (asked?.kind !== 'applySuggestion') await settle(() => answerClose(answer));
      else {
        if (answer === '届く') {
          server.version++;
          server.body = asked.draft.markdown;
          drop(id);
        } else if (answer === 'ほかで書かれていた') {
          server.version++;
          server.body += ELSEWHERE;
        } else if (answer === '取り下げられていた') drop(id);
        await settle(() =>
          fire(
            answer === '届く'
              ? { type: 'saved', current: current() }
              : answer === '分からない'
                ? { type: 'failed', message: '失敗', unknown: true }
                : {
                    type: 'suggestionRefused',
                    message: answer === 'ほかで書かれていた' ? CHANGED : REFUSED,
                    current: answer === 'ほかで書かれていた' ? current() : null,
                  },
          ),
        );
      }
      steps.push(seen());
    }
    const hiddenAfter = hiddenNotices();
    const body = state.draft.markdown;
    let reopened: Row[] | null = null;
    if (dialog()) {
      await press([...(dialog()?.querySelectorAll('button') ?? [])].at(-1));
      if (trigger()) await press(trigger());
      reopened = rowsNow() ?? [];
    }
    return {
      閉じている: closed,
      戻ったあと: returned,
      入力を保存してから: saves,
      失敗の案内: failed,
      下書きを読めない知らせ: unread,
      下書きを読んだ回数: notes.getDraft.mock.calls.length,
      空の案内: empty,
      提案した側: senders,
      非公開の知らせ: [hiddenBefore, hiddenAfter],
      開いた: opened,
      送っている間は押せない: locked,
      送った: sent,
      決めたあと: steps,
      本文: body,
      開き直した: reopened,
    };
  } finally {
    await settle(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    text.remove();
    vi.unstubAllGlobals();
  }
}

const label = ({ typed, uploading, fails, late, behind, emptied, moves, ...given }: Given) =>
  [
    ...(typed ? ['入力あり'] : []),
    ...(uploading ? ['添付の送信中'] : []),
    ...(fails ? ['読み込みに失敗'] : []),
    ...(late ? ['あとから届く'] : []),
    ...(behind ? [`ほかで書かれた下書きを${behind}`] : []),
    ...(emptied ? ['すべて取り下げられていた'] : []),
    ...(given.byAgent ? ['頼んだ人の AI が返した'] : []),
    ...(given.reviewed ? ['編集画面のレビュー'] : []),
    ...(given.hidden ? ['非公開'] : []),
    ...moves.map(({ id, action, answer }) => `${id} を${action}と${answer}`),
  ].join('、') || '何もしない';
type Result = Awaited<ReturnType<typeof run>>;
const corrupt =
  (change: (result: Result) => Partial<Result>) =>
  (trace: readonly Observation[]): Observation[] =>
    trace.map((o) => ({ ...o, value: { ...(o.value as Result), ...change(o.value as Result) } }));

oracleProperty({
  id: 'note-suggestions',
  owns: ['app/notes/note-suggestions.tsx', 'lib/edit-suggestions.ts#suggestionRows'],
  law: {
    statement:
      '決めていない修正提案を件数と一覧で見せ、選んだ 1 件だけを決める。決めた提案は結果に替わり、開き直すと消える。断られたか結果が分からなければ、決めたと言わずにわけを出し、もう一度選べる。もう閉じていた提案は、その結果を出す。だれの案かを見せ、人の案には AI が返したかも添える。ノートが非公開なら、読者の案だけは反映できないと知らせる。読者と、原稿の確認を頼んだ人の案を見送るときは返事を書け、断られても、書く間に一覧から消えても、書いた返事は残り、届かなかったら届いたと言わない。ほかで書かれて一覧のほうが新しいときだけ下書きを読んで合わせ、読めなければ知らせてやり直せる。直す所が変わった提案は、反映の代わりに修正案を写せる。',
    authority:
      'knowledge の issue #207（一件ずつ反映・見送り・対応済みを選び、対象が変われば要確認）と #235（確認を頼んだ人の案）',
    limits:
      '3 件の提案。1 件目の操作の応答をすべてと、続けて届く 2 件目まで。状態遷移は本物で、サーバーは写し。反映の結果が分からないあとの保存し直しは lib/autosave.oracle.test.ts で調べる。',
  },
  histories: HISTORIES,
  label,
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
  check: (_, trace, model) => differs('提案', '決めた 1 件と結果', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '断られたのに、反映したと見せる',
      history: { enumerated: 's1 を反映と断られる' },
      law: '決めた 1 件と結果',
      corrupt: corrupt(({ 決めたあと }) => ({
        決めたあと: 決めたあと.map((step) => ({
          ...step,
          rows:
            step.rows?.map((row) =>
              row.id === 's1' ? { ...row, shows: OUTCOME.反映, failure: null } : row,
            ) ?? null,
        })),
      })),
    },
    {
      name: '違う提案を送る',
      history: { enumerated: 's1 を見送ると届く' },
      law: '決めた 1 件と結果',
      corrupt: corrupt(() => ({ 送った: ['見送る s2'] })),
    },
  ],
});
