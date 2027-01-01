// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { EditorView } from 'codemirror';
import { Activity, act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { type AutosaveEvent, initialAutosave, newAutosave } from '../../lib/autosave';
import { rememberTrashed } from '../../lib/trashed-notes';

const router = vi.hoisted(() => ({ bfcacheId: '', refresh: () => {}, replace: () => {} }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => window.location.pathname,
}));
const preview = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  takeOver: vi.fn(),
  getDraft: vi.fn(),
  trash: vi.fn(),
  publish: vi.fn(),
}));
vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()),
  browserApi: {
    recordUsage: async () => {},
    preview,
    // 公開したノートの印（PublishedActions）
    notes: Object.assign(api, {
      get: async () => ({ status: 'normal', author: { handle: 'me' } }),
    }),
    users: { get: async () => ({ pickedNotes: [] }) },
    me: { get: async () => ({ id: 'u' }) },
  },
}));

import { WithMessages } from '../../i18n/testing';
import type { NoteDraft } from '../../lib/api';
import { openedAutosave } from '../../lib/co-editing';
import { editorSession } from '../../lib/editor-session';
import { settleOpenEditors } from '../../lib/pending-saves';
import { beginSignInCheck, writerSignedIn } from '../../lib/signed-in';
import { newNoteMove } from '../new-note-link';
import { LOOK_INTERVAL_MS } from './being-edited';
import { NoteEditor } from './note-editor';

/** 新しいノートの画面を出している間の手 */
type Move = '「書く」を押す' | '前のノートを作って「書く」を押す' | '読み直す' | '書く';
const BEFORE: Move[][] = [
  [],
  ['「書く」を押す'],
  ['前のノートを作って「書く」を押す'],
  ['読み直す'],
];
const MOVES = BEFORE.flatMap((before): Move[][] => [
  [...before, '書く'],
  [...before, '書く', '読み直す'],
]);
/** 作成の応答が返るとき */
const ANSWERED = ['離れている間', '来たあと'] as const;
/** 離れている間、Next.js が元の画面を隠して残すか、捨てるか */
const SCREENS = ['残る', '捨てられる'] as const;
/** 離れたあと、その原稿の画面を見に来る方法 */
const ARRIVALS = ['「戻る」', '「書く」', 'ログインした別の人が「戻る」'] as const;

const histories = MOVES.flatMap((moves) =>
  ANSWERED.flatMap((answered) =>
    SCREENS.flatMap((screen) => ARRIVALS.map((arrival) => ({ moves, answered, screen, arrival }))),
  ),
);
type History = (typeof histories)[number];

const BLANK: NoteDraft = {
  trashScope: 'a'.repeat(64),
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
  hasUnpublishedAgentEdits: false,
  relationIds: [],
  relationsChanged: false,
  lastEditedByType: 'human',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: '2026-12-24T10:00:00+09:00',
};
const TYPED = '文';
const isMarked = () => Boolean(window.history.state?.knowledgeNewNote);
let notes = 0;
let opened = 0;

function page() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // jsdom にはない
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Element.prototype.checkVisibility ??= () => false;

  const container = document.createElement('div');
  container.dataset.layout = 'editor';
  document.body.append(container);
  const root = createRoot(container);
  const render = (shown: boolean, userId = 'u', note: NoteDraft | null = null) =>
    act(async () => {
      writerSignedIn(userId, true);
      root.render(
        <WithMessages>
          <Activity mode={shown ? 'visible' : 'hidden'}>
            <NoteEditor note={note} editorMode="source" fileMaxMib={100} userId={userId} />
          </Activity>
        </WithMessages>,
      );
    });
  const view = () => {
    const element = document.querySelector<HTMLElement>('.cm-editor');
    return element && EditorView.findFromDOM(element);
  };

  const close = async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      container.remove();
      window.history.replaceState(null, '', '/');
      vi.unstubAllGlobals();
    }
  };
  return { render, view, root, close };
}

/** 本物の書く画面を、Next.js と同じように履歴を書き換えながら動かす */
async function visit({ moves, answered, screen, arrival }: History) {
  const { render, view, root, close } = page();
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
  let missing = 0;
  api.getDraft.mockReset().mockImplementation(async ({ id }) => {
    const draft = server.get(id);
    if (!draft) {
      missing++;
      throw new Error('存在しない下書きを要求した');
    }
    return draft;
  });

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
        // 模擬の作成は即答する。完了通知が来ないときも次の手へ進まず、この履歴の失敗として記録する。
        const saved: boolean[] = [];
        await act(async () => {
          void settleOpenEditors().then(
            (ok) => saved.push(ok),
            () => saved.push(false),
          );
          await nextTurn();
        });
        if (!saved[0]) throw new Error('前の原稿を保存できていません');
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
        存在しない下書きの要求: missing,
      },
      印: { 新しいノートでない履歴に付いた: wronglyMarked, 付いているのに書き直した回数: rewrites },
    };
  } finally {
    answer();
    window.history.replaceState = replaceState;
    await close();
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

/** 模擬APIの応答で進む処理だけを待つ。検査する完了通知そのものを待つと、通知し忘れを判定できない。 */
const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

oracleProperty({
  id: 'editor-save-before-leave',
  owns: ['lib/editor-session.ts#changed', 'lib/editor-session.ts#settle'],
  law: {
    statement:
      '「書く」に移る前に、添付と保存を待ち、通信失敗は一度だけ再試行する。保存できないときは移動を断る。',
    authority: 'pending-saves.ts の settleOpenEditors と editor-session.test.ts の保存待ち',
    limits: '既存原稿1件。送信先は保留できる模擬API。待機中の追記や別タブからの変更は扱わない。',
  },
  histories: ['未送信', '送信中', '添付待ち', '添付失敗'].flatMap((start) =>
    ['成功', '再送成功', '再送失敗'].map((end) => ({ start, end })),
  ),
  label: ({ start, end }) => `${start}・${end}`,
  model: ({ start, end }) => {
    const upload = start === '添付待ち';
    const send = { version: 1, markdown: upload ? '本文と図' : '本文' };
    const pending = { requests: [send], answers: [] };
    const retry = end !== '成功';
    const accepted = end !== '再送失敗' && start !== '添付失敗';
    return [
      upload ? { requests: [], answers: [] } : pending,
      pending,
      ...(retry ? [{ requests: [send, send], answers: [] }] : []),
      { requests: retry ? [send, send] : [send], answers: [accepted] },
    ];
  },
  driver: async ({ start, end }, observe) => {
    const original = { ...BLANK, id: `wait-${++notes}` };
    const requests: unknown[] = [];
    const answers: (boolean | string)[] = [];
    const replies: ((e: AutosaveEvent) => void)[] = [];
    const session = editorSession(
      initialAutosave(original),
      (request) => {
        requests.push(
          request.kind === 'update'
            ? { version: request.version, markdown: request.draft.markdown }
            : request.kind,
        );
        return new Promise((resolve) => replies.push(resolve));
      },
      'u',
    );
    const hide = session.show();
    const record = async () => {
      await nextTurn();
      observe('移動', { requests: [...requests], answers: [...answers] });
    };
    try {
      const write = (markdown: string) =>
        session.fire({ type: 'edited', draft: { ...session.state.draft, markdown } });
      write('本文');
      if (start === '送信中') session.fire({ type: 'save' });
      if (start === '添付待ち') session.setAttachments({ uploading: 1, failed: 0 });
      if (start === '添付失敗') session.setAttachments({ uploading: 0, failed: 1 });
      void settleOpenEditors().then(
        (ok) => answers.push(ok),
        (error) => answers.push(String(error)),
      );
      await record();
      if (start === '添付待ち') {
        write('本文と図');
        session.setAttachments({ uploading: 0, failed: 0 });
      }
      await record();
      const lost = { type: 'failed', message: '通信失敗', unknown: true } as const;
      if (end !== '成功') {
        replies.shift()?.(lost);
        await record();
      }
      replies.shift()?.(
        end === '再送失敗'
          ? lost
          : { type: 'saved', current: { ...original, ...session.state.draft, version: 2 } },
      );
      await record();
    } catch (error) {
      observe('移動', String(error));
    } finally {
      session.discard();
      hide();
    }
  },
  check: (_, trace, expected) =>
    differs(
      '移動',
      '要求と完了通知',
      trace.map((item) => item.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '書き込みを始めずに移る',
      history: { enumerated: '未送信・成功' },
      law: '要求と完了通知',
      corrupt: (trace) =>
        trace.map((item) => ({ ...item, value: { requests: [], answers: [true] } })),
    },
    {
      name: '成功後も待ったままにする',
      history: { enumerated: '送信中・成功' },
      law: '要求と完了通知',
      corrupt: (trace) => [...trace.slice(0, -1), trace[0]!],
    },
  ],
});

// 96 通りの履歴移動の後では、本人確認の変異が制限時間内にここまで届かない。
oracleProperty({
  id: 'draft-account',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      'ログイン中の人が変わると、前の人の原稿とタブの題を隠す。古い本人確認が届いても隠し続け、本人に戻ったら原稿を表示する。',
    authority: 'note-editor.test.tsx の別の人での保存を断られた例と signed-in.ts の本人確認の順番',
    limits: '本人確認の結果は直接渡す。サーバーでのログインと他のタブへの通知は対象外。',
  },
  histories: ['同じ本人', '別の人'] as const,
  label: (who) => who,
  model: (who) => {
    const visible = { 題: '相談', 本文: '非公開の本文', タブ: '相談を編集' };
    return {
      元: visible,
      確認後: who === '同じ本人' ? visible : { 題: null, 本文: null, タブ: 'knowledge' },
      復帰: visible,
    };
  },
  driver: async (who, observe) => {
    const { render, view, close } = page();
    const old = document.title;
    const read = () => ({
      題:
        document.querySelector<HTMLTextAreaElement>('textarea[aria-label="タイトル"]')?.value ??
        null,
      本文: view()?.state.doc.toString() ?? null,
      タブ: document.title,
    });
    try {
      document.title = '相談を編集';
      await render(true, 'u', {
        ...BLANK,
        id: `n-${++notes}`,
        visibility: 'private',
        title: '相談',
        markdown: '非公開の本文',
      });
      const 元 = read();
      const earlier = beginSignInCheck();
      await act(async () => writerSignedIn(who === '同じ本人' ? 'u' : 'other', true));
      await act(async () => writerSignedIn('u', true, earlier));
      const 確認後 = read();
      await act(async () => writerSignedIn('u', true));
      observe('ログイン', { 元, 確認後, 復帰: read() });
    } finally {
      try {
        await close();
      } finally {
        document.title = old;
        writerSignedIn('u', true);
      }
    }
  },
  check: (_, trace, expected) =>
    differs('ログイン', '原稿とタブの題', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '別の人に本文を表示する',
      history: { enumerated: '別の人' },
      law: '原稿とタブの題',
      corrupt: change('ログイン', {
        確認後: { 題: null, 本文: '非公開の本文', タブ: 'knowledge' },
      }),
    },
  ],
});

const member = { id: 'v', handle: 'v', displayName: '花子', disabled: false };
const editorButton = (name: string) =>
  [...document.querySelectorAll('button')].find((button) => button.textContent === name);

const permissions = [
  { role: '持ち主', published: true },
  { role: '持ち主', published: false },
  { role: '共同編集者', published: true },
  { role: '共同編集者', published: false },
  { role: '非公開の持ち主', published: false },
  { role: '非公開の持ち主', published: true },
] as const;

const AI_LABEL = 'AI 生成（自己申告）';
oracleProperty({
  id: 'editor-tools',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '上の行には、保存したノートなら公開の状態・公開範囲・共同編集者・履歴を、一覧の隣ならさらに広げる操作を出し、まだ保存していなければ何も出さない。AI 生成はスイッチで選べ、目安は隣の「?」の説明として読める。',
    authority:
      '編集画面の説明をツールチップに移す依頼と、機能の地図 web-notes.md の web-notes-ai-generated',
    limits: '持ち主の未公開のノート。並びの位置と大きさは E2E と目で確かめる。',
  },
  histories: [
    { stored: false, besideList: false },
    { stored: true, besideList: false },
    { stored: true, besideList: true },
  ] as const,
  label: ({ stored, besideList }) =>
    (stored ? '保存済み' : '新規') + (besideList ? '・一覧の隣' : ''),
  driver: async ({ stored, besideList }, observe) => {
    const { root, close } = page();
    writerSignedIn('u', true);
    // 前の場面の新しいノートを開き直さない
    router.bfcacheId = `${++opened}`;
    // 閉じるときに、切り替えた印を保存する
    api.create
      .mockReset()
      .mockImplementation(async ({ body }) => ({ ...BLANK, ...body, id: `n-${++notes}` }));
    api.update.mockReset().mockImplementation(async ({ params: { id }, body }) => ({
      ...BLANK,
      ...body,
      id,
      version: 2,
    }));
    try {
      await act(async () =>
        root.render(
          <WithMessages>
            <NoteEditor
              note={stored ? { ...BLANK, id: `n-${++notes}`, markdown: '本文' } : null}
              editorMode="source"
              fileMaxMib={100}
              userId="u"
              besideList={besideList}
            />
          </WithMessages>,
        ),
      );
      const toggle = document.querySelector<HTMLElement>('[role=switch]');
      const help = toggle?.closest('label')?.nextElementSibling;
      const 見えるもの = {
        上の行: editorButton('公開設定へ')?.previousElementSibling?.textContent,
        スイッチ: toggle?.closest('label')?.textContent,
        説明の名前: help?.getAttribute('aria-label'),
        説明: document.getElementById(help?.getAttribute('aria-describedby') ?? '')?.textContent,
      };
      await act(async () => toggle?.click());
      observe('画面', { ...見えるもの, 押したあと: toggle?.getAttribute('aria-checked') });
    } finally {
      await close();
    }
  },
  model: ({ stored, besideList }) => ({
    上の行: (stored ? '未公開公開範囲共同編集者: なし履歴' : '') + (besideList ? '広げる' : ''),
    スイッチ: AI_LABEL,
    説明の名前: 'AI 生成の説明',
    説明: 'AI が本文の半分以上を書いたときにオンにします。構成案の作成、翻訳、誤字の修正だけなら不要です。',
    押したあと: 'true',
  }),
  check: (_, trace, expected) =>
    differs('画面', '編集画面の道具', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '説明を出さない',
      history: { enumerated: 0 },
      law: '編集画面の道具',
      corrupt: change('画面', { 説明: undefined }),
    },
  ],
});

oracleProperty({
  id: 'draft-owner-tools',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      'ゴミ箱と共同編集者の管理は持ち主だけに出す。下書きの共有先と自分用の新規作成リンクは共有中の持ち主だけに出す。非公開なら共同編集者を選べず、コメントを追記できるのは公開または確定したノートの持ち主だけ。',
    authority:
      'Issue #349 P05、being-edited.test.tsx の共同編集者と公開先の検査、packages/manual/pages/ja/react.md「コメントをノートの本文に加える」',
    limits: '編集権を待っていない画面の操作。API の認可は別に調べる。',
  },
  histories: permissions,
  label: ({ role, published }) => role + (published ? '・公開済み' : '・未公開'),
  driver: async ({ role, published }, observe) => {
    const { render, close } = page();
    const note: NoteDraft = {
      ...BLANK,
      id: `n-${++notes}`,
      visibility: role === '非公開の持ち主' ? 'private' : 'public',
      publishedRevision: published ? 1 : null,
      coEditors: role === '非公開の持ち主' ? [] : [member],
    };
    try {
      await render(true, role === '共同編集者' ? member.id : 'u', note);
      const notice = document.querySelector('[role="note"]');
      const personal = notice?.querySelector('a');
      observe('操作', {
        共有先: notice?.querySelector('strong')?.textContent,
        自分用: personal?.textContent,
        移動先: personal?.getAttribute('href'),
        題の入力:
          document.querySelector<HTMLTextAreaElement>('textarea[aria-label="タイトル"]')
            ?.readOnly === false,
        ゴミ箱: !!editorButton('ゴミ箱に移す'),
        共同編集: [...document.querySelectorAll('button')].some((e) =>
          e.textContent.includes('共同編集者'),
        ),
        追記: !!editorButton('コメントから追記'),
      });
    } finally {
      await close();
    }
  },
  model: ({ role, published }) => ({
    共有先: role === '持ち主' ? '花子さんと下書きを共有中' : undefined,
    自分用: role === '持ち主' ? '自分用の新しい下書きを書く' : undefined,
    移動先: role === '持ち主' ? '/notes/new' : undefined,
    題の入力: true,
    ゴミ箱: role !== '共同編集者',
    共同編集: role === '持ち主',
    追記: role === '共同編集者' ? false : published,
  }),
  check: (_, trace, expected) => differs('操作', '持ち主の操作', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '共有先を出さない',
      history: { enumerated: '持ち主・未公開' },
      law: '持ち主の操作',
      corrupt: change('操作', { 共有先: undefined }),
    },
    {
      name: '自分用の下書きへのリンクに名前がない',
      history: { enumerated: '持ち主・公開済み' },
      law: '持ち主の操作',
      corrupt: change('操作', { 自分用: '' }),
    },
    {
      name: '共同編集者にゴミ箱を出す',
      history: { enumerated: 2 },
      law: '持ち主の操作',
      corrupt: change('操作', { ゴミ箱: true }),
    },
    {
      name: '未確定の原稿にコメントから追記する操作を出す',
      history: { enumerated: 1 },
      law: '持ち主の操作',
      corrupt: change('操作', { 追記: true }),
    },
  ],
});

oracleProperty({
  id: 'draft-lock',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '他の人が編集している間とゴミ箱への移動中は、題・タグ・本文を変えられない。交代が終わるか移動に失敗したら、表示中の原稿から続けられる。',
    authority: 'being-edited.test.tsx の交代待ち、note-editor.test.tsx のゴミ箱への移動',
    limits: '持ち主が開いた保存済みの原稿。移動の成功と保存競合は含めない。',
  },
  histories: ['別の人が編集する', '移動に失敗する'] as const,
  label: (action) => action,
  driver: async (action, observe) => {
    vi.useFakeTimers();
    const { render, view, close } = page();
    const note = {
      ...BLANK,
      id: `n-${++notes}`,
      markdown: '原文',
      coEditors: action === '別の人が編集する' ? [member] : [],
    };
    const shared = { ...note, version: 2, markdown: '共同編集者の追記' };
    const read = () => ({
      題: document.querySelector<HTMLTextAreaElement>('textarea[aria-label="タイトル"]')?.readOnly,
      タグ: editorButton('タグ')?.matches('[aria-disabled=true]'),
      本文: document.querySelector('.cm-content')?.matches('[contenteditable=false]'),
      原稿: view()?.state.doc.toString(),
    });
    api.update.mockReset();
    api.getDraft.mockReset().mockResolvedValue(note);
    let refuse = () => {};
    api.trash.mockReset().mockImplementation(
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(new TypeError('offline'));
        }),
    );
    try {
      await render(true, 'u', note);
      const before = read();
      if (action === '別の人が編集する') {
        api.getDraft.mockResolvedValue({
          ...shared,
          editing: {
            generation: 3,
            editor: member,
            startedAt: note.updatedAt,
            lastEditedAt: note.updatedAt,
          },
        });
        await act(async () => vi.advanceTimersByTimeAsync(LOOK_INTERVAL_MS));
      } else {
        await act(async () => editorButton('ゴミ箱に移す')?.click());
      }
      const during = read();
      if (action === '別の人が編集する') {
        api.getDraft.mockResolvedValue(shared);
        await act(async () => vi.advanceTimersByTimeAsync(LOOK_INTERVAL_MS));
      } else {
        await act(async () => refuse());
      }
      observe('交代と移動', {
        開始前: before,
        途中: during,
        終了後: read(),
        保存回数: api.update.mock.calls.length,
      });
    } finally {
      try {
        await close();
      } finally {
        vi.useRealTimers();
      }
    }
  },
  model: (action) => {
    const text = action === '別の人が編集する' ? '共同編集者の追記' : '原文';
    const open = { 題: false, タグ: false, 本文: false };
    return {
      開始前: { ...open, 原稿: '原文' },
      途中: { 題: true, タグ: true, 本文: true, 原稿: text },
      終了後: { ...open, 原稿: text },
      保存回数: 0,
    };
  },
  check: (_, trace, expected) =>
    differs('交代と移動', '入力できる欄と原稿', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '移動中も入力できる',
      history: { enumerated: 1 },
      law: '入力できる欄と原稿',
      corrupt: change('交代と移動', {
        途中: { 題: false, タグ: false, 本文: false, 原稿: '原文' },
      }),
    },
  ],
});

oracleProperty({
  id: 'existing-draft-return',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '保存済みの原稿を再表示すると、別画面で保存した最新の本文から続けられる。添付が未送信のまま開き直すとその原稿と未送信の件数も引き継ぐ。前に読み込んだ同じ版や古い版で、手元の公開範囲や本文を巻き戻さない。',
    authority:
      'left-editor.test.tsx の添付を残して開き直す例、autosave.ts の shownAgain、note-editor.tsx の catchUp のコメント（開き直すときは新しい版だけを反映）',
    limits: '本文に未保存の入力はなく、同じ人が別画面で保存した場合。添付の再送は含めない。',
  },
  histories: [
    '隠した画面に戻る',
    '添付を残して開き直す',
    '同じ版の公開範囲を変えて開き直す',
    '別画面で保存して戻る',
  ] as const,
  label: (history) => history,
  model: (history) => ({
    本文: history === '同じ版の公開範囲を変えて開き直す' ? '元の本文' : 'ほかの画面の追記',
    未送信:
      history === '添付を残して開き直す' || history === '同じ版の公開範囲を変えて開き直す' ? 1 : 0,
    取得: history === '隠した画面に戻る' ? 1 : 0,
    ...(history === '同じ版の公開範囲を変えて開き直す' ? { 公開範囲: 'private' } : {}),
  }),
  driver: async (history, observe) => {
    const { render, view, close } = page();
    const before = { ...BLANK, id: `n-${++notes}`, markdown: '元の本文' };
    const after = { ...before, version: 2, markdown: 'ほかの画面の追記' };
    window.history.replaceState(null, '', `/notes/${before.id}/edit`);
    router.bfcacheId = `${++opened}`;
    api.getDraft.mockReset().mockImplementation(async ({ id }) => {
      if (id !== before.id) throw new Error('下書きがない');
      return after;
    });
    let result: unknown;
    const local: NoteDraft =
      history === '別画面で保存して戻る'
        ? after
        : history === '同じ版の公開範囲を変えて開き直す'
          ? { ...before, visibility: 'private' }
          : before;
    const left = editorSession(
      openedAutosave(local, 'u'),
      async () => {
        throw new Error('未編集の原稿を保存した');
      },
      'u',
    );
    try {
      if (history === '隠した画面に戻る' || history === '別画面で保存して戻る') {
        await render(true, 'u', before);
        await render(false, 'u', before);
        // 「広げる」で開いた画面が隠れる前に一覧の横の画面が再表示される。
        const leave = history === '別画面で保存して戻る' ? left.show() : undefined;
        try {
          await render(true, 'u', before);
        } finally {
          leave?.();
        }
      } else {
        const leave = left.show();
        left.setAttachments({ uploading: 0, failed: 1 });
        leave();
        await render(true, 'u', history === '添付を残して開き直す' ? after : before);
      }
      result = {
        本文: view()?.state.doc.toString() ?? null,
        未送信: left.shown ? left.attachments.failed : 0,
        取得: api.getDraft.mock.calls.length,
        ...(history === '同じ版の公開範囲を変えて開き直す' && left.shown
          ? { 公開範囲: left.state.target.visibility }
          : {}),
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      await close();
      left.discard();
    }
    observe('再表示', result);
  },
  check: (_, trace, expected) =>
    differs('再表示', '再取得した本文と引き継ぐ添付・公開範囲', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '以前の本文を表示する',
      history: { enumerated: 0 },
      law: '再取得した本文と引き継ぐ添付・公開範囲',
      corrupt: change('再表示', { 本文: '元の本文' }),
    },
    {
      name: '未送信の添付を失う',
      history: { enumerated: 1 },
      law: '再取得した本文と引き継ぐ添付・公開範囲',
      corrupt: change('再表示', { 未送信: 0 }),
    },
    {
      name: '同じ版で公開範囲を元に戻す',
      history: { enumerated: 2 },
      law: '再取得した本文と引き継ぐ添付・公開範囲',
      corrupt: change('再表示', { 公開範囲: 'public' }),
    },
    {
      name: '隠した画面に戻っても最新版を取得しない',
      history: { enumerated: 0 },
      law: '再取得した本文と引き継ぐ添付・公開範囲',
      corrupt: change('再表示', { 取得: 0 }),
    },
  ],
});

oracleProperty({
  id: 'editor-return-read',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '隠した原稿に戻るとき、読み直した本文と版はその後の入力や保存を上書きしない。次の保存は表示中の原稿の ID と版を使う。',
    authority: 'autosave.ts の shownAgain と left-editor.test.tsx の再表示の例',
    limits: '既存ノート 1 件。保存は成功し、再表示の取得への応答が届く順番を変える。',
  },
  histories: ['入力前', '入力後', '保存後'] as const,
  label: (when) => when,
  model: (when) => {
    const text = when === '入力前' ? '追記済みの続き' : '元の続き';
    const writes = when === '保存後' ? [{ 同じ原稿: true, 版: '"1"', 本文: '元の' }] : [];
    writes.push({ 同じ原稿: true, 版: when === '入力後' ? '"1"' : '"2"', 本文: text });
    return { 読んだ原稿: [true], 本文: text, 保存: writes };
  },
  driver: async (when, observe) => {
    const { render, view, close } = page();
    const id = `n-${++notes}`;
    const before = { ...BLANK, id, markdown: '元' };
    const response = when === '入力前' ? { ...before, markdown: '追記済み', version: 2 } : before;
    let answer = () => {};
    const read = new Promise<NoteDraft>((resolve) => {
      answer = () => resolve(response);
    });
    api.getDraft.mockReset().mockReturnValue(read);
    let version = response.version;
    api.update
      .mockReset()
      .mockImplementation(async ({ body }) => ({ ...before, ...body, version: ++version }));
    const append = (insert: string) =>
      act(async () => {
        const editor = view();
        if (!editor) throw new Error('本文の欄がない');
        editor.dispatch({ changes: { from: editor.state.doc.length, insert } });
      });
    const save = () =>
      act(async () => {
        document.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 's',
            code: 'KeyS',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    let result: unknown;
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', `/notes/${id}/edit`);
      await render(true, 'u', before);
      await render(false, 'u', before);
      await render(true, 'u', before);
      if (when !== '入力前') await append('の');
      if (when === '保存後') await save();
      await act(async () => answer());
      await append(when === '入力前' ? 'の続き' : '続き');
      await save();
      result = {
        読んだ原稿: api.getDraft.mock.calls.map(([request]) => request.id === id),
        本文: view()?.state.doc.toString(),
        保存: api.update.mock.calls.map(([request]) => ({
          同じ原稿: request.params.id === id,
          版: request.headers['if-match'],
          本文: request.body.markdown,
        })),
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      answer();
      try {
        await close();
      } finally {
        vi.useRealTimers();
      }
    }
    observe('読み直し', result);
  },
  check: (_, trace, expected) =>
    differs('読み直し', '追記と保存先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '遅れた下書きで追記を消す',
      history: { enumerated: '入力後' },
      law: '追記と保存先',
      corrupt: change('読み直し', { 本文: '元続き' }),
    },
  ],
});

oracleProperty({
  id: 'pending-note-history',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '作成の応答を待つ間に次の画面を準備しても、既存のノートでは本文と履歴を保ち、作成したノートに戻ればその本文と編集先を表示する。',
    authority: 'editor-session.ts の newNoteAtEntry と autosave.test.ts の editPathOnceCreated',
    limits: '同じタブで非表示の画面を描いた後に作成が完了する。Next.js のページ取得は含めない。',
  },
  histories: ['既存のノートへ移る', '作ったノートに戻る'] as const,
  label: (history) => history,
  model: (history) =>
    history === '既存のノートへ移る'
      ? { 本文: '既存の本文', 作成要求: 1, 編集先: true, 履歴: '一覧から' }
      : { 本文: '作成中', 作成要求: 1, 編集先: true },
  driver: async (history, observe) => {
    const { root, render, view, close } = page();
    const existing = { ...BLANK, id: `n-${++notes}`, markdown: '既存の本文' };
    const created = { ...BLANK, id: `n-${++notes}`, markdown: '作成中' };
    const next = history === '既存のノートへ移る' ? existing : null;
    let answer = () => {};
    const response = new Promise<NoteDraft>((resolve) => {
      answer = () => resolve(created);
    });
    api.create.mockReset().mockReturnValue(response);
    api.getDraft.mockReset().mockResolvedValue(created);
    let result: unknown;
    try {
      window.history.replaceState(null, '', '/notes/new');
      await render(true);
      await act(async () => view()?.dispatch({ changes: { from: 0, insert: '作成中' } }));
      await act(async () => root.render(null));
      await render(false, 'u', next);
      const 作成要求 = api.create.mock.calls.length;
      await act(async () => answer());
      if (next) window.history.pushState({ from: '一覧から' }, '', `/notes/${next.id}/edit`);
      await render(true, 'u', next);
      result = {
        作成要求,
        本文: view()?.state.doc.toString(),
        編集先: window.location.pathname === `/notes/${(next ?? created).id}/edit`,
        ...(next && { 履歴: window.history.state?.from }),
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      answer();
      await close();
    }
    observe('移動後', result);
  },
  check: (_, trace, expected) =>
    differs('移動後', '本文と編集先の履歴', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '新しい原稿の本文を表示する',
      history: { enumerated: '既存のノートへ移る' },
      law: '本文と編集先の履歴',
      corrupt: change('移動後', { 本文: '作成中' }),
    },
  ],
});

oracleProperty({
  id: 'seeded-note-history',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '題かタグを付けて「書く」を開けば、前の未送信の原稿を引き継がない。開いただけでは作成せず、元の URL から移る前には開き直さない。「戻る」で別のノートの URL に来たらその原稿を開き直す。',
    authority:
      'new/page.tsx の題とタグの初期値、note-editor.tsx の「書く」を押した直後と editsOtherNote のコメント',
    limits:
      '同じ利用者の新規作成画面と履歴の切り替え。別の URL に残った履歴の印も与える。Next.js のページ取得は含めない。',
  },
  histories: [false, true].flatMap((title) => [false, true].map((tag) => ({ title, tag }))),
  label: ({ title, tag }) => `題${title ? 'あり' : 'なし'}・タグ${tag ? 'あり' : 'なし'}`,
  model: ({ title, tag }) => ({
    題: title ? '題の指定' : tag ? '' : '前の原稿',
    タグ: tag,
    作成: 0,
    履歴を保持: true,
    移動前: [],
    戻った後: [['/notes/previous/edit']],
  }),
  driver: async ({ title, tag }, observe) => {
    const { root, close } = page();
    writerSignedIn('u', true);
    const previous = editorSession(
      newAutosave('previous', '前の原稿'),
      async () => {
        throw new Error('開いただけで送信した');
      },
      'u',
    );
    const leave = previous.show();
    previous.setAttachments({ uploading: 0, failed: 1 });
    leave();
    api.create.mockReset();
    const replace = vi.spyOn(router, 'replace');
    const render = () =>
      act(async () =>
        root.render(
          <WithMessages>
            <NoteEditor
              note={null}
              title={title ? '題の指定' : ''}
              tag={tag ? 'タグの指定' : undefined}
              userId="u"
              editorMode="source"
              fileMaxMib={100}
            />
          </WithMessages>,
        ),
      );
    let result: unknown;
    try {
      window.history.replaceState(
        { __NA: true, knowledgeNewNote: previous.newNoteMark },
        '',
        '/notes/previous/edit',
      );
      await render();
      const retained = window.history.state?.__NA === true;
      window.history.replaceState(null, '', '/notes/new');
      await render();
      const before = replace.mock.calls.slice();
      const seenTitle = document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="タイトル"]',
      )?.value;
      const hasTag = document.body.textContent?.includes('タグの指定');
      window.history.replaceState(null, '', '/notes/previous/edit');
      await render();
      result = {
        題: seenTitle,
        タグ: hasTag,
        作成: api.create.mock.calls.length,
        履歴を保持: retained,
        移動前: before,
        戻った後: replace.mock.calls.slice(),
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      replace.mockRestore();
      try {
        await close();
      } finally {
        previous.discard();
      }
    }
    observe('初期値と履歴', result);
  },
  check: (_, trace, expected) =>
    differs('初期値と履歴', '原稿の選択', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '題を指定したのに前の原稿を開く',
      history: { enumerated: '題あり・タグなし' },
      law: '原稿の選択',
      corrupt: change('初期値と履歴', { 題: '前の原稿' }),
    },
  ],
});

oracleProperty({
  id: 'created-note-return',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '離れる時に作成できたノートへ戻ると、作った原稿を読み直す。ゴミ箱に移していたら、そのノートの URL を開き直す。',
    authority: 'left-editor.test.tsx の作成の応答を待たずに離れる例とゴミ箱へ移して戻る例',
    limits: '同じタブに残る画面に限る。ゴミ箱からの復元は含めない。',
  },
  histories: ['ほかの画面で保存', 'ゴミ箱へ移す'] as const,
  label: (history) => history,
  model: (history) =>
    history === 'ゴミ箱へ移す'
      ? { 開き直し: [true], 読み直し: [] }
      : { 開き直し: [], 読み直し: [true], 本文: 'ほかの画面の追記' },
  driver: async (history, observe) => {
    const { render, view, close } = page();
    const id = `n-${++notes}`;
    const replace = vi.spyOn(router, 'replace');
    api.create.mockReset().mockImplementation(async ({ body }) => ({ ...BLANK, id, ...body }));
    api.getDraft.mockReset().mockImplementation(async () => {
      if (history === 'ゴミ箱へ移す') throw new Error('移動済み');
      return { ...BLANK, id, markdown: 'ほかの画面の追記', version: 2 };
    });
    let result: unknown;
    try {
      window.history.replaceState(null, '', '/notes/new');
      await render(true);
      await act(async () => view()?.dispatch({ changes: { from: 0, insert: '元の原稿' } }));
      await render(false);
      if (history === 'ゴミ箱へ移す') rememberTrashed(id);
      await render(true);
      result = {
        開き直し: replace.mock.calls.map(([path]: unknown[]) => path === `/notes/${id}/edit`),
        読み直し: api.getDraft.mock.calls.map(([request]) => request.id === id),
        ...(history === 'ゴミ箱へ移す' ? {} : { 本文: view()?.state.doc.toString() }),
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      replace.mockRestore();
      await close();
    }
    observe('作成した原稿', result);
  },
  check: (_, trace, expected) =>
    differs('作成した原稿', '戻るときの取得先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'ゴミ箱へ移したノートを開き直さない',
      history: { enumerated: 'ゴミ箱へ移す' },
      law: '戻るときの取得先',
      corrupt: change('作成した原稿', { 開き直し: [] }),
    },
  ],
});

const pressEditorButton = (name: string) =>
  act(async () => {
    const button = editorButton(name);
    if (!button) throw new Error(name);
    button.click();
  });
oracleProperty({
  id: 'editor-take-over',
  owns: [
    'app/notes/note-editor.tsx#Editor',
    'app/notes/note-editor.tsx#send',
    'app/notes/being-edited.tsx#BeingEditedPanel',
  ],
  law: {
    statement:
      '確認した編集の番号を送り、別の編集に変わっていれば最新の番号で勝手に送り直さない。本人が送り直して成功したら書ける。',
    authority: 'Issue #484',
    limits: '交代または通信失敗の後で、本人がもう一度引き継ぐ。サーバーでの照合は含めない。',
  },
  histories: ['交代', '通信失敗'] as const,
  label: (action) => action,
  model: (action) => [3, 1, action === '交代', action === '交代' ? 4 : 3, true],
  driver: async (action, observe) => {
    vi.useFakeTimers();
    const { render, close } = page();
    const editing = {
      editor: member,
      startedAt: BLANK.updatedAt,
      lastEditedAt: null,
      generation: 3,
    };
    const note = { ...BLANK, id: `n-${++notes}`, markdown: '原文', coEditors: [member], editing };
    const current = { ...note, editing: { ...editing, generation: 4 } };
    api.getDraft.mockReset().mockResolvedValue(note);
    api.takeOver
      .mockReset()
      .mockRejectedValueOnce(
        action === '交代'
          ? new ORPCError('CONFLICT', { defined: true, status: 409, data: { current } })
          : new TypeError('offline'),
      )
      .mockResolvedValue({ ...note, editing: null });
    try {
      await render(true, 'u', note);
      await pressEditorButton('編集を引き継ぐ');
      const count = api.takeOver.mock.calls.length;
      const changed = document.body.textContent.includes('編集を引き継ぎませんでした');
      await pressEditorButton('編集を引き継ぐ');
      const generation = (i: number) => {
        const request = api.takeOver.mock.calls[i]?.[0];
        return request?.params?.id === note.id ? request.body?.sessionGeneration : null;
      };
      const writable =
        document.querySelector<HTMLTextAreaElement>('textarea[aria-label="タイトル"]')?.readOnly ===
        false;
      observe('引き継ぎ', [generation(0), count, changed, generation(1), writable]);
    } catch (e) {
      observe('引き継ぎ', String(e));
    } finally {
      try {
        await close();
      } finally {
        vi.useRealTimers();
      }
    }
  },
  check: (_, trace, expected) =>
    differs('引き継ぎ', '送った番号と案内', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '古い番号で再送する',
      law: '送った番号と案内',
      history: { enumerated: '交代' },
      corrupt: () => [{ checkpoint: '引き継ぎ', value: [3, 1, true, 3, true] }],
    },
  ],
});

const RETRY = '保存の再試行';
const editorAudiences = ['public', 'private'] as const;
oracleProperty({
  id: 'editor-retry',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '保存を断られたときも応答が来ないときも手元の本文をコピーでき、再試行で同じ版へ同じ内容を送る。続け方は隣の「?」の説明として読める。下書きが保存できても公開したとは表示しない。',
    authority: 'note-editor.test.tsx の未保存の表示と request-failure.ts の応答不明の扱い',
    limits:
      '本人が既存の原稿を編集し、最初の保存が失敗して次の保存が通るまで。再試行前の追記は含めない。',
  },
  histories: editorAudiences.flatMap((visibility) =>
    ['通信断', '拒否'].map((reason) => ({ visibility, reason })),
  ),
  label: ({ visibility, reason }) => `${visibility}・${reason}`,
  model: ({ visibility, reason }) => ({
    理由: reason,
    // 保存したことのあるノートなので、二重に作られないことは言わない
    説明: '「再試行」を押すか、続けて入力しても保存し直します。先に閉じる場合は、「手元の原稿をコピー」で内容を控えてください。',
    コピー: ['手順書\n\n本文追記'],
    本文: '本文追記',
    保存: ['未保存', '保存できていません', '保存済み'],
    未反映: visibility === 'public' ? '未公開の変更があります' : '確定していない変更があります',
    更新: Array(2).fill({ 同じ原稿: true, 版: '"1"', 題: '手順書', 本文: '本文追記' }),
  }),
  driver: async ({ visibility, reason }, observe) => {
    vi.useFakeTimers();
    const { render, view, close } = page();
    const note = {
      ...BLANK,
      id: `n-${++notes}`,
      title: '手順書',
      markdown: '本文',
      visibility,
      publishedRevision: 1,
      hasUnpublishedChanges: false,
      relationIds: [],
      relationsChanged: false,
    };
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal('navigator', {
      platform: navigator.platform,
      userAgent: navigator.userAgent,
      clipboard: { writeText },
    });
    api.update
      .mockReset()
      .mockRejectedValueOnce(
        reason === '拒否'
          ? new ORPCError('PAYLOAD_TOO_LARGE', { status: 413 })
          : new Error('offline'),
      )
      .mockResolvedValue({
        ...note,
        version: 2,
        markdown: '本文追記',
        hasUnpublishedChanges: true,
        relationIds: [],
        relationsChanged: false,
      });
    let result: unknown;
    try {
      window.history.replaceState(null, '', `/notes/${note.id}/edit`);
      await render(true, 'u', note);
      const status = () =>
        [...document.querySelectorAll('[role=status]')].find((el) =>
          ['未保存', '保存できていません', '保存済み'].includes(el.textContent),
        )?.textContent;
      await act(async () =>
        view()?.dispatch({ changes: { from: note.markdown.length, insert: '追記' } }),
      );
      const before = status();
      const title = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="タイトル"]');
      await act(async () => {
        title?.focus();
        title?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 's',
            code: 'KeyS',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      const failed = status();
      const alert = document.querySelector('[role=alert]')?.textContent ?? '';
      const help = document
        .querySelector('button[aria-label="保存し直し方の説明"]')
        ?.getAttribute('aria-describedby');
      const guide = document.getElementById(help ?? '')?.textContent;
      await pressEditorButton('手元の原稿をコピー');
      await pressEditorButton('再試行');
      result = {
        理由: alert.includes('本文が大きすぎます')
          ? '拒否'
          : alert.includes('保存できたかどうかを確認できませんでした')
            ? '通信断'
            : null,
        説明: guide,
        コピー: writeText.mock.calls.map(([text]) => text),
        本文: view()?.state.doc.toString(),
        保存: [before, failed, status()],
        未反映: document.body.textContent.match(
          /未公開の変更があります|確定していない変更があります/,
        )?.[0],
        更新: api.update.mock.calls.map(([{ params, headers, body }]) => ({
          同じ原稿: params.id === note.id,
          版: headers['if-match'],
          題: body.title,
          本文: body.markdown,
        })),
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      try {
        await close();
      } finally {
        vi.useRealTimers();
      }
    }
    observe(RETRY, result);
  },
  check: (_, trace, expected) => differs(RETRY, '復旧と原稿', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '保存をやり直すと追記が消える',
      history: { enumerated: 'public・通信断' },
      law: '復旧と原稿',
      corrupt: change(RETRY, { 本文: '' }),
    },
  ],
});

const CONFIRM = '初回の公開';
oracleProperty({
  id: 'editor-confirm',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '公開先に応じて確定の操作を区別し、確認を開くだけでは公開しない。秘密情報を最後まで検査できなければ原稿と確認の両方で警告し、古いタスクのリンクでは一覧への案内を出す。',
    authority:
      'publish-dialog.test.tsx の初回の確定と秘密情報の警告、edit-position.ts のタスクの版照合',
    limits: '本人の未公開ノート。公開先を変更せず、プレビューを取得できない場合の確定前まで。',
  },
  histories: editorAudiences.flatMap((visibility) =>
    [false, true].flatMap((warning) =>
      [false, true].map((stale) => ({ visibility, warning, stale })),
    ),
  ),
  label: ({ visibility, warning, stale }) => `${visibility}・警告${warning}・古い行${stale}`,
  model: ({ visibility, warning, stale }) => ({
    注意: warning,
    再確認: warning,
    確定: (warning ? '確認して' : '') + (visibility === 'private' ? '非公開で確定' : '全員に公開'),
    タスク: stale,
    ...(stale ? {} : { 完了できる行: true }),
    プレビュー失敗: true,
    公開要求: 0,
  }),
  driver: async ({ visibility, warning, stale }, observe) => {
    const { render, close } = page();
    const note = {
      ...BLANK,
      id: `n-${++notes}`,
      visibility,
      title: '手順書',
      markdown: '- [ ] 確認',
      secrets: { findings: [], complete: !warning },
    };
    api.publish.mockReset();
    preview.mockReset().mockRejectedValue(new Error('offline'));
    let result: unknown;
    try {
      window.history.replaceState(null, '', `/notes/${note.id}/edit#task-${stale ? 0 : 1}-1`);
      await render(true, 'u', note);
      const warned = (area: Element | null) =>
        area?.textContent.includes('最後まで確認できませんでした') ?? false;
      const 注意 = warned(document.querySelector('[role=note]'));
      const タスク = !!document.querySelector('[role=alert] a[href="/me/notes/tasks"]');
      const 完了できる行 = !!editorButton('1 行目を完了');
      await pressEditorButton('公開設定へ');
      const dialog = document.querySelector('[role=dialog]');
      result = {
        注意,
        タスク,
        ...(stale ? {} : { 完了できる行 }),
        再確認: warned(dialog),
        確定: [...document.querySelectorAll('[role=dialog] button')]
          .map((button) => button.textContent)
          .filter((text) => /全員に公開$|非公開で確定$/.test(text))
          .join('、'),
        プレビュー失敗: dialog?.textContent.includes('通信状況を確認して'),
        公開要求: api.publish.mock.calls.length,
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      await close();
    }
    observe(CONFIRM, result);
  },
  check: (_, trace, expected) =>
    differs(CONFIRM, '公開前の表示', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '確認時に警告を省く',
      history: { enumerated: 'public・警告true・古い行false' },
      law: '公開前の表示',
      corrupt: change(CONFIRM, { 再確認: false }),
    },
  ],
});

const INTERRUPTION = '離れて戻った原稿';
const interruptions = (['未達', '応答消失'] as const).flatMap((failure) =>
  ([...ANSWERED, '権限変更後'] as const).flatMap((answered) =>
    (['別の人', '403', '404'] as const).map((block) => ({ failure, answered, block })),
  ),
);
oracleProperty({
  id: 'editor-interruption',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '離れるときの保存に応答がなくても、戻ってから別の人に原稿を見せず、アクセスを拒まれても手元の追記を残す。本人の再試行と次の編集で同じノートに一度ずつ反映する。',
    authority:
      '手引き getting-started.md「保存できていません」の入力保持、note-editor.test.tsx の未保存原稿のコピー・別人への非表示、autosave.test.ts の応答消失後の409。403・404も本人の未保存入力として扱う。',
    limits:
      '共同編集者の画面を隠してから再表示する。認可は代役で一時的に拒み、他の書き手による版の更新は含めない。',
  },
  histories: interruptions,
  label: ({ failure, answered, block }) => [failure, answered, block].join('・'),
  model: ({ failure, block }) => ({
    戻った本文: '元追記',
    復旧前の本文: block === '別の人' ? null : '元追記',
    保護中の本文: block === '別の人' ? null : '元追記',
    コピー: block !== '別の人',
    保護中の保存先: failure === '未達' ? [1, '元'] : [2, '元追記'],
    再試行後: [2, '元追記'],
    次の保存後: [3, '元追記続き'],
    同じ原稿と書き手: true,
    拒否された更新: [['"1"', '元追記']],
    離れた時の更新: 1,
    題の入力欄: block !== '別の人',
    更新: [
      ['"1"', '元追記'],
      ['"1"', '元追記'],
      ['"2"', '元追記続き'],
    ],
  }),
  driver: async ({ failure, answered, block }, observe) => {
    vi.useFakeTimers();
    const { render, view, close } = page();
    const note: NoteDraft = {
      ...BLANK,
      id: `n-${++notes}`,
      title: '相談',
      markdown: '元',
      visibility: block === '404' ? 'restricted' : 'public',
      coEditors: [member],
      publishedRevision: 1,
      hasUnpublishedChanges: false,
      relationIds: [],
      relationsChanged: false,
    };
    let saved = note;
    let blocked = false;
    const 拒否された更新: string[][] = [];
    let answer = () => {};
    const pending = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const 更新: string[][] = [];
    api.create.mockReset();
    api.getDraft.mockReset().mockImplementation(async ({ id }) => {
      if (blocked || id !== note.id) throw new Error('読めません');
      return saved;
    });
    api.update.mockReset().mockImplementation(async ({ headers, body }) => {
      if (blocked) {
        拒否された更新.push([headers['if-match'], body.markdown]);
        if (block === '別の人') throw new ORPCError('OTHER_USER', { status: 409 });
        throw new ORPCError(block === '403' ? 'FORBIDDEN' : 'NOT_FOUND', {
          defined: true,
          status: Number(block),
        });
      }
      更新.push([headers['if-match'], body.markdown]);
      if (headers['if-match'] !== `"${saved.version}"`)
        throw new ORPCError('CONFLICT', { defined: true, status: 409, data: { current: saved } });
      const first = 更新.length === 1;
      if (!first || failure === '応答消失')
        saved = {
          ...saved,
          markdown: body.markdown,
          version: saved.version + 1,
          hasUnpublishedChanges: true,
          relationIds: [],
          relationsChanged: false,
        };
      if (first) {
        await pending;
        throw new Error('offline');
      }
      return saved;
    });
    const server = () => [saved.version, saved.markdown];
    const append = (insert: string) =>
      act(async () => {
        const editor = view();
        if (!editor) throw new Error('本文の欄がない');
        editor.dispatch({ changes: { from: editor.state.doc.length, insert } });
      });
    const path = `/notes/${note.id}/edit`;
    const oldTitle = document.title;
    let result: unknown;
    try {
      window.history.replaceState(null, '', path);
      await render(true, member.id, note);
      await append('追記');
      window.history.replaceState(null, '', '/me/notes');
      await render(false, member.id, note);
      const 離れた時の更新 = 更新.length;
      if (answered === '離れている間') await act(async () => answer());
      window.history.replaceState(null, '', path);
      await render(true, member.id, note);
      if (answered === '来たあと') await act(async () => answer());
      const 戻った本文 = view()?.state.doc.toString();
      blocked = true;
      if (block === '別の人') {
        const earlier = beginSignInCheck();
        await act(async () => writerSignedIn('other', true));
        await act(async () => writerSignedIn(member.id, true, earlier));
      }
      if (answered === '権限変更後') await act(async () => answer());
      const 復旧前の本文 = view()?.state.doc.toString() ?? null;
      await act(async () => {
        window.dispatchEvent(new Event('online'));
      });
      const 題の入力欄 = !!document.querySelector('textarea[aria-label="タイトル"]');
      const 保護中の本文 = view()?.state.doc.toString() ?? null;
      const コピー = !!editorButton('手元の原稿をコピー');
      const 保護中の保存先 = server();
      blocked = false;
      if (block === '別の人') await act(async () => writerSignedIn(member.id, true));
      await pressEditorButton('再試行');
      const 再試行後 = server();
      await append('続き');
      await act(async () => vi.advanceTimersByTimeAsync(1500));
      result = {
        拒否された更新,
        離れた時の更新,
        題の入力欄,
        戻った本文,
        復旧前の本文,
        保護中の本文,
        コピー,
        保護中の保存先,
        再試行後,
        次の保存後: server(),
        同じ原稿と書き手:
          !api.create.mock.calls.length &&
          api.update.mock.calls.every(
            ([req, opt]) => req.params.id === note.id && opt.context.writer === member.id,
          ),
        更新,
      };
    } catch (error) {
      result = { 例外: String(error), 更新 };
    } finally {
      answer();
      try {
        await close();
      } finally {
        document.title = oldTitle;
        writerSignedIn('u', true);
        vi.useRealTimers();
      }
    }
    observe(INTERRUPTION, result);
  },
  check: ({ block }, trace, expected) => {
    const compare = (model: typeof expected) =>
      differs(INTERRUPTION, '手元と保存先', trace[0]?.value, model);
    // 別の人に切り替わったときは、送信前に止めても元の書き手で一度拒まれてもよい。
    if (block === '別の人' && !compare({ ...expected, 拒否された更新: [] })) return pass;
    return compare(expected) ?? pass;
  },
  calibrations: [
    {
      name: '別の人に追記が見える',
      history: { enumerated: '未達・権限変更後・別の人' },
      law: '手元と保存先',
      corrupt: change(INTERRUPTION, { 復旧前の本文: '元追記' }),
    },
    {
      name: '別の人の名義で保存を送る',
      history: { enumerated: '未達・来たあと・別の人' },
      law: '手元と保存先',
      corrupt: change(INTERRUPTION, { 同じ原稿と書き手: false }),
    },
    {
      name: '再試行で同じ追記を二度保存する',
      history: { enumerated: '応答消失・来たあと・404' },
      law: '手元と保存先',
      corrupt: change(INTERRUPTION, { 再試行後: [3, '元追記'] }),
    },
  ],
});

const endings = [
  '手を止める',
  'Ctrl+S',
  '非表示',
  '変換を確定',
  '変換中に欄を離れる',
  '変換中に非表示',
] as const;
const titleHistories = endings.flatMap((end) => [false, true].map((started) => ({ started, end })));
const SEND = '新規作成の要求';

async function typeTitle({ started, end }: (typeof titleHistories)[number]) {
  vi.useFakeTimers();
  const { render, close } = page();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const id = `n-${++notes}`;
  let saved = { ...BLANK, id };
  api.create.mockReset().mockImplementation(async ({ body }) => {
    saved = { ...saved, ...body };
    return saved;
  });
  api.update.mockReset().mockImplementation(async ({ body }) => {
    saved = { ...saved, ...body, version: saved.version + 1 };
    return saved;
  });
  api.getDraft.mockReset().mockImplementation(async () => saved);
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  try {
    window.history.replaceState(null, '', '/notes/new');
    await render(true);
    const title = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="タイトル"]');
    if (!title) throw new Error('題の欄がない');
    await act(async () => title.focus());
    const input = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
          title,
          value,
        );
        title.dispatchEvent(new Event('input', { bubbles: true }));
      });
    const dispatch = (event: Event) =>
      act(async () => {
        title.dispatchEvent(event);
      });
    if (started) {
      await input('申');
      await advance(1000);
    } else {
      await advance(10000);
    }
    if (end.startsWith('変換')) {
      await dispatch(new CompositionEvent('compositionstart', { bubbles: true }));
      await input('申請しょ');
      await advance(10000);
    } else {
      await input('申請書');
      await advance(1499);
    }
    const early = api.create.mock.calls.length;
    switch (end) {
      case '手を止める':
        await advance(1);
        break;
      case 'Ctrl+S':
        await dispatch(
          new KeyboardEvent('keydown', {
            key: 's',
            code: 'KeyS',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
        break;
      case '非表示':
      case '変換中に非表示':
        visibility.mockReturnValue('hidden');
        await act(async () => {
          document.dispatchEvent(new Event('visibilitychange'));
        });
        break;
      case '変換を確定':
        await input('申請書');
        await dispatch(new CompositionEvent('compositionend', { bubbles: true }));
        await advance(0);
        break;
      case '変換中に欄を離れる':
        await input('申請書');
        await act(async () => title.blur());
        await advance(0);
        break;
    }
    return {
      早すぎる送信: early,
      作成: api.create.mock.calls.map(([request, options]) => ({
        題: request.body.title,
        鍵あり: Boolean(request.headers['idempotency-key']),
        keepalive: options.context.keepalive,
      })),
      更新: api.update.mock.calls.length,
    };
  } finally {
    try {
      await close();
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  }
}

oracleProperty({
  id: 'new-note-title-save',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '新しいノートは、開いてからの時間にかかわらず最後に題を打ってから 1.5 秒後に保存する。変換中は入力から 10 秒たっても待ち、確定か欄を離れた時点で送る。Ctrl+S や非表示ではすぐに送る。作成の鍵を付けて一度だけ作り、非表示では keepalive を指定する。',
    authority:
      'note-editor.test.tsx の「書いている間の自動保存」と autosave.ts の AUTOSAVE_MAX_WAIT_MS のコメント',
    limits: '短い題の最初の作成要求まで。本文の変換、大きい原稿、通信失敗は含めない。',
  },
  histories: titleHistories,
  label: ({ started, end }) => `${started ? '入力途中' : '開いて10秒後に書き始め'}・${end}`,
  driver: async (history, observe) => {
    let result: unknown;
    try {
      result = await typeTitle(history);
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe(SEND, result);
  },
  model: ({ end }) => ({
    早すぎる送信: 0,
    作成: [
      {
        題: end === '変換中に非表示' ? '申請しょ' : '申請書',
        鍵あり: true,
        keepalive: end === '非表示' || end === '変換中に非表示',
      },
    ],
    更新: 0,
  }),
  check: (_, trace, expected) => differs(SEND, '送る時点と内容', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '変換中に直前の入力を送る',
      history: { enumerated: '入力途中・変換を確定' },
      law: '送る時点と内容',
      corrupt: change(SEND, { 早すぎる送信: 1 }),
    },
  ],
});

oracleProperty({
  id: 'new-note-return',
  owns: [
    'lib/editor-session.ts#markNewNote',
    'lib/editor-session.ts#newNoteAtEntry',
    'app/notes/note-editor.tsx#Editor',
  ],
  law: {
    statement:
      '新しいノートを書き、作成の応答を待たずに離れても、「戻る」ではその履歴で書いた原稿が開く。作り終えてから改めて「書く」を押せば空の原稿、別の人なら前の人の原稿のない画面が開く。ノートは書いた数だけ作り、まだ作られていない下書きを取得しない。印は、新しいノートの履歴だけに付け、付いていれば書き直さない（Safari は、短い間に何度も書き換えると断る）。',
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
        存在しない下書きの要求: 0,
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
      name: '作成の応答を待つ間に存在しない下書きを読もうとする',
      history: { enumerated: '書く、離れて「戻る」（応答は来たあと、元の画面は残る）' },
      law: '戻った原稿',
      corrupt: change(SCREEN, { 存在しない下書きの要求: 1 }),
    },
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

oracleProperty({
  id: 'trash-after-save',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement:
      '移動時は自分の追記が保存された版と、押したときの公開版・ゴミ箱の世代・公開先を組み合わせる。',
    authority: 'Issue #461、追記直後のゴミ箱への移動',
    limits: '持ち主の保存済みの原稿と追記1回。競合の判定はCoreと保存先で確認する。',
  },
  histories: [null, 3].flatMap((revision) => [false, true].map((edit) => ({ revision, edit }))),
  label: ({ revision, edit }) => [revision, edit].join('/'),
  model: ({ revision, edit }) => [`"${edit ? 8 : 7}:${revision ?? 0}:${'a'.repeat(64)}"`],
  driver: async ({ revision, edit }, observe) => {
    vi.useFakeTimers();
    const { render, view, close } = page();
    const note = {
      ...BLANK,
      id: `n-${++notes}`,
      version: 7,
      publishedRevision: revision,
      markdown: '元の内容',
    };
    api.getDraft.mockReset().mockResolvedValue(note);
    api.update.mockReset().mockImplementation(async ({ body }) => ({
      ...note,
      ...body,
      version: 8,
      trashScope: 'b'.repeat(64),
    }));
    api.trash.mockReset().mockRejectedValue(new TypeError('offline'));
    try {
      await render(true, 'u', note);
      if (edit) await act(async () => view()?.dispatch({ changes: { from: 0, insert: '追記' } }));
      await act(async () => editorButton('ゴミ箱に移す')?.click());
      observe(
        '移動',
        api.trash.mock.calls.map(([input]) => input.headers?.['if-match']),
      );
    } finally {
      try {
        await close();
      } finally {
        vi.useRealTimers();
      }
    }
  },
  check: (_, trace, expected) =>
    differs('移動', '下書きと公開版', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '保存前の版で移動する',
      history: { enumerated: '3/true' },
      law: '下書きと公開版',
      corrupt: () => [{ checkpoint: '移動', value: [`"7:3:${'a'.repeat(64)}"`] }],
    },
  ],
});

oracleProperty({
  id: 'trash-during-publish',
  owns: ['app/notes/note-editor.tsx#Editor'],
  law: {
    statement: '自分の公開が保存待ちまたは送信中なら移動できず、完了後は公開した版で移動する。',
    authority: 'Issue #461、公開中に確認を閉じてゴミ箱に移す操作',
    limits: '持ち主の初回公開。移動先での競合はCoreで確かめる。',
  },
  histories: [false, true] as const,
  label: (edit) => (edit ? '保存を待つ' : '保存済み'),
  model: (edit) => [
    ...(edit ? [true] : []),
    true,
    false,
    [`"${edit ? 8 : 7}:1:${'a'.repeat(64)}"`],
  ],
  driver: async (edit, observe) => {
    vi.useFakeTimers();
    const { render, view, close } = page();
    const note = { ...BLANK, id: `n-${++notes}`, version: 7, markdown: '原文' };
    const updated = { ...note, version: 8, markdown: '追記原文' };
    let save = (_note: NoteDraft) => {};
    let publish = (_note: NoteDraft) => {};
    api.getDraft.mockReset().mockResolvedValue(note);
    api.update.mockReset().mockImplementation(
      () =>
        new Promise<NoteDraft>((resolve) => {
          save = resolve;
        }),
    );
    api.publish.mockReset().mockImplementation(
      () =>
        new Promise<NoteDraft>((resolve) => {
          publish = resolve;
        }),
    );
    api.trash.mockReset().mockRejectedValue(new TypeError('offline'));
    preview.mockReset().mockResolvedValue({ html: edit ? '<p>追記原文</p>' : '<p>原文</p>' });
    const blocked = () => editorButton('ゴミ箱に移す')?.matches('[aria-disabled=true],:disabled');
    const result: unknown[] = [];
    try {
      await render(true, 'u', note);
      if (edit) await act(async () => view()?.dispatch({ changes: { from: 0, insert: '追記' } }));
      await pressEditorButton('公開設定へ');
      await pressEditorButton('全員に公開');
      await pressEditorButton('キャンセル');
      if (edit) {
        result.push(blocked());
        await act(async () => save(updated));
      }
      result.push(blocked());
      await act(async () =>
        publish({
          ...(edit ? updated : note),
          publishedRevision: 1,
          hasUnpublishedChanges: false,
          relationIds: [],
          relationsChanged: false,
        }),
      );
      result.push(blocked());
      await pressEditorButton('ゴミ箱に移す');
      result.push(api.trash.mock.calls.map(([input]) => input.headers?.['if-match']));
      observe('公開中の移動', result);
    } finally {
      try {
        await close();
      } finally {
        vi.useRealTimers();
      }
    }
  },
  check: (_, trace, expected) =>
    differs('公開中の移動', '移動の可否と版', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '公開待ちに移動できる',
      history: { enumerated: '保存を待つ' },
      law: '移動の可否と版',
      corrupt: () => [
        { checkpoint: '公開中の移動', value: [false, true, false, [`"8:1:${'a'.repeat(64)}"`]] },
      ],
    },
  ],
});
