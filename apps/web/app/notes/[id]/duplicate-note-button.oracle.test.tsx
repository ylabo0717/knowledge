// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { Activity, act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const router = vi.hoisted(() => ({ push: vi.fn() }));
const api = vi.hoisted(() => ({ duplicate: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes: api } }));

import { registerPendingSave } from '../../../lib/pending-saves';
import { DuplicateNoteButton } from './duplicate-note-button';

const MOVES = ['押す', 'できた', '届かない', '断られた', '離れる', '戻る'] as const;
type Move = (typeof MOVES)[number];

interface Seen {
  /** 送った要求の key を、初めて出た順の番号にしたもの */
  sent: number[];
  /** 移った先 */
  opened: string[];
  /** 画面に見える知らせ。離れていれば null */
  shown: '' | '複製中' | '保存できない' | '失敗' | 'ゴミ箱' | null;
}
interface Given {
  saved: boolean;
  moves: readonly Move[];
}

function* walk({ saved, moves }: Given): Generator<Seen> {
  const sent: number[] = [];
  const opened: string[] = [];
  let [away, waiting, keys, unsettled] = [false, false, 0, false];
  let notice: Exclude<Seen['shown'], '複製中' | null> = '';
  for (const move of moves) {
    if (move === '離れる') away = true;
    else if (move === '戻る') away = false;
    else if (move === '押す') {
      if (!waiting) {
        notice = saved ? '' : '保存できない';
        if (saved) {
          // 応答が届かなかったものだけ、同じ key で送り直す
          if (!unsettled) keys += 1;
          unsettled = true;
          waiting = true;
          sent.push(keys);
        }
      }
    } else {
      waiting = false;
      if (move !== '届かない') unsettled = false;
      if (move === '届かない') notice = '失敗';
      else if (move === '断られた') notice = 'ゴミ箱';
      else if (!away) {
        opened.push(`/notes/copy-${keys}/edit`);
        away = true;
      }
    }
    yield {
      sent: [...sent],
      opened: [...opened],
      shown: away ? null : waiting ? '複製中' : notice,
    };
  }
}

/** 起こりうる順番だけを残す。応答は送ったあとだけ届き、押すのと離れるのは画面にいるとき、戻るのは離れたあとだけ */
function possible(given: Given): boolean {
  let [waiting, away] = [false, false];
  return given.moves.every((move) => {
    if (move === '戻る') {
      const was = away;
      away = false;
      return was;
    }
    if (move === '押す' || move === '離れる') {
      if (away) return false;
      if (move === '離れる') away = true;
      else if (given.saved) waiting = true;
      return true;
    }
    if (!waiting) return false;
    waiting = false;
    if (move === 'できた') away = true;
    return true;
  });
}

const LENGTH = 5;
const sequences = Array.from({ length: LENGTH }).reduce<Move[][]>(
  (all) => all.flatMap((moves) => MOVES.map((move) => [...moves, move])),
  [[]],
);
const histories = [true, false]
  .flatMap((saved) => sequences.map((moves): Given => ({ saved, moves })))
  .filter(possible);

const HERE = '/notes/n-1';
const NOTICES = [
  ['複製しています', '複製中'],
  ['保存できていない', '保存できない'],
  ['複製できませんでした', '失敗'],
  ['ゴミ箱に移されました', 'ゴミ箱'],
] as const;

async function run({ saved, moves }: Given, see: (seen: Seen) => void) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', HERE);
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const keys: string[] = [];
  const sent: number[] = [];
  const opened: string[] = [];
  let away = false;
  let answer = (_: 'できた' | '届かない' | '断られた') => {};
  api.duplicate.mockImplementation(
    (input: { params: { id: string }; headers: { 'idempotency-key': string } }) => {
      if (input.params.id !== 'n-1') throw new Error('複製する相手が違う');
      const key = input.headers['idempotency-key'];
      if (!keys.includes(key)) keys.push(key);
      const number = keys.indexOf(key) + 1;
      sent.push(number);
      return new Promise((resolve, reject) => {
        answer = (kind) => {
          if (kind === 'できた') resolve({ id: `copy-${number}` });
          else if (kind === '届かない') reject(new TypeError('Failed to fetch'));
          else reject(new ORPCError('NOTE_TRASHED', { defined: true, data: { id: 'copy' } }));
        };
      });
    },
  );
  const render = () =>
    act(async () =>
      root.render(
        <WithMessages>
          <Activity mode={away ? 'hidden' : 'visible'}>
            <DuplicateNoteButton id="n-1" />
          </Activity>
        </WithMessages>,
      ),
    );
  const go = (path: string) => {
    window.history.replaceState(null, '', path);
    away = path !== HERE;
  };
  router.push.mockImplementation((path: string) => {
    opened.push(path);
    go(path);
  });
  const unregister = registerPendingSave(
    async () => saved,
    () => 'n-1',
  );
  try {
    await render();
    for (const move of moves) {
      if (move === '押す') await act(async () => document.querySelector('button')?.click());
      else if (move === '離れる') go('/');
      else if (move === '戻る') go(HERE);
      else await act(async () => answer(move));
      await render();
      const text = document.body.textContent ?? '';
      const notices = NOTICES.flatMap(([words, name]) => (text.includes(words) ? [name] : []));
      see({
        sent: [...sent],
        opened: [...opened],
        shown: away ? null : ((notices.join('と') || '') as Seen['shown']),
      });
    }
  } finally {
    unregister();
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
}

oracleProperty({
  id: 'duplicate-note-button',
  owns: ['app/notes/[id]/duplicate-note-button.tsx'],
  law: {
    statement:
      '「複製」は、保存できた内容だけを 1 回送り、応答が届かずに押し直したときだけ同じ key で送る。できたら、画面を離れていなければ複製の書く画面へ移る。失敗したら理由を出し、また押せる。',
    authority: 'issue #548 と、CLAUDE.md の書き込みの原則',
    limits: `画面での操作と応答を ${LENGTH} 手まで。何を写すかは core と API のテストで確かめる。`,
  },
  histories,
  label: ({ saved, moves }) => `${saved ? '保存できる' : '保存できない'}・${moves.join('→')}`,
  model: (given) => [...walk(given)],
  driver: async (given, observe) => {
    try {
      await run(given, (seen) => observe('手', seen));
    } catch (error) {
      observe('手', String(error));
    }
  },
  check: (_, trace: readonly Observation[], expected) =>
    differs(
      '手',
      '送る回数・key・移る先・知らせ',
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '応答が届かないあとの押し直しで、新しい key を使う',
      history: { enumerated: '保存できる・押す→届かない→押す→できた→戻る' },
      law: '送る回数・key・移る先・知らせ',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }, i) =>
          i < 2
            ? { checkpoint, value }
            : { checkpoint, value: { ...(value as Seen), sent: [1, 2] } },
        ),
    },
  ],
});
