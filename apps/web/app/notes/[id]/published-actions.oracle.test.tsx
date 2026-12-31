// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const notes = vi.hoisted(() => ({ get: vi.fn(), changeStatus: vi.fn() }));
const users = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes, users } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));

import { PublishedActions } from './published-actions';

/** 書く画面で起こること。応答は、送ったものに 1 つずつ返る。読む応答は、送ったときのサーバーの印を返す */
const MOVES = [
  '印を押す',
  '印が確定する',
  '印を変えられない',
  '知らせをやめて公開する',
  '初めの読みが届く',
  '最後の読みが届く',
  '最後の読みが届かない',
] as const;
type Move = (typeof MOVES)[number];

interface World {
  /** サーバーの印 */
  server: boolean;
  /** 送った読みと、その答え。届いたら null */
  reads: (boolean | null)[];
  /** 押して送っている印 */
  sending: boolean | null;
  published: number;
  /** ボタンに見えるはずの印。出ていなければ null */
  shown: boolean | null;
}

/** 約束から出した、1 手ごとの正しい画面。その場面で起こらない手なら null */
function after(now: World, move: Move): World | null {
  const next = structuredClone(now);
  const last = now.reads.length - 1;
  switch (move) {
    case '印を押す':
      if (now.shown === null || now.sending !== null) return null;
      next.sending = !now.shown;
      return next;
    case '印が確定する':
      if (now.sending === null) return null;
      next.server = now.sending;
      next.sending = null;
      // 読めずに隠れている間に確定しても、読み直すまでは出さない
      next.shown = now.shown === null ? null : next.server;
      next.reads.push(next.server);
      return next;
    case '印を変えられない':
      if (now.sending === null) return null;
      next.sending = null;
      return next;
    case '知らせをやめて公開する':
      if (now.published > 1) return null;
      next.published += 1;
      next.server = false;
      next.reads.push(false);
      return next;
    case '初めの読みが届く': {
      const first = now.reads.findIndex((read) => read !== null);
      // 新しい読みを送ったあとの古い答えは、画面を変えない
      if (first === -1 || first === last) return null;
      next.reads[first] = null;
      return next;
    }
    default:
      if (now.reads[last] === null) return null;
      next.shown = move === '最後の読みが届く' ? (now.reads[last] ?? null) : null;
      next.reads[last] = null;
      return next;
  }
}
const START: World = { server: false, reads: [false], sending: null, published: 1, shown: null };

function sequences(length: number): Move[][] {
  let frontier: { moves: Move[]; now: World }[] = [{ moves: [], now: START }];
  for (let i = 0; i < length; i++) {
    frontier = frontier.flatMap(({ moves, now }) => {
      const next = MOVES.flatMap((move) => {
        const then = after(now, move);
        return then === null ? [] : [{ moves: [...moves, move], now: then }];
      });
      return next.length > 0 ? next : [{ moves, now }];
    });
  }
  return frontier.map(({ moves }) => moves);
}

const lost = new TypeError('Failed to fetch');

async function run(moves: Move[]): Promise<World['shown'][]> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  let server = false;
  let revision = 1;
  const reads: { answer: () => void; fail: () => void; done: boolean }[] = [];
  let change: { answer: () => void; fail: () => void } | null = null;
  users.get.mockReset().mockResolvedValue({ pickedNotes: [{ id: 'n' }] });
  notes.get.mockReset().mockImplementation(() => {
    const status = server ? 'outdated' : 'normal';
    return new Promise((resolve, reject) => {
      reads.push({
        answer: () => resolve({ status, author: { handle: 'sato' } }),
        fail: () => reject(lost),
        done: false,
      });
    });
  });
  notes.changeStatus.mockReset().mockImplementation(({ status }: { status: string }) => {
    return new Promise((resolve, reject) => {
      change = {
        answer: () => {
          server = status === 'outdated';
          resolve({ status });
        },
        fail: () => reject(lost),
      };
    });
  });
  const render = () =>
    root.render(
      <WithMessages>
        <PublishedActions id="n" revision={revision} />
      </WithMessages>,
    );
  const button = () =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === '情報が古い');
  const settle = (read: (typeof reads)[number] | undefined, how: 'answer' | 'fail') => {
    if (read === undefined) return;
    read.done = true;
    read[how]();
  };
  const step = (move: Move) => {
    switch (move) {
      case '印を押す':
        return button()?.click();
      case '印が確定する':
        return change?.answer();
      case '印を変えられない':
        return change?.fail();
      case '知らせをやめて公開する':
        server = false;
        revision += 1;
        return render();
      case '初めの読みが届く':
        return settle(
          reads.find((read) => !read.done),
          'answer',
        );
      case '最後の読みが届く':
        return settle(reads.at(-1), 'answer');
      case '最後の読みが届かない':
        return settle(reads.at(-1), 'fail');
    }
  };
  const seen: World['shown'][] = [];
  try {
    await act(async () => render());
    for (const move of moves) {
      await act(async () => {
        step(move);
      });
      const pressed = button()?.getAttribute('aria-pressed');
      const picked = container.querySelector('button:first-child')?.getAttribute('aria-pressed');
      // 2 つのボタンは、同じ読みで一緒に出て一緒に消える
      if ((pressed === undefined) !== (picked !== 'true')) throw new Error('片方だけが出ている');
      seen.push(pressed === undefined ? null : pressed === 'true');
    }
    return seen;
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
}

function expected(moves: Move[]): World['shown'][] {
  let now = START;
  return moves.map((move) => {
    now = after(now, move) ?? now;
    return now.shown;
  });
}

oracleProperty({
  id: 'published-actions',
  owns: ['app/notes/[id]/published-actions.tsx#PublishedActions'],
  law: {
    statement:
      '「情報が古い」のボタンは、最後に確定したか読んだ印を出す。変えるか公開する前に読み始めた遅い応答では戻さず、最後の読みが届かなければ出さない。',
    authority: 'published-actions.tsx の PublishedActions の注釈',
    limits:
      '手は 7 つまで。公開し直すのは 1 回まで。「まず読んでほしい」は同じ読みと受け渡しを使い、選び直しは pick-note-button.test.tsx で確かめる。',
  },
  histories: sequences(7),
  label: (moves) => moves.join(' → '),
  driver: async (moves, observe) =>
    observe('印', await run(moves).catch((error: unknown) => `例外: ${error}`)),
  model: expected,
  check: (_, trace, answer) => differs('印', '見える印', trace[0]?.value, answer) ?? pass,
  calibrations: [
    {
      name: '公開と一緒にやめた印を、付いたまま見せる',
      history: {
        enumerated:
          '最後の読みが届く → 印を押す → 印が確定する → 知らせをやめて公開する → 初めの読みが届く → 最後の読みが届く → 印を押す',
      },
      law: '見える印',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((seen) => ({
          ...seen,
          value: (seen.value as World['shown'][]).map((_, i, all) => (i > 3 ? true : all[i])),
        })),
    },
  ],
});

const changes = [
  { before: 'a', latest: 'b' },
  { before: null, latest: 'b' },
  { before: 'a', latest: null },
  // 競合してから読み直すまでに、案内が元に戻った場合
  { before: 'a', latest: 'a' },
];

oracleProperty({
  id: 'published-actions-conflict',
  owns: [
    'app/notes/[id]/published-actions.tsx#PublishedActions',
    'app/notes/[id]/published-actions.tsx#readMarks',
  ],
  law: {
    statement:
      '印の解除が競合したら、失敗を知らせ、読み直せた新しい案内だけを表示する。利用者が改めて解除するときだけ、その時の案内を送る。成功後や公開版が変わった後は別の印に競合を持ち越さない。',
    authority: '#461、案内の競合を確認してから解除する。',
    limits:
      '競合後に読み直しを一度まで失敗する。印を残して公開した後の再取得の成否も調べる。ボタンをもう一度押す操作と、別の画面で印を付け直す操作を含む。',
  },
  histories: [
    ...changes.flatMap((change) =>
      [false, true].map((lost) => ({ ...change, lost, republish: false })),
    ),
    ...[true, false].map((lost) => ({ before: 'a', latest: 'b', lost, republish: true })),
  ],
  label: ({ before, latest, lost, republish }) =>
    [republish ? '再公開' : '再解除', before, latest, lost ? '失敗' : '成功'].join('/'),
  model: ({ before, latest, lost, republish }) => {
    const rejected = { sent: before, alert: true, link: null, title: null };
    return [
      ...(lost && !republish ? [rejected] : []),
      latest === before || latest === null
        ? rejected
        : { ...rejected, link: `/notes/${latest}`, title: latest },
      republish
        ? { shown: !lost, link: null, alert: false }
        : { sent: latest, alert: false, link: null, title: null },
    ];
  },
  driver: async ({ before, latest, lost, republish }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const linked = (id: string | null) => ({
      status: 'outdated',
      author: { handle: 'sato' },
      successor: id ? { id, title: id } : null,
    });
    const conflict = new ORPCError('SUCCESSOR_CHANGED', {
      defined: true,
      status: 409,
      data: { reason: 'link' },
    });
    users.get.mockReset().mockResolvedValue({ pickedNotes: [] });
    notes.get.mockReset().mockResolvedValueOnce(linked(before));
    notes.changeStatus.mockReset();
    if (lost && !republish) {
      notes.changeStatus.mockRejectedValueOnce(conflict);
      notes.get.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    }
    notes.get.mockResolvedValueOnce(linked(latest)).mockResolvedValue(linked('c'));
    notes.changeStatus.mockRejectedValueOnce(conflict).mockResolvedValue({ status: 'normal' });
    const seen: unknown[] = [];
    try {
      const show = (revision: number) =>
        act(async () =>
          root.render(
            <WithMessages>
              <PublishedActions id="n" revision={revision} />
            </WithMessages>,
          ),
        );
      await show(1);
      const button = () =>
        [...host.querySelectorAll('button')].find((b) => b.textContent === '情報が古い');
      const attempts = republish ? 1 : lost ? 3 : 2;
      for (let i = 0; i < attempts; i++) {
        await act(async () => button()?.click());
        const link = host.querySelector('a');
        seen.push({
          sent: notes.changeStatus.mock.calls[i]?.[0].expectedSuccessorId,
          alert: !!host.querySelector('[role=alert]'),
          link: link?.getAttribute('href') ?? null,
          title: link?.textContent ?? null,
        });
      }
      if (republish) {
        if (lost) notes.get.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        else notes.get.mockResolvedValueOnce(linked(latest));
        await show(2);
        seen.push({
          shown: !!button(),
          link: host.querySelector('a')?.getAttribute('href') ?? null,
          alert: !!host.querySelector('[role=alert]'),
        });
      }
    } catch (error) {
      seen.push(String(error));
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
    observe('解除', seen);
  },
  check: (_, trace, answer) => differs('解除', '再確認した案内', trace[0]?.value, answer) ?? pass,
  calibrations: [
    {
      name: '解除の再送でも古い案内を送る',
      history: { enumerated: '再解除/a/b/成功' },
      law: '再確認した案内',
      corrupt: () => [
        {
          checkpoint: '解除',
          value: [
            { sent: 'a', alert: true, link: '/notes/b', title: 'b' },
            { sent: 'a', alert: false, link: null, title: null },
          ],
        },
      ],
    },
  ],
});
