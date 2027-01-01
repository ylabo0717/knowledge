import { describe, expect, it } from 'vitest';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import type { NoteDraft } from './api';
import type { Audience } from './audience';
import {
  type AutosaveEvent,
  type AutosaveState,
  autosaveDelay,
  canOpenPublish,
  canPublish,
  confirmationOf,
  confirmLeave,
  type Draft,
  draftText,
  editPathOnceCreated,
  editsOtherNote,
  forkKeepsDraft,
  initialAutosave,
  keptAfter,
  laterPeople,
  logoutStep,
  newAutosave,
  type Publication,
  type PublishTarget,
  publicationLabel,
  publishWaitReason,
  refOf,
  type SaveRequest,
  secretsToConfirm,
  statusLabel,
  targetLabel,
  transition,
  type WaitingAttachments,
  waitingToSave,
  withLaterPeople,
} from './autosave';

/** 当てるイベント。関数なら、そのときの状態から作る（そのとき画面に出ている内容を確かめて公開する、など） */
type Happening = AutosaveEvent | ((state: AutosaveState) => AutosaveEvent);

/** イベントを順に当て、最後の状態と、途中で送ることになった保存の要求を返す */
function run(state: AutosaveState, ...events: Happening[]) {
  const saves: SaveRequest[] = [];
  for (const happening of events) {
    const event = typeof happening === 'function' ? happening(state) : happening;
    const step = transition(state, event);
    state = step.state;
    if (step.save) saves.push(step.save);
  }
  return { state, saves };
}

const publishWords = wordsIn('Publish');

const edited = (
  title: string,
  markdown: string,
  tags: string[] = [],
  emoji: string | null = null,
  aiGenerated = false,
): AutosaveEvent => ({
  type: 'edited',
  draft: { title, tags, emoji, aiGenerated, markdown },
});
const save: AutosaveEvent = { type: 'save' };
const saveNow: AutosaveEvent = { type: 'saveNow' };
/** 開いたノートを最後に保存した時刻 */
const SAVED_AT = '2026-11-27T10:00:00+09:00';
/** バージョン番号 version の保存を、サーバーが受け付けた時刻（版ごとに 1 分ずつ進む） */
const savedAt = (version: number) => `2026-11-27T10:${String(version).padStart(2, '0')}:30+09:00`;
/** 自動保存の成功の応答。サーバーは送った内容をそのまま保存した（原則どおり、同じトランザクションで確定した下書きを返す） */
const saved =
  (version: number, id = 'n1'): Happening =>
  (state) => ({
    type: 'saved',
    current: {
      ...latest(version, '', ''),
      ...(state.status.kind === 'saving' ? state.status.sent : state.draft),
      id,
      lastEditedByType: 'human',
      updatedAt: savedAt(version),
    },
  });
/** 結果を受け取れなかった（通信が切れた・サーバーで問題が起きた）保存や公開 */
const lost: AutosaveEvent = {
  type: 'failed',
  message: '保存できたかを確認できませんでした',
  unknown: true,
};
/** サーバーが断った（届いたが、書いていない）保存や公開 */
const rejected = (message: string): AutosaveEvent => ({ type: 'failed', message, unknown: false });
/** 公開の確認で、そのとき画面に出ている題・タグ・本文と公開先を確かめて、確定を押す */
const publish = (state: AutosaveState): AutosaveEvent => ({
  type: 'publish',
  confirmed: confirmationOf(state),
});
/** 秘密情報の警告を見て、確かめたうえで確定を押す */
const publishConfirmingSecrets = (state: AutosaveState): AutosaveEvent => ({
  type: 'publish',
  confirmed: confirmationOf(state),
  confirmSecrets: true,
});
/** 「最新の内容を読み込む」を押して、いまの下書きを読んだ。渡さなければ、食い違ったときのまま変わっていない */
const loadLatest =
  (current?: NoteDraft): Happening =>
  (state) => {
    if (state.status.kind !== 'conflict') throw new Error('食い違っていない');
    return { type: 'loadLatest', since: state.draft, current: current ?? state.status.current };
  };
const published = (version: number, revision: number): AutosaveEvent => ({
  type: 'published',
  note: {
    trashScope: 'a'.repeat(64),
    createdByType: 'human',
    id: 'n1',
    version,
    visibility: 'public',
    publishedRevision: revision,
    readers: [],
    coEditors: [],
    hasUnpublishedChanges: false,
    hasUnpublishedAgentEdits: false,
    relationIds: [],
    relationsChanged: false,
    acceptsComments: true,
    secrets: { findings: [], complete: true },
    updatedAt: SAVED_AT,
  },
});

/** ほかの画面で保存された、サーバーの最新の下書き */
const latest = (version: number, title: string, markdown: string): NoteDraft => ({
  trashScope: 'a'.repeat(64),
  createdByType: 'human',
  id: 'n1',
  title,
  tags: [],
  emoji: null,
  aiGenerated: false,
  markdown,
  visibility: 'public',
  version,
  publishedRevision: null,
  readers: [],
  coEditors: [],
  editing: null,
  hasUnpublishedChanges: true,
  hasUnpublishedAgentEdits: false,
  relationIds: [],
  relationsChanged: false,
  lastEditedByType: 'agent',
  acceptsComments: true,
  secrets: { findings: [], complete: true },
  updatedAt: '2026-11-27T10:05:00+09:00',
});

/** 作成の応答。サーバーにある、作ったノート（n1）のいまの下書き。人が画面で作ったもの */
const createdAs = (draft: Draft, over: Partial<NoteDraft> = {}): AutosaveEvent => ({
  type: 'created',
  current: {
    ...latest(0, draft.title, draft.markdown),
    tags: draft.tags,
    lastEditedByType: 'human',
    updatedAt: savedAt(0),
    ...over,
  },
});

/** 本文に入るのを待っている添付がない */
const noAttachments = { uploading: 0, failed: 0 };

/** existing() を開いたときの公開先。まだ公開していない、既定の公開範囲（公開）のノート */
const unpublished: PublishTarget = {
  visibility: 'public',
  publishedRevision: null,
  readers: [],
  coEditors: [],
  relationIds: [],
  relationsChanged: false,
};

const existing = () =>
  initialAutosave({
    trashScope: 'a'.repeat(64),
    createdByType: 'human',
    id: 'n1',
    version: 3,
    visibility: 'public',
    publishedRevision: null,
    readers: [],
    coEditors: [],
    hasUnpublishedChanges: true,
    hasUnpublishedAgentEdits: false,
    relationIds: [],
    relationsChanged: false,
    acceptsComments: true,
    secrets: { findings: [], complete: true },
    updatedAt: SAVED_AT,
    title: '題',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '本文',
  });

const finding = {
  ruleId: 'github-pat',
  description: 'GitHub Personal Access Token',
  place: 'body' as const,
  revision: null,
  line: 2,
  excerpt: 'GITHUB_TOKEN=ghp_****',
};
const secretsFound: AutosaveEvent = {
  type: 'secretsFound',
  secrets: { findings: [finding], complete: true },
};

describe('新しいノート', () => {
  it('題も本文も空のうちは作らず、状態も出さない', () => {
    const { state, saves } = run(newAutosave('k1'), edited('', ''), save);

    expect(saves).toEqual([]);
    expect(waitingToSave(state)).toBe(false);
    expect(statusLabel(state)).toBeNull();
  });

  it('書いて消したら作らない', () => {
    const { state, saves } = run(newAutosave('k1'), edited('', 'a'), edited('', ''), save);

    expect(saves).toEqual([]);
    expect(statusLabel(state)).toBeNull();
  });

  it('題を渡して開いたら（未作成のノートへのリンク）、題を入れておくが、開いただけでは作らない。書き始めたらその題で作る', () => {
    const opened = newAutosave('k1', '設計の方針');
    expect(opened.draft).toEqual({
      title: '設計の方針',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '',
    });
    expect(waitingToSave(opened)).toBe(false);
    expect(statusLabel(opened)).toBeNull();
    expect(run(opened, save).saves).toEqual([]);

    const { saves } = run(opened, edited('設計の方針', 'a'), save);
    expect(saves).toEqual([
      {
        kind: 'create',
        key: 'k1',
        draft: { title: '設計の方針', tags: [], emoji: null, aiGenerated: false, markdown: 'a' },
      },
    ]);
  });

  it('タグを渡して開いたら（「自分のひな形を作る」）、開いただけでは作らず、書き始めたらそのタグで作る', () => {
    const opened = newAutosave('k1', '', ['ひな形']);
    const draft = { title: '', tags: ['ひな形'], emoji: null, aiGenerated: false };
    expect(opened.draft).toEqual({ ...draft, markdown: '' });
    expect(run(opened, save).saves).toEqual([]);

    const typed = { type: 'edited', draft: { ...draft, markdown: 'a' } } as const;
    expect(run(opened, typed, save).saves).toEqual([
      { kind: 'create', key: 'k1', draft: { ...draft, markdown: 'a' } },
    ]);
  });

  it('題を渡して開いても、題を消して空にしただけなら作らない（空のノートは作らない）', () => {
    const { state, saves } = run(newAutosave('k1', '設計の方針'), edited('', ''), save);
    expect(saves).toEqual([]);
    expect(waitingToSave(state)).toBe(false);
    expect(statusLabel(state)).toBeNull();
  });

  it('最初の入力で作り、作ったノートのバージョン番号で以後を更新する', () => {
    const typed = run(newAutosave('k1'), edited('', 'a'));
    expect(statusLabel(typed.state)).toBe('unsaved');
    expect(waitingToSave(typed.state)).toBe(true);

    const creating = run(typed.state, save);
    expect(creating.saves).toEqual([
      {
        kind: 'create',
        key: 'k1',
        draft: { title: '', tags: [], emoji: null, aiGenerated: false, markdown: 'a' },
      },
    ]);
    expect(statusLabel(creating.state)).toBe('saving');

    const created = run(
      creating.state,
      createdAs({ title: '', tags: [], emoji: null, aiGenerated: false, markdown: 'a' }),
    );
    expect(statusLabel(created.state)).toBe('saved');
    expect(created.state.lastSavedAt).toBe(savedAt(0));

    const { saves } = run(created.state, edited('', 'ab'), save);
    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 0,
        draft: { title: '', tags: [], emoji: null, aiGenerated: false, markdown: 'ab' },
      },
    ]);
  });
});

describe('作成の結果を受け取れなかったときの送り直し（Idempotency-Key）', () => {
  const C0: Draft = { title: '', tags: [], emoji: null, aiGenerated: false, markdown: '現象' };
  const C1: Draft = {
    title: '',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '現象\n調査結果',
  };
  /** 「現象」の作成を送ったが、応答だけを失った */
  const lostCreate = () => run(newAutosave('k1'), edited('', C0.markdown), save, lost);

  it('応答だけを失った作成は、保存できていないと出し、入力なしの再試行で同じ鍵と同じ内容を送り直す', () => {
    const { state, saves } = lostCreate();
    expect(saves).toEqual([{ kind: 'create', key: 'k1', draft: C0 }]);
    expect(statusLabel(state)).toBe('failed');
    expect(confirmLeave(state, noAttachments)).toBe(true);

    expect(run(state, save).saves).toEqual([{ kind: 'create', key: 'k1', draft: C0 }]);
  });

  it('待つ間の追記は手元に残し、送り直しは初回の内容のまま。作れたら追記を更新で送る（ノートは 1 つ）', () => {
    const appended = run(lostCreate().state, edited('', C1.markdown));
    expect(statusLabel(appended.state)).toBe('unsaved');
    expect(waitingToSave(appended.state)).toBe(true);

    const resent = run(appended.state, save);
    expect(resent.saves).toEqual([{ kind: 'create', key: 'k1', draft: C0 }]);

    // 先に作ったノートの、いまの下書き（初回の内容のまま）が返る
    const confirmed = run(resent.state, createdAs(C0));
    expect(confirmed.saves).toEqual([]);
    expect(confirmed.state.draft).toEqual(C1);
    expect(statusLabel(confirmed.state)).toBe('unsaved');
    expect(waitingToSave(confirmed.state)).toBe(true);

    const { state, saves } = run(confirmed.state, save, saved(1));
    expect(saves).toEqual([{ kind: 'update', id: 'n1', version: 0, draft: C1 }]);
    expect(statusLabel(state)).toBe('saved');
    expect(confirmLeave(state, noAttachments)).toBe(false);
  });

  it('一度結果が分からなくなったら、送り直しをサーバーが断っても（ログインが切れたなど）、次の送り直しも初回の内容にする', () => {
    const { saves } = run(
      lostCreate().state,
      edited('', C1.markdown),
      save,
      rejected('ログインしてください'),
      save,
    );
    expect(saves).toEqual([
      { kind: 'create', key: 'k1', draft: C0 },
      { kind: 'create', key: 'k1', draft: C0 },
    ]);
  });

  it('サーバーが断った作成（作っていないと分かる）のあとは、同じ鍵でいまの内容を送る', () => {
    const { saves } = run(
      newAutosave('k1'),
      edited('', C0.markdown),
      save,
      rejected('ログインしてください'),
      edited('', C1.markdown),
      save,
    );
    expect(saves).toEqual([
      { kind: 'create', key: 'k1', draft: C0 },
      { kind: 'create', key: 'k1', draft: C1 },
    ]);
  });

  it('送り直して返った下書きが初回の内容と違えば（作ったあとにほかの画面で書き換えた）、上書きせずに食い違いとして選ばせる', () => {
    const elsewhere = { markdown: '現象\nAI が足した原因', version: 1 };
    const { state, saves } = run(
      lostCreate().state,
      edited('', C1.markdown),
      save,
      createdAs(C0, elsewhere),
    );
    expect(saves).toEqual([{ kind: 'create', key: 'k1', draft: C0 }]);
    expect(state.status).toMatchObject({ kind: 'conflict', current: { id: 'n1', ...elsewhere } });
    expect(state.draft).toEqual(C1);
    expect(waitingToSave(state)).toBe(false);

    expect(run(state, { type: 'overwrite' }).saves).toEqual([
      { kind: 'update', id: 'n1', version: 1, draft: C1 },
    ]);
  });

  it('送り直しの 409 で選ばせるときも、作ったノートを指す（書く画面の URL をそのノートに移す）', () => {
    const { state } = run(lostCreate().state, save, {
      type: 'conflicted',
      current: latest(1, '', '現象\nAI が足した原因'),
    });
    expect(editPathOnceCreated(state, '/notes/new')).toBe('/notes/n1/edit');
  });

  it('送り直しをサーバーが 409 で断り、作ったあとに書き換えたいまの下書きを添えても、上書きせずに食い違いとして選ばせる', () => {
    const elsewhere = {
      ...latest(1, '', '現象\nAI が足した原因'),
      lastEditedByType: 'agent' as const,
    };
    const { state, saves } = run(lostCreate().state, edited('', C1.markdown), save, {
      type: 'conflicted',
      current: elsewhere,
    });
    expect(saves).toEqual([{ kind: 'create', key: 'k1', draft: C0 }]);
    expect(state.status).toEqual({ kind: 'conflict', current: elsewhere, fork: null });
    expect(state.draft).toEqual(C1);
    expect(waitingToSave(state)).toBe(false);

    expect(run(state, { type: 'overwrite' }).saves).toEqual([
      { kind: 'update', id: 'n1', version: 1, draft: C1 },
    ]);
  });

  it('タグの表記をそろえただけの違い（ＡＰＩ が API になった）は、初回の内容と同じとみなす', () => {
    const { state } = run(
      newAutosave('k1'),
      edited('', '現象', ['ＡＰＩ']),
      save,
      createdAs({ title: '', tags: ['API'], emoji: null, aiGenerated: false, markdown: '現象' }),
    );
    expect(statusLabel(state)).toBe('saved');
  });

  it('作れたか分からないまま全部消しても、作成を送り直して確かめてから、消した内容を保存する', () => {
    const cleared = run(lostCreate().state, edited('', ''));
    expect(statusLabel(cleared.state)).toBe('unsaved');

    const { saves } = run(cleared.state, save, createdAs(C0), save);
    expect(saves).toEqual([
      { kind: 'create', key: 'k1', draft: C0 },
      {
        kind: 'update',
        id: 'n1',
        version: 0,
        draft: { title: '', tags: [], emoji: null, aiGenerated: false, markdown: '' },
      },
    ]);
  });
});

describe('既存のノート', () => {
  it('開いた直後は保存済み', () => {
    expect(statusLabel(existing())).toBe('saved');
    expect(waitingToSave(existing())).toBe(false);
  });

  it('保存すると、返ったバージョン番号で次を送る', () => {
    const { saves } = run(
      existing(),
      edited('題', '本文A'),
      save,
      saved(4),
      edited('題', '本文AB'),
      save,
    );

    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '本文A' },
      },
      {
        kind: 'update',
        id: 'n1',
        version: 4,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '本文AB' },
      },
    ]);
  });

  it('タグだけを変えても未保存になり、題と本文とともに送る。同じ並びに戻せば保存するものはない', () => {
    const typed = run(existing(), edited('題', '本文', ['設計']));
    expect(statusLabel(typed.state)).toBe('unsaved');
    expect(run(typed.state, save).saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: ['設計'], emoji: null, aiGenerated: false, markdown: '本文' },
      },
    ]);
    expect(run(typed.state, edited('題', '本文', []), save).saves).toEqual([]);
  });

  it('タグだけを付けた新しいノートも作る', () => {
    expect(run(newAutosave('k1'), edited('', '', ['設計']), save).saves).toEqual([
      {
        kind: 'create',
        key: 'k1',
        draft: { title: '', tags: ['設計'], emoji: null, aiGenerated: false, markdown: '' },
      },
    ]);
  });

  it('絵文字だけを選んでも未保存になり、題・タグ・本文とともに送る。外せば保存するものはない', () => {
    const chosen = run(existing(), edited('題', '本文', [], '📘'));
    expect(statusLabel(chosen.state)).toBe('unsaved');
    expect(run(chosen.state, save).saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: '📘', aiGenerated: false, markdown: '本文' },
      },
    ]);
    expect(run(chosen.state, edited('題', '本文'), save).saves).toEqual([]);
  });

  it('絵文字だけを選んだ新しいノートも作る', () => {
    expect(run(newAutosave('k1'), edited('', '', [], '📘'), save).saves).toEqual([
      {
        kind: 'create',
        key: 'k1',
        draft: { title: '', tags: [], emoji: '📘', aiGenerated: false, markdown: '' },
      },
    ]);
  });

  it('AI 生成の印だけを付けても未保存になり、題・タグ・本文とともに送る。外せば保存するものはない', () => {
    const marked = run(existing(), edited('題', '本文', [], null, true));
    expect(statusLabel(marked.state)).toBe('unsaved');
    expect(run(marked.state, save).saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: true, markdown: '本文' },
      },
    ]);
    expect(run(marked.state, edited('題', '本文'), save).saves).toEqual([]);
  });

  it('AI 生成の印だけを付けた新しいノートも作る', () => {
    expect(run(newAutosave('k1'), edited('', '', [], null, true), save).saves).toEqual([
      {
        kind: 'create',
        key: 'k1',
        draft: { title: '', tags: [], emoji: null, aiGenerated: true, markdown: '' },
      },
    ]);
  });

  it('保存の応答の AI 生成の印が送った値と違えば、保存済みにせず、どちらを残すかを選ばせる', () => {
    const { state } = run(existing(), edited('題', '本文', [], null, true), save, {
      type: 'saved',
      current: latest(4, '題', '本文'),
    });
    expect(state.status).toMatchObject({ kind: 'conflict', current: { aiGenerated: false } });
    expect(state.draft.aiGenerated).toBe(true);
  });

  it('保存中は次を送らず、保存中の入力は返ってから入力が止まるのを待って送り直す', () => {
    const during = run(existing(), edited('題', 'A'), save, edited('題', 'AB'));
    expect(during.saves).toHaveLength(1);
    expect(statusLabel(during.state)).toBe('saving');

    const returned = run(during.state, saved(4));
    expect(statusLabel(returned.state)).toBe('unsaved');
    expect(waitingToSave(returned.state)).toBe(true);

    const { saves } = run(returned.state, save);
    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 4,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'AB' },
      },
    ]);
  });

  it('保存中にページを離れる（save）と、返ったらすぐ残りの入力を送る', () => {
    const during = run(existing(), edited('題', 'A'), save, edited('題', 'AB'), save);
    expect(during.saves).toHaveLength(1);

    const { state, saves } = run(during.state, saved(4));
    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 4,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'AB' },
      },
    ]);
    expect(statusLabel(state)).toBe('saving');
  });

  it('ページを離れて送った残りの入力が返ったあとは、次の入力を止まるまで待ってから送る（離れる印は 1 往復で消える）', () => {
    const { state, saves } = run(
      existing(),
      edited('題', 'A'),
      save,
      edited('題', 'AB'),
      save,
      saved(4),
      edited('題', 'ABC'),
      saved(5),
    );

    expect(saves).toHaveLength(2);
    expect(waitingToSave(state)).toBe(true);
  });

  it('Ctrl+S（saveNow）はすぐ保存する。送っている間に押しても、ページを離れたとは扱わない', () => {
    const during = run(existing(), edited('題', 'A'), saveNow);
    expect(during.saves).toHaveLength(1);

    const { state, saves } = run(during.state, edited('題', 'AB'), saveNow, saved(4));
    expect(saves).toEqual([]);
    expect(waitingToSave(state)).toBe(true);
  });

  it('公開を送っている間に Ctrl+S を押しても、結果が分からなければ公開できたかを自動で確かめる', () => {
    const { saves } = run(existing(), publish, saveNow, lost);
    expect(saves.map((sent) => sent.kind)).toEqual(['publish', 'check']);
  });

  it('公開中に画面を隠しても追記がなければ、応答を失った公開を確かめる', () => {
    const { saves } = run(existing(), publish, { type: 'hidden' }, lost);
    expect(saves.map((sent) => sent.kind)).toEqual(['publish', 'check']);
  });

  it('公開中に追記して画面を隠したら、応答を失っても追記を先に保存する', () => {
    const { saves } = run(existing(), publish, edited('題', '追記'), { type: 'hidden' }, lost);
    expect(saves.map((sent) => sent.kind)).toEqual(['publish', 'update']);
  });

  it('保存中にページを離れても、残りの入力がなければ返ったあとは送らない', () => {
    const { state, saves } = run(existing(), edited('題', 'A'), save, save, saved(4));

    expect(saves).toHaveLength(1);
    expect(statusLabel(state)).toBe('saved');
  });

  it('保存中に送った内容へ戻したら、返ったあとは保存済み', () => {
    const { state } = run(
      existing(),
      edited('題', 'A'),
      save,
      edited('題', 'AB'),
      edited('題', 'A'),
      saved(4),
    );

    expect(statusLabel(state)).toBe('saved');
    expect(waitingToSave(state)).toBe(false);
  });

  it('保存済みの内容に戻したら、送らずに保存済みになる', () => {
    const { state, saves } = run(existing(), edited('題', '本文x'), edited('題', '本文'), save);

    expect(saves).toEqual([]);
    expect(statusLabel(state)).toBe('saved');
  });
});

describe('自動保存の成功の応答が、送った内容と違うとき', () => {
  it('保存済みにせず手元の原稿を残し、食い違いと同じく選ばせる', () => {
    const other = latest(4, '題', '別の画面の本文');
    const { state, saves } = run(
      existing(),
      edited('題', '画面の本文'),
      save,
      { type: 'saved', current: other },
      edited('題', '画面の本文2'),
      save,
    );
    expect(saves).toHaveLength(1);
    expect(state.status).toEqual({ kind: 'conflict', current: other, fork: null });
    expect(state.draft).toEqual({
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '画面の本文2',
    });
    expect(statusLabel(state)).toBe('stopped');
    expect(confirmLeave(state, noAttachments)).toBe(true);
  });

  it('タグの表記をそろえただけの違いは、送った内容と同じとみなす', () => {
    const { state } = run(existing(), edited('題', '本文', ['ＡＰＩ']), save, {
      type: 'saved',
      current: { ...latest(4, '題', '本文'), tags: ['API'] },
    });
    expect(statusLabel(state)).toBe('saved');
  });

  it('同じタグの表記だけを直しても未保存になり、直した表記が返るまで保存済みにしない', () => {
    const tagged = (tags: string[]) => ({ ...latest(4, '題', '本文'), tags });
    const { state, saves } = run(
      initialAutosave(tagged(['llm'])),
      edited('題', '本文', ['LLM']),
      save,
    );
    expect(saves).toMatchObject([{ kind: 'update', draft: { tags: ['LLM'] } }]);
    expect(statusLabel(run(state, { type: 'saved', current: tagged(['LLM']) }).state)).toBe(
      'saved',
    );
    expect(statusLabel(run(state, { type: 'saved', current: tagged(['llm']) }).state)).not.toBe(
      'saved',
    );
  });
});

describe('ほかの画面での更新との食い違い（409）', () => {
  const conflicted = () =>
    run(existing(), edited('題', '画面の本文'), save, {
      type: 'conflicted',
      current: latest(7, '別の題', '別の画面の本文'),
    }).state;

  it('自動保存を止め、入力は画面に残す', () => {
    const { state, saves } = run(conflicted(), edited('題', '画面の本文2'), save);

    expect(saves).toEqual([]);
    expect(waitingToSave(state)).toBe(false);
    expect(statusLabel(state)).toBe('stopped');
    expect(state.draft).toEqual({
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '画面の本文2',
    });
    expect(state.status).toMatchObject({ kind: 'conflict', current: { version: 7 } });
  });

  it('「この画面の内容で上書きする」で、最新のバージョン番号を付けて画面の内容をすぐ送る', () => {
    const overwriting = run(conflicted(), { type: 'overwrite' });
    expect(overwriting.saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 7,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '画面の本文' },
      },
    ]);
    expect(statusLabel(overwriting.state)).toBe('saving');

    expect(statusLabel(run(overwriting.state, saved(8)).state)).toBe('saved');
  });

  it('ほかの画面で初めて公開した最新を読み込むと、公開先は確かめ直すまで変わらないので、公開済みだと印で伝える', () => {
    const current = { ...latest(5, '題', 'B'), publishedRevision: 1, hasUnpublishedChanges: false };
    const { state } = run(conflicted(), loadLatest(current));
    expect(state.target.publishedRevision).toBeNull();
    expect(publicationLabel(state)).toBe('published');
  });

  it('「最新の内容を読み込む」で、画面を最新の内容にし、そのバージョン番号で続ける', () => {
    const loaded = run(conflicted(), loadLatest());
    expect(loaded.saves).toEqual([]);
    expect(loaded.state.draft).toEqual({
      title: '別の題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '別の画面の本文',
    });
    expect(statusLabel(loaded.state)).toBe('saved');

    const { saves } = run(loaded.state, edited('別の題', '続き'), save);
    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 7,
        draft: { title: '別の題', tags: [], emoji: null, aiGenerated: false, markdown: '続き' },
      },
    ]);
  });

  it('食い違ったあとにほかの画面がさらに書いていたら、押したときに読んだ内容を入れ、そのバージョン番号で続ける', () => {
    const newest = latest(9, '別の題', '別の画面の本文\nさらに書いた');
    const loaded = run(conflicted(), loadLatest(newest));
    expect(loaded.state.draft.markdown).toBe('別の画面の本文\nさらに書いた');
    expect(statusLabel(loaded.state)).toBe('saved');
    expect(run(loaded.state, edited('別の題', '続き'), save).saves).toMatchObject([
      { kind: 'update', version: 9 },
    ]);
  });

  it('最新の内容を読んでいる間に書き足していたら、消さずに、読んだ内容との差を出してもう一度選ばせる', () => {
    const state = conflicted();
    const newest = latest(9, '別の題', 'さらに書いた');
    const typed = run(state, edited('題', '画面の本文\n書き足した'), {
      type: 'loadLatest',
      since: state.draft,
      current: newest,
    });
    expect(typed.state.draft.markdown).toBe('画面の本文\n書き足した');
    expect(typed.state.status).toMatchObject({ kind: 'conflict', current: { version: 9 } });
  });
});

describe('改行をそろえる前に保存した下書き（CRLF）', () => {
  /** API は受け取った本文の改行を LF にそろえて保存し、その下書きを返す */
  const CRLF = '一行目\r\n二行目\r三行目';
  const LF = '一行目\n二行目\n三行目';
  const stored = (version: number, title: string) => latest(version, title, CRLF);
  const retitled = (state: AutosaveState): AutosaveEvent => ({
    type: 'edited',
    draft: { ...state.draft, title: '新しい題' },
  });

  it('題だけを変えて保存しても、LF にそろえて返った自分の保存と食い違わない', () => {
    const { state, saves } = run(initialAutosave(stored(3, '題')), retitled, save, {
      type: 'saved',
      current: latest(4, '新しい題', LF),
    });
    expect(saves).toMatchObject([{ kind: 'update', draft: { markdown: LF } }]);
    expect(statusLabel(state)).toBe('saved');
  });

  it('開いただけでは、改行をそろえるための保存をしない', () => {
    expect(run(initialAutosave(stored(3, '題')), save).saves).toEqual([]);
  });

  it('食い違って返った最新が CRLF でも、自分の保存なら保存できたとし、上書きも読み込みも食い違いに戻らない', () => {
    const lostSave = run(initialAutosave(stored(3, '題')), retitled, save, lost, save).state;
    expect(
      statusLabel(run(lostSave, { type: 'conflicted', current: stored(4, '新しい題') }).state),
    ).toBe('saved');

    const conflict: AutosaveEvent = { type: 'conflicted', current: stored(7, '別の題') };
    const conflicted = run(existing(), edited('題', LF), save, conflict).state;
    const overwritten = run(conflicted, { type: 'overwrite' }, saved(8));
    expect(statusLabel(overwritten.state)).toBe('saved');
    const loaded = run(conflicted, loadLatest(), retitled, save);
    expect(loaded.saves).toMatchObject([{ kind: 'update', version: 7, draft: { markdown: LF } }]);
  });
});

describe('残しておいた画面が戻る・進むでまた出たとき（shownAgain）', () => {
  const opened = () => initialAutosave(latest(3, '題', '本文'));
  const shownAgain =
    (current: NoteDraft, since?: AutosaveState['note']): Happening =>
    (state) => ({ type: 'shownAgain', since: since ?? state.note, current });
  const newer = { ...latest(5, '題', '広げて書いた本文'), publishedRevision: 1 };

  it('未保存の入力がなければ、ほかの画面で進んだ下書きと公開先に合わせ、そのバージョン番号で保存を続ける', () => {
    const shown = run(opened(), shownAgain(newer));
    expect(shown.saves).toEqual([]);
    expect(shown.state).toEqual(initialAutosave(newer));
    expect(run(shown.state, edited('題', '続き'), save).saves).toMatchObject([
      { kind: 'update', version: 5 },
    ]);
  });

  it('未保存の入力があるか保存を送っている途中なら、入力を残して何も変えない', () => {
    const typed = run(opened(), edited('題', '打ちかけ')).state;
    const saving = run(typed, save).state;
    for (const state of [typed, saving]) {
      expect(run(state, shownAgain(newer)).state).toEqual(state);
    }
  });

  it('公開に失敗したままでも合わせ、失敗は出しておく。公開できたか分からない間は合わせない', () => {
    const refused = run(opened(), publish, { type: 'failed', message: '失敗', unknown: false });
    expect(run(refused.state, shownAgain(newer)).state).toEqual({
      ...initialAutosave(newer),
      publishTrouble: refused.state.publishTrouble,
    });
    const unknown = run(opened(), publish, { type: 'failed', message: '失敗', unknown: true });
    expect(run(unknown.state, shownAgain(newer)).state).toEqual(unknown.state);
  });

  it('食い違ったままなら、手元を残し、差を比べる最新だけを、離れている間に書かれたものにする', () => {
    const conflicted = run(opened(), edited('題', '打ちかけ'), save, {
      type: 'conflicted',
      current: latest(4, '題', 'ほかの画面'),
    }).state;
    const shown = run(conflicted, shownAgain(newer)).state;
    expect(shown.draft.markdown).toBe('打ちかけ');
    expect(shown.status).toEqual({ kind: 'conflict', current: newer, fork: null });
    expect(run(shown, shownAgain(latest(4, '題', 'ほかの画面'))).state).toEqual(shown);
  });

  it('読んでいる間にこの画面で保存か公開をしたら、その前に読んだ下書きには戻さない', () => {
    const before = opened();
    for (const after of [
      run(before, edited('題', '続き'), save, saved(4)).state,
      run(before, publish, published(3, 1)).state,
    ]) {
      expect(run(after, shownAgain(latest(3, '題', '本文'), before.note)).state).toEqual(after);
    }
  });
});

describe('食い違い（409）で、手元とサーバーの両方を残す', () => {
  const local: Draft = {
    title: '題',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '画面の本文',
  };
  const appended: Draft = { ...local, markdown: '画面の本文\n追記' };
  const conflicted = () =>
    run(existing(), edited(local.title, local.markdown), save, {
      type: 'conflicted',
      current: latest(7, '別の題', '別の画面の本文'),
    }).state;
  const fork = (key: string): AutosaveEvent => ({ type: 'fork', key });
  /** 退避の応答。サーバーにある退避先 id のいまの下書き（作ったばかりなら送った内容） */
  const forked = (id: string, draft: Draft, version = 0): AutosaveEvent => ({
    type: 'forked',
    current: { ...latest(version, draft.title, draft.markdown), id, tags: draft.tags },
  });

  it('「別の下書きに残す」で手元の内容を新しい鍵で作り、残せたらその下書きを出す。そのあと最新の内容を読み込める', () => {
    const forking = run(conflicted(), fork('f1'));
    expect(forking.saves).toEqual([
      { kind: 'fork', key: 'f1', draft: local, visibility: 'public', sourceId: 'n1' },
    ]);
    expect(forking.state.status).toMatchObject({ kind: 'conflict', fork: { kind: 'sending' } });
    expect(confirmLeave(forking.state, noAttachments)).toBe(true);

    const done = run(forking.state, forked('n2', local));
    expect(done.saves).toEqual([]);
    expect(forkKeepsDraft(done.state)).toBe(true);
    expect(done.state.status).toMatchObject({
      kind: 'conflict',
      fork: { kind: 'done', id: 'n2' },
    });

    const loaded = run(done.state, loadLatest());
    expect(loaded.state.draft).toEqual({
      title: '別の題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '別の画面の本文',
    });
    expect(statusLabel(loaded.state)).toBe('saved');
  });

  it('退避の結果が分からなければ手元の原稿を残し、もう一度押すと、書き足していても同じ鍵と同じ内容で送り直す', () => {
    const lostFork = run(
      conflicted(),
      fork('f1'),
      { type: 'forkFailed', message: '通信できませんでした', unknown: true },
      edited(appended.title, appended.markdown),
    );
    expect(lostFork.state.status).toMatchObject({
      kind: 'conflict',
      fork: { kind: 'failed', message: '通信できませんでした' },
    });
    expect(lostFork.state.draft).toEqual(appended);

    expect(run(lostFork.state, fork('f2')).saves).toEqual([
      { kind: 'fork', key: 'f1', draft: local, visibility: 'public', sourceId: 'n1' },
    ]);
  });

  it('ログインが切れて退避できなかったら、ログインが必要なことを残す', () => {
    const { state } = run(conflicted(), fork('f1'), {
      type: 'forkFailed',
      message: 'ログインしてください',
      unknown: false,
      loginRequired: true,
    });
    expect(state.status).toMatchObject({
      kind: 'conflict',
      fork: { kind: 'failed', loginRequired: true },
    });
  });

  it('退避をサーバーが断ったら（作っていないと分かる）、次の退避は同じ鍵でいまの内容を送る', () => {
    const { saves } = run(
      conflicted(),
      fork('f1'),
      { type: 'forkFailed', message: 'ログインしてください', unknown: false },
      edited(appended.title, appended.markdown),
      fork('f2'),
    );
    expect(saves).toEqual([
      { kind: 'fork', key: 'f1', draft: local, visibility: 'public', sourceId: 'n1' },
      { kind: 'fork', key: 'f1', draft: appended, visibility: 'public', sourceId: 'n1' },
    ]);
  });

  it('残したあとに書き足したら（送り直しで残したのが前の内容だったときも）、残っていないと分かるようにし、もう一度新しい鍵で残せる', () => {
    const kept = run(
      conflicted(),
      fork('f1'),
      { type: 'forkFailed', message: '通信できませんでした', unknown: true },
      edited(appended.title, appended.markdown),
      fork('f2'),
      forked('n2', local),
    );
    expect(kept.saves).toEqual([
      { kind: 'fork', key: 'f1', draft: local, visibility: 'public', sourceId: 'n1' },
      { kind: 'fork', key: 'f1', draft: local, visibility: 'public', sourceId: 'n1' },
    ]);
    expect(forkKeepsDraft(kept.state)).toBe(false);

    const again = run(kept.state, fork('f3'), forked('n3', appended));
    expect(again.saves).toEqual([
      { kind: 'fork', key: 'f3', draft: appended, visibility: 'public', sourceId: 'n1' },
    ]);
    expect(forkKeepsDraft(again.state)).toBe(true);
    expect(run(again.state, fork('f4')).saves).toEqual([]);
  });

  describe('退避の送り直しに、ほかの画面で書き換えた退避先が返ったとき', () => {
    /** 退避の結果を受け取れず、そのあいだにほかの画面が退避先 n2 を C に書き換えた */
    const elsewhere: Draft = { ...local, markdown: 'C' };
    const retried = () =>
      run(
        conflicted(),
        fork('f1'),
        { type: 'forkFailed', message: '通信できませんでした', unknown: true },
        fork('f2'),
        forked('n2', elsewhere, 1),
      );

    it('残せたことにせず、手元の原稿をそのまま残し、退避先が書き換わったと分かるようにする', () => {
      const { state, saves } = retried();
      expect(saves).toEqual([
        { kind: 'fork', key: 'f1', draft: local, visibility: 'public', sourceId: 'n1' },
        { kind: 'fork', key: 'f1', draft: local, visibility: 'public', sourceId: 'n1' },
      ]);
      expect(forkKeepsDraft(state)).toBe(false);
      expect(state.status).toMatchObject({
        kind: 'conflict',
        current: { id: 'n1', markdown: '別の画面の本文' },
        fork: { kind: 'changed', id: 'n2' },
      });
      expect(state.draft).toEqual(local);
    });

    it('もう一度押すと、書き換わった退避先には送らず、新しい鍵で手元の原稿を別に残す', () => {
      const again = run(retried().state, fork('f3'), forked('n3', local));
      expect(again.saves).toEqual([
        { kind: 'fork', key: 'f3', draft: local, visibility: 'public', sourceId: 'n1' },
      ]);
      expect(forkKeepsDraft(again.state)).toBe(true);
      expect(again.state.status).toMatchObject({ fork: { kind: 'done', id: 'n3' } });
    });

    it('タグの表記をそろえただけの違いは、残せたとみなす', () => {
      const withTags: Draft = { ...local, tags: ['ＡＰＩ'] };
      const tagged = run(
        existing(),
        edited(withTags.title, withTags.markdown, withTags.tags),
        save,
        {
          type: 'conflicted',
          current: latest(7, '別の題', '別の画面の本文'),
        },
      ).state;
      const { state } = run(tagged, fork('f1'), forked('n2', { ...withTags, tags: ['API'] }));
      expect(forkKeepsDraft(state)).toBe(true);
    });
  });

  it('退避先は、もとのノートのいまの公開範囲を引き継ぐ（非公開のノートの原稿を、公開の下書きにしない）', () => {
    const privateNote = run(existing(), edited(local.title, local.markdown), save, {
      type: 'conflicted',
      current: { ...latest(7, '別の題', '別の画面の本文'), visibility: 'private' },
    }).state;
    const lostFork = run(privateNote, fork('f1'), {
      type: 'forkFailed',
      message: '通信できませんでした',
      unknown: true,
    });
    expect(lostFork.saves).toEqual([
      { kind: 'fork', key: 'f1', draft: local, visibility: 'private', sourceId: 'n1' },
    ]);
    // 送り直しも同じ鍵・同じ内容・同じ公開範囲
    expect(run(lostFork.state, fork('f2')).saves).toEqual([
      { kind: 'fork', key: 'f1', draft: local, visibility: 'private', sourceId: 'n1' },
    ]);
  });

  it('退避を送っているあいだは、上書きも読み込みもしない（退避の結果を取りこぼさない）', () => {
    const { state, saves } = run(conflicted(), fork('f1'), { type: 'overwrite' }, loadLatest());
    expect(saves).toEqual([
      { kind: 'fork', key: 'f1', draft: local, visibility: 'public', sourceId: 'n1' },
    ]);
    expect(state.status).toMatchObject({ kind: 'conflict', fork: { kind: 'sending' } });
    expect(state.draft).toEqual(local);
  });
});

describe('ページを離れる前の確かめ（confirmLeave）', () => {
  it('保存済みと、何も書いていない新しいノートでは確かめない', () => {
    expect(confirmLeave(existing(), noAttachments)).toBe(false);
    expect(confirmLeave(newAutosave('k1'), noAttachments)).toBe(false);
  });

  it('保存を確かめていない入力（未保存・保存中・保存の失敗・食い違い）があれば確かめる', () => {
    const typed = run(existing(), edited('題', 'A'));
    const states = [
      typed.state,
      run(typed.state, save).state,
      run(typed.state, save, lost).state,
      run(typed.state, save, { type: 'conflicted', current: latest(4, '題', '別の本文') }).state,
    ];
    for (const state of states) expect(confirmLeave(state, noAttachments)).toBe(true);
  });

  it('保存済みでも、添付が本文に入るのを待っているか、送れずに残っていれば確かめる', () => {
    expect(confirmLeave(existing(), { uploading: 1, failed: 0 })).toBe(true);
    expect(confirmLeave(existing(), { uploading: 0, failed: 1 })).toBe(true);
  });
});

describe('手元の原稿の写し（draftText）', () => {
  it('題・タグ・本文を 1 つの文にする', () => {
    expect(
      draftText(
        {
          title: '障害の手順',
          tags: ['GitHub Copilot', '設計'],
          emoji: null,
          aiGenerated: false,
          markdown: '現象\n調査結果',
        },
        wordsIn('Editor'),
        jaNoteWords,
      ),
    ).toBe('障害の手順\nタグ: GitHub Copilot、設計\n\n現象\n調査結果');
  });

  it('AI 生成の印を付けていれば、題とタグに続けて書く', () => {
    expect(
      draftText(
        { title: '手順', tags: [], emoji: null, aiGenerated: true, markdown: '本文' },
        wordsIn('Editor'),
        jaNoteWords,
      ),
    ).toBe('手順\nAI 生成: はい\n\n本文');
  });

  it('題もタグもなければ本文だけ、本文がなければ題とタグだけ', () => {
    expect(
      draftText(
        { title: '', tags: [], emoji: null, aiGenerated: false, markdown: '現象' },
        wordsIn('Editor'),
        jaNoteWords,
      ),
    ).toBe('現象');
    expect(
      draftText(
        { title: '障害の手順', tags: [], emoji: null, aiGenerated: false, markdown: '' },
        wordsIn('Editor'),
        jaNoteWords,
      ),
    ).toBe('障害の手順');
  });
});

describe('保存の失敗', () => {
  const failed = () =>
    run(existing(), edited('題', 'A'), save, {
      type: 'failed',
      message: '通信できませんでした',
      unknown: true,
    }).state;

  it('エラーを出し、時間がたっても送り直さない', () => {
    const state = failed();

    expect(statusLabel(state)).toBe('failed');
    expect(state.status).toEqual({ kind: 'error', message: '通信できませんでした' });
    expect(waitingToSave(state)).toBe(false);
  });

  it('次の入力で保存し直す', () => {
    const typed = run(failed(), edited('題', 'AB'));
    expect(statusLabel(typed.state)).toBe('unsaved');
    expect(waitingToSave(typed.state)).toBe(true);

    const { saves } = run(typed.state, save);
    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'AB' },
      },
    ]);
  });

  it('ページを離れるとき（save）は、入力がなくても保存し直す', () => {
    const { saves } = run(failed(), save);

    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'A' },
      },
    ]);
  });

  it('最後に保存できた時刻を残す。開いたノートは開いたときの更新日時から、新しいノートは null から', () => {
    expect(existing().lastSavedAt).toBe(SAVED_AT);
    expect(newAutosave('k1').lastSavedAt).toBeNull();

    const { state } = run(
      existing(),
      edited('題', 'A'),
      save,
      saved(4),
      edited('題', 'AB'),
      save,
      lost,
    );
    expect(state.lastSavedAt).toBe(savedAt(4));
  });

  it('応答を失った更新を送り直して食い違い（409）になっても、最新が送った内容なら（前の更新が届いていた）、保存できたとして続ける', () => {
    const resent = run(failed(), save);
    expect(resent.saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'A' },
      },
    ]);

    const ownWrite = { ...latest(4, '題', 'A'), lastEditedByType: 'human' as const };
    const { state, saves } = run(
      resent.state,
      { type: 'conflicted', current: ownWrite },
      edited('題', 'AB'),
      save,
    );
    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 4,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'AB' },
      },
    ]);
    expect(state.lastSavedAt).toBe(ownWrite.updatedAt);
  });

  it('応答を失った更新のあとに書き足し、その保存が食い違って（409）返った最新が失った更新の内容なら、届いていた自分の保存として、書き足した分をすぐ送る', () => {
    const typed = run(failed(), edited('題', 'AB'), save);
    expect(typed.saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'AB' },
      },
    ]);

    const ownWrite = { ...latest(4, '題', 'A'), lastEditedByType: 'human' as const };
    const rebased = run(typed.state, { type: 'conflicted', current: ownWrite });
    expect(rebased.saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 4,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'AB' },
      },
    ]);
    expect(statusLabel(rebased.state)).toBe('saving');

    const { state } = run(rebased.state, saved(5));
    expect(statusLabel(state)).toBe('saved');
    expect(state.lastSavedAt).toBe(savedAt(5));
  });

  it('応答を失った更新のあとに元の内容へ戻しても、保存済みとは出さず、届いていた更新をその元の内容で上書きする', () => {
    // 送った A は届いているかもしれない。開いたときの内容へ戻しただけでは、サーバーも戻ったとは言えない
    const undone = run(failed(), edited('題', '本文'));
    expect(statusLabel(undone.state)).toBe('unsaved');
    expect(waitingToSave(undone.state)).toBe(true);
    expect(confirmLeave(undone.state, noAttachments)).toBe(true);
    expect(secretsToConfirm(undone.state)).toBeNull();

    const sent = run(undone.state, save);
    const original = { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '本文' };
    expect(sent.saves).toEqual([{ kind: 'update', id: 'n1', version: 3, draft: original }]);

    const rebased = run(sent.state, { type: 'conflicted', current: latest(4, '題', 'A') });
    expect(rebased.saves).toEqual([{ kind: 'update', id: 'n1', version: 4, draft: original }]);
    expect(statusLabel(run(rebased.state, saved(5)).state)).toBe('saved');
  });

  it('応答を失った更新が届いていなければ、元の内容へ戻した保存が受け付けられたところで保存済みにする', () => {
    const { state } = run(failed(), edited('題', '本文'), save, saved(3));
    expect(statusLabel(state)).toBe('saved');
    expect(waitingToSave(state)).toBe(false);
  });

  it('続けて応答を失っても、返った最新が失ったどれかの更新の内容なら、ほかの画面の更新と取り違えずに続ける', () => {
    const twice = run(failed(), edited('題', 'AB'), save, lost, edited('題', 'ABC'), save).state;
    // 届いていたのは 1 回目（2 回目は 1 回目と食い違い、その応答も失った）か、2 回目だけのどちらか
    for (const arrived of ['A', 'AB']) {
      const { state, saves } = run(twice, {
        type: 'conflicted',
        current: latest(4, '題', arrived),
      });
      expect(saves).toEqual([
        {
          kind: 'update',
          id: 'n1',
          version: 4,
          draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'ABC' },
        },
      ]);
      expect(statusLabel(run(state, saved(5)).state)).toBe('saved');
    }
  });

  it('応答を失った更新のあとに元の内容へ戻して公開するときも、先にその内容を保存してから公開する', () => {
    const { state, saves } = run(
      run(existing(), edited('題', 'A'), save, lost, edited('題', '本文')).state,
      publish,
    );
    expect(saves.map(({ kind }) => kind)).toEqual(['update']);
    const next = run(
      state,
      { type: 'conflicted', current: latest(4, '題', 'A') },
      saved(5),
      published(5, 1),
    );
    expect(next.saves.map(({ kind }) => kind)).toEqual(['update', 'publish']);
    expect(next.state.note).toMatchObject({ publishedRevision: 1 });
    expect(publicationLabel(next.state)).toBeNull();
  });

  it('失った更新の次の版でないか、内容が違う最新は、ほかの画面の更新として選ばせる', () => {
    const typed = run(failed(), edited('題', 'AB'), save).state;

    for (const current of [latest(4, '題', 'X'), latest(5, '題', 'A')]) {
      const { state, saves } = run(typed, { type: 'conflicted', current });
      expect(saves).toEqual([]);
      expect(state.status).toEqual({ kind: 'conflict', current, fork: null });
    }
  });
});

describe('公開する', () => {
  it('作る前のノートは公開できない', () => {
    const { state, saves } = run(newAutosave('k1'), publish);

    expect(saves).toEqual([]);
    expect(canPublish(state, noAttachments)).toBe(false);
    expect(publicationLabel(state)).toBeNull();
  });

  it('保存済みなら、そのバージョン番号を付けてすぐ公開を送り、返ったら公開中の版を出す', () => {
    const before = existing();
    expect(canPublish(before, noAttachments)).toBe(true);
    expect(publicationLabel(before)).toBe('unpublished');

    const publishing = run(before, publish);
    expect(publishing.saves).toEqual([
      { kind: 'publish', id: 'n1', version: 3, target: unpublished },
    ]);
    expect(statusLabel(publishing.state)).toBe('publishing');
    expect(canPublish(publishing.state, noAttachments)).toBe(false);

    const { state } = run(publishing.state, published(3, 1));
    expect(statusLabel(state)).toBe('saved');
    expect(state.note).toMatchObject({ publishedRevision: 1 });
    expect(publicationLabel(state)).toBeNull();
    expect(canPublish(state, noAttachments)).toBe(false);
  });

  it('未保存の入力があれば、先に保存してから、返ったバージョン番号で公開する', () => {
    const saving = run(existing(), edited('題', 'A'), publish);
    expect(saving.saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'A' },
      },
    ]);

    const { saves } = run(saving.state, saved(4));
    expect(saves).toEqual([{ kind: 'publish', id: 'n1', version: 4, target: unpublished }]);
  });

  it('保存中に押したら、返ってから公開する', () => {
    const during = run(existing(), edited('題', 'A'), save, publish);
    expect(during.saves).toHaveLength(1);

    const { saves } = run(during.state, saved(4));
    expect(saves).toEqual([{ kind: 'publish', id: 'n1', version: 4, target: unpublished }]);
  });

  it('公開のあとに書き足すと、公開していない変更があると出す', () => {
    const { state } = run(existing(), publish, published(3, 1), edited('題', '続き'));

    expect(publicationLabel(state)).toBe('changed');
    expect(canPublish(state, noAttachments)).toBe(true);
  });

  it('公開中の入力は、返ってから入力が止まるのを待って保存する', () => {
    const during = run(existing(), publish, edited('題', '続き'));
    expect(waitingToSave(during.state)).toBe(false);

    const returned = run(during.state, published(3, 1));
    expect(waitingToSave(returned.state)).toBe(true);
    expect(run(returned.state, save).saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '続き' },
      },
    ]);
  });

  it('公開の食い違い（409）は、保存の食い違いと同じく選ばせ、公開はやめる', () => {
    const { state, saves } = run(existing(), publish, {
      type: 'conflicted',
      current: latest(7, '別の題', '別の画面の本文'),
    });
    expect(state.status).toMatchObject({ kind: 'conflict', current: { version: 7 } });

    const loaded = run(state, loadLatest());
    expect([...saves, ...loaded.saves]).toEqual([
      { kind: 'publish', id: 'n1', version: 3, target: unpublished },
    ]);
  });

  it('サーバーが公開を断ったら、保存済みのまま公開できなかったわけを出し、公開はやめる（保存の失敗と区別する）', () => {
    const { state, saves } = run(
      existing(),
      publish,
      rejected('本文が複雑すぎて公開できませんでした'),
    );

    expect(statusLabel(state)).toBe('saved');
    expect(state.publishTrouble).toEqual({
      kind: 'failed',
      message: '本文が複雑すぎて公開できませんでした',
    });
    expect(publicationLabel(state)).toBe('unpublished');
    expect(saves).toHaveLength(1);
    expect(run(state, edited('題', 'A'), save, saved(4)).saves).toHaveLength(1);
  });

  it('秘密情報で止められたら見つけた箇所を出し、「確かめたので公開する」で確かめた印を付けて送り直す', () => {
    const stopped = run(existing(), publish, secretsFound);
    expect(stopped.state.secretsFound).toEqual({ findings: [finding], complete: true });
    expect(statusLabel(stopped.state)).toBe('saved');

    const { state, saves } = run(stopped.state, publishConfirmingSecrets);
    expect(saves).toEqual([
      { kind: 'publish', id: 'n1', version: 3, target: unpublished, confirmSecrets: true },
    ]);
    expect(state.secretsFound).toBeNull();
  });

  it('「情報が古い」の知らせをやめて公開するときだけ、その印を付けて送る', () => {
    const [request] = run(existing(), publish).saves;
    expect(request).not.toHaveProperty('clearOutdated');
    const clearing = (state: AutosaveState) => ({ ...publish(state), clearOutdated: true });
    expect(run(existing(), clearing).saves).toEqual([{ ...request, clearOutdated: true }]);
  });

  it('止められたあとに書き換えたら、見つけた箇所を下ろす（もう一度「公開する」で調べ直す）', () => {
    const stopped = run(existing(), publish, secretsFound);
    const { state } = run(stopped.state, edited('題', '消した'));
    expect(state.secretsFound).toBeNull();
    expect(canPublish(state, noAttachments)).toBe(true);
  });

  it('公開を送っているあいだに書き換えたら、止められても古い一覧は出さず、確かめた印も付けられない', () => {
    // 見ていない本文の一覧で「確かめたので公開する」を押すと、新しく書いた秘密情報まで公開してしまう
    const { state } = run(existing(), publish, edited('題', '別の秘密'), secretsFound);
    expect(state.secretsFound).toBeNull();
    expect(canPublish(state, noAttachments)).toBe(true);
  });

  it('見つけた箇所を下ろしたあと（書き換えた）の「確かめたので公開する」は、確かめた印を付けずに送る（書き換えた本文は調べ直す）', () => {
    const stopped = run(existing(), publish, secretsFound);
    const { saves } = run(stopped.state, edited('題', 'A'), publishConfirmingSecrets, saved(4));
    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: 'A' },
      },
      { kind: 'publish', id: 'n1', version: 4, target: unpublished },
    ]);
  });
});

describe('保存はできて、公開の結果だけが分からない', () => {
  /** 公開を送ったが、応答を受け取れなかった */
  const lostPublish = () => run(existing(), publish, lost);
  /** 押したときの内容（existing() の保存済みの内容） */
  const pressed: Draft = {
    title: '題',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '本文',
  };
  /** 公開中の版を読んだ結果。既定は、送った公開が届いていた（押したときの内容を版 1 として公開中） */
  const checked = (over: Partial<Publication> = {}): AutosaveEvent => ({
    type: 'publicationChecked',
    published: { visibility: 'public', revision: 1, outdated: false, content: pressed, ...over },
  });
  /** 公開中の版がない（まだ公開していない） */
  const notYetPublished: AutosaveEvent = { type: 'publicationChecked', published: null };
  /** 公開中の版を読めなかった */
  const unreadable: AutosaveEvent = { type: 'publicationCheckFailed' };

  it('保存済みのまま、公開の状態を読み直す。公開は送り直さない', () => {
    const { state, saves } = lostPublish();
    expect(saves).toEqual([
      { kind: 'publish', id: 'n1', version: 3, target: unpublished },
      { kind: 'check', id: 'n1' },
    ]);
    expect(statusLabel(state)).toBe('saved');
    expect(state.publishTrouble).toEqual({
      kind: 'unknown',
      clearOutdated: false,
      checking: true,
      sent: pressed,
      audience: unpublished,
    });
    expect(confirmLeave(state, noAttachments)).toBe(false);
    expect(run(state, save).saves).toEqual([]);
  });

  it('公開中の版が、押したときの内容を確かめた公開範囲で公開したものなら、公開できていたとする', () => {
    const { state } = run(lostPublish().state, checked());
    expect(state.publishTrouble).toBeNull();
    expect(publicationLabel(state)).toBeNull();
    expect(state.target).toEqual({
      visibility: 'public',
      publishedRevision: 1,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    });
    expect(state.targetChanged).toBeNull();
  });

  it('公開が届いていたと分かったら、AI の編集は公開したことにする', () => {
    const edited = initialAutosave({
      ...latest(3, '題', '本文'),
      hasUnpublishedAgentEdits: true,
    });
    const { state } = run(edited, publish, lost, checked());
    expect(state.note).toMatchObject({ hasUnpublishedAgentEdits: false });
    // 届いていなければ、まだ公開していない
    const { state: kept } = run(edited, publish, lost, notYetPublished);
    expect(kept.note).toMatchObject({ hasUnpublishedAgentEdits: true });
  });

  it('公開中の版のタグは表記をそろえてあるので、そろえて比べる', () => {
    const tagged = initialAutosave({
      ...refOf(latest(3, '題', '本文')),
      title: '題',
      tags: ['Ｒｕｓｔ'],
      emoji: null,
      aiGenerated: false,
      markdown: '本文',
    });
    const { state } = run(
      tagged,
      publish,
      lost,
      checked({
        content: { title: '題', tags: ['Rust'], emoji: null, aiGenerated: false, markdown: '本文' },
      }),
    );
    expect(state.publishTrouble).toBeNull();
  });

  it('公開されていなければ、そう出す。公開は送らず、もう一度「公開する」を押せる', () => {
    const { state, saves } = run(lostPublish().state, notYetPublished);
    expect(saves).toEqual([]);
    expect(state.publishTrouble).toEqual({ kind: 'notPublished' });
    expect(state.targetChanged).toBeNull();
    expect(publicationLabel(state)).toBe('unpublished');
    expect(canPublish(state, noAttachments)).toBe(true);
  });

  it('ほかの画面が別の公開範囲で公開していたときは、送った公開とせず、いまの公開先を出して確かめ直させる', () => {
    const { state } = run(lostPublish().state, checked({ visibility: 'private' }));
    expect(state.publishTrouble).toEqual({ kind: 'notPublished' });
    expect(state.targetChanged).toEqual({
      visibility: 'private',
      publishedRevision: 1,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    });
    expect(publicationLabel(state)).toBe('unpublished');
  });

  it('ほかの画面が別の内容を公開していたときも、送った公開とせず、いまの公開先を出して確かめ直させる', () => {
    const other: Draft = {
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: 'ほかの画面の本文',
    };
    const { state } = run(lostPublish().state, checked({ content: other }));
    expect(state.publishTrouble).toEqual({ kind: 'notPublished' });
    expect(state.targetChanged).toEqual({
      visibility: 'public',
      publishedRevision: 1,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    });
  });

  it('読み直せなければ、確かめるボタン（checkPublication）でもう一度読み直す', () => {
    const failedCheck = run(lostPublish().state, unreadable);
    expect(failedCheck.state.publishTrouble).toEqual({
      kind: 'unknown',
      clearOutdated: false,
      checking: false,
      sent: pressed,
      audience: unpublished,
    });

    const { state, saves } = run(
      failedCheck.state,
      { type: 'checkPublication' },
      { type: 'checkPublication' },
    );
    expect(saves).toEqual([{ kind: 'check', id: 'n1' }]);
    expect(state.publishTrouble).toEqual({
      kind: 'unknown',
      clearOutdated: false,
      checking: true,
      sent: pressed,
      audience: unpublished,
    });
  });

  it('結果を待つあいだの書き足しは下書きに保存し、公開できていても書き足した分は公開していない変更として残す', () => {
    const B: Draft = {
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '本文\n押したあとの追記',
    };
    const { state, saves } = run(
      existing(),
      publish,
      { type: 'edited', draft: B },
      lost,
      save,
      saved(4),
      checked(),
    );
    expect(saves).toEqual([
      { kind: 'publish', id: 'n1', version: 3, target: unpublished },
      { kind: 'check', id: 'n1' },
      { kind: 'update', id: 'n1', version: 3, draft: B },
    ]);
    expect(state.publishTrouble).toBeNull();
    expect(state.draft).toEqual(B);
    expect(publicationLabel(state)).toBe('changed');
  });

  it('書き足しを保存してから確かめても、公開できていたと分かる。公開先は変わっていないので、押し直させない', () => {
    // ページを離れて書き足しを先に保存し（v4）、戻ってから確かめる。公開はバージョン番号を上げないので、
    // 確かめたときの下書きは v4 で公開していない変更がある。公開中の版の内容で比べる
    const B: Draft = {
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '本文\n押したあとの追記',
    };
    const { state, saves } = run(
      existing(),
      publish,
      { type: 'edited', draft: B },
      save,
      lost,
      saved(4),
      { type: 'checkPublication' },
      checked(),
    );
    expect(saves).toEqual([
      { kind: 'publish', id: 'n1', version: 3, target: unpublished },
      { kind: 'update', id: 'n1', version: 3, draft: B },
      { kind: 'check', id: 'n1' },
    ]);
    expect(state.publishTrouble).toBeNull();
    expect(state.targetChanged).toBeNull();
    expect(state.target).toEqual({
      visibility: 'public',
      publishedRevision: 1,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    });
    expect(publicationLabel(state)).toBe('changed');
    // 確かめ直す公開先はなく、押したあとの追記をひとりでに公開しない
    const accepted = run(state, { type: 'acceptTarget' });
    expect(accepted.saves).toEqual([]);
    expect(accepted.state.target).toEqual({
      visibility: 'public',
      publishedRevision: 1,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    });
  });

  it('公開を送っているあいだにページを離れたら、結果が分からなくても先に残りの入力を保存する（読み直しはボタンで）', () => {
    const B: Draft = {
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '本文\n押したあとの追記',
    };
    const { state, saves } = run(existing(), publish, { type: 'edited', draft: B }, save, lost);
    expect(saves).toEqual([
      { kind: 'publish', id: 'n1', version: 3, target: unpublished },
      { kind: 'update', id: 'n1', version: 3, draft: B },
    ]);
    expect(state.publishTrouble).toEqual({
      kind: 'unknown',
      clearOutdated: false,
      checking: false,
      sent: pressed,
      audience: unpublished,
    });
  });

  it('もう一度「公開する」を押せば、確かめた公開先を付けて送り、あとから届いた読み直しは使わない', () => {
    const { state, saves } = run(lostPublish().state, publish, checked());
    expect(saves).toEqual([{ kind: 'publish', id: 'n1', version: 3, target: unpublished }]);
    expect(state.publishTrouble).toBeNull();
    expect(state.status).toEqual({
      kind: 'publishing',
      clearOutdated: false,
      flush: false,
      target: unpublished,
      audience: unpublished,
    });
  });
});

describe('公開するのは「公開する」を押したときの題・タグ・本文', () => {
  // 押したときの内容（A）と、押したあとに書き足したもの（B）。題・タグ・本文のどれを書き足しても、読者に見せるのは A だけ
  const A: Draft = {
    title: '題',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '装置Aの設定変更で解消した。',
  };
  const typedAfter: [string, Draft][] = [
    ['本文', { ...A, markdown: `${A.markdown}\n装置Bも要調査。未確認のため次回検証。` }],
    ['題', { ...A, title: '題（装置Bは要調査）' }],
    ['タグ', { ...A, tags: ['要調査'] }],
  ];
  const edit = (draft: Draft): AutosaveEvent => ({ type: 'edited', draft });

  it.each(typedAfter)(
    'A の保存の応答を待つ間（公開は送る前）に%sを書き足しても、A を保存したバージョン番号で公開し、書き足した分は次の下書きにする',
    (_, B) => {
      const waiting = run(existing(), edit(A), save, publish, edit(B), saved(4));
      expect(waiting.saves).toEqual([
        { kind: 'update', id: 'n1', version: 3, draft: A },
        { kind: 'publish', id: 'n1', version: 4, target: unpublished },
      ]);
      expect(statusLabel(waiting.state)).toBe('publishing');

      const { state, saves } = run(waiting.state, published(4, 1));
      expect(saves).toEqual([]);
      expect(state.draft).toEqual(B);
      expect(publicationLabel(state)).toBe('changed');
      expect(waitingToSave(state)).toBe(true);
      expect(run(state, save).saves).toEqual([{ kind: 'update', id: 'n1', version: 4, draft: B }]);
    },
  );

  it.each(typedAfter)(
    '公開を送ったあとに%sを書き足しても、A を公開し、書き足した分は次の下書きにする',
    (_, B) => {
      const { state, saves } = run(
        existing(),
        edit(A),
        save,
        publish,
        saved(4),
        edit(B),
        published(4, 1),
        save,
      );
      expect(saves).toEqual([
        { kind: 'update', id: 'n1', version: 3, draft: A },
        { kind: 'publish', id: 'n1', version: 4, target: unpublished },
        { kind: 'update', id: 'n1', version: 4, draft: B },
      ]);
      expect(publicationLabel(state)).toBe('changed');
    },
  );

  it('入力が止まるのを待っている（保存を送る前の）A で押しても、保存を待つ間の書き足しは公開しない', () => {
    const B = { ...A, markdown: `${A.markdown}\n追記` };
    const { saves } = run(existing(), edit(A), publish, edit(B), saved(4));
    expect(saves).toEqual([
      { kind: 'update', id: 'n1', version: 3, draft: A },
      { kind: 'publish', id: 'n1', version: 4, target: unpublished },
    ]);
  });

  it('前の保存の応答を待つ間に押したら、返ってから押したときの内容を保存し、そのバージョン番号で公開する', () => {
    const before = { ...A, markdown: '装置A' };
    const B = { ...A, markdown: `${A.markdown}\n追記` };
    const { saves } = run(
      existing(),
      edit(before),
      save,
      edit(A),
      publish,
      edit(B),
      saved(4),
      saved(5),
    );
    expect(saves).toEqual([
      { kind: 'update', id: 'n1', version: 3, draft: before },
      { kind: 'update', id: 'n1', version: 4, draft: A },
      { kind: 'publish', id: 'n1', version: 5, target: unpublished },
    ]);
  });

  it('公開を待つ間にページを離れたら、公開が返ってすぐ書き足した分を下書きに保存する', () => {
    const B = { ...A, markdown: `${A.markdown}\n追記` };
    const { state, saves } = run(
      existing(),
      edit(A),
      save,
      publish,
      edit(B),
      save,
      saved(4),
      published(4, 1),
    );
    expect(saves).toEqual([
      { kind: 'update', id: 'n1', version: 3, draft: A },
      { kind: 'publish', id: 'n1', version: 4, target: unpublished },
      { kind: 'update', id: 'n1', version: 4, draft: B },
    ]);
    expect(statusLabel(state)).toBe('saving');
  });

  it('A の保存に失敗したら公開をやめ、書き足した分も画面に残す。保存し直しても公開はしない', () => {
    const B = { ...A, markdown: `${A.markdown}\n追記` };
    const failedSave = run(existing(), edit(A), save, publish, edit(B), lost);
    expect(statusLabel(failedSave.state)).toBe('failed');
    expect(failedSave.state.draft).toEqual(B);
    expect(canPublish(failedSave.state, noAttachments)).toBe(true);

    const { saves } = run(failedSave.state, save, saved(4));
    expect([...failedSave.saves, ...saves]).toEqual([
      { kind: 'update', id: 'n1', version: 3, draft: A },
      { kind: 'update', id: 'n1', version: 3, draft: B },
    ]);
  });

  it('A を保存した直後にほかの画面が保存していたら、A を保存したバージョン番号で送った公開は食い違い（409）になり、公開せず A を画面に残す', () => {
    const waiting = run(existing(), edit(A), save, publish, saved(4));
    expect(waiting.saves).toEqual([
      { kind: 'update', id: 'n1', version: 3, draft: A },
      { kind: 'publish', id: 'n1', version: 4, target: unpublished },
    ]);

    const { state, saves } = run(waiting.state, {
      type: 'conflicted',
      current: latest(5, '題', 'ほかの画面の本文'),
    });
    expect(saves).toEqual([]);
    expect(state.status).toMatchObject({ kind: 'conflict', current: { version: 5 } });
    expect(state.draft).toEqual(A);
    expect(publicationLabel(state)).toBe('unpublished');
  });

  it('A の保存がほかの画面の更新と食い違ったら公開をやめ、書き足した分も画面に残す。上書きしても公開はしない', () => {
    const B = { ...A, markdown: `${A.markdown}\n追記` };
    const conflicted = run(existing(), edit(A), save, publish, edit(B), {
      type: 'conflicted',
      current: latest(7, '別の題', '別の画面の本文'),
    });
    expect(conflicted.state.status).toMatchObject({ kind: 'conflict' });
    expect(conflicted.state.draft).toEqual(B);

    const { saves } = run(conflicted.state, { type: 'overwrite' }, saved(8));
    expect(saves).toEqual([{ kind: 'update', id: 'n1', version: 7, draft: B }]);
  });

  it('秘密情報を確かめて押したあとの書き足しは、確かめた印ごと公開せず、次の下書きにする', () => {
    const B = { ...A, markdown: `${A.markdown}\n追記` };
    const stopped = run(existing(), edit(A), save, saved(4), publish, secretsFound);
    const { saves } = run(stopped.state, publishConfirmingSecrets, edit(B), published(4, 1), save);
    expect([...stopped.saves, ...saves]).toEqual([
      { kind: 'update', id: 'n1', version: 3, draft: A },
      { kind: 'publish', id: 'n1', version: 4, target: unpublished },
      { kind: 'publish', id: 'n1', version: 4, target: unpublished, confirmSecrets: true },
      { kind: 'update', id: 'n1', version: 4, draft: B },
    ]);
  });
});

describe('公開先（公開範囲と、比べる公開中の版）を確かめて公開する', () => {
  /** 版 2 を非公開で公開中のノートを開いた */
  const shownPrivate = () =>
    initialAutosave({
      trashScope: 'a'.repeat(64),
      createdByType: 'human',
      id: 'n1',
      version: 3,
      visibility: 'private',
      publishedRevision: 2,
      readers: [],
      coEditors: [],
      hasUnpublishedChanges: false,
      hasUnpublishedAgentEdits: false,
      relationIds: [],
      relationsChanged: false,
      acceptsComments: true,
      secrets: { findings: [], complete: true },
      updatedAt: SAVED_AT,
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '公開した本文',
    });
  const opened: PublishTarget = {
    visibility: 'private',
    publishedRevision: 2,
    readers: [],
    coEditors: [],
    relationIds: [],
    relationsChanged: false,
  };
  const appended: Draft = {
    title: '題',
    tags: [],
    emoji: null,
    aiGenerated: false,
    markdown: '公開した本文\n追記',
  };
  /** ほかの画面が公開範囲を変えたあとの、サーバーの下書き */
  const changed = (over: Partial<NoteDraft> = {}): NoteDraft => ({
    ...latest(4, '題', appended.markdown),
    lastEditedByType: 'human',
    visibility: 'public',
    publishedRevision: 2,
    ...over,
  });
  const savedAs = (current: NoteDraft): AutosaveEvent => ({ type: 'saved', current });

  it('開いたときのノートの公開先を出し、押したときの内容を保存してから、その公開先を付けて公開を送る', () => {
    const state = shownPrivate();
    expect(state.target).toEqual(opened);
    expect(targetLabel(state.target, publishWords, jaNoteWords)).toBe(
      '非公開（自分と管理者だけ）・バージョン 2 を確定済み',
    );

    const { saves } = run(state, { type: 'edited', draft: appended }, publish, saved(4));
    expect(saves).toEqual([
      { kind: 'update', id: 'n1', version: 3, draft: appended },
      { kind: 'publish', id: 'n1', version: 4, target: opened },
    ]);
  });

  it('保存の応答で公開先が変わっていたと分かっても、出している公開先は変えずに送る（確かめたことにしない）', () => {
    const { state, saves } = run(
      shownPrivate(),
      { type: 'edited', draft: appended },
      save,
      savedAs(changed()),
      publish,
    );
    expect(state.target).toEqual(opened);
    expect(saves.at(-1)).toEqual({ kind: 'publish', id: 'n1', version: 4, target: opened });
  });

  it('ほかの画面で公開先が変わって止められたら（409）、手元の入力を残し、確かめた公開先といまの公開先を出す。自動保存は続ける', () => {
    const B: Draft = { ...appended, markdown: `${appended.markdown}\n押したあとの追記` };
    const { state } = run(
      shownPrivate(),
      { type: 'edited', draft: appended },
      publish,
      saved(4),
      { type: 'edited', draft: B },
      { type: 'targetChanged', current: changed() },
    );
    expect(state.target).toEqual(opened);
    expect(state.targetChanged).toEqual({
      visibility: 'public',
      publishedRevision: 2,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    });
    expect(targetLabel(state.targetChanged ?? opened, publishWords, jaNoteWords)).toBe(
      '公開（全員）・バージョン 2 を公開中',
    );
    expect(state.draft).toEqual(B);
    expect(statusLabel(state)).toBe('unsaved');
    expect(waitingToSave(state)).toBe(true);
    // 押したときの内容（appended）は保存してあり、押したあとの入力は次の下書きとして保存する
    expect(run(state, save).saves).toEqual([{ kind: 'update', id: 'n1', version: 4, draft: B }]);
  });

  it('止められたあとは、古い公開先の確認では公開しない', () => {
    const stopped = run(shownPrivate(), { type: 'edited', draft: appended }, publish, saved(4), {
      type: 'targetChanged',
      current: changed(),
    });
    expect(canPublish(stopped.state, noAttachments)).toBe(false);
    expect(run(stopped.state, publish).saves).toEqual([]);
  });

  it('「いまの公開先で確かめ直す」で、いまの公開先を確かめるものにする。公開はせず、確かめ直したあとの確定で送る', () => {
    const stopped = run(shownPrivate(), { type: 'edited', draft: appended }, publish, saved(4), {
      type: 'targetChanged',
      current: changed(),
    });
    const accepted = run(stopped.state, { type: 'acceptTarget' });
    const current: PublishTarget = {
      visibility: 'public',
      publishedRevision: 2,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    };
    expect(accepted.saves).toEqual([]);
    expect(accepted.state.target).toEqual(current);
    expect(accepted.state.targetChanged).toBeNull();
    // 古い公開先で確かめたものは使わない
    expect(
      run(accepted.state, { type: 'publish', confirmed: confirmationOf(stopped.state) }).saves,
    ).toEqual([]);

    const { state, saves } = run(accepted.state, publish);
    expect(saves).toEqual([{ kind: 'publish', id: 'n1', version: 4, target: current }]);

    // 公開できたら、新しい公開中の版を比べるものにする
    const done = run(state, published(4, 3));
    expect(done.state.target).toEqual({
      visibility: 'public',
      publishedRevision: 3,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    });
  });

  it('比べた公開中の版だけが変わっていても、止められたら同じく確かめ直させる', () => {
    const current: PublishTarget = {
      visibility: 'private',
      publishedRevision: 3,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    };
    const { state } = run(shownPrivate(), { type: 'edited', draft: appended }, publish, saved(4), {
      type: 'targetChanged',
      current: changed(current),
    });
    expect(state.targetChanged).toEqual(current);
    expect(targetLabel(current, publishWords, jaNoteWords)).toBe(
      '非公開（自分と管理者だけ）・バージョン 3 を確定済み',
    );
    expect(run(state, { type: 'acceptTarget' }, publish).saves).toEqual([
      { kind: 'publish', id: 'n1', version: 4, target: current },
    ]);
  });

  it('ほかの画面で非公開にされた未公開のノートを、開いたときの公開範囲で公開しようとすると止められ、追記は下書きに残る', () => {
    // タブ A で開いた（公開・まだ公開していない）あと、タブ B の読む画面で非公開にした
    const nowPrivate = changed({ version: 4, visibility: 'private', publishedRevision: null });
    const { state, saves } = run(
      existing(),
      { type: 'edited', draft: appended },
      publish,
      saved(4),
      { type: 'targetChanged', current: nowPrivate },
    );
    expect(saves.at(-1)).toEqual({ kind: 'publish', id: 'n1', version: 4, target: unpublished });
    expect(state.targetChanged).toEqual({
      visibility: 'private',
      publishedRevision: null,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    });
    expect(state.draft).toEqual(appended);
    expect(statusLabel(state)).toBe('saved');
  });

  /** 確認で audience を選んで確定する */
  const publishTo =
    (audience: Audience): Happening =>
    (state) => ({ type: 'publish', confirmed: { ...confirmationOf(state), audience } });
  const toPrivate: Audience = { visibility: 'private', readers: [] };

  it('初めての公開で選んだ公開範囲は、公開の 1 つの要求に、いまの公開先と一緒に入れて送る', () => {
    expect(targetLabel(existing().target, publishWords, jaNoteWords)).toBe(
      '公開（全員）・まだ公開していない',
    );
    const { state, saves } = run(
      existing(),
      { type: 'edited', draft: appended },
      publishTo(toPrivate),
      saved(4),
    );
    expect(saves).toEqual([
      { kind: 'update', id: 'n1', version: 3, draft: appended },
      { kind: 'publish', id: 'n1', version: 4, target: unpublished, audience: toPrivate },
    ]);
    // 反映できたと分かるまでは、いまの公開先のまま
    expect(state.target).toEqual(unpublished);
  });

  it.each([
    ['断られたら', { type: 'failed', message: '公開できませんでした', unknown: false } as const],
    ['秘密情報で止められたら', secretsFound],
  ])('公開が%s、選んだ公開範囲も反映しない', (_, refused) => {
    const { state } = run(existing(), publishTo(toPrivate), refused);
    expect(state.target).toEqual(unpublished);
    expect(state.targetChanged).toBeNull();
  });

  it('公開の結果が分からず、公開中の版が選んだ公開範囲で公開されていれば、公開できていたとする。共同編集者は外れる', () => {
    const bob = { id: 'u2', handle: 'bob', displayName: 'Bob', disabled: false };
    const opened = { ...existing(), target: { ...unpublished, coEditors: [bob] } };
    const lostIt = run(opened, publishTo(toPrivate), lost).state;
    const content = opened.saved;
    const { state } = run(lostIt, {
      type: 'publicationChecked',
      published: { visibility: 'private', revision: 1, outdated: false, content },
    });
    expect(state.target).toEqual({
      ...toPrivate,
      publishedRevision: 1,
      relationIds: [],
      relationsChanged: false,
      coEditors: [],
    });
    expect(state.note).toMatchObject({ visibility: 'private', coEditors: [] });
    expect(state.lastPublish).toEqual({ kind: 'published', revision: 1 });
    // 前の公開範囲で公開されていれば、ほかの画面の公開なので、確かめ直させる
    const other = run(lostIt, {
      type: 'publicationChecked',
      published: { visibility: 'public', revision: 1, outdated: false, content },
    }).state;
    expect(other.publishTrouble).toEqual({ kind: 'notPublished' });
    expect(other.targetChanged).toMatchObject({ visibility: 'public', publishedRevision: 1 });
  });

  it('知らせをやめた公開の結果が分からず、同じ内容が知らせを残して公開されていれば、公開できたとはしない', () => {
    const clearing = (state: AutosaveState) => ({ ...publish(state), clearOutdated: true });
    const lostIt = run(existing(), clearing, lost).state;
    const seen = (outdated: boolean): AutosaveEvent => ({
      type: 'publicationChecked',
      published: { visibility: 'public', revision: 1, outdated, content: existing().saved },
    });
    expect(run(lostIt, seen(true)).state.publishTrouble).toEqual({ kind: 'notPublished' });
    expect(run(lostIt, seen(false)).state.lastPublish).toMatchObject({ kind: 'published' });
    // 残すとしていたなら、知らせがあっても公開できている
    const keeping = run(existing(), publish, lost).state;
    expect(run(keeping, seen(true)).state.lastPublish).toMatchObject({ kind: 'published' });
  });

  it('ほかの画面で共同編集者だけが変わっていても、確かめた公開先とは違うとみなす', () => {
    const bob = { id: 'u2', handle: 'bob', displayName: 'Bob', disabled: false };
    const confirmed = confirmationOf(existing());
    const { state } = run(existing(), publishTo(toPrivate), {
      type: 'targetChanged',
      current: changed({ publishedRevision: null, coEditors: [bob] }),
    });
    const accepted = run(state, { type: 'acceptTarget' }).state;
    expect(accepted.target.coEditors).toEqual([bob]);
    expect(run(accepted, { type: 'publish', confirmed }).saves).toEqual([]);
  });

  describe('指定した人だけ', () => {
    const hanako = { id: 'u2', handle: 'hanako', displayName: '花子', disabled: false };
    const taro = { id: 'u3', handle: 'taro', displayName: '太郎', disabled: false };
    const shared = (readers: PublishTarget['readers'], publishedRevision: number | null = null) =>
      changed({ version: 3, visibility: 'restricted', readers, publishedRevision });
    const opened = () => initialAutosave({ ...existing().note, ...shared([hanako]) });

    it('宛先がない版は確定済みと書き、共同編集者がいればその名前と公開中の印を出す', () => {
      const target = { ...opened().target, publishedRevision: 1, readers: [] };
      expect(targetLabel(target, publishWords, jaNoteWords)).toContain('バージョン 1 を確定済み');
      const label = targetLabel({ ...target, coEditors: [taro] }, publishWords, jaNoteWords);
      expect(label).toContain('共同編集者：太郎 @taro');
      expect(label).toContain('バージョン 1 を公開中');
    });

    it('選んだ読める人を、公開の要求に入れて送る', () => {
      const audience = { visibility: 'restricted', readers: [hanako, taro] } as const;
      expect(run(opened(), publishTo({ ...audience, readers: [hanako, taro] })).saves).toEqual([
        { kind: 'publish', id: 'n1', version: 3, target: opened().target, audience },
      ]);
      // 選び直さなければ、公開範囲は変えない
      expect(run(opened(), publish).saves[0]).not.toHaveProperty('audience');
    });

    it('ほかの画面で読める人だけが変わって止められたら、だれが読めるかを名前で比べさせ、古い確認では公開しない', () => {
      const before = opened();
      const stopped = run(before, publish, {
        type: 'targetChanged',
        current: shared([hanako, taro]),
      }).state;
      const label = (target: PublishTarget) => targetLabel(target, publishWords, jaNoteWords);
      expect(label(stopped.target)).toBe('指定した人だけ（花子）・まだ公開していない');
      expect(label(stopped.targetChanged ?? stopped.target)).toBe(
        '指定した人だけ（花子、太郎）・まだ公開していない',
      );
      const accepted = run(stopped, { type: 'acceptTarget' }).state;
      expect(run(accepted, { type: 'publish', confirmed: confirmationOf(before) }).saves).toEqual(
        [],
      );
      expect(run(accepted, publish).saves.at(-1)).toMatchObject({
        kind: 'publish',
        target: { readers: [hanako, taro] },
      });
    });

    it('公開中の版を読んでも読める人は分からないので、公開範囲と版が同じなら確かめ直させない', () => {
      const state = initialAutosave({ ...existing().note, ...shared([hanako], 2) });
      const seen = { visibility: 'restricted', publishedRevision: 2 } as const;
      expect(run(state, { type: 'publicationSeen', current: seen }).state.targetChanged).toBeNull();
      // 公開範囲が指定した人だけでなくなっていれば、読める人はいない（前の一覧を付けて公開し、また止められない）
      const open = run(state, {
        type: 'publicationSeen',
        current: { ...seen, visibility: 'public' },
      });
      expect(open.state.targetChanged).toEqual({
        relationIds: [],
        relationsChanged: false,
        ...seen,
        visibility: 'public',
        readers: [],
        coEditors: [],
      });
      const newer = run(state, {
        type: 'publicationSeen',
        current: { ...seen, publishedRevision: 3 },
      });
      expect(newer.state.targetChanged).toEqual({
        ...seen,
        publishedRevision: 3,
        readers: [hanako],
        coEditors: [],
        relationIds: [],
        relationsChanged: false,
      });
    });
  });

  it('秘密情報を確かめて送り直すときも、公開先を付ける', () => {
    const { saves } = run(
      shownPrivate(),
      { type: 'edited', draft: appended },
      publish,
      saved(4),
      secretsFound,
      publishConfirmingSecrets,
    );
    expect(saves.at(-1)).toEqual({
      kind: 'publish',
      id: 'n1',
      version: 4,
      target: opened,
      confirmSecrets: true,
    });
  });

  it('本文の食い違い（409 CONFLICT）を読み込んで解いても、公開先は確かめたもののまま', () => {
    const { state } = run(
      shownPrivate(),
      { type: 'edited', draft: appended },
      save,
      { type: 'conflicted', current: changed({ version: 9, markdown: 'ほかの画面の本文' }) },
      loadLatest(),
    );
    expect(state.target).toEqual(opened);
  });
});

describe('ログアウトの前の保存（logoutStep）', () => {
  const step = (
    state: AutosaveState,
    retried: boolean,
    attachments: WaitingAttachments = { uploading: 0, failed: 0 },
  ) => logoutStep(state, attachments, retried);
  const failedSave = () => run(existing(), edited('題', 'A'), save, lost).state;

  it('保存済み、または何も書いていない新しいノートなら済んでいる', () => {
    expect(step(existing(), false)).toBe('done');
    expect(step(newAutosave('k1'), false)).toBe('done');
  });

  it('入力を待っている未保存の変更があれば保存する', () => {
    expect(step(run(existing(), edited('題', 'A')).state, false)).toBe('save');
  });

  it('送っている最中は返るのを待つ', () => {
    expect(step(run(existing(), edited('題', 'A'), save).state, false)).toBe('wait');
    expect(step(run(existing(), publish).state, false)).toBe('wait');
  });

  it('保存に失敗していたら一度だけ保存し直し、保存し直したあとの失敗では断る', () => {
    const state = failedSave();
    expect(statusLabel(state)).toBe('failed');
    expect(step(state, false)).toBe('retry');
    expect(step(state, true)).toBe('refuse');
  });

  it('公開に失敗しただけ（断られた・結果が分からない）なら、内容は保存してあるので済んでいる', () => {
    for (const failure of [rejected('公開できませんでした'), lost]) {
      expect(step(run(existing(), publish, failure).state, false)).toBe('done');
    }
  });

  it('作れたか分からない新しいノートは、何も書いていなくても済んでいない（作成を送り直して確かめる）', () => {
    const lostCreate = run(newAutosave('k1'), edited('', '現象'), save, lost).state;
    expect(step(lostCreate, false)).toBe('retry');
    const cleared = run(lostCreate, edited('', ''));
    expect(step(cleared.state, false)).toBe('save');
  });

  it('ほかの画面の更新と食い違っていれば断る', () => {
    const conflicted = run(existing(), edited('題', 'A'), save, {
      type: 'conflicted',
      current: latest(4, '題', '別の本文'),
    }).state;
    expect(step(conflicted, false)).toBe('refuse');
  });

  it('送っている添付は本文に入るまで待ち、送れなかった添付が残っていれば、書いた分を保存してから断る', () => {
    const written = run(existing(), edited('題', 'A')).state;
    expect(step(written, false, { uploading: 1, failed: 1 })).toBe('wait');
    expect(step(written, false, { uploading: 0, failed: 1 })).toBe('save');
    expect(step(existing(), false, { uploading: 0, failed: 1 })).toBe('refuse');
  });
});

describe('作ったノートの書く画面の URL（editPathOnceCreated）', () => {
  const created = () =>
    run(
      newAutosave('k1'),
      edited('', '現象'),
      save,
      createdAs({ title: '', tags: [], emoji: null, aiGenerated: false, markdown: '現象' }),
    ).state;

  it('新しいノートの書く画面にいれば、作ったノートの書く画面の URL にする', () => {
    expect(editPathOnceCreated(created(), '/notes/new')).toBe('/notes/n1/edit');
  });

  it('作る前は変えない', () => {
    expect(editPathOnceCreated(newAutosave('k1'), '/notes/new')).toBeNull();
  });

  it('画面の中でほかのページへ移ったあとに作成が返っても、移った先の URL は変えない', () => {
    expect(editPathOnceCreated(created(), '/notes')).toBeNull();
    expect(editPathOnceCreated(created(), '/notes/n9')).toBeNull();
  });
});

describe('新しいノートの書く画面が、ほかの原稿で作ったノートの URL に出たか（editsOtherNote）', () => {
  const created = () =>
    run(
      newAutosave('k1'),
      edited('', '現象'),
      save,
      createdAs({ title: '', tags: [], emoji: null, aiGenerated: false, markdown: '現象' }),
    ).state;

  it('この原稿で作ったノートの書く画面の URL なら、この原稿のまま', () => {
    expect(editsOtherNote(created(), '/notes/n1/edit')).toBe(false);
  });

  it('新しいノートの URL なら、この原稿のまま（作成が返る前も、返ったあとに URL を変える前も）', () => {
    expect(editsOtherNote(newAutosave('k1'), '/notes/new')).toBe(false);
    expect(editsOtherNote(created(), '/notes/new')).toBe(false);
  });

  it('ほかのノートの書く画面の URL なら、別の原稿（戻る・進むで、前に同じ画面で書いたノートの履歴に来た）', () => {
    expect(editsOtherNote(created(), '/notes/n9/edit')).toBe(true);
    expect(editsOtherNote(newAutosave('k1'), '/notes/n1/edit')).toBe(true);
  });
});

describe('ログアウトが待つ、送った要求の結果（keptAfter）', () => {
  it('保存できたなら数え、保存に失敗したか食い違ったなら数えない', () => {
    const sending = run(existing(), edited('題', 'A'), save).state;
    expect(keptAfter(run(sending, saved(4)).state)).toBe(true);
    expect(keptAfter(run(sending, lost).state)).toBe(false);
    expect(
      keptAfter(run(sending, { type: 'conflicted', current: latest(4, '題', '別の本文') }).state),
    ).toBe(false);
  });

  it('送り直した作成に、ほかの画面で書き換えた下書きが返って食い違いになったら数えない', () => {
    const local: Draft = { title: '', tags: [], emoji: null, aiGenerated: false, markdown: '現象' };
    const { state } = run(
      newAutosave('k1'),
      edited(local.title, local.markdown),
      save,
      lost,
      save,
      createdAs({ ...local, markdown: 'ほかの画面で書き換えた' }),
    );
    expect(state.status.kind).toBe('conflict');
    expect(keptAfter(state)).toBe(false);
  });

  it('結果の分からなかった更新が届いていたと食い違いで分かれば、保存できたとして数える', () => {
    const { state } = run(existing(), edited('題', 'A'), save, lost, save, {
      type: 'conflicted',
      current: { ...latest(4, '題', 'A'), lastEditedByType: 'human' },
    });
    expect(statusLabel(state)).toBe('saved');
    expect(keptAfter(state)).toBe(true);
  });

  it('公開に失敗しただけなら、内容は保存してあるので数える', () => {
    for (const failure of [rejected('公開できませんでした'), lost]) {
      expect(keptAfter(run(existing(), publish, failure).state)).toBe(true);
    }
  });
});

describe('添付が本文に入るのを待つ間の公開', () => {
  const uploading = (n: number) => ({ uploading: n, failed: 0 });

  it('添付を送っている間は「公開する」を押せず、わけと残りの件数を出す。送り終えたら押せる', () => {
    expect(canPublish(existing(), uploading(1))).toBe(false);
    expect(publishWaitReason(existing(), uploading(1), publishWords)).toBe(
      '添付をアップロード中（残り 1 件）',
    );
    expect(publishWaitReason(existing(), uploading(2), publishWords)).toBe(
      '添付をアップロード中（残り 2 件）',
    );

    expect(canPublish(existing(), noAttachments)).toBe(true);
    expect(publishWaitReason(existing(), noAttachments, publishWords)).toBeNull();
  });

  it('秘密情報で止められたあとの「確かめたので公開する」も、添付を送っている間は押せない', () => {
    const stopped = run(existing(), publish, secretsFound).state;
    expect(stopped.secretsFound).not.toBeNull();

    expect(canPublish(stopped, uploading(1))).toBe(false);
    expect(publishWaitReason(stopped, uploading(1), publishWords)).toBe(
      '添付をアップロード中（残り 1 件）',
    );
    expect(canPublish(stopped, noAttachments)).toBe(true);
  });

  it('送れなかった添付が残っている間も押せない。わけはボタンの下に出し続けるので、ここでは返さない', () => {
    const failed = { uploading: 0, failed: 1 };
    expect(canPublish(existing(), failed)).toBe(false);
    expect(publishWaitReason(existing(), failed, publishWords)).toBeNull();
    expect(publishWaitReason(existing(), { uploading: 1, failed: 1 }, publishWords)).toBeNull();
  });

  it('ほかのわけで押せないとき（公開した版から変えていない、公開を送っている）は、添付のわけを出さない', () => {
    const unchanged = run(existing(), publish, published(3, 1)).state;
    expect(publishWaitReason(unchanged, uploading(1), publishWords)).toBeNull();
    expect(
      publishWaitReason(run(existing(), publish).state, uploading(1), publishWords),
    ).toBeNull();
  });
});

describe('公開の確認（確かめた内容を固定して送る）', () => {
  it('確かめたあとに題・タグ・本文が変わったら、古い確認では公開しない', () => {
    const confirmed = confirmationOf(existing());
    for (const change of [
      edited('別の題', '本文'),
      edited('題', '本文', ['tag']),
      edited('題', '本文\n追記'),
    ]) {
      const { state, saves } = run(existing(), change, { type: 'publish', confirmed });
      expect(saves).toEqual([]);
      expect(state.publishWanted).toBeNull();
    }
  });

  it('確かめた題・タグ・本文と公開先をそのまま送る', () => {
    const typed = run(existing(), edited('題', '1 行だけ', ['メモ'])).state;
    const { saves } = run(typed, { type: 'publish', confirmed: confirmationOf(typed) }, saved(4));
    expect(saves).toEqual([
      {
        kind: 'update',
        id: 'n1',
        version: 3,
        draft: {
          title: '題',
          tags: ['メモ'],
          emoji: null,
          aiGenerated: false,
          markdown: '1 行だけ',
        },
      },
      { kind: 'publish', id: 'n1', version: 4, target: unpublished },
    ]);
  });

  it('題も本文も空白だけなら公開しない（タグだけでも空とみなす）', () => {
    for (const blank of [edited('', ''), edited('  ', '\n\n'), edited('', ' ', ['tag'])]) {
      const typed = run(existing(), blank).state;
      expect(canPublish(typed, noAttachments)).toBe(false);
      expect(run(typed, publish).saves).toEqual([]);
    }
  });
});

describe('確認を開くボタン（canOpenPublish・publishWaitReason）', () => {
  it('空のノートでは押せず、書けば押せるとわけを出す', () => {
    const blank = newAutosave('k1');
    expect(canOpenPublish(blank, noAttachments)).toBe(false);
    expect(publishWaitReason(blank, noAttachments, publishWords)).toBe(
      'タイトルか本文を入力すると、公開設定に進めます',
    );
  });

  it('1 行だけでも押せる。題がなくても、まだ作り終えていなくても押せる（開くと保存する）', () => {
    const typed = run(newAutosave('k1'), edited('', '1 行')).state;
    expect(canOpenPublish(typed, noAttachments)).toBe(true);
    expect(publishWaitReason(typed, noAttachments, publishWords)).toBeNull();
    // 確定は作ってから
    expect(canPublish(typed, noAttachments)).toBe(false);
    expect(
      run(
        typed,
        save,
        createdAs({ title: '', tags: [], emoji: null, aiGenerated: false, markdown: '1 行' }),
      ).state.note.id,
    ).toBe('n1');
  });

  it('[[題]] から開いたまま何も書いていなければ、作るものがないので押せない', () => {
    const opened = newAutosave('k1', '未作成のノート');
    expect(canOpenPublish(opened, noAttachments)).toBe(false);
  });

  it('添付を送っている間・送れなかった添付がある間は押せず、そのわけを出す', () => {
    expect(canOpenPublish(existing(), { uploading: 1, failed: 0 })).toBe(false);
    expect(publishWaitReason(existing(), { uploading: 1, failed: 0 }, publishWords)).toBe(
      '添付をアップロード中（残り 1 件）',
    );
    expect(canOpenPublish(existing(), { uploading: 0, failed: 1 })).toBe(false);
  });

  it('公開した版から変えていなければ押せない。公開先が変わったと分かっていても、確かめ直すために押せる', () => {
    const unchanged = run(existing(), publish, published(3, 1)).state;
    expect(canOpenPublish(unchanged, noAttachments)).toBe(false);

    const stopped = run(existing(), edited('題', 'A'), publish, saved(4), {
      type: 'targetChanged',
      current: { ...latest(4, '題', 'A'), visibility: 'private' },
    }).state;
    expect(canOpenPublish(stopped, noAttachments)).toBe(true);
    expect(canPublish(stopped, noAttachments)).toBe(false);
  });
});

describe('確認のために読んだ公開中の版（publicationSeen）', () => {
  const published2 = () =>
    initialAutosave({
      ...refOf({ ...latest(3, '題', '本文'), publishedRevision: 2 }),
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '本文\n追記',
    });

  it('確かめる公開先と違えば、いまの公開先を出して確かめ直させる', () => {
    const current: PublishTarget = {
      visibility: 'public',
      publishedRevision: 3,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    };
    const { state } = run(published2(), { type: 'publicationSeen', current });
    expect(state.targetChanged).toEqual(current);
    expect(state.target).toEqual({
      visibility: 'public',
      publishedRevision: 2,
      readers: [],
      coEditors: [],
      relationIds: [],
      relationsChanged: false,
    });
  });

  it('同じなら何も変えない', () => {
    const before = published2();
    const { state } = run(before, {
      type: 'publicationSeen',
      current: { visibility: 'public', publishedRevision: 2 },
    });
    expect(state).toBe(before);
  });

  it('公開を送っているあいだは、応答に任せて変えない', () => {
    const publishing = run(published2(), publish).state;
    const { state } = run(publishing, {
      type: 'publicationSeen',
      current: { visibility: 'public', publishedRevision: 3 },
    });
    expect(state.targetChanged).toBeNull();
  });
});

describe('確認で見せる秘密情報（secretsToConfirm）', () => {
  const withSecrets = (secrets: { findings: (typeof finding)[]; complete: boolean }) =>
    initialAutosave({
      ...refOf({ ...latest(3, '題', '本文'), secrets }),
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '本文',
    });

  it('いまの内容を保存したときに見つけたものを、確定の前に見せる。確かめて押せば、確かめた印を付けて送る', () => {
    const found = withSecrets({ findings: [finding], complete: true });
    expect(secretsToConfirm(found)).toEqual({ findings: [finding], complete: true });
    expect(run(found, publishConfirmingSecrets).saves).toEqual([
      { kind: 'publish', id: 'n1', version: 3, target: unpublished, confirmSecrets: true },
    ]);
  });

  it('題を変えて保存中に確定したら、前の題で見つけた警告では確かめた印を付けない（変えた題は調べていない）', () => {
    const scan = { findings: [finding], complete: true };
    for (const before of [withSecrets(scan), run(existing(), publish, secretsFound).state]) {
      const saving = run(before, edited('見出し', '本文'), save).state;
      expect(secretsToConfirm(saving)).toBeNull();
      expect(run(saving, publishConfirmingSecrets, saved(4)).saves).toEqual([
        { kind: 'publish', id: 'n1', version: 4, target: unpublished },
      ]);
    }
  });

  it('調べきれなかったことも見せる（見つけたものとは別に）', () => {
    const incomplete = withSecrets({ findings: [], complete: false });
    expect(secretsToConfirm(incomplete)).toEqual({ findings: [], complete: false });
  });

  it('何もなければ見せず、確かめた印も付けない', () => {
    expect(secretsToConfirm(existing())).toBeNull();
    expect(run(existing(), publishConfirmingSecrets).saves).toEqual([
      { kind: 'publish', id: 'n1', version: 3, target: unpublished },
    ]);
  });

  it('いまの内容をまだ保存していなければ、調べた結果がないので見せず、確かめた印も付けない（サーバーが調べて止める）', () => {
    const typed = run(
      withSecrets({ findings: [finding], complete: true }),
      edited('題', '書き換えた'),
    ).state;
    expect(secretsToConfirm(typed)).toBeNull();
    expect(run(typed, publishConfirmingSecrets, saved(4)).saves.at(-1)).toEqual({
      kind: 'publish',
      id: 'n1',
      version: 4,
      target: unpublished,
    });
  });

  it('公開で止められた一覧も見せる', () => {
    const stopped = run(existing(), publish, secretsFound).state;
    expect(secretsToConfirm(stopped)).toEqual({ findings: [finding], complete: true });
  });
});

describe('この画面での公開の結果（lastPublish）', () => {
  /** 版 3 を公開中で、公開していない変更があるノート */
  const revised = () =>
    initialAutosave({
      trashScope: 'a'.repeat(64),
      createdByType: 'human',
      id: 'n1',
      version: 3,
      visibility: 'public',
      publishedRevision: 3,
      readers: [],
      coEditors: [],
      hasUnpublishedChanges: true,
      hasUnpublishedAgentEdits: false,
      relationIds: [],
      relationsChanged: false,
      acceptsComments: true,
      secrets: { findings: [], complete: true },
      updatedAt: SAVED_AT,
      title: '題',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '本文',
    });

  it('公開できたら、その版の番号を残す', () => {
    const { state } = run(existing(), publish, published(3, 1));
    expect(state.lastPublish).toEqual({ kind: 'published', revision: 1 });
  });

  it('サーバーが変化なしで返した（公開中の版が押したときのまま）ら、公開したとはしない', () => {
    const { state } = run(revised(), publish, published(3, 3));
    expect(state.lastPublish).toEqual({ kind: 'unchanged' });
  });

  it('次に確定を押したら下ろす（断られた確定でも、前の結果と取り違えない）', () => {
    const done = run(existing(), publish, published(3, 1), edited('題', '続き')).state;
    expect(run(done, publish).state.lastPublish).toBeNull();
    const stale = { type: 'publish', confirmed: confirmationOf(existing()) } as const;
    expect(run(done, stale).state.lastPublish).toBeNull();
  });

  it('結果が分からなかった公開を、公開中の版を読んで確かめられたときも残す', () => {
    const { state } = run(existing(), publish, lost, {
      type: 'publicationChecked',
      published: {
        visibility: 'public',
        revision: 1,
        outdated: false,
        content: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '本文' },
      },
    });
    expect(state.lastPublish).toEqual({ kind: 'published', revision: 1 });
  });

  it('読んで確かめた公開中の版が押したときの版のままなら、公開したとはしない', () => {
    const { state } = run(revised(), publish, lost, {
      type: 'publicationChecked',
      published: {
        visibility: 'public',
        revision: 3,
        outdated: false,
        content: { title: '題', tags: [], emoji: null, aiGenerated: false, markdown: '本文' },
      },
    });
    expect(state.lastPublish).toEqual({ kind: 'unchanged' });
  });

  it('止められた・失敗した公開では残さない', () => {
    for (const failure of [secretsFound, rejected('公開できませんでした'), lost]) {
      expect(run(existing(), publish, failure).state.lastPublish).toBeNull();
    }
  });
});

describe('次に保存するまでの時間', () => {
  it('入力が止まれば 1.5 秒で、打ち続けていても保存していない入力ができて 10 秒で保存する', () => {
    expect(autosaveDelay(0)).toBe(1500);
    expect(autosaveDelay(8500)).toBe(1500);
    expect(autosaveDelay(9400)).toBe(600);
    expect(autosaveDelay(12_000)).toBe(0);
  });
});

describe('ほかの人と交代で書く', () => {
  const HANAKO = { id: 'u-hanako', handle: 'hanako', displayName: '花子', disabled: false };
  /** 花子が書いている下書き */
  const byHanako = (version: number, markdown: string): NoteDraft => ({
    ...latest(version, '題', markdown),
    editing: { generation: 3, editor: HANAKO, startedAt: SAVED_AT, lastEditedAt: SAVED_AT },
  });
  const beingEdited = (current: NoteDraft): AutosaveEvent => ({
    type: 'beingEdited',
    since: null,
    current,
  });
  const took = (current: NoteDraft): AutosaveEvent => ({ type: 'tookOver', current });

  it('保存できていない入力がなければ、ほかの人の書いた内容を映しながら待ち、保存も公開もしない', () => {
    const { state, saves } = run(
      existing(),
      beingEdited(byHanako(4, '花子の文')),
      beingEdited(byHanako(5, '花子の文の続き')),
      save,
      saveNow,
      publish,
    );
    expect(state.draft.markdown).toBe('花子の文の続き');
    expect(statusLabel(state)).toBeNull();
    expect(canOpenPublish(state, noAttachments)).toBe(false);
    expect(confirmLeave(state, noAttachments)).toBe(false);
    expect(logoutStep(state, noAttachments, false)).toBe('done');
    expect(saves).toEqual([]);
  });

  it('保存を断られたら、手元の入力を消さずに残し、保存したことにしない', () => {
    const { state } = run(
      existing(),
      edited('題', '私の文'),
      save,
      beingEdited(byHanako(3, '本文')),
    );
    expect(state.draft.markdown).toBe('私の文');
    expect(statusLabel(state)).toBe('stopped');
    expect(keptAfter(state)).toBe(false);
    expect(confirmLeave(state, noAttachments)).toBe(true);
    expect(logoutStep(state, noAttachments, false)).toBe('refuse');
  });

  it('引き継ぎに失敗した後で外した人を、引き継ぎ直しても原稿と公開先に戻さない', () => {
    const bob = { id: 'u-bob', handle: 'bob', displayName: 'Bob', disabled: false };
    const current = { ...latest(3, '題', '本文'), coEditors: [HANAKO] };
    const { state } = run(
      existing(),
      beingEdited({ ...byHanako(3, '本文'), coEditors: [HANAKO] }),
      { type: 'takeOver', generation: 3 },
      {
        type: 'coEditorsChanged',
        trashScope: 'a'.repeat(64),
        visibility: 'public',
        readers: [],
        coEditors: [HANAKO, bob],
      },
      { type: 'takeOverFailed', message: '通信できませんでした' },
      {
        type: 'coEditorsChanged',
        trashScope: 'a'.repeat(64),
        visibility: 'public',
        readers: [],
        coEditors: [HANAKO],
      },
      { type: 'takeOver', generation: 3 },
      took(current),
    );
    expect(state.note).toMatchObject({ coEditors: [HANAKO] });
    expect(state.target.coEditors).toEqual([HANAKO]);
    expect(state.status.kind).toBe('idle');
  });

  it('読み直しの応答に招待した人がいれば、届いた読者と確認値を一緒に使う', () => {
    const before = latest(1, '題', '本文');
    const now = { ...before, coEditors: [HANAKO], trashScope: 'b'.repeat(64) };
    const response = {
      ...now,
      visibility: 'restricted' as const,
      readers: [{ ...HANAKO, id: 'u-bob', handle: 'bob' }],
      trashScope: 'c'.repeat(64),
    };
    expect(withLaterPeople(response, laterPeople(before, now))).toEqual(response);
    for (const other of [
      { ...HANAKO, id: 'u-other' },
      { ...HANAKO, disabled: !HANAKO.disabled },
    ]) {
      const old = { ...before, coEditors: [other] };
      expect(withLaterPeople(old, laterPeople(before, now))).toMatchObject({
        coEditors: [HANAKO],
        trashScope: now.trashScope,
      });
    }
  });

  it('公開先の変更と招待のたびに移動の確認値も受け取る', () => {
    const current = { ...existing().target, visibility: 'public' as const };
    const after = run(existing(), {
      type: 'audienceChanged',
      version: 1,
      current,
      trashScope: 'b'.repeat(64),
    }).state;
    expect(after.note).toMatchObject({ trashScope: 'b'.repeat(64) });
    const { state } = run(after, {
      type: 'coEditorsChanged',
      ...current,
      coEditors: [HANAKO],
      trashScope: 'c'.repeat(64),
    });
    expect(state.note).toMatchObject({ trashScope: 'c'.repeat(64) });
  });

  it('引き継ぎを待つ間に確定した招待を、引き継いだ原稿と公開先の両方に残す', () => {
    const bob = { id: 'u-bob', handle: 'bob', displayName: 'Bob', disabled: false };
    const coEditors = [HANAKO, bob];
    const { state } = run(
      existing(),
      beingEdited({ ...byHanako(3, '本文'), coEditors: [HANAKO] }),
      { type: 'takeOver', generation: 3 },
      {
        type: 'coEditorsChanged',
        trashScope: 'a'.repeat(64),
        visibility: 'public',
        readers: [],
        coEditors,
      },
      took({ ...latest(3, '題', '本文'), coEditors: [HANAKO] }),
    );
    expect(state).toMatchObject({ note: { coEditors }, target: { coEditors } });
  });

  it.each(['招待', '公開先の変更'])('%sが先でも確かめ直す公開先に招待を反映する', (first) => {
    const invite: AutosaveEvent = {
      type: 'coEditorsChanged',
      trashScope: 'a'.repeat(64),
      visibility: 'public',
      readers: [],
      coEditors: [HANAKO],
    };
    const changed: AutosaveEvent = { type: 'targetChanged', current: latest(3, '題', '本文') };
    const { state } = run(
      existing(),
      publish,
      ...(first === '招待' ? [invite, changed] : [changed, invite]),
      { type: 'acceptTarget' },
    );
    expect(state.target.coEditors).toEqual([HANAKO]);
  });

  it('公開を断られて交代を知ったときにも、送信後に確定した招待を残す', () => {
    const { state } = run(
      existing(),
      publish,
      {
        type: 'coEditorsChanged',
        trashScope: 'a'.repeat(64),
        visibility: 'public',
        readers: [],
        coEditors: [HANAKO],
      },
      beingEdited(byHanako(3, '本文')),
    );
    expect(state.note).toMatchObject({ coEditors: [HANAKO] });
    expect(state.status).toMatchObject({ kind: 'beingEdited', current: { coEditors: [HANAKO] } });
  });

  it('保存の応答が送った文と違っても、上書きするときに招待を取り消さない', () => {
    const { state } = run(
      existing(),
      edited('題', '私の文'),
      save,
      {
        type: 'coEditorsChanged',
        trashScope: 'a'.repeat(64),
        visibility: 'public',
        readers: [],
        coEditors: [HANAKO],
      },
      { type: 'saved', current: latest(4, '題', '別の文') },
      { type: 'overwrite' },
    );
    expect(state.note).toMatchObject({ version: 4, coEditors: [HANAKO] });
  });

  it('引き継ぐと、残っていた入力を続けて保存する。続けて押しても 1 回だけ送る', () => {
    const { state, saves } = run(
      existing(),
      edited('題', '私の文'),
      save,
      beingEdited(byHanako(3, '本文')),
      { type: 'takeOver', generation: 3 },
      { type: 'takeOver', generation: 3 },
      took(latest(3, '題', '本文')),
      saved(4),
    );
    expect(saves).toMatchObject([
      { kind: 'update', version: 3 },
      { kind: 'takeOver', generation: 3, id: 'n1' },
      { kind: 'update', version: 3, draft: { markdown: '私の文' } },
    ]);
    expect(statusLabel(state)).toBe('saved');
  });

  it('ほかの人が書き進めたあとに引き継いだら、上書きせずに、残っていた入力とどちらを残すか選ばせる', () => {
    const { state, saves } = run(
      existing(),
      edited('題', '私の文'),
      save,
      beingEdited(byHanako(3, '本文')),
      { type: 'takeOver', generation: 3 },
      took(latest(4, '題', '花子の文')),
    );
    expect(state.status).toMatchObject({ kind: 'conflict', current: { markdown: '花子の文' } });
    expect(state.draft.markdown).toBe('私の文');
    expect(saves).toHaveLength(2);
  });

  it('編集が終わったと分かったら、その内容から続けて書ける', () => {
    const { state } = run(existing(), beingEdited(byHanako(4, '花子の文')), (s) => ({
      type: 'shownAgain',
      since: s.note,
      current: latest(5, '題', '花子の仕上げ'),
    }));
    expect(state).toMatchObject({
      status: { kind: 'idle' },
      note: { version: 5 },
      draft: { markdown: '花子の仕上げ' },
    });
  });

  it('引き継げなければ、わけを出して待ち続け、もう一度押せる', () => {
    const { state, saves } = run(
      existing(),
      beingEdited(byHanako(4, '花子の文')),
      { type: 'takeOver', generation: 3 },
      { type: 'takeOverFailed', message: '通信できませんでした' },
    );
    expect(state.status).toMatchObject({ kind: 'beingEdited', failure: '通信できませんでした' });
    expect(run(state, { type: 'takeOver', generation: 3 }).saves).toHaveLength(1);
    expect(saves).toHaveLength(1);
  });

  it('公開できなかったわけは、ほかの人の書いた内容を映しただけでは下ろさず、書き始めたら下ろす', () => {
    const { state } = run(
      existing(),
      publish,
      { type: 'failed', message: '公開できませんでした', unknown: false },
      beingEdited(byHanako(4, '花子の文')),
      edited('題', '花子の文'),
    );
    expect(state.publishTrouble).toMatchObject({ kind: 'failed' });
    expect(run(state, edited('題', '花子の文と私の文')).state.publishTrouble).toBeNull();
  });

  it('公開を断られたら、公開したことにせず、待つ', () => {
    const { state } = run(existing(), publish, beingEdited(byHanako(3, '本文')));
    expect(state).toMatchObject({ status: { kind: 'beingEdited' }, publishWanted: null });
    expect(state.lastPublish).toBeNull();
  });

  /** 待っている間か、ほかのタブから戻ったときに読んだ下書き */
  const read =
    (current: NoteDraft) =>
    (s: AutosaveState): AutosaveEvent => ({
      type: 'beingEdited',
      since: s.note,
      current,
    });

  it('待っている間に読み直しても、引き継げなかったわけを消さない', () => {
    const { state } = run(
      existing(),
      beingEdited(byHanako(4, '花子の文')),
      { type: 'takeOver', generation: 3 },
      { type: 'takeOverFailed', message: '通信できませんでした' },
      read(byHanako(5, '花子の文の続き')),
    );
    expect(state.status).toMatchObject({ kind: 'beingEdited', failure: '通信できませんでした' });
  });

  it('公開できたか分からないままほかの人が編集し始めても、知らせを消さず、確かめた結果を受け取る', () => {
    const waiting = run(existing(), publish, lost, read(byHanako(4, '花子の文'))).state;
    expect(waiting.publishTrouble).toMatchObject({ kind: 'unknown' });
    const { state } = run(waiting, { type: 'publicationChecked', published: null });
    expect(state.publishTrouble).toEqual({ kind: 'notPublished' });
  });

  it('公開を送っている間に読んだ下書きは使わず、公開の応答に任せる', () => {
    const publishing = run(existing(), publish).state;
    expect(run(publishing, read(byHanako(3, '本文'))).state).toBe(publishing);
  });

  it('食い違いを選んでいる間に、ほかの人が編集していると分かっても、選ぶ画面のままにする', () => {
    const conflict = run(existing(), edited('題', '私の文'), save, {
      type: 'conflicted',
      current: latest(5, '題', '花子の文'),
    }).state;
    expect(run(conflict, beingEdited(byHanako(6, '花子の文 2'))).state).toBe(conflict);
  });
});
