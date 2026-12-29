// @vitest-environment jsdom
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { EditorView } from 'codemirror';
import { Activity, act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';

const router = vi.hoisted(() => ({ bfcacheId: '', refresh: () => {}, replace: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => window.location.pathname,
}));
const api = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), getDraft: vi.fn() }));
vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  browserApi: { notes: api, me: { get: async () => ({ id: 'u' }) } },
}));

import { WithMessages } from '../../i18n/testing';
import type { NoteDraft } from '../../lib/api';
import { settleOpenEditors, settlePendingSaves } from '../../lib/pending-saves';
import { newNoteMove } from '../new-note-link';
import { NoteEditor } from './note-editor';

/** 新しいノートの画面を出している間の手 */
type Move = '「書く」を押す' | '前のノートを作って「書く」を押す' | '読み直す' | '書く';
/** 離れたあと、その原稿の画面を見に来る方法 */
type Arrival = '「戻る」' | '「書く」' | 'ログインした別の人が「戻る」';

interface History {
  moves: Move[];
  /** 作成の応答が返るとき */
  answered: '離れている間' | '来たあと';
  /** 離れている間、Next.js が元の画面を隠して残すか、捨てるか */
  screen: '残る' | '捨てられる';
  arrival: Arrival;
}

const histories = (
  [[], ['「書く」を押す'], ['前のノートを作って「書く」を押す'], ['読み直す']] satisfies Move[][]
)
  .flatMap((before: Move[]): Move[][] => [
    [...before, '書く'],
    [...before, '書く', '読み直す'],
  ])
  .flatMap((moves) =>
    (['離れている間', '来たあと'] as const).flatMap((answered) =>
      (['残る', '捨てられる'] as const).flatMap((screen) =>
        (['「戻る」', '「書く」', 'ログインした別の人が「戻る」'] as const).map(
          (arrival): History => ({ moves, answered, screen, arrival }),
        ),
      ),
    ),
  );

const BLANK: NoteDraft = {
  createdByType: 'human',
  id: '',
  title: '',
  tags: [],
  emoji: null,
  aiGenerated: false,
  markdown: '',
  visibility: 'public',
  version: 1,
  publishedRevision: null,
  readers: [],
  coEditors: [],
  editing: null,
  hasUnpublishedChanges: true,
  lastEditedByType: 'human',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: '2026-12-24T10:00:00+09:00',
};
const TYPED = '文';
const isMarked = () => Boolean(window.history.state?.knowledgeNewNote);
let notes = 0;
let opened = 0;

/** 本物の書く画面を、Next.js と同じように履歴を書き換えながら動かす */
async function visit({ moves, answered, screen, arrival }: History) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // jsdom にはない
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Element.prototype.checkVisibility ??= () => false;

  const server = new Map<string, NoteDraft>();
  const store = (note: NoteDraft) => {
    server.set(note.id, note);
    return note;
  };
  const existing = store({ ...BLANK, id: `n-${++notes}`, markdown: '前からあるノート' });
  let answer = () => {};
  const answerable = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let holds = false;
  const createdIds: string[] = [];
  api.create.mockReset().mockImplementation(async ({ body }) => {
    if (holds) await answerable;
    const id = `n-${++notes}`;
    createdIds.push(id);
    return store({ ...BLANK, ...body, id });
  });
  api.update.mockReset().mockImplementation(async ({ params: { id }, body }) => {
    const before = server.get(id) ?? BLANK;
    return store({ ...before, ...body, version: before.version + 1 });
  });
  api.getDraft.mockReset().mockImplementation(async ({ id }) => server.get(id));

  const container = document.createElement('div');
  container.dataset.layout = 'editor';
  document.body.append(container);
  const root = createRoot(container);
  const render = (shown: boolean, userId = 'u', note: NoteDraft | null = null) =>
    act(async () =>
      root.render(
        <WithMessages>
          <Activity mode={shown ? 'visible' : 'hidden'}>
            <NoteEditor note={note} editorMode="source" fileMaxMib={100} userId={userId} />
          </Activity>
        </WithMessages>,
      ),
    );
  // Next.js は、リンクで移るときも読み直すときも、履歴の項目の state を自分のものだけに書き換える（app-router.js の HistoryUpdater）
  const byNext = () => ({ __NA: true });
  const wronglyMarked: string[] = [];
  const checkMark = () => {
    const { pathname } = window.location;
    if (pathname !== '/notes/new' && isMarked()) wronglyMarked.push(pathname);
  };
  const push = (path: string) => {
    checkMark();
    window.history.pushState(byNext(), '', path);
  };
  const open = () => {
    router.bfcacheId = `${++opened}`;
    push('/notes/new');
    return render(true);
  };
  const type = () => act(async () => view()?.dispatch({ changes: { from: 0, insert: TYPED } }));
  /** 印がもう付いているのに、また書いた回数 */
  let rewrites = 0;
  const replaceState = window.history.replaceState.bind(window.history);
  window.history.replaceState = (state, unused, url) => {
    if (isMarked() && state?.knowledgeNewNote === window.history.state.knowledgeNewNote) rewrites++;
    replaceState(state, unused, url);
  };
  const view = () => {
    const element = document.querySelector<HTMLElement>('.cm-editor');
    return element && EditorView.findFromDOM(element);
  };

  try {
    // 前に開いた、印のない原稿も、このタブに残っている
    window.history.replaceState(byNext(), '', `/notes/${existing.id}/edit`);
    router.bfcacheId = `${++opened}`;
    await render(true, 'u', existing);
    await act(async () => root.render(null));
    await open();
    for (const move of moves) {
      if (move === '書く') {
        holds = true;
        await type();
      } else if (move === '読み直す') {
        window.history.replaceState(byNext(), '', '/notes/new');
        await render(true);
      } else if (move === '「書く」を押す') {
        await act(async () => newNoteMove.onLeave());
        // 同じ URL へのリンクは、項目を足さずに置き換える。画面の中身が届くまで、描き直されるとは限らない
        window.history.replaceState(byNext(), '', '/notes/new');
      } else {
        await type();
        await act(async () => settleOpenEditors());
        await act(async () => newNoteMove.onLeave());
        // 作ったノートの画面は、Next.js には新しいノートの画面のままなので、同じ画面で URL だけが変わる
        push('/notes/new');
        await render(true);
      }
    }

    const entry = window.history.state;
    const screenOf = router.bfcacheId;
    push('/me/notes');
    await (screen === '残る' ? render(false) : act(async () => root.render(null)));
    if (answered === '離れている間') await act(async () => answer());

    if (arrival === '「書く」') {
      newNoteMove.onLeave();
      await open();
    } else {
      router.bfcacheId = screenOf;
      checkMark();
      window.history.replaceState(entry, '', '/notes/new');
      await render(true, arrival === '「戻る」' ? 'u' : 'other');
    }
    if (answered === '来たあと') await act(async () => answer());
    checkMark();
    const { pathname } = window.location;
    return {
      画面: {
        本文: view()?.state.doc.toString() ?? null,
        場所: pathname === `/notes/${createdIds.at(-1)}/edit` ? '作ったノート' : pathname,
        作った数: createdIds.length,
      },
      印: { 新しいノートでない履歴に付いた: wronglyMarked, 付いているのに書き直した回数: rewrites },
    };
  } finally {
    answer();
    window.history.replaceState = replaceState;
    await act(async () => root.unmount());
    await act(async () => settlePendingSaves());
    container.remove();
    window.history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
  }
}

const SCREEN = '見に来た画面';
const MARK = '履歴の印';

/** 見たものの一部を間違いに替える */
const change = (name: string, wrong: object) => (trace: readonly Observation[]) =>
  trace.map(({ checkpoint, value }) => ({
    checkpoint,
    value: checkpoint === name ? { ...(value as object), ...wrong } : value,
  }));

oracleProperty({
  id: 'new-note-return',
  owns: [
    'lib/editor-session.ts#markNewNote',
    'lib/editor-session.ts#newNoteAtEntry',
    'app/notes/note-editor.tsx#Editor',
  ],
  law: {
    statement:
      '新しいノートを書き、作成の応答を待たずに離れても、「戻る」ではその履歴で書いた原稿が開く。作り終えてから改めて「書く」を押せば空の原稿、別の人なら前の人の原稿のない画面が開く。ノートは書いた数だけ作る。印は、新しいノートの履歴だけに付け、付いていれば書き直さない（Safari は、短い間に何度も書き換えると断る）。',
    authority: '#257 と、left-editor.test.tsx の「作成の応答を待つ間にほかの画面へ移った」',
    limits:
      '履歴の書き換えは Next.js の HistoryUpdater を写したもので、本物は apps/e2e の notes.spec.ts で確かめる。作成の失敗、題つきの「書く」、ほかの画面での追記は対象外。',
  },
  histories,
  label: ({ moves, answered, screen, arrival }) =>
    `${moves.join('→')}、離れて${arrival}（応答は${answered}、元の画面は${screen}）`,
  driver: async (history, observe) => {
    try {
      const { 画面, 印 } = await visit(history);
      observe(SCREEN, 画面);
      observe(MARK, 印);
    } catch (error) {
      observe(SCREEN, { 例外: String(error) });
    }
  },
  model: ({ moves, answered, arrival }) => {
    const text = TYPED.repeat(moves.filter((move) => move === '書く').length);
    // まだ作れていない原稿は、「書く」で開いた画面でも続きから書ける
    const continues = arrival === '「戻る」' || (arrival === '「書く」' && answered === '来たあと');
    return {
      画面: {
        本文: continues ? text : '',
        場所: continues ? '作ったノート' : '/notes/new',
        作った数: moves.includes('前のノートを作って「書く」を押す') ? 2 : 1,
      },
      印: { 新しいノートでない履歴に付いた: [], 付いているのに書き直した回数: 0 },
    };
  },
  check: (_, trace, expected) => {
    const seen = (name: string) => trace.find(({ checkpoint }) => checkpoint === name)?.value;
    return (
      differs(SCREEN, '戻った原稿', seen(SCREEN), expected.画面) ??
      differs(MARK, '印の付け方', seen(MARK), expected.印) ??
      pass
    );
  },
  calibrations: [
    {
      name: '「戻る」で空の原稿を開く',
      history: { enumerated: 0 },
      law: '戻った原稿',
      corrupt: change(SCREEN, { 本文: '', 場所: '/notes/new' }),
    },
    {
      name: '改めて「書く」を押したのに、前の原稿を開く',
      history: { enumerated: 1 },
      law: '戻った原稿',
      corrupt: change(SCREEN, { 本文: TYPED, 場所: '作ったノート' }),
    },
    {
      name: '打つたびに印を書き直す',
      history: { enumerated: 0 },
      law: '印の付け方',
      corrupt: change(MARK, { 付いているのに書き直した回数: 1 }),
    },
  ],
});
