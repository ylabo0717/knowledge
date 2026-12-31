// @vitest-environment jsdom
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { act, type ReactElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const notes = vi.hoisted(() => ({ hideRelation: vi.fn(), showRelation: vi.fn() }));
const router = vi.hoisted(() => ({ bfcacheId: '1' }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes } }));
// 説明は、重ねるかフォーカスを移して待つと出る。待たずに読めるよう、いつも出す
vi.mock('../../../components/ui/tooltip', () => ({
  Tooltip: ({ tip, trigger }: { tip: string | null; trigger: ReactElement }) => (
    <>
      {trigger}
      <i>{tip}</i>
    </>
  ),
}));

import { ReceivedRelation, useRemovedLines } from './received-relation';

/** 本文のボタンで開いた面（connections.tsx）。開き直すと面は閉じ、開くたびに取り直すので、ボタンを作り直す */
function Opened({ relationId }: { relationId: string }) {
  const [trigger] = useState(() => document.querySelector<HTMLElement>('#shown button'));
  const onChange = useRemovedLines(trigger);
  return (
    <ReceivedRelation key={router.bfcacheId} id="n" relationId={relationId} onChange={onChange} />
  );
}

const MOVES = ['押す', '応答が届く', '応答が届かない', '開き直す'] as const;
type Move = (typeof MOVES)[number];

/** 持ち主に見えるものと、サーバーへ送ったもの */
interface Seen {
  sent: ('外す' | '戻す')[];
  /** 本文の見出しの下に見える行 */
  lines: string[];
  button: string;
  /** 押す前に読める説明が、だれから見えなくなるかを伝えるか */
  guided: boolean;
  /** 代わりに操作するエージェントが、人に確かめる文 */
  confirm: string;
  removed: boolean;
  failed: boolean;
}

interface Given {
  moves: readonly Move[];
  /** 本文の見出しの下に書いてある行。見えるのは、外していないもののはじめの 3 件 */
  listed: (typeof LISTS)[number];
}

/** 外す関係。引用符のある ID でも、ほかの行を隠さない */
const TARGET = 'r"1';
const LISTS = [
  ['r2', TARGET],
  // 補足には行がない
  ['r2'],
  ['r2', TARGET, 'r3', 'r4', 'r5'],
  ['r2', 'r3', 'r4', TARGET],
] as const;
/** 同じ本文の、次の節に書いてある行。上限は節ごとに数えるので、いつもはじめの 3 件が見える */
const NEXT_SECTION = ['s1', 's2', 's3', 's4'];

function sequences(length: number): Move[][] {
  let all: Move[][] = [[]];
  for (let i = 0; i < length; i++) {
    all = all.flatMap((moves) => MOVES.map((move) => [...moves, move]));
  }
  // 送っていないときの応答は起こらない
  return all.filter((moves) => {
    let waiting = false;
    return moves.every((move) => {
      if (move === '押す') {
        waiting = true;
        return true;
      }
      if (move === '開き直す') return !waiting;
      const possible = waiting;
      waiting = false;
      return possible;
    });
  });
}

function expected({ moves, listed }: Given): Seen[] {
  let hidden = false;
  let waiting = false;
  let failed = false;
  const sent: Seen['sent'] = [];
  return moves.map((move) => {
    if (move === '開き直す') {
      // 離れている間に、ほかの画面で戻していて、同じ HTML が届いた
      hidden = false;
      failed = false;
    } else if (move !== '押す') {
      waiting = false;
      failed = move === '応答が届かない';
      if (!failed) hidden = !hidden;
    } else if (!waiting) {
      waiting = true;
      failed = false;
      sent.push(hidden ? '戻す' : '外す');
    }
    return {
      sent: [...sent],
      lines: [
        ...listed.filter((id) => !(hidden && id === TARGET)).slice(0, 3),
        ...NEXT_SECTION.slice(0, 3),
      ],
      button: hidden ? '元に戻す' : 'このノートから外す',
      guided: !hidden,
      confirm: hidden ? '表示します' : '表示しないようにします',
      removed: hidden,
      failed,
    };
  });
}

async function run({ moves, listed }: Given): Promise<Seen[]> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const relationId = TARGET;
  const lines = (ids: readonly string[]) =>
    `<ul class="section-relations">${ids
      .map(
        (id, i) =>
          `<li data-relation="${id.replace('"', '&quot;')}"${i < 3 ? '' : ' hidden'}></li>`,
      )
      .join('')}</ul>`;
  // 先にあるのは、離れて隠れたまま残っている相手のノート。同じ関係の行がある
  document.body.innerHTML = `<div class="note-body" id="left">${lines(LISTS[0])}</div><div class="note-body" id="shown"><button></button>${lines(listed)}${lines(NEXT_SECTION)}</div>`;
  router.bfcacheId = '1';
  const visible = (place: string) =>
    [...document.querySelectorAll<HTMLElement>(`#${place} li:not([hidden])`)].map(
      (li) => li.dataset.relation ?? '',
    );
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const sent: Seen['sent'] = [];
  let reply = { answer: () => {}, fail: () => {} };
  const call = (name: '外す' | '戻す') => (input: unknown) => {
    if (JSON.stringify(input) !== JSON.stringify({ id: 'n', relationId })) {
      throw new Error('送った相手が違う');
    }
    sent.push(name);
    return new Promise((resolve, reject) => {
      reply = {
        answer: () => resolve({ hidden: name === '外す' }),
        fail: () => reject(new TypeError('Failed to fetch')),
      };
    });
  };
  notes.hideRelation.mockReset().mockImplementation(call('外す'));
  notes.showRelation.mockReset().mockImplementation(call('戻す'));
  try {
    const render = () =>
      root.render(
        <WithMessages>
          <Opened relationId={relationId} />
        </WithMessages>,
      );
    await act(async () => render());
    const seen: Seen[] = [];
    for (const move of moves) {
      await act(async () => {
        if (move === '押す') host.querySelector('button')?.click();
        else if (move === '応答が届く') reply.answer();
        else if (move === '開き直す') {
          router.bfcacheId += '1';
          render();
        } else reply.fail();
      });
      if (visible('left').length !== 2) throw new Error('離れたページの行を隠した');
      seen.push({
        sent: [...sent],
        lines: visible('shown'),
        button: host.querySelector('button')?.textContent ?? '',
        guided: host.querySelector('i')?.textContent?.includes('どの人にも') === true,
        confirm:
          host
            .querySelector('button')
            ?.getAttribute('data-agent-confirm')
            ?.match(/表示し.*$/)?.[0] ?? '',
        removed: host.querySelector('[role=status]')?.textContent === 'このノートから外しました。',
        failed: host.querySelector('[role=alert]') !== null,
      });
    }
    return seen;
  } finally {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
}

/** 応答が届かないまま押し続ける */
const PRESSED = `${LISTS[0].join('・')}: ${Array.from({ length: 6 }, () => '押す').join(' → ')}`;

oracleProperty({
  id: 'received-relation',
  owns: [
    'app/notes/[id]/received-relation.tsx#ReceivedRelation',
    'app/notes/[id]/received-relation.tsx#useRemovedLines',
  ],
  law: {
    statement:
      '外す・元に戻すは、応答を待つ間に押しても 1 回しか送らない。応答が届くまでは見た目を変えず、届いたら、ボタンと本文の行をどちらも確定した状態にする。届かなければ元のまま知らせ、押し直せる。変えるのは、押したボタンのある本文の行だけ。上限で隠れていた行があれば、外した分だけ続きを見せる。画面を開き直したら、届いた本文のとおりに行を出す。',
    authority: 'Issue #247、CLAUDE.md の書き込みの原則の 2、received-relation.tsx の注釈',
    limits:
      '手は 6 つまで。応答を待つ間の開き直しは調べない。だれが外せるかは API の検査で確かめる。',
  },
  histories: LISTS.flatMap((listed) => sequences(6).map((moves) => ({ moves, listed }))),
  label: ({ moves, listed }) => `${listed.join('・')}: ${moves.join(' → ')}`,
  driver: async (given, observe) =>
    observe('画面', await run(given).catch((error: unknown) => `例外: ${error}`)),
  model: expected,
  check: (_, trace, answer) =>
    differs('画面', '確定した状態だけを見せる', trace[0]?.value, answer) ?? pass,
  calibrations: [
    {
      name: '応答を待たずに行を消す',
      history: { enumerated: PRESSED },
      law: '確定した状態だけを見せる',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((seen) => ({
          ...seen,
          value: (seen.value as Seen[]).map((now) => ({ ...now, lines: ['r2'] })),
        })),
    },
    {
      name: '待つ間に押した分も送る',
      history: { enumerated: PRESSED },
      law: '確定した状態だけを見せる',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((seen) => ({
          ...seen,
          value: (seen.value as Seen[]).map((now, i) => ({
            ...now,
            sent: i === 0 ? now.sent : ['外す', '外す'],
          })),
        })),
    },
  ],
});
