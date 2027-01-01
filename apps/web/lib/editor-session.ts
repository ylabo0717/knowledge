import { type EditorState, Transaction } from '@codemirror/state';
import { textChanges } from './agent-tools';
import { peopleKey } from './audience';
import {
  type AutosaveEvent,
  type AutosaveState,
  additionFailed,
  confirmLeave,
  createdNote,
  keptAfter,
  logoutStep,
  removalFailed,
  type SaveRequest,
  transition,
  type WaitingAttachments,
  waitingToSave,
} from './autosave';
import { changeBody, type EditorBody, editorBody, hasUnsavedDialog } from './editor-body';
import { setLeftEditors } from './left-editors';
import { listedAs } from './own-notes';
import { rememberWrite } from './own-writes';
import { followsDraft } from './pending-images';
import { registerPendingSave, trackSave } from './pending-saves';
import { refreshSignedIn } from './refresh-signed-in';
import {
  hiddenDraftReason,
  isWriterReplaced,
  whenSignedIn,
  whenSignedInElsewhere,
  whenSignedInKnown,
} from './signed-in';

/**
 * 書く画面で書いている原稿 1 つ。状態（lib/autosave.ts）と、本文のエディターの中身と、API への保存と、離れるときの見張りを持つ。
 * 題・タグ・本文などを保存したかは state が、本文に入るのを待っている添付は body と attachments が、別々に持つ。添付が残っていても
 * 書いた分は保存でき、保存した分がほかの画面で新しくなれば、添付を残したまま合わせられる。
 * 書く画面の部品は、ほかのページへ移ると隠れ、いくつか移ると消え、開き直すと作り直されるので、原稿は部品の外に置く。
 * 保存できていない入力が残っている間は、画面を離れたあとも見張り（タブを閉じる前の確かめ・通信が戻ったときの保存し直し・
 * ログアウトなどの前の保存）を続け、同じノートを開き直したら続きから書けるようにする（sessionToContinue）
 */
export interface EditorSession {
  /** 書いている人のユーザー ID */
  readonly writer: string;
  /** 新しく書き始めた原稿と、作成前の履歴の項目を結び付ける印。本文や API の鍵は履歴に残さない */
  readonly newNoteMark: string | null;
  readonly state: AutosaveState;
  readonly attachments: WaitingAttachments;
  readonly body: EditorBody;
  /** 書く画面が出ているか */
  readonly shown: boolean;
  /** イベントを当て、保存するものがあれば送る。keepalive は、ページがなくなっても送り終える送り方 */
  fire(event: AutosaveEvent, keepalive?: boolean): void;
  /** 本文に入るのを待っている添付の数が変わった */
  setAttachments(attachments: WaitingAttachments): void;
  /** 状態か添付の数が変わるたびに listener を呼ぶ。やめる関数を返す */
  subscribe(listener: () => void): () => void;
  /** 保存できていない入力と、本文に入るのを待っている添付と、描きかけの図などを捨てる。ノートがなくなり、もう保存できない原稿に使う */
  discard(): void;
  /** 書く画面に出す。離れるときに呼ぶ関数を返す（残りの入力をすぐ保存する） */
  show(): () => void;
}

/** このタブで開いた原稿。新しいものほど後ろ。保存し終えたものも、保存が済む前に読んだ古い下書きで開き直したときのために残す */
const known = new Set<EditorSession>();

// 同じタブで別の人がログインしたら、前の人の原稿は捨てる。いまの人には保存も開き直しもできず、題も見せられない
whenSignedIn((userId) => {
  for (const session of known) if (session.writer !== userId) session.discard();
});

const unsettled = ({ state, attachments, body }: EditorSession) =>
  confirmLeave(state, attachments) || hasUnsavedDialog(body);

/**
 * 離れた書く画面に戻らないと保存できない入力を、どの画面でも知らせる。送っている途中のものは、保存できるかもしれないので知らせない。
 * まだ作れていないノートは、続きを書ける最後の 1 つだけを知らせる（それを保存できたら、次のものを知らせる）。
 * ほかのタブで別の人がログインしたと分かった原稿は、その人に題を見せず、開き直しても続きを書けないので知らせない
 */
const tellLeft = () => {
  const left = [...known].filter(
    ({ writer, shown, state, attachments, body }) =>
      !shown &&
      hiddenDraftReason(writer) === null &&
      (!keptAfter(state) || attachments.failed > 0 || hasUnsavedDialog(body)),
  );
  const byNote = left.map(
    ({ state: { note, draft } }) => [note.id, { id: note.id, title: draft.title }] as const,
  );
  setLeftEditors([...new Map(byNote).values()]);
};

whenSignedInKnown(tellLeft);
whenSignedInElsewhere(refreshSignedIn);

/** 確定した下書きと公開先（公開範囲・読める人・共同編集者・公開中の版）を比べる値。まだ作っていなければ null */
const writtenAs = (state: AutosaveState) => {
  const { target } = state;
  const note = createdNote(state);
  return (
    note &&
    `${listedAs({ version: note.version, ...target })}:${peopleKey(target.readers)}:${peopleKey(target.coEditors)}`
  );
};

/**
 * 作成を待つ間に離れても「戻る」で同じ原稿を開けるよう（newNoteAtEntry）、いまの履歴の項目に印を付ける。作成後に URL を替えると外れる（renameHere）。
 * 印は、Next.js が同じ URL への移動（「書く」の押し直し）や読み直し（router.refresh）で項目を書き換えると消えるので、書く画面を描くたびに呼ぶ
 */
export function markNewNote({ state, newNoteMark }: EditorSession): void {
  const { location, history } = window;
  if (state.note.id !== null || location.pathname !== '/notes/new') return;
  if (history.state?.knowledgeNewNote === newNoteMark) return;
  history.replaceState({ ...history.state, knowledgeNewNote: newNoteMark }, '');
}

/** 作成の応答が来る前に離れた /notes/new の履歴に戻った。別の履歴や人には、作ったノートを出さない */
export function newNoteAtEntry(writer: string, entry: unknown): EditorSession | null {
  if (!entry || typeof entry !== 'object' || !('knowledgeNewNote' in entry)) return null;
  const mark = entry.knowledgeNewNote;
  if (typeof mark !== 'string') return null;
  return (
    [...known].find(
      (session) =>
        session.writer === writer &&
        session.newNoteMark === mark &&
        (session.state.note.id !== null || unsettled(session)),
    ) ?? null
  );
}

/** writer が書いた、id のノート（まだ作っていなければ null）の、保存できていない入力か、本文に入るのを待っている添付か、描きかけの図などが残っている原稿 */
export const unsettledSession = (id: string | null, writer: string): EditorSession | null =>
  sessionsOf(id, writer).find(unsettled) ?? null;

/** writer が書いた、id のノートの原稿。新しいものから。ほかのタブで別の人がログインしていると、別の人の原稿も残っている */
const sessionsOf = (id: string | null, writer: string) =>
  [...known]
    .reverse()
    .filter((session) => session.state.note.id === id && session.writer === writer);

/**
 * writer が note（まだ作っていないノートなら null）を開くときに、続きを書く原稿。なければ null で、サーバーの下書きから新しく始める。
 * - 保存できていない入力か、本文に入るのを待っている添付か、描きかけの図などが残っている原稿。書いた分を保存し終えていて note のほうが新しければ、
 *   開いた画面が shownAgain で note に合わせる
 * - note より新しい版を保存し終えている原稿。note は、その保存が済む前にサーバーが読んだ古い下書き
 * - 離れたあとで、関係を付けられなかったか外せなかったか、修正提案を反映できなかったと分かった、note と同じ版の原稿。続けないと、そのことがどこにも出ない
 */
export function sessionToContinue(
  note: { id: string; version: number } | null,
  writer: string,
): EditorSession | null {
  const id = note?.id ?? null;
  return (
    unsettledSession(id, writer) ??
    sessionsOf(id, writer).find(
      ({ state }) =>
        note !== null &&
        state.note.id !== null &&
        (state.note.version > note.version ||
          (state.note.version === note.version &&
            (removalFailed(state) || additionFailed(state) || state.lastSuggestion?.failure))),
    ) ??
    null
  );
}

/** writer が書く新しい原稿。send は要求を writer のものとして API に送り、結果を状態遷移のイベントにする */
export function editorSession(
  initial: AutosaveState,
  send: (request: SaveRequest, keepalive: boolean) => Promise<AutosaveEvent>,
  writer: string,
): EditorSession {
  let state = initial;
  let newNoteMark: string | null = initial.note.id === null ? crypto.randomUUID() : null;
  let attachments: WaitingAttachments = { uploading: 0, failed: 0 };
  const listeners = new Set<() => void>();
  /** この原稿を出している書く画面の数。開き直すと、前の画面が隠れる前に次の画面が出ることがある */
  let screens = 0;
  let unwatch: (() => void) | null = null;
  /** いちばん新しい保存を送ったあとに、通信が戻ったか。届かなかったと分かるのが、戻ったあとになることがある */
  let back = false;
  /** ログアウトやゴミ箱へ移す操作が、保存が済むのを待っている（lib/pending-saves.ts）。引数は保存できたか */
  let settling: ((saved: boolean) => void)[] = [];
  /** 待っている間に、エラーから保存し直したか（logoutStep） */
  let retried = false;

  const session: EditorSession = {
    writer,
    get newNoteMark() {
      return newNoteMark;
    },
    get state() {
      return state;
    },
    get attachments() {
      return attachments;
    },
    get shown() {
      return screens > 0;
    },
    body: editorBody(),
    fire,
    setAttachments(next) {
      attachments = next;
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    discard() {
      session.body.left = null;
      session.body.dialog = null;
      for (const { reconnect } of session.body.waiting.values()) reconnect?.stop();
      session.body.waiting.clear();
      attachments = { uploading: 0, failed: 0 };
      fire({ type: 'discard' });
    },
    show() {
      screens += 1;
      watch();
      return () => {
        screens -= 1;
        if (screens === 0) fire({ type: 'save' });
      };
    },
  };

  function fire(event: AutosaveEvent, keepalive = false) {
    const { draft, saved, status } = state;
    const written = writtenAs(state);
    const step = transition(state, event);
    state = step.state;
    if (writtenAs(state) !== written) rememberWrite(screens > 0);
    if (event.type !== 'edited' && state.draft !== draft) {
      // 断られた修正提案の分は、先に戻す。反映と同じく取り消しの履歴に入れる（片方だけでは、「元に戻す」で直す前の文が 2 つになる）
      const refused =
        status.kind === 'saving' &&
        status.applying !== undefined &&
        (event.type === 'suggestionRefused' || event.type === 'beingEdited');
      // 自動で合わせた分（ほかの人やほかの画面が書いたもの）は、「元に戻す」で消えないよう、取り消しの履歴に入れない
      const undoable = event.type === 'loadLatest' || event.type === 'applySuggestion';
      followDraft([
        ...(refused ? [{ markdown: saved.markdown, undoable: true }] : []),
        { markdown: state.draft.markdown, undoable },
      ]);
    }
    const request = step.save;
    if (request !== null) {
      back = false;
      // 画面を離れたあとに返っても、ログアウトがこの保存（と続けて送る保存）を待てるようにする
      trackSave(
        send(request, keepalive).then((result) => {
          fire(result);
          if (back) saveAgain();
          return keptAfter(state) || abandoned();
        }),
        'id' in request ? request.id : null,
      );
    }
    changed();
  }

  /** 通信が切れて保存できなかった原稿は、通信が戻ったら保存し直す */
  function saveAgain() {
    if (state.status.kind === 'error') fire({ type: 'save' });
  }

  /**
   * 入力のほかで原稿が替わった（最新の内容を読み込んだ・ほかの画面の保存に合わせた）ので、本文のエディターも合わせる。
   * 待っている添付の場所を保つよう、変わった所だけを替える
   */
  function followDraft(steps: readonly { markdown: string; undoable: boolean }[]) {
    changeBody(
      session.body,
      ...steps.map(({ markdown, undoable }) => ({ doc }: EditorState) => {
        const changes = textChanges(doc.toString(), markdown);
        if (changes.length === 0) return null;
        return {
          changes,
          annotations: [followsDraft.of(true), Transaction.addToHistory.of(undoable)],
        };
      }),
    );
  }

  function changed() {
    for (const listener of listeners) listener();
    // 離れたあとに添付が本文に入ったなど。入力が止まるのを待つ画面がもうないので、すぐ送る
    if (screens === 0 && waitingToSave(state)) {
      fire({ type: 'save' });
      return;
    }
    if (screens === 0) {
      if (!unsettled(session)) unwatch?.();
      // 保存し終えて見張りをやめたあとに、描いた図の書き出しが済んで、送り始めた
      else if (unwatch === null) watch();
    }
    tellLeft();
    settle();
  }

  /**
   * 離れたあとで、ほかのタブで別の人がログインしたと分かった。いまの人には保存も開き直しもできないので、ログアウトなどを断らない
   * （ページを離れるときに、残った入力を失ってよいかをブラウザーが確かめる）
   */
  const abandoned = () => screens === 0 && isWriterReplaced(writer);

  /** 待っている操作があれば、保存を進めるか、済んだか断るかを伝える */
  function settle() {
    if (settling.length === 0) return;
    const step = logoutStep(state, attachments, retried);
    if (step === 'done' || step === 'refuse') {
      const waiting = settling;
      settling = [];
      retried = false;
      // 描きかけの図などは待っても本文に入らないので、送れなかった添付と同じく断る
      const saved = step === 'done' && !hasUnsavedDialog(session.body);
      for (const resolve of waiting) resolve(saved);
    } else if (step !== 'wait') {
      if (step === 'retry') retried = true;
      fire({ type: 'save' });
    }
  }

  function watch() {
    // 同じノートの、保存し終えた前の原稿はもう使わない
    for (const other of known) {
      const { id } = other.state.note;
      const replaced = id !== null && id === state.note.id && !other.shown && !unsettled(other);
      // 作成を待たずに一覧へ移り、一覧から同じ原稿を開いた。元の履歴からも新しいほうを開けるようにする
      if (replaced && other.writer === writer) newNoteMark ??= other.newNoteMark;
      if (other === session || replaced) known.delete(other);
    }
    known.add(session);
    tellLeft();
    if (unwatch !== null) return;
    // タブを閉じる・ほかのサイトへ移るときは、保存したと確かめていない入力があればブラウザーに確かめさせ、
    // 離れるならページがなくなっても送り終える keepalive で送る
    const beforeunload = (event: BeforeUnloadEvent) => {
      if (unsettled(session)) event.preventDefault();
    };
    const pagehide = () => fire({ type: 'save' }, true);
    const online = () => {
      back = true;
      saveAgain();
    };
    window.addEventListener('beforeunload', beforeunload);
    window.addEventListener('pagehide', pagehide);
    window.addEventListener('online', online);
    const unregister = registerPendingSave(
      async () => {
        const saved = await new Promise<boolean>((resolve) => {
          settling.push(resolve);
          settle();
        });
        if (saved || screens > 0) return saved;
        // ほかのタブで別の人がログインしたか、元の人が戻ったかもしれないので、離れた原稿のために断るか決める前に確かめる
        await refreshSignedIn();
        return abandoned();
      },
      () => state.note.id,
      () => screens > 0,
    );
    unwatch = () => {
      unwatch = null;
      window.removeEventListener('beforeunload', beforeunload);
      window.removeEventListener('pagehide', pagehide);
      window.removeEventListener('online', online);
      unregister();
      if (state.note.id === null) known.delete(session);
    };
  }

  return session;
}
