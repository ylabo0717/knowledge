// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { showPopoversInJsdom } from '../../../lib/testing/shown-popovers';

const api = vi.hoisted(() => ({ changeVisibility: vi.fn(), getDraft: vi.fn() }));
const comments = vi.hoisted(() => ({ list: vi.fn() }));
const users = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { notes: api, comments, users } }));
// 同じ関数を返し続ける。替わるたびに、確かめるもの（useWideningCheck）を読み直すので
const router = vi.hoisted(() => ({ refresh: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { VisibilityControl } from './visibility-control';

showPopoversInJsdom();

const CHOICES = ['公開', '指定した人だけ'] as const;
type Choice = (typeof CHOICES)[number];
/** 非公開のノートの公開範囲のダイアログで起こること。応答は、送ったものに 1 つずつ返る */
const MOVES = [
  '公開を選ぶ',
  '指定した人だけを選ぶ',
  'キャンセルする',
  '反映を押す',
  '秘密情報で断られる',
  '届いたか分からない',
  '反映できた',
  'ほかの画面で公開し直す',
] as const;
type Move = (typeof MOVES)[number];

/** 画面に見えるはずのもの */
interface Seen {
  /** 送った要求（比べた版と、秘密情報を確かめたことを付けたか） */
  sent: { revision: number; confirmed: boolean }[];
  /** 出ている警告が、何回目に送ったものへの答えか */
  warning: number | null;
  /** 警告にフォーカスがあるか */
  focused: boolean;
  /** 反映するボタンの名前。選んだものがなければ null */
  action: string | null;
  /** 反映できたか分からないと書いているか */
  unknown: boolean;
}
interface Expected extends Seen {
  revision: number;
  chosen: Choice | null;
  sending: boolean;
  /** 見つかった秘密情報。revision は、見つけた版 */
  found: { answer: number; revision: number } | null;
  done: boolean;
}

/** 約束から出した、1 手ごとの正しい画面。その場面で起こらない手なら null */
function after(now: Expected, move: Move): Expected | null {
  if (now.done) return null;
  const next = structuredClone(now);
  const last = now.sent.at(-1);
  switch (move) {
    case '公開を選ぶ':
    case '指定した人だけを選ぶ': {
      const to = move === '公開を選ぶ' ? '公開' : '指定した人だけ';
      if (now.chosen === to) return null;
      // 送っている間は選び直せない
      if (now.sending) break;
      next.chosen = to;
      next.found = null;
      break;
    }
    case 'キャンセルする':
      if (now.chosen === null || now.sending || now.unknown) return null;
      next.chosen = null;
      next.found = null;
      break;
    case '反映を押す':
      if (now.chosen === null || now.sending) return null;
      next.sending = true;
      next.focused = false;
      // 確かめたことになるのは、いま見えている警告を見て押したときだけ
      next.sent.push({ revision: now.revision, confirmed: now.warning !== null });
      break;
    case 'ほかの画面で公開し直す':
      if (now.revision > 1) return null;
      next.revision = 2;
      break;
    default:
      if (!now.sending || last === undefined) return null;
      next.sending = false;
      if (move === '秘密情報で断られる') {
        next.found = { answer: now.sent.length, revision: last.revision };
        next.focused = true;
      } else if (move === '届いたか分からない') next.unknown = true;
      else {
        next.done = true;
        next.chosen = null;
        next.found = null;
        next.unknown = false;
      }
  }
  // 前の版で見つけたものは、いまの版を確かめたことにならないので出さない
  next.warning = next.found?.revision === next.revision ? next.found.answer : null;
  next.focused = next.focused && next.warning !== null;
  next.action =
    next.chosen === null
      ? null
      : next.sending
        ? '反映中…'
        : next.warning === null
          ? '変更を反映'
          : '確認して変更を反映';
  return next;
}
const START: Expected = {
  sent: [],
  warning: null,
  focused: false,
  action: null,
  unknown: false,
  revision: 1,
  chosen: null,
  sending: false,
  found: null,
  done: false,
};
/** 送っている間は、前に「分からない」と出した文を消す */
const seenOf = ({ sent, warning, focused, action, unknown, sending }: Expected): Seen => ({
  sent,
  warning,
  focused,
  action,
  unknown: unknown && !sending,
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

const secretsFound = (answer: number) =>
  new ORPCError('SECRETS_FOUND', {
    defined: true,
    status: 422,
    data: {
      secrets: {
        findings: [
          {
            ruleId: 'example',
            description: '例',
            place: 'body',
            revision: null,
            line: answer,
            excerpt: '****',
          },
        ],
        complete: true,
      },
    },
  });

async function run(moves: Move[]): Promise<Seen[]> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const sent: Seen['sent'] = [];
  let answer: { resolve: (draft: object) => void; reject: (error: Error) => void } | null = null;
  let requested = '';
  comments.list.mockReset().mockResolvedValue({ comments: [], commentVersion: 'empty' });
  api.getDraft.mockReset().mockResolvedValue({ hasUnpublishedChanges: false });
  api.changeVisibility.mockReset().mockImplementation((input) => {
    requested = input.visibility;
    sent.push({
      revision: input.publishedRevision,
      confirmed: input.confirmSecrets === true,
    });
    return new Promise((resolve, reject) => {
      answer = { resolve, reject };
    });
  });
  const initial = { visibility: 'private' as const, readers: [], coEditors: [] };
  const render = (revision: number) =>
    root.render(
      <WithMessages>
        <VisibilityControl
          id="n"
          initial={initial}
          publishedRevision={revision}
          onCoEditorsChange={() => {}}
          onAudienceChange={() => {}}
        />
      </WithMessages>,
    );
  const button = (...names: string[]) =>
    [...document.querySelectorAll('button')].find((b) => names.includes(b.textContent ?? ''));
  const applying = () => button('変更を反映', '確認して変更を反映', '反映中…');
  const look = (): Seen => {
    const alerts = [...document.querySelectorAll('[role=alert]')];
    const warning = alerts.find((a) => a.textContent?.includes('秘密情報'));
    const line = warning?.textContent?.match(/(\d+) 行目/)?.[1];
    return {
      sent: [...sent],
      warning: line === undefined ? null : Number(line),
      focused: warning !== undefined && document.activeElement === warning,
      action: applying()?.textContent ?? null,
      unknown: alerts.some((a) => a !== warning && a.textContent !== ''),
    };
  };
  const pick = (name: Choice) =>
    [...document.querySelectorAll('[role=radio]')]
      .find((radio) => radio.closest('label')?.textContent === name)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const act1 = (move: Move) => {
    switch (move) {
      case '公開を選ぶ':
        return pick('公開');
      case '指定した人だけを選ぶ':
        return pick('指定した人だけ');
      case 'キャンセルする':
        return button('キャンセル')?.click();
      case '反映を押す':
        applying()?.focus();
        return applying()?.click();
      case '秘密情報で断られる':
        return answer?.reject(secretsFound(sent.length));
      case '届いたか分からない':
        // 変わったかを読み直しても、読めない
        api.getDraft.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        return answer?.reject(new TypeError('Failed to fetch'));
      case '反映できた':
        return answer?.resolve({ visibility: requested, readers: [], coEditors: [] });
      case 'ほかの画面で公開し直す':
        return render(2);
    }
  };
  const seen: Seen[] = [];
  try {
    await act(async () => render(1));
    await act(async () => container.querySelector('button')?.click());
    for (const move of moves) {
      await act(async () => {
        act1(move);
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

oracleProperty({
  id: 'secret-confirm',
  owns: ['app/notes/[id]/visibility-control.tsx#VisibilityControl'],
  law: {
    statement:
      '公開範囲の変更が秘密情報で断られたら、選んだものを残して警告を出し、フォーカスを警告に移す。確かめたことを送るのは、いまの版の警告が見えているときに押したときだけ。',
    authority: 'visibility-control.tsx の choice の found と warning の注釈',
    limits:
      '手は 5 つまで。読める人と共同編集者はいない。公開し直すのは 1 回まで。警告の文は visibility-control.test.tsx で確かめる。',
  },
  histories: sequences(5),
  label: (moves) => moves.join(' → '),
  driver: async (moves, observe) =>
    observe('画面', await run(moves).catch((error: unknown) => `例外: ${error}`)),
  model: expected,
  check: (_, trace, answer) => differs('画面', '秘密情報の警告', trace[0]?.value, answer) ?? pass,
  calibrations: [
    {
      name: '警告を見ずに、確かめたことにする',
      history: {
        enumerated:
          '公開を選ぶ → 反映を押す → 秘密情報で断られる → ほかの画面で公開し直す → 反映を押す',
      },
      law: '秘密情報の警告',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((seen) => ({
          ...seen,
          value: (seen.value as Seen[]).map((now) => ({
            ...now,
            sent: now.sent.map((request) => ({ ...request, confirmed: true })),
          })),
        })),
    },
  ],
});
