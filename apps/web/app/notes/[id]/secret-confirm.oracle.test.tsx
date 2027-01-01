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
// 本文で呼んだ人の知らせは published-mentions.oracle.test.tsx で確かめる。ここでも動かすと、変異検査がこの重い検査で時間を使い切る
vi.mock('./published-mentions', () => ({
  usePublishedMentions: () => undefined,
  PublishedMentions: () => null,
}));
// 同じ関数を返し続ける。替わるたびに、確かめるもの（useWideningCheck）を読み直すので
const router = vi.hoisted(() => ({ refresh: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { watchLateWrites } from '../../../lib/own-writes';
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
/** 選んで反映する途中で、ダイアログを閉じて開き直すときに起こること */
const DIALOG_MOVES = [
  '公開を選ぶ',
  '指定した人だけを選ぶ',
  'キャンセルする',
  '反映を押す',
  '変えられなかった',
  '届いたか分からない',
  '反映できた',
  '閉じるか開く',
] as const;
type Move = (typeof MOVES)[number] | (typeof DIALOG_MOVES)[number];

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
  /** 変えられなかったわけと、書いている所。反映できたか分からないことは、閉じても上の行に残る */
  failure: 'ダイアログに失敗' | 'ダイアログに不明' | '上の行に不明' | null;
  /** 開くボタンと、開いていればダイアログの題と、選ぶ所の名前 */
  names: string[];
  /** 選んだものと、変えた結果の知らせ */
  status: string | null;
  /** 反映せずに終わるボタンの名前 */
  leave: string | null;
  /** 押せなくなっているボタンの名前。送っている間は、二度押しもキャンセルもさせない */
  disabled: string[];
  /** AI エージェントが反映するときに、人に確かめる文 */
  agent: string | null;
  /** キャンセルするか反映できて、押したボタンが消えたあと、いまの公開範囲へフォーカスを戻したか */
  returned: boolean;
  /** 自動保存に渡した、確定した公開範囲 */
  told: string[];
  /** 離れて出る画面に、書いたことを知らせた回数。公開範囲が確定するたびに知らせる */
  spread: number;
}
interface Expected extends Seen {
  open: boolean;
  /** 前に送った変更が届いたか分からない */
  doubt: boolean;
  /** 変えられなかったわけを知らせているか */
  failed: boolean;
  revision: number;
  chosen: Choice | null;
  sending: boolean;
  /** 見つかった秘密情報。revision は、見つけた版 */
  found: { answer: number; revision: number } | null;
  /** 反映できたもの */
  done: Choice | null;
  /** 反映できたことを知らせているか。閉じるまで出す */
  saved: boolean;
}

/** 約束から出した、1 手ごとの正しい画面。その場面で起こらない手なら null */
function after(now: Expected, move: Move): Expected | null {
  if (now.done !== null && move !== '閉じるか開く') return null;
  // 閉じている間は、上の行の「公開範囲」しか押せない
  if (!now.open && move !== '閉じるか開く') return null;
  const next = structuredClone(now);
  next.returned = false;
  const last = now.sent.at(-1);
  switch (move) {
    case '公開を選ぶ':
    case '指定した人だけを選ぶ': {
      const to = move === '公開を選ぶ' ? '公開' : '指定した人だけ';
      if (now.chosen === to) return null;
      // 送っている間は選び直せない
      if (now.sending) break;
      next.failed = false;
      next.chosen = to;
      next.found = null;
      break;
    }
    case 'キャンセルする':
      if (now.chosen === null || now.sending || now.doubt) return null;
      next.failed = false;
      next.chosen = null;
      next.found = null;
      next.returned = true;
      break;
    case '反映を押す':
      if (now.chosen === null || now.sending) return null;
      next.sending = true;
      next.failed = false;
      next.focused = false;
      // 確かめたことになるのは、いま見えている警告を見て押したときだけ
      next.sent.push({ revision: now.revision, confirmed: now.warning !== null });
      break;
    case 'ほかの画面で公開し直す':
      if (now.revision > 1) return null;
      next.revision = 2;
      break;
    case '閉じるか開く':
      // 送っている間は閉じない
      if (now.sending) break;
      next.open = !now.open;
      next.saved = false;
      next.failed = false;
      // 届いたか分からなければ、選んだものを残す
      if (!now.doubt) {
        next.chosen = null;
        next.found = null;
      }
      break;
    default:
      if (!now.sending || last === undefined) return null;
      next.sending = false;
      if (move === '秘密情報で断られる') {
        next.found = { answer: now.sent.length, revision: last.revision };
        next.focused = true;
      } else if (move === '届いたか分からない') next.doubt = true;
      else if (move === '変えられなかった') {
        // 読み直して、前の公開範囲のままだと分かった
        next.failed = true;
        next.doubt = false;
        next.told.push('private');
      } else {
        next.done = now.chosen;
        next.told.push(now.chosen === '公開' ? 'public' : 'restricted');
        next.saved = true;
        next.returned = true;
        next.chosen = null;
        next.found = null;
        next.doubt = false;
      }
  }
  // 前の版で見つけたものは、いまの版を確かめたことにならないので出さない
  next.spread = next.told.length;
  next.warning = next.open && next.found?.revision === next.revision ? next.found.answer : null;
  next.focused = next.focused && next.warning !== null;
  next.action =
    next.chosen === null || !next.open
      ? null
      : next.sending
        ? '反映中…'
        : next.warning === null
          ? '変更を反映'
          : '確認して変更を反映';
  // 送り直している間は、前に「分からない」と出した文を消す
  next.failure = next.failed
    ? 'ダイアログに失敗'
    : next.doubt && !next.sending
      ? next.open
        ? 'ダイアログに不明'
        : '上の行に不明'
      : null;
  next.names = next.open ? ['公開範囲', '公開範囲', '公開範囲'] : ['公開範囲'];
  next.status = !next.open
    ? null
    : next.chosen !== null
      ? PENDING
      : next.saved && next.done !== null
        ? SAVED[next.done]
        : '';
  next.leave = !next.open
    ? null
    : next.chosen !== null && (next.sending || !next.doubt)
      ? 'キャンセル'
      : '閉じる';
  next.disabled = next.sending ? ['反映中…', 'キャンセル'] : [];
  next.agent = next.action === null || next.chosen === null ? null : AGENT[next.chosen];
  return next;
}
const PENDING = 'まだ反映していません。';
const SAVED: Record<Choice, string> = {
  公開: '公開にしました。ログインした人は全員読めます。',
  指定した人だけ: '指定した人だけが読めるようにしました。',
};
const AGENT: Record<Choice, string> = {
  公開: 'このノートを、ログインした人全員が読めるようにする',
  指定した人だけ: 'このノートを、指定した人だけが読めるようにする',
};
const START: Expected = {
  sent: [],
  warning: null,
  focused: false,
  action: null,
  failure: null,
  names: [],
  status: '',
  leave: '閉じる',
  disabled: [],
  agent: null,
  returned: false,
  told: [],
  spread: 0,
  open: true,
  doubt: false,
  failed: false,
  revision: 1,
  chosen: null,
  sending: false,
  found: null,
  done: null,
  saved: false,
};
const seenOf = ({
  open: _open,
  doubt: _doubt,
  failed: _failed,
  revision: _revision,
  chosen: _chosen,
  sending: _sending,
  found: _found,
  done: _done,
  saved: _saved,
  ...seen
}: Expected): Seen => seen;

/** 起こりうる手の並びを、決めた長さまですべて並べる */
function sequences(moves: readonly Move[], length: number): Move[][] {
  let frontier: { moves: Move[]; now: Expected }[] = [{ moves: [], now: START }];
  for (let i = 0; i < length; i++) {
    frontier = frontier.flatMap(({ moves: before, now }) => {
      const next = moves.flatMap((move) => {
        const then = after(now, move);
        return then === null ? [] : [{ moves: [...before, move], now: then }];
      });
      // 続く手がない場面も、そこまでを調べる
      return next.length > 0 ? next : [{ moves: before, now }];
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

function failureOf(alert: Element | undefined, dialog: Element | null): Seen['failure'] {
  if (alert === undefined) return null;
  const unknown = alert.textContent?.includes('確認できませんでした') === true;
  if (!dialog?.contains(alert)) return unknown ? '上の行に不明' : null;
  return unknown ? 'ダイアログに不明' : 'ダイアログに失敗';
}

async function run(moves: Move[]): Promise<Seen[]> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // ダイアログは開け閉めのフォーカスをタイマーで移す。移し終えるまで進めてから見ないと、機械の混み具合で結果が変わる
  vi.useFakeTimers();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const sent: Seen['sent'] = [];
  const told: string[] = [];
  let spread = 0;
  const unwatch = watchLateWrites(() => {
    spread += 1;
  });
  let answer: { resolve: (draft: object) => void; reject: (error: Error) => void } | null = null;
  let requested = '';
  comments.list
    .mockReset()
    .mockResolvedValue({ comments: [], commentCount: 0, commentVersion: 'empty' });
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
          onAudienceChange={({ visibility }) => told.push(visibility)}
        />
      </WithMessages>,
    );
  const button = (...names: string[]) =>
    [...document.querySelectorAll('button')].find((b) => names.includes(b.textContent ?? ''));
  const applying = () => button('変更を反映', '確認して変更を反映', '反映中…');
  const look = (move: Move): Seen => {
    const alerts = [...document.querySelectorAll('[role=alert]')];
    const dialog = document.querySelector('[role=dialog]');
    const group = dialog?.querySelector('[role=radiogroup]');
    const focus = document.activeElement;
    const warning = alerts.find((a) => a.textContent?.includes('秘密情報'));
    const failure = alerts.find((a) => a !== warning && a.textContent !== '');
    const line = warning?.textContent?.match(/(\d+) 行目/)?.[1];
    return {
      sent: [...sent],
      warning: line === undefined ? null : Number(line),
      focused: warning !== undefined && document.activeElement === warning,
      action: applying()?.textContent ?? null,
      failure: failureOf(failure, dialog),
      names: [
        container.querySelector('button')?.textContent,
        dialog?.querySelector(':is(h1, h2, h3)')?.textContent,
        group?.getAttribute('aria-label'),
      ].filter((name) => typeof name === 'string'),
      status: dialog?.querySelector('[role=status]')?.textContent ?? null,
      leave: button('キャンセル', '閉じる')?.textContent ?? null,
      disabled: [...document.querySelectorAll('[role=dialog] button')]
        // 閉じたままの「まとめて追加」の中は見えない（many-readers.oracle.test.tsx で確かめる）
        .filter((b) => b.matches(':disabled, [aria-disabled=true]') && !b.closest('[hidden]'))
        .map((b) => b.textContent ?? ''),
      agent: applying()?.getAttribute('data-agent-confirm') ?? null,
      returned:
        (move === 'キャンセルする' || move === '反映できた') &&
        focus?.getAttribute('role') === 'radio' &&
        focus.getAttribute('aria-checked') === 'true',
      told: [...told],
      spread,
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
        button('キャンセル')?.focus();
        return button('キャンセル')?.click();
      case '閉じるか開く':
        // 送っている間も効く、キーで閉じる
        return document.querySelector('[role=dialog]') === null
          ? container.querySelector('button')?.click()
          : void document.activeElement?.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
            );
      case '反映を押す':
        applying()?.focus();
        return applying()?.click();
      case '秘密情報で断られる':
        return answer?.reject(secretsFound(sent.length));
      case '届いたか分からない':
        // 変わったかを読み直しても、読めない
        api.getDraft.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        return answer?.reject(new TypeError('Failed to fetch'));
      case '変えられなかった':
        api.getDraft.mockResolvedValueOnce({ ...initial, hasUnpublishedChanges: false });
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
    await act(async () => {
      container.querySelector('button')?.click();
      await vi.advanceTimersByTimeAsync(1000);
    });
    for (const move of moves) {
      await act(async () => {
        act1(move);
        await vi.advanceTimersByTimeAsync(1000);
      });
      seen.push(look(move));
    }
    return seen;
  } finally {
    await act(async () => root.unmount());
    container.remove();
    unwatch();
    vi.useRealTimers();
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

// 誤りを早く見つけられるよう、短いほうを先に調べる
oracleProperty({
  id: 'visibility-dialog',
  owns: ['app/notes/[id]/visibility-control.tsx#VisibilityControl'],
  law: {
    statement:
      '公開範囲のダイアログは、送っている間は閉じない。閉じると選んだものを捨てるが、変えられたか分からなければ残し、そのことを上の行にも出す。確定した公開範囲だけを自動保存に渡す。',
    authority: 'visibility-control.tsx の Status・discard・onOpenChange の注釈',
    limits: '手は 5 つまで。秘密情報と、途中の公開し直しは secret-confirm で調べる。',
  },
  histories: sequences(DIALOG_MOVES, 5),
  label: (moves) => moves.join(' → '),
  driver: async (moves, observe) =>
    observe('画面', await run(moves).catch((error: unknown) => `例外: ${error}`)),
  model: expected,
  check: (_, trace, answer) => differs('画面', 'ダイアログ', trace[0]?.value, answer) ?? pass,
  calibrations: [
    {
      name: '分からないことを、閉じると見えなくする',
      history: {
        enumerated: '公開を選ぶ → 反映を押す → 届いたか分からない → 閉じるか開く → 閉じるか開く',
      },
      law: 'ダイアログ',
      corrupt: (trace: readonly Observation[]) =>
        trace.map((seen) => ({
          ...seen,
          value: (seen.value as Seen[]).map((now) => ({ ...now, failure: null })),
        })),
    },
  ],
});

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
  histories: sequences(MOVES, 5),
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
