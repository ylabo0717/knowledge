// @vitest-environment jsdom
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import {
  type AutosaveEvent,
  type AutosaveState,
  initialAutosave,
  type SaveRequest,
  transition,
} from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../../lib/api', () => ({
  browserApi: {
    notes: {
      getDraftRelations: async () => ({ relations: [] }),
      listHiddenRelations: async () => ({ relations: [] }),
    },
  },
}));
/** 探して選ぶところは note-finder.oracle.test.tsx が確かめる。ここでは、決まったノートを選ぶボタンにする */
vi.mock('../note-finder', async (original) => ({
  ...(await original<typeof import('../note-finder')>()),
  NoteFinder: ({
    label,
    placeholder,
    excluded,
    onChoose,
  }: {
    label: string;
    placeholder: string;
    excluded: ReadonlySet<string>;
    onChoose: (note: unknown) => void;
  }) => (
    <button
      type="button"
      onClick={() => onChoose({ id: 'n2', revision: 7, number: 12, title: '相手の題' })}
    >
      {`${label}、${placeholder}、${[...excluded]} を除く`}
    </button>
  ),
}));

import { NoteRelations } from './note-relations';

showPopoversInJsdom();

const KINDS = {
  exception_to: '相手の例外',
  supplements: '相手の補足',
  depends_on: '相手が前提',
  resolves: '相手の対策',
} as const;
type Kind = keyof typeof KINDS;
/** 本文で選んでから開いた文。長いものは、送れる長さまでにする */
const SELECTED = {
  なし: '',
  文: '本文の文',
  行ごと: '本文の文\n',
  長い文: 'あ'.repeat(600),
  絵文字で切れる文: `${'あ'.repeat(499)}😀`,
} as const;
/** 欠けているもの */
const LACKS = ['なし', '相手', '条件', 'このノートの文', '相手のノートの文'] as const;
/** 付けた応答と、そのあとにすること */
const ANSWERS = [
  '付く',
  '断られる',
  '断られて、もう一度送ると付く',
  '断られて、閉じて開き直す',
  '断られて、やめる',
  '送らずに、やめる',
  '応答を待つ間にやめて、断られる',
  '断られて、画面が作り直されたあとに付け始める',
  '画面が作り直されて付け始めてから、断られる',
  '画面が作り直されて付け始めてから、付く',
  '待つ間に書き直してから、付く',
  '分からない',
] as const;
interface Given {
  kind: Kind;
  condition: boolean;
  selected: keyof typeof SELECTED;
  lacks: (typeof LACKS)[number];
  answer: (typeof ANSWERS)[number];
}

const given = (changes: Partial<Given>): Given => ({
  kind: 'supplements',
  condition: false,
  selected: '文',
  lacks: 'なし',
  answer: '付く',
  ...changes,
});
const kinds = Object.keys(KINDS) as Kind[];
const HISTORIES: Given[] = [
  ...kinds.flatMap((kind) =>
    [true, false].map((condition) =>
      given({ kind, condition, lacks: kind === 'exception_to' && !condition ? '条件' : 'なし' }),
    ),
  ),
  ...(['なし', '行ごと', '長い文', '絵文字で切れる文'] as const).map((selected) =>
    given({ selected }),
  ),
  ...(['相手', 'このノートの文', '相手のノートの文'] as const).map((lacks) => given({ lacks })),
  ...ANSWERS.slice(1).map((answer) => given({ answer })),
];

const REFUSED = '根拠の文が見つかりません';
const UNSURE = '関係を付けられたか確認できませんでした。もう一度付けてください。';
const FORM = 'フォーム';
const LIST = '一覧';

/** 画面に見えるもの */
interface Seen {
  shown: typeof FORM | typeof LIST | null;
  /** ダイアログの中と、外の知らせ */
  inside: string | null;
  outside: string | null;
  /** このノートの文の欄 */
  here: string | null;
}

function expected({ kind, condition, selected, lacks, answer }: Given) {
  const first =
    selected === '絵文字で切れる文' ? 'あ'.repeat(499) : SELECTED[selected].trimEnd().slice(0, 500);
  const here = lacks === 'このノートの文' ? '' : first || '写した文';
  const sent =
    lacks === 'なし'
      ? {
          kind,
          condition: condition ? '条件の文' : null,
          source: { evidence: here },
          target: { noteId: 'n2', revision: 7, evidence: '相手の文' },
        }
      : null;
  const form = (inside: string | null): Seen => ({ shown: FORM, inside, outside: null, here });
  const list: Seen = { shown: LIST, inside: null, outside: null, here: null };
  const after: Record<Given['answer'], Seen[]> = {
    付く: [list],
    断られる: [form(REFUSED)],
    '断られて、もう一度送ると付く': [form(REFUSED), list],
    '断られて、閉じて開き直す': [
      { shown: null, inside: null, outside: REFUSED, here: null },
      form(REFUSED),
    ],
    '断られて、やめる': [list],
    '送らずに、やめる': [list],
    '応答を待つ間にやめて、断られる': [list],
    // 前に送った関係が付かなかったことを、書いている間でも知らせる
    '画面が作り直されて付け始めてから、断られる': [
      { shown: FORM, inside: REFUSED, outside: null, here: first },
    ],
    // 付いたのは前に送った関係なので、いまの書きかけは残す
    '画面が作り直されて付け始めてから、付く': [
      { shown: FORM, inside: null, outside: null, here: first },
    ],
    // 付いたのは送ったときの内容なので、そのあとに書いたものは残す
    '待つ間に書き直してから、付く': [
      { shown: FORM, inside: null, outside: null, here: '書き直した文' },
    ],
    // 書きかけはなくなるので、わけは新しく書くフォームに出さない
    '断られて、画面が作り直されたあとに付け始める': [
      { shown: null, inside: null, outside: REFUSED, here: null },
      { ...list, inside: REFUSED },
      { shown: FORM, inside: null, outside: null, here: first },
    ],
    // 保存の失敗として閉じ、確かめたあとに開くと、書いたものが残っている
    分からない: [
      { shown: null, inside: null, outside: null, here: null },
      { shown: null, inside: null, outside: UNSURE, here: null },
      form(UNSURE),
    ],
  };
  const items = [
    'このノートは',
    '当てはまる条件（任意）',
    'このノートの文',
    '相手のノートの文',
    '相手の補足',
    '根拠になる文を貼り付け',
    '根拠になる文を貼り付け',
  ];
  return {
    候補: '相手のノート、ノートを検索、n1 を除く',
    // 押したものが画面から消えても、フォーカスは相手の欄に残る
    開いたときのフォーカス: '相手のノート、ノートを検索、n1 を除く',
    選んだあとのフォーカス: lacks === '相手' ? '相手のノート、ノートを検索、n1 を除く' : '選び直す',
    初めの文: first,
    選ぶ前: ['相手のノート相手のノート、ノートを検索、n1 を除く', ...items],
    選んだあと: [
      lacks === '相手'
        ? '相手のノート相手のノート、ノートを検索、n1 を除く'
        : '相手のノート#12 相手の題選び直す',
      ...items,
    ],
    種類: Object.values(KINDS),
    送った: answer === '送らずに、やめる' ? null : sent,
    相手を選ぶ前に送れる: false,
    // 応答を待つ間は、続けて送らない
    待つ間に送った: null,
    待つ間に送れる: sent === null && lacks !== '相手',
    あと: sent ? after[answer] : [form(null)],
    // 送っても画面を移らない。部品の使い方の誤り（React の警告）も出さない
    画面を移る: false,
    警告: [],
  };
}

async function run({ kind, condition, selected, lacks, answer }: Given) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // 部品のフォーカスの確かめ直しを、次の操作に残さない（note-relations.oracle.test.tsx と同じ）
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] });
  const settle = async (change: () => void) => {
    await act(async () => change());
    await act(async () => void vi.advanceTimersByTime(16));
  };
  const warnings = vi.spyOn(console, 'error').mockImplementation(() => {});
  let leaves = false;
  const onSubmit = (event: Event) => {
    leaves ||= !event.defaultPrevented;
  };
  window.addEventListener('submit', onSubmit);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  let state: AutosaveState = initialAutosave(note(1, '元'));
  let request: SaveRequest | null = null;
  let screen = 0;
  const render = () =>
    root.render(
      <WithMessages>
        <NoteRelations
          key={screen}
          state={state}
          disabled={false}
          fire={fire}
          selectedText={() => SELECTED[selected]}
        />
      </WithMessages>,
    );
  const fire = (event: AutosaveEvent) => {
    const next = transition(state, event);
    state = next.state;
    if (next.save) request = next.save;
    render();
  };
  const dialog = () => document.querySelector<HTMLElement>('[role=dialog]');
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name);
  const press = (name: string) => settle(() => button(name)?.click());
  const field = (name: string) => {
    const label = [...(dialog()?.querySelectorAll('label') ?? [])].find((l) =>
      l.textContent?.startsWith(name),
    );
    return (label?.control ?? null) as HTMLInputElement | HTMLTextAreaElement | null;
  };
  const type = (name: string, text: string) =>
    settle(() => {
      const at = field(name);
      if (at === null) throw new Error(`欄がない: ${name}`);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(at), 'value')?.set?.call(at, text);
      at.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const alertOf = (inside: boolean) =>
    [...document.querySelectorAll('[role=alert]')].find(
      (at) => (dialog()?.contains(at) ?? false) === inside,
    )?.textContent ?? null;
  const seen = (): Seen => ({
    shown: dialog() === null ? null : dialog()?.querySelector('form') ? FORM : LIST,
    inside: dialog() && alertOf(true),
    outside: alertOf(false),
    here: field('このノートの文')?.value ?? null,
  });
  /** フォームの相手の欄、項目名、初めの種類、写し方の案内 */
  const items = () => [
    dialog()?.querySelector('form div:has(> span)')?.textContent,
    ...[...(dialog()?.querySelectorAll('label') ?? [])].map((at) => at.textContent),
    dialog()?.querySelector('[role=combobox]')?.textContent,
    ...[...(dialog()?.querySelectorAll('textarea[placeholder]') ?? [])].map((at) =>
      at.getAttribute('placeholder'),
    ),
  ];
  const taken = () => {
    const asked = request;
    request = null;
    return asked?.kind === 'changeRelations' && 'add' in asked.change ? asked.change.add[0] : null;
  };
  const refuse = () => settle(() => fire({ type: 'relationRefused', message: REFUSED }));
  const attach = () =>
    settle(() =>
      fire({
        type: 'saved',
        current: { ...note(2, '元'), relationIds: ['r1'], relationsChanged: true },
      }),
    );
  const open = () => press('ほかのノートとの関係');
  try {
    await settle(render);
    await open();
    await press('関係を付ける');
    const focused = () => document.activeElement?.textContent ?? null;
    const openedAt = focused();
    const before = items();
    const here = field('このノートの文')?.value;
    const finder = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.endsWith('を除く'),
    );
    const canSend = () =>
      button('付ける')?.matches(':not(:disabled, [aria-disabled=true])') ?? false;
    const sendable = canSend();
    await settle(() => finder?.click());
    if (lacks === '相手') await press('選び直す');
    const chosenAt = focused();
    const chosen = items();
    const select = dialog()?.querySelector<HTMLElement>('[role=combobox]');
    await settle(() => select?.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role=option]')];
    await settle(() => options.find((o) => o.textContent === KINDS[kind])?.click());
    if (condition) await type(kind === 'exception_to' ? '例外' : '当てはまる', '条件の文');
    if (lacks === 'このノートの文') await type('このノートの文', '');
    else if (here === '') await type('このノートの文', '写した文');
    if (lacks !== '相手のノートの文') await type('相手のノートの文', '相手の文');
    request = null;
    await press(answer === '送らずに、やめる' ? 'やめる' : '付ける');
    const sent = taken();
    const waiting = canSend();
    await press('付ける');
    const again = taken();
    const steps: Seen[] = [];
    if (sent === null) steps.push(seen());
    else if (answer.startsWith('画面が作り直されて付け始めてから')) {
      screen += 1;
      await settle(render);
      await open();
      await press('関係を付ける');
      await (answer.endsWith('付く') ? attach() : refuse());
      steps.push(seen());
    } else if (answer === '付く') {
      await attach();
      steps.push(seen());
    } else if (answer === '待つ間に書き直してから、付く') {
      await type('このノートの文', '書き直した文');
      await attach();
      steps.push(seen());
    } else if (answer === '分からない') {
      await settle(() => fire({ type: 'failed', unknown: true, message: '応答なし' }));
      steps.push(seen());
      await settle(() => fire({ type: 'saveNow' }));
      await settle(() => fire({ type: 'saved', current: note(2, '元') }));
      steps.push(seen());
      await open();
      steps.push(seen());
    } else if (answer === '応答を待つ間にやめて、断られる') {
      await press('やめる');
      await refuse();
      steps.push(seen());
    } else if (answer === '断られて、画面が作り直されたあとに付け始める') {
      await refuse();
      screen += 1;
      await settle(render);
      steps.push(seen());
      await open();
      steps.push(seen());
      await press('関係を付ける');
      steps.push(seen());
    } else {
      await refuse();
      if (answer !== '断られて、閉じて開き直す' && answer !== '断られて、やめる')
        steps.push(seen());
      if (answer === '断られて、もう一度送ると付く') {
        await press('付ける');
        await attach();
        steps.push(seen());
      } else if (answer === '断られて、閉じて開き直す') {
        await settle(() =>
          document.activeElement?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
          ),
        );
        steps.push(seen());
        await open();
        steps.push(seen());
      } else if (answer === '断られて、やめる') {
        await press('やめる');
        steps.push(seen());
      }
    }
    return {
      候補: finder?.textContent,
      開いたときのフォーカス: openedAt,
      選んだあとのフォーカス: chosenAt,
      初めの文: here,
      選ぶ前: before,
      選んだあと: chosen,
      種類: options.map((o) => o.textContent),
      送った: sent,
      相手を選ぶ前に送れる: sendable,
      待つ間に送った: again,
      待つ間に送れる: waiting,
      あと: steps,
      画面を移る: leaves,
      警告: warnings.mock.calls.map(([first]) => String(first)),
    };
  } finally {
    await settle(() => root.unmount());
    window.removeEventListener('submit', onSubmit);
    warnings.mockRestore();
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  }
}

type Result = Awaited<ReturnType<typeof run>>;
const corrupt =
  (change: (result: Result) => Partial<Result>) =>
  (trace: readonly Observation[]): Observation[] =>
    trace.map((o) => ({ ...o, value: { ...(o.value as Result), ...change(o.value as Result) } }));
const label = ({ kind, condition, selected, lacks, answer }: Given) =>
  `${kind}、条件${condition ? 'あり' : 'なし'}、選んだ文は${selected}、足りないのは${lacks}、${answer}`;

oracleProperty({
  id: 'relation-form',
  owns: ['app/notes/relation-form.tsx', 'app/notes/note-relations.tsx#NoteRelations'],
  law: {
    statement:
      '付ける関係は、書いた種類・条件・根拠と、選んだ相手の版のとおりに 1 度だけ送る。足りないものがあれば送らない。付くまで、書いたものと付けられなかったわけを残し、付いたら一覧に戻す。',
    authority: 'knowledge の issue #247（書き手が関係を追加でき、例外なら何が対象外かを明示する）',
    limits: '相手の検索は note-finder の検査が確かめる。サーバーの断り方は 1 種類。',
  },
  histories: HISTORIES,
  label,
  model: expected,
  driver: async (input, observe) => {
    let result: unknown;
    try {
      result = await run(input);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('付ける', result);
  },
  check: (_, trace, model) => differs('付ける', '書いた関係', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: '断られたら、書いたものを消す',
      history: { enumerated: label(given({ answer: '断られる' })) },
      law: '書いた関係',
      corrupt: corrupt(({ あと }) => ({ あと: あと.map((step) => ({ ...step, here: '' })) })),
    },
  ],
});
