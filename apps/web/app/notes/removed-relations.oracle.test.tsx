// @vitest-environment jsdom
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { initialAutosave } from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { showPopoversInJsdom } from '../../lib/testing/shown-popovers';

const notes = vi.hoisted(() => ({
  getDraftRelations: vi.fn(),
  listHiddenRelations: vi.fn(),
  hideRelation: vi.fn(),
  showRelation: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../../lib/api', () => ({ browserApi: { notes } }));
// 外すボタンの説明は received-relation.oracle.test.tsx が確かめる
vi.mock('../../components/ui/tooltip', () => ({
  Tooltip: ({ trigger }: { trigger: ReactElement }) => trigger,
}));

import { NoteRelations } from './note-relations';

showPopoversInJsdom();

/** このノートから外してある、ほかのノートが付けた関係と、このノートから見た言い方。r2 は、このノートの根拠の文がなくなっている */
const REMOVED = {
  r1: { kind: 'exception_to', condition: '共有しているとき', title: '打ち消す' },
  r2: { kind: 'supplements', condition: null, title: '履歴を見る' },
} as const;
type Id = keyof typeof REMOVED;
const TEXT: Record<Id, string> = {
  r1: '打ち消す佐藤このノートの例外：共有しているときこのノートの文「r1 の先」相手のノートの文「r1 の根拠」',
  r2: '履歴を見る佐藤このノートの補足このノートの文「r2 の先」この文は公開中のバージョンにありません相手のノートの文「r2 の根拠」元に戻しても、この関係は読者に表示されません',
};
const HEADING = 'このノートから外した関係';
const UNREAD = 'このノートから外した関係を読み込めませんでした。再試行';
const FAILED = '変更できませんでした。通信状況を確認して、もう一度押してください。';

interface Given {
  removed: readonly Id[];
  /** このノートが付けた関係もあり、最後にそれを外して、付いている関係を読み直させる */
  attached: boolean;
  /** 一覧の読み込みが 1 度失敗する */
  fails: boolean;
  /** 押す関係と、応答が届くか */
  moves: readonly { press: Id; arrives: boolean }[];
}

/** 外したと知らせるのは、ここで外したときだけ */
const rowText = (id: Id, hidden: boolean, changed: boolean, failed: boolean) =>
  TEXT[id] +
  (hidden && changed ? 'このノートから外しました。' : '') +
  (hidden ? '元に戻す' : 'このノートから外す') +
  (failed ? FAILED : '');

const HISTORIES: Given[] = ([[], ['r1'], ['r2', 'r1']] satisfies Id[][]).flatMap((removed) =>
  [false, true].flatMap((attached) =>
    [false, true].flatMap((fails) => {
      const once = removed.flatMap((press: Id) =>
        [true, false].map((arrives) => ({ press, arrives })),
      );
      return [[], ...once.map((m) => [m]), ...once.flatMap((m) => once.map((n) => [m, n]))].map(
        (moves) => ({ removed, attached, fails, moves }),
      );
    }),
  ),
);

function expected({ removed, fails, moves }: Given) {
  const hidden = new Set(removed);
  const failures = new Set<Id>();
  const changed = new Set<Id>();
  const list = () =>
    removed.map((id) => rowText(id, hidden.has(id), changed.has(id), failures.has(id)));
  const first = list();
  const sent: string[] = [];
  const steps = moves.map(({ press, arrives }) => {
    const wasHidden = hidden.has(press);
    sent.push(`${press} を${wasHidden ? '戻す' : '外す'}`);
    if (arrives) {
      hidden[wasHidden ? 'delete' : 'add'](press);
      failures.delete(press);
      changed.add(press);
    } else failures.add(press);
    return list();
  });
  return {
    読めないとき: fails ? UNREAD : null,
    見出し: removed.length > 0,
    開いた: first,
    相手: removed.map((id) => `/notes/n-${id}`),
    送った: sent,
    押したあと: steps,
    付けた関係を外したあと: list(),
    付ける間: { フォーム: true, 一覧: [] },
    付けるのをやめて戻ったあと: { フォーム: false, 一覧: list() },
  };
}

async function run({ removed, attached, fails, moves }: Given) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] });
  const settle = async (change: () => void) => {
    await act(async () => change());
    await act(async () => void vi.advanceTimersByTime(16));
  };
  const relationIds = attached ? ['a1'] : [];
  const place = { heading: null, evidence: '文', found: true };
  notes.getDraftRelations.mockReset().mockImplementation(async () => ({
    relations: relationIds.map((id) => ({
      id,
      kind: 'supplements',
      condition: null,
      note: { id: 'n', title: '相手' },
      source: place,
      target: { ...place, revision: 1 },
    })),
  }));
  const hidden = new Set(removed);
  let failing = fails;
  notes.listHiddenRelations.mockReset().mockImplementation(async ({ id }: { id: string }) => {
    if (id !== note(1, '').id) throw new Error(`違うノート ${id}`);
    if (failing) {
      failing = false;
      throw new Error('offline');
    }
    return {
      relations: removed
        .filter((id) => hidden.has(id))
        .map((id) => {
          const { kind, condition, title } = REMOVED[id];
          const author = { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false };
          const source = { heading: null, evidence: `${id} の根拠`, found: true };
          const target = { heading: null, evidence: `${id} の先`, found: id === 'r1' };
          return { id, kind, condition, note: { id: `n-${id}`, title, author }, source, target };
        }),
    };
  });
  const sent: string[] = [];
  let arrives = true;
  const call =
    (name: string, wanted: boolean) =>
    async ({ id, relationId }: { id: string; relationId: Id }) => {
      sent.push(id === note(1, '').id ? `${relationId} を${name}` : `違うノート ${id}`);
      if (!arrives) throw new Error('offline');
      hidden[wanted ? 'add' : 'delete'](relationId);
      return { hidden: wanted };
    };
  notes.hideRelation.mockReset().mockImplementation(call('外す', true));
  notes.showRelation.mockReset().mockImplementation(call('戻す', false));
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    const show = (version: number, relationIds: string[]) =>
      settle(() =>
        root.render(
          <WithMessages>
            <NoteRelations
              state={initialAutosave({ ...note(version, '元'), relationIds })}
              disabled={false}
              fire={() => {}}
              selectedText={() => ''}
            />
          </WithMessages>,
        ),
      );
    await show(1, relationIds);
    await settle(() => host.querySelector('button')?.click());
    const dialog = document.querySelector('[role=dialog]');
    const unread = dialog?.querySelector('[role=alert]')?.textContent ?? null;
    if (fails) {
      await settle(() => dialog?.querySelector<HTMLElement>('[role=alert] button')?.click());
    }
    // フォームの間は、要素を残したままクラスで隠す。jsdom は CSS を当てないので、隠れたものはここで除く
    const rows = () =>
      [...(dialog?.querySelectorAll<HTMLElement>('section li') ?? [])].filter(
        (row) => row.closest('.hidden') === null,
      );
    const list = () => rows().map((row) => row.textContent);
    const first = list();
    const heading = dialog?.querySelector('section')?.getAttribute('aria-labelledby');
    const links = rows().map((row) => row.querySelector('a')?.getAttribute('href'));
    const steps: unknown[] = [];
    for (const move of moves) {
      arrives = move.arrives;
      await settle(() => rows()[removed.indexOf(move.press)]?.querySelector('button')?.click());
      steps.push(list());
    }
    if (attached) await show(2, []);
    const afterRemoval = list();
    const press = (name: string) =>
      settle(() => {
        const button = [...(dialog?.querySelectorAll('button') ?? [])].find(
          ({ textContent }) => textContent === name,
        );
        if (!button) throw new Error(`「${name}」のボタンがない`);
        button.click();
      });
    const shown = () => ({ フォーム: dialog?.querySelector('form') !== null, 一覧: list() });
    await press('関係を付ける');
    const adding = shown();
    await press('やめる');
    return {
      読めないとき: unread,
      見出し: heading ? document.getElementById(heading)?.textContent === HEADING : false,
      開いた: first,
      相手: links,
      送った: sent,
      押したあと: steps,
      付けた関係を外したあと: afterRemoval,
      付ける間: adding,
      付けるのをやめて戻ったあと: shown(),
    };
  } finally {
    await settle(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  }
}

const label = ({ removed, attached, fails, moves }: Given) =>
  [
    `外した ${removed.join('・') || 'なし'}`,
    ...(attached ? ['付けた関係あり'] : []),
    ...(fails ? ['読み込みに失敗'] : []),
    ...moves.map(({ press, arrives }) => `${press} を押して${arrives ? '届く' : '届かない'}`),
  ].join('、');

oracleProperty({
  id: 'removed-relations',
  owns: ['app/notes/note-relations.tsx#HiddenRelations'],
  law: {
    statement:
      '持ち主がこのノートから外した関係は、このノートが付けた関係がなくても編集画面に出て、選んだ 1 件だけを元に戻せる。戻したあとで付けた関係を変えても、関係を付けるフォームに替えて戻っても一覧に残り、また外せる。届かなければ、外したままにして知らせる。',
    authority: 'knowledge の issue #247（相手のノートの持ち主は、自分のノートから外せる）',
    limits: '2 件まで。続けて 2 回まで。外した関係を持ち主にだけ返すことは、中核で確かめる。',
  },
  histories: HISTORIES,
  label,
  model: expected,
  driver: async (given, observe) => {
    try {
      observe('一覧', await run(given));
    } catch (error) {
      observe('一覧', String(error));
    }
  },
  check: (_, trace, model) =>
    differs('一覧', '外した関係を元に戻せる', trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: 'ほかの関係を戻す',
      history: { enumerated: '外した r2・r1、r1 を押して届く' },
      law: '外した関係を元に戻せる',
      corrupt: (trace): Observation[] =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 送った: ['r2 を戻す'] } })),
    },
  ],
});
