import { type CompletionSource, pickedCompletion } from '@codemirror/autocomplete';
import { type Extension, StateField } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { MENTION_CANDIDATES_MAX, MENTION_HANDLE, MENTION_START } from '@knowledge/contract';
import type { ApiClient } from './api';
import { insideCode, insideOpenLink } from './note-completion';
import { treeUpTo } from './syntax-tree';

/**
 * 本文とコメントの、人を呼ぶ @ユーザー名（メンション）の補完。@ のあとに人を表示名で出し、
 * 選ぶとユーザー名を入れる（公開するときと、コメントを書いたときに、その人のページへのリンクになる）。
 * 日本語の入力のまま打てるよう全角の ＠ でも出し、選ぶと半角の @ にする
 */

/** 呼べる人を取る API。画面では browserApi を渡す */
export type MentionApi = { users: Pick<ApiClient['users'], 'list'> };

/** メンションの始まりの @ に、空白・@・#・角かっこでない文字（人を探す言葉）だけが続く。打った言葉は 1 グループ目 */
const OPEN_MENTION = new RegExp(String.raw`${MENTION_START.source}([^\s@#[\]]*)$`);
/** @ で呼べる形のユーザー名。合わない人は、選んでも本文のメンションとして読まれないので出さない */
const CALLABLE = new RegExp(`^${MENTION_HANDLE}$`);

/** 人の候補の種類。候補の見た目のクラスにも使う */
export const MENTION_OPTION = 'mention';

/** 補完の口。候補を取れなければ補完を出さない。コードの中と [[ の中（ノートの題の補完が出る）でも出さない */
export function mentionCompletionSource(
  api: MentionApi,
  /** コメントを書いているノートと、そのノートを読めない人に添える文。ノートの本文では渡さない（公開の確認で、読めない人を知らせる） */
  comment: { noteId: string; unreadable: string } | null = null,
): CompletionSource {
  return async (context) => {
    const { state, pos } = context;
    const line = state.doc.lineAt(pos);
    // 全角の ＠ も 1 文字なので、半角にそろえても位置は変わらない
    const before = line.text.slice(0, pos - line.from).replaceAll('＠', '@');
    const query = OPEN_MENTION.exec(before)?.[1];
    if (query === undefined || insideOpenLink(before) || insideCode(treeUpTo(state, pos), pos))
      return null;
    const q = query === '' ? {} : { q: query };
    let people: Awaited<ReturnType<MentionApi['users']['list']>>['users'];
    try {
      people = (
        await api.users.list({
          ...q,
          ...(comment && { noteId: comment.noteId }),
          limit: MENTION_CANDIDATES_MAX,
        })
      ).users;
    } catch {
      return null;
    }
    if (context.aborted) return null;
    // 続けて文を書けるよう空白を入れる（ないと、続く英数字もユーザー名として読まれる）。すぐあとに空白があれば足さない
    const space = /^\s/.test(line.text.slice(pos - line.from)) ? '' : ' ';
    return {
      from: pos - query.length - '@'.length,
      to: pos,
      options: people
        .filter((person) => CALLABLE.test(person.handle))
        .map(({ handle, displayName, canRead }) => ({
          label: displayName,
          detail:
            comment && canRead === false ? `@${handle} · ${comment.unreadable}` : `@${handle}`,
          apply: `@${handle}${space}`,
          type: MENTION_OPTION,
        })),
      // API の並びのまま出す
      filter: false,
    };
  };
}

/** 人を選んだ直後だけ、ユーザー名に続く空白のあとの位置を持つ。本文かカーソルが変われば忘れる */
const afterMentionSpace = StateField.define<number | null>({
  create: () => null,
  update(position, tr) {
    if (tr.annotation(pickedCompletion)?.type === MENTION_OPTION) {
      const { head } = tr.state.selection.main;
      // 補完が空白を足したなら、カーソルはもうそのあと。もとからあった空白なら、まだ前にいる
      return tr.state.sliceDoc(head - 1, head) === ' ' ? head : head + 1;
    }
    return tr.docChanged || tr.selection ? null : position;
  },
});

/** 人を選んだ直後にいつもの癖で空白（全角も）を打っても、空白を 1 つのままにする。そのあとの空白は、打ったとおりに入る */
export const singleMentionSpace: Extension = [
  afterMentionSpace,
  EditorView.inputHandler.of((view, _from, _to, text) => {
    const position = view.state.field(afterMentionSpace);
    if (position === null || !/^[ \u3000]$/.test(text)) return false;
    view.dispatch({ selection: { anchor: position }, scrollIntoView: true });
    return true;
  }),
];
