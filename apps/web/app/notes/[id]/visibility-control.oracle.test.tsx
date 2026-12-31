// @vitest-environment jsdom
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const api = vi.hoisted(() => ({ getDraft: vi.fn(), removeCoEditor: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes: api } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { VisibilityControl } from './visibility-control';

const PEOPLE = ['花子', '次郎'] as const;
type Name = (typeof PEOPLE)[number];
/** 書く画面の共同編集者の欄で起こること。応答は、送った順に 1 つずつ返る */
type Move =
  | `${Name}を外す`
  | '面を開け閉めする'
  | '外せた'
  | '外せなかった'
  | 'ほかの画面で非公開になっていた'
  | '公開に戻った';
const MOVES: Move[] = [
  '花子を外す',
  '次郎を外す',
  '面を開け閉めする',
  '外せた',
  '外せなかった',
  'ほかの画面で非公開になっていた',
  '公開に戻った',
];

/** 画面に見えるはずのもの */
interface Seen {
  /** 外すと頼んだ人（送った順） */
  asked: Name[];
  /** ボタンに出ている人数。欄がなければ null */
  count: number | null;
  open: boolean;
  /** 開いた面の題 */
  title: string | null;
  /** 欄が消えたわけとして、いまの公開範囲（非公開）を書いているか */
  madePrivate: boolean;
  /** 失敗のわけが出ている所 */
  failure: '面の中' | '上の行' | '2 か所' | null;
}
interface Expected extends Seen {
  people: Name[];
  waiting: Name[];
  sending: Name | null;
  failed: boolean;
}

/** 約束から出した、1 手ごとの正しい画面。その場面で起こらない手なら null */
function after(now: Expected, move: Move): Expected | null {
  const next = structuredClone(now);
  if (move === '公開に戻った') {
    if (now.count !== null) return null;
    next.people = [...PEOPLE];
    next.count = PEOPLE.length;
  } else if (now.count === null) {
    return null;
  } else if (move === '面を開け閉めする') {
    next.open = !now.open;
  } else if (move === '花子を外す' || move === '次郎を外す') {
    const name = move === '花子を外す' ? '花子' : '次郎';
    const already = now.sending === name || now.waiting.includes(name);
    if (!now.open || !now.people.includes(name) || already) return null;
    next.waiting.push(name);
  } else {
    if (now.sending === null) return null;
    next.sending = null;
    next.failed = move !== '外せた';
    if (move === '外せた') next.people = now.people.filter((name) => name !== now.sending);
    if (move === 'ほかの画面で非公開になっていた') {
      next.waiting = [];
      next.count = null;
      next.open = false;
    }
  }
  // 続けて外した人は、前の応答が返ってから送る。面を閉じていても送る
  if (next.sending === null && next.waiting.length > 0) {
    next.sending = next.waiting.shift() ?? null;
    if (next.sending !== null) next.asked.push(next.sending);
    next.failed = false;
  }
  if (next.count !== null) next.count = next.people.length;
  next.madePrivate = next.count === null;
  next.title = next.open ? '共同編集者' : null;
  next.failure = next.failed ? (next.open ? '面の中' : '上の行') : null;
  return next;
}
const START: Expected = {
  asked: [],
  count: PEOPLE.length,
  open: false,
  title: null,
  madePrivate: false,
  failure: null,
  people: [...PEOPLE],
  waiting: [],
  sending: null,
  failed: false,
};
const seenOf = ({ asked, count, open, title, madePrivate, failure }: Expected): Seen => ({
  asked,
  count,
  open,
  title,
  madePrivate,
  failure,
});

/** 起こりうる手の並びを、決めた長さまですべて並べる */
function sequences(length: number): Move[][] {
  let frontier: { moves: Move[]; now: Expected }[] = [{ moves: [], now: START }];
  for (let i = 0; i < length; i++) {
    frontier = frontier.flatMap(({ moves, now }) => {
      const next = MOVES.flatMap((move) => {
        const then = after(now, move);
        return then === null ? [] : [{ moves: [...moves, move], now: then }];
      });
      // 続く手がない場面も、そこまでを調べる
      return next.length > 0 ? next : [{ moves, now }];
    });
  }
  return frontier.map(({ moves }) => moves);
}
const histories = sequences(6);

const personOf = <N extends string>(name: N) => ({
  id: name,
  handle: name,
  displayName: name,
  disabled: false,
});
const draftOf = (visibility: 'public' | 'private', names: readonly Name[]) => ({
  visibility,
  readers: [],
  coEditors: names.map(personOf),
});

async function run(moves: Move[]): Promise<Seen[]> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.checkVisibility ??= () => false;
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  let server = draftOf('public', PEOPLE);
  const asked: Name[] = [];
  let answer: { resolve: (draft: typeof server) => void; reject: (error: Error) => void } | null =
    null;
  api.getDraft.mockReset().mockImplementation(async () => server);
  api.removeCoEditor.mockReset().mockImplementation(({ handle }: { handle: Name }) => {
    asked.push(handle);
    return new Promise((resolve, reject) => {
      answer = { resolve, reject };
    });
  });
  const render = () => {
    const { visibility, readers, coEditors } = server;
    root.render(
      <WithMessages>
        <VisibilityControl
          id="n"
          initial={{ visibility, readers, coEditors }}
          publishedRevision={null}
          onCoEditorsChange={render}
          onAudienceChange={render}
        />
      </WithMessages>,
    );
  };
  const trigger = () =>
    [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.startsWith('共同編集者: '),
    );
  const look = (): Seen => {
    const failures = [...document.querySelectorAll('[role=alert]')];
    const label = trigger()?.textContent;
    const inside = failures[0]?.closest('[role=dialog]');
    return {
      asked: [...asked],
      count: label === undefined ? null : Number(label?.match(/\d+/)?.[0] ?? 0),
      open: trigger()?.getAttribute('aria-expanded') === 'true',
      title:
        trigger()?.getAttribute('aria-expanded') === 'true'
          ? (document.querySelector('[role=dialog] :is(h1, h2, h3)')?.textContent ?? null)
          : null,
      madePrivate: container.querySelector('span')?.textContent === '非公開',
      failure: failures.length > 1 ? '2 か所' : failures[0] ? (inside ? '面の中' : '上の行') : null,
    };
  };
  const settle = (names: readonly Name[], visibility: 'public' | 'private') => {
    server = draftOf(visibility, names);
    answer?.resolve(server);
  };
  const seen: Seen[] = [];
  try {
    await act(async () => render());
    for (const move of moves) {
      const left = server.coEditors.map(({ displayName }) => displayName as Name);
      await act(async () => {
        if (move === '面を開け閉めする') trigger()?.click();
        else if (move === '外せた')
          settle(
            left.filter((name) => name !== asked.at(-1)),
            'public',
          );
        else if (move === 'ほかの画面で非公開になっていた') settle([], 'private');
        else if (move === '外せなかった') answer?.reject(new Error('届かない'));
        else if (move === '公開に戻った') {
          server = draftOf('public', PEOPLE);
          render();
        } else {
          const name = move === '花子を外す' ? '花子' : '次郎';
          document
            .querySelector<HTMLButtonElement>(`button[aria-label="${name}さんを外す"]`)
            ?.click();
        }
      });
      seen.push(look());
    }
    return seen;
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
}

function expected(moves: Move[]): Seen[] {
  const seen: Seen[] = [];
  let now = START;
  for (const move of moves) {
    now = after(now, move) ?? now;
    seen.push(seenOf(now));
  }
  return seen;
}

const steps = (trace: readonly Observation[]) => trace[0]?.value;
oracleProperty({
  id: 'co-editors-popover',
  owns: ['app/notes/[id]/visibility-control.tsx#VisibilityControl'],
  law: {
    statement:
      '書く画面で続けて外した共同編集者は、面を閉じても頼んだ順に 1 人ずつ外す。外せなかったわけは 1 か所にだけ出し、面は押したときにだけ開く。',
    authority:
      'people-picker.tsx「続けて選んでも取りこぼさない」、being-edited.test.tsx の共同編集者の例',
    limits: '共同編集者は 2 人、手は 6 つまで。足す操作は同じ送り方なので外す操作で代える。',
  },
  histories,
  label: (moves) => moves.join(' → '),
  driver: async (moves, observe) =>
    observe('画面', await run(moves).catch((error: unknown) => `例外: ${error}`)),
  model: expected,
  check: (_, trace, answer) => differs('画面', '共同編集者の欄', steps(trace), answer) ?? pass,
  calibrations: [
    {
      name: '閉じた面で待っていた人を送らない',
      history: {
        enumerated:
          '面を開け閉めする → 花子を外す → 次郎を外す → 面を開け閉めする → 外せた → 外せた',
      },
      law: '共同編集者の欄',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((seen) => ({
          ...seen,
          value: (seen.value as Seen[]).map((now) => ({ ...now, asked: now.asked.slice(0, 1) })),
        })),
    },
  ],
});

/** 公開範囲のダイアログで、1 つ選んだところ */
interface Chosen {
  /** もう選んである、読める人 */
  readers: readonly string[];
  coEditors: readonly Name[];
  choice: '公開' | '指定した人だけ' | '非公開';
}

/** 選んだあとに、「指定した人だけ」のときに読める人として並ぶ人 */
async function namesAfter({ readers, coEditors, choice }: Chosen): Promise<string[]> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <WithMessages>
          <VisibilityControl
            id="n"
            initial={{
              visibility: readers.length > 0 ? 'restricted' : 'public',
              readers: readers.map(personOf),
              coEditors: coEditors.map(personOf),
            }}
            publishedRevision={null}
            onCoEditorsChange={() => {}}
            onAudienceChange={() => {}}
          />
        </WithMessages>,
      ),
    );
    await act(async () => container.querySelector('button')?.click());
    await act(async () => {
      [...document.querySelectorAll('[role=radio]')]
        .find((radio) => radio.closest('label')?.textContent === choice)
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    const list = document.querySelector('[role=dialog] section[aria-label="公開先の内訳"]');
    return [...(list?.querySelectorAll('li') ?? [])].map((li) => li.textContent ?? '');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
}

oracleProperty({
  id: 'restricted-names',
  owns: ['app/notes/[id]/visibility-control.tsx#VisibilityControl'],
  law: {
    statement:
      '公開範囲のダイアログで「指定した人だけ」を選んだときにだけ、共同編集者も読めることを、反映する前に名前で見せる。共同編集者がいなければ、読める人を選ぶ欄と同じ内訳をくり返さない。',
    authority: 'restricted-audience.tsx と、使い方の「公開範囲」',
    limits: '共同編集者は 2 人まで。読める人を選ぶ操作は people-picker の検査で見る。',
  },
  histories: [[], ['三郎']].flatMap((readers) =>
    ([[], ['花子'], ['次郎'], PEOPLE] satisfies (readonly Name[])[]).flatMap((coEditors) =>
      (['指定した人だけ', '公開', '非公開'] as const).map(
        (choice): Chosen => ({ readers, coEditors, choice }),
      ),
    ),
  ),
  label: ({ readers, coEditors, choice }) =>
    `読める人は${readers.join('・') || 'なし'} → 共同編集者は${coEditors.join('・') || 'なし'} → ${choice}`,
  driver: async (chosen, observe) =>
    observe('名前', await namesAfter(chosen).catch((error: unknown) => `例外: ${error}`)),
  model: ({ readers, coEditors, choice }) =>
    choice === '指定した人だけ' && coEditors.length > 0
      ? [
          ...readers.map((name) => `${name} @${name}指定読者`),
          ...coEditors.map((name) => `${name} @${name}共同編集者`),
        ]
      : [],
  check: (_, trace, answer) => differs('名前', '読める共同編集者', steps(trace), answer) ?? pass,
  calibrations: [
    {
      name: '共同編集者も読めることを見せない',
      history: { enumerated: '読める人はなし → 共同編集者は花子 → 指定した人だけ' },
      law: '読める共同編集者',
      corrupt: (trace: readonly Observation[]) => trace.map((seen) => ({ ...seen, value: [] })),
    },
  ],
});
