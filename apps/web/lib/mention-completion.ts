import type { CompletionSource } from '@codemirror/autocomplete';
import { MENTION_CANDIDATES_MAX, MENTION_HANDLE, MENTION_START } from '@knowledge/contract';
import type { ApiClient, NoteSummary } from './api';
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

/** 補完の口。候補を取れなければ補完を出さない。コードの中と [[ の中（ノートの題の補完が出る）でも出さない */
export function mentionCompletionSource(api: MentionApi): CompletionSource {
  return async (context) => {
    const { state, pos } = context;
    const line = state.doc.lineAt(pos);
    // 全角の ＠ も 1 文字なので、半角にそろえても位置は変わらない
    const before = line.text.slice(0, pos - line.from).replaceAll('＠', '@');
    const query = OPEN_MENTION.exec(before)?.[1];
    if (query === undefined || insideOpenLink(before) || insideCode(treeUpTo(state, pos), pos))
      return null;
    const q = query === '' ? {} : { q: query };
    let people: NoteSummary['author'][];
    try {
      people = (await api.users.list({ ...q, limit: MENTION_CANDIDATES_MAX })).users;
    } catch {
      return null;
    }
    if (context.aborted) return null;
    // 続けて文を書けるよう空白を入れる。すぐあとに空白があれば足さない
    const space = /^\s/.test(line.text.slice(pos - line.from)) ? '' : ' ';
    return {
      from: pos - query.length - '@'.length,
      to: pos,
      options: people
        .filter((person) => CALLABLE.test(person.handle))
        .map(({ handle, displayName }) => ({
          label: displayName,
          detail: `@${handle}`,
          apply: `@${handle}${space}`,
        })),
      // API の並びのまま出す
      filter: false,
    };
  };
}
