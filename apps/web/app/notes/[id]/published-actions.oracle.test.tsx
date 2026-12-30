// @vitest-environment jsdom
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
