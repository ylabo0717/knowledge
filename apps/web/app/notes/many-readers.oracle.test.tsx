// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act, useState } from 'react';
import { vi } from 'vitest';
import { withPeople } from '../../lib/audience';
import { click, mounted, named, person } from '../../lib/testing/unreadable-mentions';

const api = vi.hoisted(() => ({ match: vi.fn(), recentReaders: vi.fn(), list: vi.fn() }));
vi.mock('../../lib/api', () => ({
  browserApi: {
    users: { match: api.match, list: api.list },
    me: { recentReaders: api.recentReaders },
  },
}));

import { PeoplePicker } from './people-picker';

/** 入れた文字ごとの、サーバーの答え。kenta は初めから選んである */
const ANSWERS: Record<string, [kind: string, handles: string[]]> = {
  健太: ['one', ['kenta']],
  一平: ['one', ['ippei']],
  佐藤: ['some', ['sato', 'satoko']],
  高橋: ['none', []],
  自分: ['self', []],
};
const NAMES = Object.keys(ANSWERS);
/** 一平のメールアドレス。名前と一緒に入れても、同じ人は 1 回だけ足す */
const MAIL = 'ippei@example.com';
/** 姓かもしれないので、探さずに欄に残す名前 */
const UNSURE = '健太 ';
const TOO_LONG = '長'.repeat(255);
const many = Array.from({ length: 51 }, (_, i) => `reader${i}`);

/** 追加を押したあとに起きること */
type Reply =
  '届く' | '断られる' | '待つ間に健太を外す' | '待つ間に閉じて開く' | '待つ間にもう一度押す';
/** そのあとの手 */
type After =
  | 'なし'
  | '佐藤を選ぶ'
  | '佐藤を消す'
  | '前と同じ人を足す'
  // 姓かもしれない名前が残ったあと
  | 'もう一度追加する'
  | '残りを消す';
interface History {
  names: string[];
  /** names を「、」で並べずに、このとおりに入れる */
  typed?: string;
  reply: Reply;
  after: After;
  recent: 'ある' | '失敗';
}
const subsets = Array.from({ length: 2 ** NAMES.length }, (_, bits) =>
  NAMES.filter((_, i) => bits & (1 << i)),
);
const aftersOf = (names: string[]): After[] =>
  names.includes('佐藤')
    ? ['なし', '佐藤を選ぶ', '佐藤を消す', '前と同じ人を足す']
    : ['なし', '前と同じ人を足す'];
const histories: History[] = [
  ...subsets.flatMap((names) =>
    aftersOf(names).map((after) => ({
      names,
      reply: '届く' as const,
      after,
      recent: 'ある' as const,
    })),
  ),
  ...(
    ['断られる', '待つ間に健太を外す', '待つ間に閉じて開く', '待つ間にもう一度押す'] as const
  ).map((reply) => ({
    names: NAMES.slice(1),
    reply,
    after: 'なし' as const,
    recent: 'ある' as const,
  })),
  { names: [], reply: '届く', after: 'なし', recent: '失敗' },
  { names: many, reply: '届く', after: 'なし', recent: '失敗' },
  { names: ['一平', MAIL], reply: '届く', after: 'なし', recent: '失敗' },
  // 「姓, 名 <アドレス>」。健太は別の人なので、消さずに欄に残す。ip は ippei の姓だと分かる
  ...(['なし', 'もう一度追加する', '残りを消す'] as const).map((after) => ({
    names: [UNSURE, MAIL],
    typed: `健太, 一平 <${MAIL}>`,
    reply: '届く' as const,
    after,
    recent: '失敗' as const,
  })),
  { names: [MAIL], typed: `ip, pei <${MAIL}>`, reply: '届く', after: 'なし', recent: '失敗' },
  { names: ['一平', TOO_LONG], reply: '届く', after: 'なし', recent: '失敗' },
];

const PREVIOUS = '週次の会議kenta、ippei、yui、ほか 1 人';
const ADD = '入力した人を追加';

const expected = ({ names, reply, after, recent }: History) => {
  const failed = reply === '断られる';
  const answerOf = (name: string) =>
    ANSWERS[name] ??
    (name === MAIL ? ['one', ['ippei']] : many.includes(name) ? ['one', [name]] : ['none', []]);
  const chosen = new Set(reply === '待つ間に健太を外す' ? [] : ['kenta']);
  const settled = names.filter((name) => ['one', 'self'].includes(answerOf(name)[0] as string));
  const found = new Set(failed ? [] : settled.flatMap((name) => answerOf(name)[1]));
  for (const handle of found) chosen.add(handle);
  if (after === '佐藤を選ぶ') chosen.add('satoko');
  if (after === '前と同じ人を足す') for (const h of ['kenta', 'ippei', 'yui', 'mei']) chosen.add(h);
  const cleared = after === 'もう一度追加する' || after === '残りを消す';
  const left = (failed ? names : names.filter((name) => !settled.includes(name))).filter(
    (name) => !cleared && (name !== '佐藤' || after === 'なし' || after === '前と同じ人を足す'),
  );
  const missing = left.filter((name) => answerOf(name)[0] === 'none' && name !== UNSURE);
  return {
    選んだ人: [...chosen].toSorted(),
    欄: left.map((name) => name.trim()).join('\n'),
    選ばせる: !failed && left.includes('佐藤') ? ['@sato', '@satoko'] : [],
    知らせ: [
      ...(recent === '失敗'
        ? ['前に公開したノートの指定読者を読み込めませんでした。閉じて、もう一度開いてください。']
        : []),
      ...(failed
        ? ['入力した人を検索できませんでした。通信状況を確認して、もう一度追加してください。']
        : [
            ...(missing.length > 0
              ? [
                  `見つからなかった人: ${missing.join('、')}。入力を直して、もう一度追加してください。`,
                ]
              : []),
            ...(left.includes(UNSURE)
              ? [
                  'まだ追加していない名前: 健太。次に入力したメールアドレスの人の姓かもしれません。別の人なら、もう一度追加してください。',
                ]
              : []),
            ...(names.includes('自分')
              ? ['あなたはこのノートの持ち主なので、追加しなくても読めます。']
              : []),
          ]),
    ],
    // 健太はもう選んである
    足した人数:
      after === 'もう一度追加する' ? '新しく追加した人はいません' : addedText(found, reply),
    // 押したボタンが消えても、キーボードで続けられる
    欄の近くにフォーカス: after === '佐藤を選ぶ' || after === '前と同じ人を足す',
    前と同じ人: recent === 'ある' && after !== '前と同じ人を足す',
    送ったもの:
      names.length === 0
        ? []
        : names.length > 50
          ? [50, 1]
          : [
              names.filter((n) => n !== TOO_LONG && n !== UNSURE).length,
              ...(after === 'もう一度追加する' ? [1] : []),
            ],
  };
};

/** 新しく足した人だけを数える */
function addedText(found: Set<string>, reply: Reply) {
  if (found.size === 0) return '';
  const fresh = [...found].filter((h) => h !== 'kenta' || reply === '待つ間に健太を外す').length;
  return fresh === 0 ? '新しく追加した人はいません' : `${fresh} 人を追加しました`;
}

function Screen() {
  const [people, setPeople] = useState([person('kenta')]);
  return (
    <PeoplePicker
      kind="Readers"
      people={people}
      busy={false}
      onChoose={(chosen, reads) => {
        // 本物と同じく、渡された一覧をもとに足し引きする（前の一覧をもとにすると、間の変更が消える）
        setPeople(withPeople(people, chosen, reads));
        return true;
      }}
    />
  );
}

const field = () => document.querySelector('textarea[rows]') as HTMLTextAreaElement;
const write = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field(),
      text,
    );
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });

async function play({ names, typed, reply, after, recent }: History) {
  api.recentReaders.mockReset().mockImplementation(async () => {
    if (recent === '失敗') throw new Error('つながらない');
    return {
      groups: [
        { id: 'n-1', title: '週次の会議', readers: ['kenta', 'ippei', 'yui', 'mei'].map(person) },
        // 全員をもう選んである
        { id: 'n-2', title: '健太だけ', readers: [person('kenta')] },
      ],
    };
  });
  let arrive = () => {};
  const waiting = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  api.match.mockReset().mockImplementation(async ({ entries }: { entries: string[] }) => {
    await waiting;
    if (reply === '断られる') throw new Error('つながらない');
    return {
      matches: entries.map((entry) => {
        const [kind, handles] = ANSWERS[entry] ?? ['one', [entry === MAIL ? 'ippei' : entry]];
        return { entry, kind, users: handles.map((h) => ({ ...person(h), affiliation: '' })) };
      }),
    };
  });
  await click('まとめて追加');
  await write(typed ?? names.join('、'));
  await click(ADD);
  if (reply === '待つ間に健太を外す') await click('kentaさんを外す');
  if (reply === '待つ間にもう一度押す') await click(ADD);
  if (reply === '待つ間に閉じて開く') {
    await click('まとめて追加');
    await click('まとめて追加');
  }
  await act(async () => arrive());
  if (after === '佐藤を選ぶ') await click('satoko @satoko ');
  if (after === '佐藤を消す') {
    await write(
      field()
        .value.split(/[\n、]/)
        .filter((name) => name !== '佐藤')
        .join('\n'),
    );
  }
  if (after === 'もう一度追加する') await click(ADD);
  if (after === '残りを消す') await write('');
  if (after === '前と同じ人を足す') await click(PREVIOUS);
  const handlesIn = (selector: string) =>
    [...document.querySelectorAll(selector)].map((e) => e.textContent?.match(/@\w+/)?.[0]);
  return {
    選んだ人: handlesIn('ul:first-of-type > li:has(button[aria-label])')
      .map((handle) => handle?.slice(1))
      .toSorted(),
    欄: field().value.split('、').join('\n'),
    選ばせる: handlesIn('fieldset li'),
    知らせ: [...document.querySelectorAll('[role=alert]')].flatMap((alert) =>
      alert.children.length === 0
        ? alert.textContent || []
        : [...alert.children].map((line) => line.textContent),
    ),
    足した人数: [...document.querySelectorAll('[role=status]')].at(-1)?.textContent,
    欄の近くにフォーカス:
      document.activeElement !== document.body &&
      document.activeElement?.contains(field()) === true,
    前と同じ人: named(PREVIOUS) !== undefined,
    送ったもの: api.match.mock.calls.map(([{ entries }]) => entries.length),
  };
}

oracleProperty({
  id: 'many-readers',
  owns: [
    'app/notes/many-readers.tsx#ManyReaders',
    'app/notes/many-readers.tsx#RecentReaders',
    'app/notes/many-readers.tsx#PastedReaders',
    'app/notes/people-picker.tsx#PeoplePicker',
  ],
  law: {
    statement:
      '並べて入れた人のうち、1 人に決まった人を全員足し、決まらない人は欄に残して、選ぶか直せるようにする。探す間にほかの人を外しても、その変更を消さない。検索に失敗したら、入れた文字をすべて残す。前に公開したノートと同じ人は、まだ選んでいない人がいるノートだけを出し、押すと全員を足す。',
    authority: 'issue #550 の完了条件',
    limits:
      '決まる人（すでに選んだ人を含む）・決まらない人・いない人・自分の 32 通りの組み合わせと、51 人、同じ人の名前とメールアドレス、長すぎる文字、姓かもしれない名前。',
  },
  histories,
  label: ({ names, typed, reply, after, recent }) =>
    `${typed !== undefined ? 'カンマとアドレス・' : ''}${names.length > 5 ? `${names.length} 人` : names.map((n) => n.slice(0, 2)).join('・')}、${reply}、${after}、前のノートは${recent}`,
  model: expected,
  driver: async (history, observe) =>
    observe('画面', await mounted(<Screen />, () => play(history))),
  check: (_, trace, wanted) =>
    differs('画面', '決まった人を足し、決まらない人を残す', trace[0]?.value, wanted) ?? pass,
  calibrations: [
    {
      name: '画面が壊れる',
      history: { enumerated: '、届く、なし、前のノートはある' },
      law: '決まった人を足し、決まらない人を残す',
      corrupt: () => [{ checkpoint: '画面', value: null }],
    },
  ],
});
