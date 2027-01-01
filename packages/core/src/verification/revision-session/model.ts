/**
 * 編集セッションと版のモデル。
 *
 * 同じノートに対して、2 つのタブ（同じ人のものか、持ち主と共同編集者のもの）、持ち主の AI（トークン経由のエージェント）、
 * 1 分ごとに動く版の区切りのジョブが、あらゆる順番で動いたときに、
 * 版の約束が崩れないかを explore() ですべての順番について確かめる。
 *
 * 1 つの遷移は、実装では 1 つの DB トランザクションに当たる（notes の行を FOR NO KEY UPDATE で押さえる）。
 * 遷移を 2 つのトランザクションに分けると約束が崩れることを、rules の壊れた版で示している。
 */

import {
  defaultRevisionSettings,
  type RevisionSettings,
  type RevisionTrigger,
  sessionCloseReason,
} from '../../domain/revision.js';
import type { Spec, Step } from '../explore.js';

/** 状態数を抑えるため、実際の 10 分・60 分を 2 分・3 分に縮める。「止まった時間 < セッションの最大長」の大小は保つ */
export const IDLE_MINUTES = 2;
export const MAX_SESSION_MINUTES = 3;
/** 時計を進める上限（分） */
export const MAX_MINUTES = 4;
/** 本文を書き換える回数の上限（自動保存・AI の書き込み・版の復元の合計） */
export const MAX_WRITES = 5;

const MINUTE = 60_000;
export const modelSettings: RevisionSettings = {
  ...defaultRevisionSettings,
  idleMs: IDLE_MINUTES * MINUTE,
  maxSessionMs: MAX_SESSION_MINUTES * MINUTE,
};

/**
 * 実装が守るべき決まり。true が正しい実装。
 * false にした壊れた版で、各性質が実際に破れることをテストで確かめる。
 */
export interface Rules {
  /** 区切りのジョブは、同じトランザクションの中でセッションを読み直し、版を作り、セッションを閉じる */
  workerClosesInOneTransaction: boolean;
  /** 「公開する」は、開いているセッションがあるときだけ版を作る */
  publishOnlyClosesOpenSession: boolean;
  /** AI が書く前に、開いている人のセッションを人の版として閉じる */
  agentClosesHumanSessionFirst: boolean;
  /** 版を戻す前に、開いているセッションを版として閉じる */
  restoreClosesSessionFirst: boolean;
  /** 版を戻したらバージョン番号を上げる（ほかのタブの自動保存を 409 にする） */
  restoreBumpsVersion: boolean;
  /** 版を戻すときは確認した下書きと同じ番号か照合する */
  restoreChecksVersion: boolean;
  /** 「公開する」は If-Match のバージョン番号を照合し、食い違えば 409 にする */
  publishChecksVersion: boolean;
  /** 本文を書く・戻す・公開するのは、ほかの人のセッションが開いていれば断る（NOTE_BEING_EDITED） */
  onlyEditorWrites: boolean;
  /** 引き継ぐときは、相手のセッションを相手の版にして閉じてから、自分のセッションを開く */
  takeoverClosesSession: boolean;
  /** 引き継いでからまだ書いていないセッションは、版を作らずに閉じる */
  unwrittenSessionLeavesNoRevision: boolean;
}

export const correctRules: Rules = {
  workerClosesInOneTransaction: true,
  publishOnlyClosesOpenSession: true,
  agentClosesHumanSessionFirst: true,
  restoreClosesSessionFirst: true,
  restoreBumpsVersion: true,
  restoreChecksVersion: true,
  publishChecksVersion: true,
  onlyEditorWrites: true,
  takeoverClosesSession: true,
  unwrittenSessionLeavesNoRevision: true,
};

export type CloseReason = typeof sessionCloseReason;

type Tab = 'tab1' | 'tab2';
const TABS: Tab[] = ['tab1', 'tab2'];

type Person = 'owner' | 'coEditor';
/** 本文を書いたもの。AI は持ち主のトークンで動く */
type Writer = Person | 'agent';
/** タブを開いている人 */
export type TabPeople = Record<Tab, Person>;
export const samePerson: TabPeople = { tab1: 'owner', tab2: 'owner' };
export const twoPeople: TabPeople = { tab1: 'owner', tab2: 'coEditor' };

/** 画面や AI が直前に読んだ内容。body は本文の識別番号（書き換えるたびに新しい番号） */
interface Loaded {
  baseVersion: number;
  baseBody: number;
}

export interface State {
  /** 経過した分 */
  now: number;
  /** 区切りのジョブが最後に動いた分。1 分に 1 回動く */
  workerRanAt: number;
  /** 2 つのトランザクションに分けた区切りのジョブが、読んだ時点で覚えた本文（壊れた版でだけ使う） */
  workerSnapshot: number | null;
  note: {
    body: number;
    version: number;
    /** 編集中の人。セッションが開いていなければ、下の 2 つと同じく null */
    editor: Person | null;
    sessionStartedAt: number | null;
    /** 引き継いでからまだ書いていなければ null */
    lastEditedAt: number | null;
  };
  /** 版の本文を古い順に。作成者ときっかけは版を作る遷移で検査し、状態には持たない */
  revisions: number[];
  /** 公開中の版の本文。まだ公開していなければ null。ほかの人に見えるのはこれだけ */
  published: number | null;
  tabs: { tab1: Loaded | null; tab2: Loaded | null };
  agent: Loaded | null;
  writes: number;
  /** 検証用: まだどの版にも入っていない書き込みを書いたもの */
  pending: Writer[];
}

const initial: State = {
  now: 0,
  workerRanAt: 0,
  workerSnapshot: null,
  // POST /notes で作った直後の空のノート。本文 0 は空なので版がなくてよい
  note: { body: 0, version: 0, editor: null, sessionStartedAt: null, lastEditedAt: null },
  revisions: [],
  published: null,
  tabs: { tab1: null, tab2: null },
  agent: null,
  writes: 0,
  pending: [],
};

const latestRecorded = (s: State) => s.revisions.at(-1) ?? 0;
const isRecorded = (s: State, body: number) => body === 0 || s.revisions.includes(body);
const addPending = (s: State, writer: Writer): Writer[] =>
  s.pending.includes(writer) ? s.pending : [...s.pending, writer].sort();
const date = (minutes: number) => new Date(minutes * MINUTE);

/** 版を作る。作る時点で「空の版」と「書いたものの混在」（人と AI、持ち主と共同編集者）を検査する */
function createRevision(
  s: State,
  author: Writer,
  _trigger: RevisionTrigger,
  body = s.note.body,
): { state: State; broken: string[] } {
  const broken: string[] = [];
  if (s.pending.length === 0) broken.push('NoEmptyRevision');
  if (s.pending.some((writer) => writer !== author)) broken.push('NoMixedRevision');
  return {
    state: { ...s, revisions: [...s.revisions, body], pending: [] },
    broken,
  };
}

/** セッションが開いていないノートの、セッションの値 */
const closed = { editor: null, sessionStartedAt: null, lastEditedAt: null };

/** 本文を書き換える。書き手が最新を見ていたか、上書きされる本文が版に残っているかを検査する */
function writeBody(
  s: State,
  writer: Loaded,
  options: { author: Writer; sameSessionAutosave: boolean; bumpVersion: boolean },
) {
  const broken: string[] = [];
  if (writer.baseBody !== s.note.body) broken.push('NoLostUpdate');
  if (!options.sameSessionAutosave && !isRecorded(s, s.note.body)) broken.push('NoLostHistory');
  const body = s.writes + 1;
  const state: State = {
    ...s,
    writes: body,
    note: { ...s.note, body, version: s.note.version + (options.bumpVersion ? 1 : 0) },
    pending: addPending(s, options.author),
  };
  return { state, broken };
}

const loaded = (s: State): Loaded => ({ baseVersion: s.note.version, baseBody: s.note.body });

export type SessionOperation =
  | { kind: 'takeover'; actor: Person }
  | { kind: 'refused'; actor: Writer; version: number }
  | { kind: 'save'; actor: Writer; version: number; result: 'updated' | 'conflict' }
  | { kind: 'publish'; actor: Person; version: number; result: 'published' | 'conflict' }
  | { kind: 'restore'; actor: Writer; version: number }
  | { kind: 'revert' }
  | { kind: 'worker'; reason: RevisionTrigger | null };

export type SessionStep = Step<State> & { operation: SessionOperation | null };

export function revisionSessionSpec(
  rules: Rules = correctRules,
  people: TabPeople = samePerson,
  closeReason: CloseReason = sessionCloseReason,
  limits = { minutes: MAX_MINUTES, writes: MAX_WRITES },
): Spec<State, SessionStep> {
  const reasonAt = ({ note }: State, now: number) =>
    note.sessionStartedAt === null
      ? null
      : closeReason(
          {
            startedAt: date(note.sessionStartedAt),
            lastEditedAt: note.lastEditedAt === null ? null : date(note.lastEditedAt),
          },
          date(now),
          modelSettings,
        );

  /** ほかの人のセッションが開いているので、person の書き込みを断るか（denyWrite） */
  const isRefused = (s: State, person: Person) =>
    rules.onlyEditorWrites && s.note.editor !== null && s.note.editor !== person;

  /** 開いているセッションを、編集中の人の版にして閉じる。引き継いでからまだ書いていなければ、版を作らずに閉じる */
  function closeSession(s: State, trigger: RevisionTrigger) {
    const isUnwritten = s.note.sessionStartedAt !== null && s.note.lastEditedAt === null;
    const { state, broken } =
      isUnwritten && rules.unwrittenSessionLeavesNoRevision
        ? { state: s, broken: [] }
        : createRevision(s, s.note.editor ?? 'owner', trigger);
    return { state: { ...state, note: { ...state.note, ...closed } }, broken };
  }

  /**
   * 過去の版に戻す（restoreRevision）。開いている人のセッションを割り込みの版にして閉じ、戻した内容を戻した人の版にする。
   * 版 1 の本文番号が下書きと同じなら何も書かない（unchanged）。違えば書き換えに新しい番号を振る。
   * トークンの書き込みを取り消して本文を空にする場合も、書き換えに新しい番号を振る。
   */
  function restore(s: State, author: Writer, target: Loaded | 'empty') {
    if (target !== 'empty') {
      if (rules.restoreChecksVersion && target.baseVersion !== s.note.version)
        return { state: s, broken: [] };
      if (s.note.body === s.revisions[0]) return { state: s, broken: [] };
    }
    let cur = s;
    const broken: string[] = [];
    if (rules.restoreClosesSessionFirst && cur.note.sessionStartedAt !== null) {
      const c = closeSession(cur, 'interrupted');
      cur = c.state;
      broken.push(...c.broken);
    }
    const w = writeBody(cur, target === 'empty' ? loaded(cur) : target, {
      author,
      sameSessionAutosave: false,
      bumpVersion: rules.restoreBumpsVersion,
    });
    broken.push(...w.broken);
    const r = createRevision(w.state, author, 'restore');
    broken.push(...r.broken);
    return { state: { ...r.state, note: { ...r.state.note, ...closed } }, broken };
  }

  function next(s: State): SessionStep[] {
    const steps: SessionStep[] = [];
    const canWrite = s.writes < limits.writes;

    for (const tab of TABS) {
      const view = s.tabs[tab];

      // GET /notes/{id}: タブで開く
      if (view === null) {
        steps.push({
          operation: null,
          label: `${tab} でノートを開く`,
          state: { ...s, tabs: { ...s.tabs, [tab]: loaded(s) } },
        });
        continue;
      }

      const person = people[tab];

      // POST /notes/{id}/takeover（「引き継ぐ」）。いまの編集を確認してから送る場合を扱う。交代を挟む場合は take-over.oracle.test.ts で調べる。
      // だれも編集していないか自分が編集中なら何も書かない。読み直しと同じなので遷移にしない
      if (s.note.editor !== null && s.note.editor !== person) {
        const c = rules.takeoverClosesSession
          ? closeSession(s, 'interrupted')
          : { state: s, broken: [] };
        const state: State = {
          ...c.state,
          note: { ...c.state.note, editor: person, sessionStartedAt: s.now, lastEditedAt: null },
        };
        steps.push({
          operation: { kind: 'takeover', actor: person },
          label: `${tab} が引き継ぐ`,
          state: { ...state, tabs: { ...state.tabs, [tab]: loaded(state) } },
          broken: c.broken,
        });
      }

      // 画面を離れた（タブを閉じた）。セッションは開いたままで、区切りのジョブが、編集が止まったとして区切る
      steps.push({
        operation: null,
        label: `${tab} を閉じる`,
        state: { ...s, tabs: { ...s.tabs, [tab]: null } },
      });

      // ほかの人が編集している間は、自動保存も「公開する」も版の復元も 409 NOTE_BEING_EDITED。画面はいまの下書きを読む
      if (isRefused(s, person)) {
        steps.push({
          operation: { kind: 'refused', actor: person, version: view.baseVersion },
          label: `${tab} の書き込みが、ほかの人が編集中なので断られ、最新を読み直す`,
          state: { ...s, tabs: { ...s.tabs, [tab]: loaded(s) } },
        });
        continue;
      }

      // PATCH /notes/{id}（自動保存）と、修正提案の反映（applySuggestion）。バージョン番号が食い違えば 409 で、画面は最新を読み直す
      if (canWrite) {
        if (view.baseVersion !== s.note.version) {
          steps.push({
            operation: {
              kind: 'save',
              actor: person,
              version: view.baseVersion,
              result: 'conflict',
            },
            label: `${tab} の自動保存が 409 になり、最新を読み直す`,
            state: { ...s, tabs: { ...s.tabs, [tab]: loaded(s) } },
          });
        } else {
          const sameSession = s.note.sessionStartedAt !== null;
          const w = writeBody(s, view, {
            author: person,
            sameSessionAutosave: sameSession,
            bumpVersion: true,
          });
          const state: State = {
            ...w.state,
            note: {
              ...w.state.note,
              editor: s.note.editor ?? person,
              sessionStartedAt: s.note.sessionStartedAt ?? s.now,
              lastEditedAt: s.now,
            },
          };
          steps.push({
            operation: {
              kind: 'save',
              actor: person,
              version: view.baseVersion,
              result: 'updated',
            },
            label: `${tab} が自動保存する（本文 ${state.note.body}、${sameSession ? 'セッションの続き' : '新しいセッション'}）`,
            state: { ...state, tabs: { ...state.tabs, [tab]: loaded(state) } },
            broken: w.broken,
          });
        }
      }

      // POST /notes/{id}/publish（「公開する」）。セッションがあれば区切ってから、最新の版を公開中の版にする。
      // バージョン番号は上げない。実装（publishNote の hasUnpublishedChanges）と同じく、下書きの中身が公開中の版と
      // 同じなら何もしない。本文の番号は書き換えるたびに新しくなるので、番号が同じなら中身も同じ。本文 0 は何も書いていない
      if (rules.publishChecksVersion && view.baseVersion !== s.note.version) {
        steps.push({
          operation: {
            kind: 'publish',
            actor: person,
            version: view.baseVersion,
            result: 'conflict',
          },
          label: `${tab} の「公開する」が 409 になり、最新を読み直す`,
          state: { ...s, tabs: { ...s.tabs, [tab]: loaded(s) } },
        });
      } else if (s.note.body !== (s.published ?? 0)) {
        const c =
          s.note.sessionStartedAt === null && rules.publishOnlyClosesOpenSession
            ? { state: s, broken: [] }
            : closeSession(s, 'publish');
        const broken = [...c.broken];
        if (view.baseBody !== s.note.body) broken.push('NoUnseenPublish');
        steps.push({
          operation: {
            kind: 'publish',
            actor: person,
            version: view.baseVersion,
            result: 'published',
          },
          label: `${tab} で「公開する」を押す（本文 ${s.note.body} を公開）`,
          state: { ...c.state, published: s.note.body },
          broken,
        });
      }

      // POST /notes/{id}/revisions/{number}/restore（過去の版に戻す）
      if (canWrite && s.revisions.length > 0) {
        const version = view.baseVersion;
        const r = restore(s, person, view);
        steps.push({
          operation: { kind: 'restore', actor: person, version },
          label:
            rules.restoreChecksVersion && version !== s.note.version
              ? `${tab} の復元が 409 になり、最新を読み直す`
              : `${tab} で過去の版に戻す（本文 ${r.state.note.body}）`,
          state: { ...r.state, tabs: { ...r.state.tabs, [tab]: loaded(r.state) } },
          broken: r.broken,
        });
      }
    }

    // AI が読む（GET /notes/{id}.md）
    if (s.agent === null) {
      steps.push({
        operation: null,
        label: 'AI がノートを読む',
        state: { ...s, agent: loaded(s) },
      });
    } else if (canWrite) {
      // AI が書く（PATCH /notes/{id}）。人の編集と混ぜず、常に独立した版にする
      if (isRefused(s, 'owner')) {
        steps.push({
          operation: { kind: 'refused', actor: 'agent', version: s.agent.baseVersion },
          label: 'AI の書き込みが、共同編集者が編集中なので断られる',
          state: { ...s, agent: null },
        });
      } else if (s.agent.baseVersion !== s.note.version) {
        steps.push({
          operation: {
            kind: 'save',
            actor: 'agent',
            version: s.agent.baseVersion,
            result: 'conflict',
          },
          label: 'AI の書き込みが 409 になる',
          state: { ...s, agent: null },
        });
      } else {
        let cur = s;
        const broken: string[] = [];
        if (rules.agentClosesHumanSessionFirst && cur.note.sessionStartedAt !== null) {
          const c = closeSession(cur, 'interrupted');
          cur = c.state;
          broken.push(...c.broken);
        }
        const w = writeBody(cur, s.agent, {
          author: 'agent',
          sameSessionAutosave: false,
          bumpVersion: true,
        });
        broken.push(...w.broken);
        const r = createRevision(w.state, 'agent', 'agent');
        broken.push(...r.broken);
        steps.push({
          operation: {
            kind: 'save',
            actor: 'agent',
            version: s.agent.baseVersion,
            result: 'updated',
          },
          label: `AI が書く（本文 ${r.state.note.body}）`,
          state: { ...r.state, note: { ...r.state.note, ...closed }, agent: null },
          broken,
        });
      }
    }

    // POST /me/tokens/{tokenId}/revert（トークンの書き込みをまとめて戻す）。どのタブも開いていなくてもできる。
    // 人のセッションが開いていれば変えない（keep）。版を書いたのが AI かは状態に持たないので、最新の版が人のものでも戻せることにして、
    // 実装より多くの順番を確かめる。ゴミ箱に移すのは本文も版も変えないので入れていない
    if (canWrite && s.revisions.length > 0 && s.note.sessionStartedAt === null) {
      const r = restore(s, 'owner', 'empty');
      steps.push({
        operation: { kind: 'revert' },
        label: `トークンの書き込みをまとめて戻す（本文 ${r.state.note.body}）`,
        state: r.state,
        broken: r.broken,
      });
    }

    // AI が過去の版に戻す（トークンで POST /notes/{id}/revisions/{number}/restore）。
    if (s.agent && canWrite && s.revisions.length > 0 && !isRefused(s, 'owner')) {
      const version = s.agent.baseVersion;
      const r = restore(s, 'agent', s.agent);
      steps.push({
        operation: { kind: 'restore', actor: 'agent', version },
        label:
          rules.restoreChecksVersion && version !== s.note.version
            ? 'AI の復元が 409 になり、最新を読み直す'
            : `AI が過去の版に戻す（本文 ${r.state.note.body}）`,
        state: { ...r.state, agent: loaded(r.state) },
        broken: r.broken,
      });
    }

    // 版の区切りのジョブ（QUEUES.closeIdleSessions、1 分ごと）
    if (s.workerRanAt < s.now) {
      const reason = reasonAt(s, s.now);
      if (reason === null) {
        steps.push({
          operation: { kind: 'worker', reason },
          label: '区切りのジョブが動く（区切るものはない）',
          state: { ...s, workerRanAt: s.now },
        });
      } else if (rules.workerClosesInOneTransaction) {
        const c = closeSession(s, reason);
        steps.push({
          operation: { kind: 'worker', reason },
          label: `区切りのジョブがセッションを版にする（${reason}）`,
          state: { ...c.state, workerRanAt: s.now },
          broken: c.broken,
        });
      } else if (s.workerSnapshot === null) {
        steps.push({
          operation: null,
          label: `区切りのジョブが区切るセッションを読む（${reason}、本文 ${s.note.body}）`,
          state: { ...s, workerSnapshot: s.note.body },
        });
      }
    }
    // 壊れた版: 読んだあと、別のトランザクションで読み直さずに版を作って閉じる
    if (s.workerSnapshot !== null) {
      const c = closeSession({ ...s, workerSnapshot: null }, 'idle');
      const revisions = c.state.revisions.with(-1, s.workerSnapshot);
      steps.push({
        operation: null,
        label: `区切りのジョブが、読んだときの本文 ${s.workerSnapshot} で版を作り、セッションを閉じる`,
        state: { ...c.state, revisions, workerRanAt: s.now },
        broken: c.broken,
      });
    }

    // 時計が 1 分進む。その分のジョブが済んでから進める
    if (s.now < limits.minutes && s.workerRanAt === s.now && s.workerSnapshot === null) {
      steps.push({
        operation: null,
        label: `${s.now + 1} 分目になる`,
        state: { ...s, now: s.now + 1 },
      });
    }

    return steps;
  }

  return {
    init: initial,
    next,
    invariants: {
      // 公開中の内容は、かならずどれかの版
      PublishedIsRevision: (s) => s.published === null || isRecorded(s, s.published),
      // セッションが閉じていれば、いまの本文は最新の版と同じ
      NoLostHistory: (s) => s.note.sessionStartedAt !== null || s.note.body === latestRecorded(s),
      // その分のジョブが済んだあと、開いたままのセッションは止まって 10 分未満、始まって 60 分未満（縮めた値）
      SessionsCloseOnTime: (s) =>
        s.workerRanAt !== s.now ||
        s.note.sessionStartedAt === null ||
        (s.now - (s.note.lastEditedAt ?? s.note.sessionStartedAt) < IDLE_MINUTES &&
          s.now - s.note.sessionStartedAt < MAX_SESSION_MINUTES),
    },
  };
}
