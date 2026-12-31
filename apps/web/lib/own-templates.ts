import {
  type Completion,
  type CompletionSource,
  closeCompletion,
  pickedCompletion,
  setSelectedCompletion,
  startCompletion,
} from '@codemirror/autocomplete';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { TEMPLATE_TAG, tagKey, withLf } from '@knowledge/contract';
import type { Words } from '../i18n/words';
import type { ApiClient, NoteDraft, OwnNote } from './api';
import { hasSecretWarning, sameTags } from './autosave';
import { draftHeading } from './draft-display';
import { belowTable, blockPadding, includesQuery, insertTriggerAt } from './markdown-commands';
import { type NoteWords, newNotePath } from './note-display';
import { treeUpTo } from './syntax-tree';

/**
 * 自分のひな形。タグ「ひな形」を付けた自分のノートを、行頭の / と「挿入」の候補に
 * 「ひな形：題」で出し、選ぶとその下書きの本文を入れる。専用の登録の画面は持たず、ふつうのノートとして書いて直す
 */

/** 「ひな形」のほかに絞り込みで当たる語 */
const ALIASES = ['template', 'ひながた'];
/** 候補に並べる数（GET /me/notes の上限） */
const LIMIT = 100;

/** ひな形を読む API。画面では browserApi を渡す */
export type TemplateApi = {
  me: { notes: Pick<ApiClient['me']['notes'], 'list'> };
  notes: Pick<ApiClient['notes'], 'getDraft'>;
};

// /etc などで再試行だけが自動で選ばれると Enter で改行できない。
// 新しく出た再試行だけ選択を外し、矢印キーで選んだときは Enter で実行できるようにする。
export const retrySelection = (selected: Completion | null, previous: readonly Completion[]) =>
  selected?.apply === startCompletion && !previous.includes(selected)
    ? { effects: setSelectedCompletion(-1) }
    : null;

/**
 * 挿入の候補の後ろに並べる、自分のひな形の候補。「/ひな形」か別名で開いたら最後に作成の入口を出す。
 * 未登録なら作成の名前に合う絞り込みでも出す。取得に失敗したら再試行を出す。
 * editingId は本文を書いているノートで、自分自身は入れても意味がないので除く。
 * report には入れられない理由を、変更後か本文が空なら編集先の ID も渡す。挿入や作成の入口を選んで成功したら null で前の案内を消す。
 */
export function ownTemplateSource(
  api: TemplateApi,
  {
    editingId,
    report,
    words,
    t,
  }: {
    editingId: () => string | null;
    report: (failure: string | null, editId?: string) => void;
    words: NoteWords;
    t: Words<'BodyEditor'>;
  },
): CompletionSource {
  return async (context) => {
    const trigger = insertTriggerAt(context.state, context.pos, context.explicit, treeUpTo);
    if (trigger === null) return null;
    // 入力が進んだら古い候補を捨て、次のページも読まない。
    const controller = new AbortController();
    context.addEventListener('abort', () => controller.abort(), { onDocChange: true });
    const options: Completion[] = [];
    let cursor: string | undefined;
    do {
      // / の後ろには原稿の一部が入る。検索語を URL に載せず、本人の一覧だけを手元で絞る。
      const page = await api.me.notes
        .list({ tag: TEMPLATE_TAG, limit: LIMIT, cursor }, { signal: controller.signal })
        .catch(() => null);
      if (controller.signal.aborted) return null;
      if (!page) {
        // 読めたページの候補や標準の候補は残し、本文を変えずに同じ入力から探し直す。
        // 再び失敗したときも手で選んだ候補と区別できるよう、再試行の候補は毎回作る。
        options.push({
          label: t('template.retry'),
          type: 'template',
          apply: startCompletion,
        });
        break;
      }
      for (const note of page.notes) {
        if (note.id === editingId()) continue;
        const { text } = draftHeading(note, words);
        const label = t('template.label', { title: text });
        if (!includesQuery([label, ...ALIASES], trigger.query)) continue;
        // 同じ題でも案件と挿入する下書きを選ぶ前に見分けられるよう、一覧で表示を許された書き出しだけを使う。
        // 一覧の readers は既読者数で、限定公開の共有相手の有無はわからない。限定公開では変更の有無だけを示す。
        const source =
          note.publishedRevision !== null && note.hasUnpublishedChanges
            ? t('template.changedDraft', { visibility: note.visibility })
            : t('template.draft');
        const tags = words.joinTags(note.tags.filter((tag) => tag !== TEMPLATE_TAG));
        const updated = t('template.updated', {
          date: words.formatDateTime(note.updatedAt),
        });
        const summary = [source, tags, updated].filter(Boolean).join(' · ');
        options.push({
          label,
          type: 'template',
          detail: note.opening ? `${summary}\n${note.opening}` : summary,
          apply: insertTemplate(api, note, report, t, words),
        });
        if (options.length === LIMIT) break;
      }
      const firstEmpty = !cursor && page.notes.length === 0;
      cursor = page.nextCursor ?? undefined;
      if (!cursor || options.length === LIMIT) {
        const create = createTemplate(t, report);
        if (
          [TEMPLATE_TAG, ...ALIASES].includes(trigger.query.normalize('NFKC').toLowerCase()) ||
          (firstEmpty && includesQuery([create.label], trigger.query))
        )
          options.push(create);
      }
    } while (trigger.query && cursor && options.length < LIMIT);
    if (options.length === 0) return null;
    return { from: trigger.from, to: trigger.to, filter: false, options };
  };
}

// 同じ候補を同じ位置で選び直しても、前の読み込みで本文や案内を変えない。
const latestPick = new WeakMap<EditorView, symbol>();

/** ひな形を追加する候補。書いている原稿から離れないよう、タグを付けた新しいノートを別のタブで開く */
const createTemplate = (t: Words<'BodyEditor'>, report: (failure: null) => void): Completion => ({
  label: t('template.create'),
  detail: t('template.createDetail', { tag: TEMPLATE_TAG }),
  apply: (view, completion, from, to) => {
    latestPick.delete(view);
    view.dispatch({ changes: { from, to }, annotations: pickedCompletion.of(completion) });
    report(null);
    window.open(newNotePath({ tag: TEMPLATE_TAG }), '_blank', 'noopener');
  },
});

function templateOpening(markdown: string) {
  const text = markdown.trim().replace(/\s+/g, ' ');
  let length = 0;
  for (const { index } of new Intl.Segmenter().segment(text)) {
    if (length === 80) return `${text.slice(0, index)}…`;
    length++;
  }
  return text;
}

function currentTemplate(draft: NoteDraft, t: Words<'BodyEditor'>, words: NoteWords) {
  if (hasSecretWarning(draft.secrets)) return t('template.hidden');
  const title = words.displayTitle(draft.title);
  const opening = templateOpening(draft.markdown);
  return opening
    ? t('template.current', { title, opening })
    : t('template.currentEmpty', { title });
}

/**
 * 一覧で選んだひな形と下書きの ID・版・題・タグが一致するときだけ、下書きの本文を入れる。
 * 読んでいる間に本文が変わったり、読み取り専用になったりした場合は挿入しない
 */
const insertTemplate =
  (
    api: TemplateApi,
    selected: Pick<OwnNote, 'id' | 'version' | 'title' | 'tags'>,
    report: (failure: string | null, editId?: string) => void,
    t: Words<'BodyEditor'>,
    words: NoteWords,
  ): Completion['apply'] =>
  (view, completion, from, to) => {
    const pick = Symbol();
    latestPick.set(view, pick);
    const current = () => latestPick.get(view) === pick && view.dom.isConnected;
    const { doc } = view.state;
    closeCompletion(view);
    void api.notes
      .getDraft({ id: selected.id })
      .then((draft) => {
        if (!current()) return;
        const { state } = view;
        // 同じ文字を打ち直しても、選んだ時点の本文とは別の原稿として扱う。
        if (state.doc !== doc || state.readOnly) {
          report(t('template.bodyChanged'));
          return;
        }
        // 一覧を読んでから、選んだひな形の下書きが届くまでに、別の画面で同じノートが別の用途に書き換わることがある。
        if (draft.id !== selected.id) {
          report(t('template.failed'));
          return;
        }
        if (
          draft.version !== selected.version ||
          draft.title !== selected.title ||
          !sameTags(draft.tags, selected.tags)
        ) {
          const available = draft.tags.some((tag) => tagKey(tag) === tagKey(TEMPLATE_TAG));
          report(
            t('template.changed', {
              title: completion.label,
              current: currentTemplate(draft, t, words),
              next: available
                ? t('template.reselect')
                : t('template.removed', { tag: TEMPLATE_TAG }),
            }),
            selected.id,
          );
          return;
        }
        // 一覧の書き出しは非表示の場合もあるので、選んだ版の本文で判断する。
        if (!draft.markdown.trim()) {
          report(t('template.empty', { title: completion.label }), selected.id);
          return;
        }
        view.dispatch({
          ...insertTemplateSpec(state, draft.markdown, from, to),
          annotations: pickedCompletion.of(completion),
        });
        report(null);
      })
      .catch(() => {
        if (current()) report(t('template.failed'));
      });
  };

/** from〜to（打った / と絞り込みの文字）をひな形の本文に置き換える。カーソルは、書き始める所として最初の空行に、なければ終わり（表で終わるなら、空行を挟んだ行）に置く */
export function insertTemplateSpec(
  state: EditorState,
  body: string,
  from: number,
  to: number,
): TransactionSpec {
  // コードの字下げと改行を表す行末の空白は残し、前後の空行だけを除く。
  const lines = withLf(body).split('\n');
  const hasText = (line: string) => /[^ \t]/.test(line);
  const text = lines.slice(lines.findIndex(hasText), lines.findLastIndex(hasText) + 1).join('\n');
  const { before, after } = blockPadding(state, from, to);
  const blank = text.indexOf('\n\n');
  const below = blank === -1 ? belowTable(text) : '';
  return {
    changes: { from, to, insert: before + text + (below || after) },
    selection: {
      anchor: from + before.length + (blank === -1 ? text.length + below.length : blank + 1),
    },
    scrollIntoView: true,
    userEvent: 'input.complete',
  };
}
