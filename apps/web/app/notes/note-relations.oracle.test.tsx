// @vitest-environment jsdom
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import type { NoteDraft } from '../../lib/api';
import {
  type AutosaveEvent,
  type AutosaveState,
  initialAutosave,
  newAutosave,
  type SaveRequest,
  transition,
} from '../../lib/autosave';
import { draft, note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';

const getDraftRelations = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
// 外した関係の一覧は removed-relations.oracle.test.tsx が確かめる
const listHiddenRelations = async () => ({ relations: [] });
vi.mock('../../lib/api', () => ({
  browserApi: { notes: { getDraftRelations, listHiddenRelations: () => listHiddenRelations() } },
}));

import { NoteRelations } from './note-relations';

showPopoversInJsdom();

/** 付いている関係と、根拠がいまもあるか。none は、相手のノートを読めなくなったもの */
const ATTACHED = {
  r1: 'both',
  r2: 'sourceLost',
  r3: 'targetLost',
  r4: 'none',
  r5: 'bothLost',
} as const;
type Id = keyof typeof ATTACHED;
const IDS = Object.keys(ATTACHED) as Id[];

const relation = (id: Id) => {
  const place = ATTACHED[id];
  return {
    id,
    kind: 'supplements',
    condition: null,
    note: place === 'none' ? null : { id: `n-${id}`, title: id },
    source: {
      heading: null,
      evidence: `${id}の文`,
      found: place !== 'sourceLost' && place !== 'bothLost',
    },
    target:
      place === 'none'
        ? null
        : {
            heading: null,
            evidence: `${id}の相手`,
            found: place !== 'targetLost' && place !== 'bothLost',
            revision: 1,
          },
  };
};
const NAME: Record<Id, string> = {
  r1: '「r1」の補足',
  r2: '「r2」の補足',
  r3: '「r3」の補足',
  r4: '閲覧できなくなったノートの補足',
  r5: '「r5」の補足',
};
const LOST = 'この文はいまの本文にありません';
/** 根拠がどこでなくなっても、読者に見えないことは 1 つの関係に 1 度だけ言う */
const UNSEEN = '公開しても、この関係は読者に表示されません';
const HERE = 'このノートの文';
const OTHER = '相手のノートの文';
/** 1 件ごとに見せる根拠の文 */
const EVIDENCE: Record<Id, string> = {
  r1: `${HERE}「r1の文」${OTHER}「r1の相手」`,
  r2: `${HERE}「r2の文」${LOST}${OTHER}「r2の相手」${UNSEEN}`,
  r3: `${HERE}「r3の文」${OTHER}「r3の相手」${LOST}${UNSEEN}`,
  r4: `${HERE}「r4の文」${UNSEEN}`,
  r5: `${HERE}「r5の文」${LOST}${OTHER}「r5の相手」${LOST}${UNSEEN}`,
};
const dialogText = (body: string) => `ほかのノートとの関係${body}関係を付ける閉じる`;
const FAILED = '関係を外せませんでした。もう一度外してください。';
const listText = (left: readonly Id[], failed = false) =>
  dialogText(
    (failed ? FAILED : '') +
      (left.length === 0
        ? '関係はありません'
        : left.map((id) => `${NAME[id]}外す${EVIDENCE[id]}`).join('')),
  );

const REMOVE = ['1 つ目を外す', '2 つ目を外す', '最後を外す'] as const;
/** 先に関係だけが変わっていたら、本文は食い違わない */
const ANSWERS = [
  '届く',
  '断られる',
  '分からない',
  'ほかで書かれていた',
  'ほかで関係だけが変わっていた',
] as const;
interface Given {
  attached: readonly Id[];
  /** 画面を開いたあとに、ほかの画面が付け替えた関係。なければ attached のまま */
  now?: readonly Id[];
  /** 保存していない入力がある画面で開く */
  typed: boolean;
  /** 一覧の読み込みが 1 度失敗する */
  fails: boolean;
  /** 外す操作と、その応答。続けて 2 回まで */
  moves: readonly { remove: (typeof REMOVE)[number]; answer: (typeof ANSWERS)[number] }[];
}

const indexOf = (remove: Given['moves'][number]['remove'], length: number) =>
  remove === '最後を外す' ? length - 1 : REMOVE.indexOf(remove);

interface Seen {
  /** 開くボタンの文。なければ null */
  trigger: string | null;
  /** 開くボタンを押せるか */
  opens: boolean;
  /** ダイアログの文。閉じていれば null */
  text: string | null;
  /** ダイアログの外に出した知らせ。なければ null */
  notice: string | null;
  /** フォーカスのあるところ */
  focus: string;
}

const triggerOf = (left: readonly Id[]) =>
  left.length === 0 ? 'ほかのノートとの関係' : `ほかのノートとの関係（${left.length} 件）`;

const HISTORIES: Given[] = [
  ...[false, true].flatMap((typed) =>
    [false, true].map((fails) => ({ attached: IDS, typed, fails, moves: [] })),
  ),
  ...([['r3', 'r1'], ['r3'], []] satisfies Id[][]).map((now) => ({
    attached: ['r1'] as const,
    now,
    typed: false,
    fails: false,
    moves: [],
  })),
  // ほかの画面が付けた関係を外すと、初めは食い違い、もう一度で外れる
  {
    attached: ['r1'],
    now: ['r3', 'r1'],
    typed: false,
    fails: false,
    moves: [
      { remove: '1 つ目を外す', answer: 'ほかで関係だけが変わっていた' },
      { remove: '1 つ目を外す', answer: '届く' },
    ],
  },
  ...([IDS, ['r1'], ['r2', 'r4']] satisfies Id[][]).flatMap((attached) =>
    REMOVE.filter((remove) => indexOf(remove, attached.length) < attached.length).flatMap(
      (remove) =>
        ANSWERS.flatMap((answer): Given[] => {
          const first = { remove, answer };
          const once = { attached, typed: false, fails: false, moves: [first] };
          return answer === '届く' && attached.length > 1
            ? [once, { ...once, moves: [first, { remove: '最後を外す', answer }] }]
            : [once];
        }),
    ),
  ),
];

function expected({ attached, now = attached, moves, fails, typed }: Given) {
  let left: readonly Id[] = now;
  const sent: string[] = [];
  const steps: Seen[] = [];
  for (const { remove, answer } of moves) {
    const at = indexOf(remove, left.length);
    sent.push(left[at] as string);
    if (answer === '届く') left = left.filter((_, i) => i !== at);
    const failed = answer === 'ほかで関係だけが変わっていた';
    const open = answer === '届く' || failed;
    const next = left[Math.min(at, left.length - 1)];
    steps.push({
      trigger: triggerOf(left),
      // 食い違いの間に押しても、どちらを残すかを選ぶまで開けない
      opens: triggerOf(left) !== null && answer !== 'ほかで書かれていた',
      text: open ? listText(left, failed) : null,
      // 届いたか分からなければ、まだ外せなかったと言わない
      notice: open || answer === '分からない' ? null : FAILED,
      focus: open ? (next ? `外す：${NAME[next]}` : '一覧') : triggerOf(left),
    });
  }
  return {
    // 保存するまで、関係を付ける下書きがない
    作る前: '',
    閉じている: {
      trigger: triggerOf(attached),
      opens: attached.length > 0,
      text: null,
      notice: null,
      focus: '',
    },
    読み込み中: dialogText('読み込み中…'),
    入力を保存してから: typed,
    // 保存すると読み直すので、保存する前の下書きを読めなかったことは知らせない
    失敗の案内:
      fails && !typed ? dialogText('ほかのノートとの関係を読み込めませんでした。再試行') : null,
    // ほかの画面が付け替えた関係も、隠さずに出す
    開いた: listText(now),
    // 開いた直後に、外すボタンを選ばない
    開いたときのフォーカス: '一覧',
    送っている間は押せない: moves.map(() => true),
    外した: sent,
    外したあと: steps,
    // 保存を頼むのは、開いたときの 1 回だけ
    閉じるときに頼む: [],
    閉じたあと: triggerOf(moves.length > 0 ? left : attached),
  };
}

async function run({ attached, now = attached, typed, fails, moves }: Given) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // 部品は、開いたあとと閉じたあとのフォーカスを、次の描画までのタイマーで確かめ直す。操作のたびにそこまで進め、
  // 次の操作や次の履歴に残さない。読み込みの時間の上限までは進めない
  const FRAME = 16;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] });
  const settle = async (change: () => void) => {
    await act(async () => change());
    await act(async () => void vi.advanceTimersByTime(FRAME));
  };
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const server: { version: number; ids: readonly Id[] } = { version: 1, ids: attached };
  const current = (markdown: string): NoteDraft => ({
    ...note(server.version, markdown),
    relationIds: [...server.ids],
    relationsChanged: true,
  });
  let failing = fails;
  let respond = () => {};
  const waiting = new Promise<void>((resolve) => {
    respond = resolve;
  });
  getDraftRelations.mockReset().mockImplementation(async () => {
    await waiting;
    if (failing) {
      failing = false;
      throw new Error('offline');
    }
    return { relations: server.ids.map(relation) };
  });
  let state: AutosaveState = newAutosave('新規');
  let request: SaveRequest | null = null;
  const sent: string[] = [];
  const fired: string[] = [];
  const fire = (event: AutosaveEvent) => {
    fired.push(event.type);
    const next = transition(state, event);
    state = next.state;
    if (next.save) request = next.save;
    render();
  };
  const render = () =>
    root.render(
      <WithMessages>
        <NoteRelations state={state} disabled={false} fire={fire} selectedText={() => ''} />
      </WithMessages>,
    );
  const dialog = () => document.querySelector<HTMLElement>('[role=dialog]');
  const removers = () => [...(dialog()?.querySelectorAll<HTMLElement>('li button') ?? [])];
  const trigger = () =>
    [...host.querySelectorAll('button')].find((button) => !dialog()?.contains(button));
  const text = () => dialog()?.textContent ?? null;
  const focused = () => {
    const at = document.activeElement;
    if (at?.getAttribute('tabindex') === '-1' && dialog()?.contains(at)) return '一覧';
    if (at === document.body) return '';
    return at?.getAttribute('aria-label') ?? at?.textContent ?? '';
  };
  const seen = (): Seen => ({
    trigger: trigger()?.textContent ?? null,
    opens: trigger()?.matches(':disabled, [aria-disabled=true]') === false,
    text: text(),
    notice:
      [...host.querySelectorAll('[role=alert]')].find((at) => !dialog()?.contains(at))
        ?.textContent ?? null,
    focus: focused(),
  });
  const press = (button: Element | null | undefined) =>
    settle(() => (button as HTMLElement).click());
  try {
    await settle(render);
    const unsaved = host.textContent;
    state = initialAutosave(current('元'));
    if (now !== attached) {
      server.version++;
      server.ids = now;
    }
    if (typed) state = transition(state, { type: 'edited', draft: draft('続き') }).state;
    await settle(render);
    const closed = seen();
    trigger()?.focus();
    await press(trigger());
    const loading = text();
    const first = focused();
    const saves = (request as SaveRequest | null)?.kind === 'update';
    if (saves) {
      server.version++;
      await settle(() => fire({ type: 'saved', current: current('続き') }));
    }
    await settle(() => respond());
    const failed = dialog()?.querySelector('[role=alert]') ?? null;
    const failedText = failed && text();
    if (failed) await press(failed.querySelector('button'));
    const opened = text();
    const locked: boolean[] = [];
    const steps: Seen[] = [];
    for (const { remove, answer } of moves) {
      const button = removers()[indexOf(remove, removers().length)];
      button?.focus();
      request = null;
      await press(button);
      const asked = request as SaveRequest | null;
      if (asked?.kind !== 'changeRelations' || !('remove' in asked.change))
        throw new Error('送っていない');
      const ids = asked.change.remove;
      sent.push(...ids);
      request = null;
      // 応答を待つ間に、ほかの関係を続けて外せない
      for (const other of removers()) await press(other);
      locked.push(
        request === null && removers().every((b) => b.getAttribute('aria-disabled') === 'true'),
      );
      if (answer === '届く') {
        server.version++;
        server.ids = server.ids.filter((id) => !ids.includes(id));
      } else if (answer.startsWith('ほかで')) {
        server.version++;
      }
      await settle(() =>
        fire(
          answer === '届く'
            ? { type: 'saved', current: current('元') }
            : answer === 'ほかで書かれていた' || answer === 'ほかで関係だけが変わっていた'
              ? {
                  type: 'conflicted',
                  current: current(answer === 'ほかで書かれていた' ? '他' : '元'),
                }
              : { type: 'failed', message: '失敗', unknown: answer === '分からない' },
        ),
      );
      steps.push(seen());
    }
    const close = [...(dialog()?.querySelectorAll('button') ?? [])].at(-1);
    fired.length = 0;
    if (close) await press(close);
    return {
      作る前: unsaved,
      閉じている: closed,
      読み込み中: loading,
      入力を保存してから: saves,
      失敗の案内: failedText,
      開いた: opened,
      開いたときのフォーカス: first,
      送っている間は押せない: locked,
      外した: sent,
      外したあと: steps,
      閉じるときに頼む: fired,
      閉じたあと: focused(),
    };
  } finally {
    await settle(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  }
}

const label = ({ attached, now, typed, fails, moves }: Given) =>
  [
    `${attached.length} 件`,
    ...(now ? [`ほかで ${now.join('・') || 'なし'} に付け替え`] : []),
    ...(typed ? ['入力あり'] : []),
    ...(fails ? ['読み込みに失敗'] : []),
    ...moves.map(({ remove, answer }) => `${remove}と${answer}`),
  ].join('、');
type Result = Awaited<ReturnType<typeof run>>;
const corrupt =
  (change: (result: Result) => Partial<Result>) =>
  (trace: readonly Observation[]): Observation[] =>
    trace.map((o) => ({ ...o, value: { ...(o.value as Result), ...change(o.value as Result) } }));

oracleProperty({
  id: 'note-relations',
  owns: ['app/notes/note-relations.tsx', 'app/notes/publish-dialog.tsx#useDraftRelations'],
  law: {
    statement:
      '下書きに付いている関係を、根拠の文がいまもあるかと一緒に出し、選んだ 1 件だけを外す。外せなければ、付いたままにして外せなかったと知らせる。保存の失敗か食い違いなら閉じて、わけと次の操作を隠さない。',
    authority:
      'knowledge の issue #247（書き手が関係を解除でき、根拠がなくなった関係を確かめ直せる）',
    limits:
      '5 件までの関係。保存していない入力、読み込みの失敗、外す操作の応答 5 通りを 1 回ずつと、続けて 2 件。状態遷移は本物で、サーバーは写し。',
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
    observe('関係', result);
  },
  check: (_, trace, model) => differs('関係', '付いている関係', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '根拠がなくなったことを知らせない',
      history: { enumerated: '5 件' },
      law: '付いている関係',
      corrupt: corrupt(({ 開いた }) => ({
        開いた: 開いた?.replaceAll(LOST, '') ?? null,
      })),
    },
    {
      name: '違う関係を外す',
      history: { enumerated: '5 件、1 つ目を外すと届く' },
      law: '付いている関係',
      corrupt: corrupt(() => ({ 外した: ['r2'] })),
    },
  ],
});
