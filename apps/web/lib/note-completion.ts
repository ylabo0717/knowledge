import {
  type Completion,
  type CompletionContext,
  type CompletionSource,
  selectedCompletion,
} from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { NOTE_NUMBER_START, WIKILINK_TITLE, WIKILINK_TITLE_CHAR } from '@knowledge/contract';
import type { ApiClient, DraftItem, LinkPreview, NoteSummary } from './api';
import type { NoteWords } from './note-display';
import { type SyntaxTree, treeUpTo } from './syntax-tree';

/**
 * 書く画面の補完。[[ のあとにノートの題を出し、選ぶと選んだノートの ID を指すリンク
 * [題](/notes/{ID}) を入れる。同じ題のノートがあっても、改題されても、選んだノートを指したままにするため。
 * 公開するとほかの人は開けないリンクになる未公開のノートは、公開の確認（./publish-confirm.ts）で知らせる。
 * # のあとにはノートを「#番号 題」で出し、選ぶとそのノートの通し番号 #番号 を入れる（公開するときにそのノートへのリンクになる）。
 * 公開するときにリンクを取り出す記法と同じ文字で区切り、取り出さないコードの中では出さない。
 * タグは本文に書かないので、本文ではタグを補完しない（書く画面のタグの欄が候補を出す）。@ で呼ぶ人の補完は ./mention-completion.ts
 */

/** 補完の候補を取る API。画面では browserApi を渡す */
export type CompletionApi = Pick<ApiClient, 'search'> & {
  me: Pick<ApiClient['me'], 'drafts'>;
  notes: Pick<ApiClient['notes'], 'list' | 'linkPreviews'>;
};

/** 本文を書いているノート。id は、まだ作っていなければ null（書いている間に決まるので、候補を出すたびに読む） */
export interface EditingNote {
  id: () => string | null;
}

/** カーソルの前で書きかけている [[。from は [[ のすぐあとの位置、query はそこからカーソルまでの文字 */
interface Trigger {
  from: number;
  query: string;
}

/** 題の中の、閉じていない角かっこ（「[[第1回 [社内」）のあとの文字 */
const TITLE_CHARS = `(?:${WIKILINK_TITLE_CHAR.source})*`;
/** 閉じていない [[ に、題に書ける文字だけが続く。![[ は選ぶと ! のあとのリンクが画像になるので除く */
const OPEN_LINK = new RegExp(String.raw`(?<!!)\[\[((?:${WIKILINK_TITLE})?(?:\[${TITLE_CHARS})?)$`);
/** カーソルのあとに続く、閉じたリンクの残りの題と ]]。題の中の角かっこの途中なら、その閉じからも */
const LINK_REST = new RegExp(String.raw`^(?:${TITLE_CHARS}\])?(?:${WIKILINK_TITLE})?\]\]`);
/** リンクの文字の中で Markdown の記号として読まれうる文字（強調・コード・HTML・文字参照・数式・取り消し線・表の区切り・角かっこ・逃がし） */
const MARKDOWN_PUNCTUATION = /[\\`*_<&$~|[\]]/g;
/** 番号の始まりの # に、空白・#・角かっこでない文字（題を探す言葉）だけが続く。打った言葉は 1 グループ目 */
const OPEN_NUMBER = new RegExp(String.raw`${NOTE_NUMBER_START.source}([^\s#[\]]*)$`);
/** 公開するときにリンクを取り出さない、コードの構文 */
const CODE = new Set(['InlineCode', 'FencedCode', 'CodeBlock']);
/** 一度に出す候補の数 */
const LIMIT = 20;

/** pos の直前がコード（行の中のコード・コードブロック）の中か */
export function insideCode(tree: SyntaxTree, pos: number): boolean {
  let node = tree.resolveInner(pos, -1);
  while (!CODE.has(node.name)) {
    if (node.parent === null) return false;
    node = node.parent;
  }
  return true;
}

/** 行のカーソルまでの文字 before が、閉じていない [[ の中か（ノートの題の補完が出る） */
export const insideOpenLink = (before: string): boolean => OPEN_LINK.test(before);

/** カーソルの行の、カーソルまでの文字を読む */
function triggerAt({ state, pos }: CompletionContext): Trigger | null {
  const line = state.doc.lineAt(pos);
  const match = OPEN_LINK.exec(line.text.slice(0, pos - line.from));
  if (match === null || insideCode(treeUpTo(state, pos), pos)) return null;
  const query = match[1] ?? '';
  return { from: pos - query.length, query };
}

/**
 * カーソルの行の、カーソルまでの # と探す言葉を読む。from は # の位置。[[ の中（[[ の補完が出る）・コードの中、
 * 番号そのものを打っているとき（数字だけ）と、行の頭の # だけ（見出しを書き始めている）では読まない
 */
function numberTriggerAt({ state, pos }: CompletionContext): Trigger | null {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const match = OPEN_NUMBER.exec(before);
  if (match === null || insideOpenLink(before) || insideCode(treeUpTo(state, pos), pos))
    return null;
  const query = match[1] ?? '';
  if (/^[0-9]+$/.test(query) || (query === '' && match.index === 0)) return null;
  return { from: pos - query.length - '#'.length, query };
}

/** リンクの文字にできる題のノート。空白だけの題はリンクが見えず、改行のある題は 1 つのリンクに書けないので外す */
function linkable<T extends { title: string }>(notes: T[]): T[] {
  return notes.filter((n) => n.title.trim() !== '' && !n.title.includes('\n'));
}

/** 選んだノートを ID で指すリンク。題は記号を \ で逃がして、書いたとおりの文字で見せる */
const linkTo = (note: { id: string; title: string }): string =>
  `[${note.title.replace(MARKDOWN_PUNCTUATION, '\\$&')}](/notes/${note.id})`;

/** 題と書いた人の組。これが同じ候補は、題と書いた人だけでは選び分けられない */
const shownAs = (note: NoteSummary) =>
  JSON.stringify([note.title, note.author.disabled || note.author.displayName]);

/** 候補にするノート。excerpt は本文の抜粋（検索の結果か、内部リンクの下見で取ったもの） */
type Candidate = NoteSummary & Partial<Pick<LinkPreview, 'excerpt'>>;

/** 題と書いた人がほかの候補と同じノートの ID */
function sameTitleAndAuthor(notes: NoteSummary[]): Set<string> {
  const counts = new Map<string, number>();
  for (const n of notes) counts.set(shownAs(n), (counts.get(shownAs(n)) ?? 0) + 1);
  return new Set(notes.filter((n) => (counts.get(shownAs(n)) ?? 0) > 1).map((n) => n.id));
}

/**
 * 題を打つ前の新しい順の候補には抜粋がないので、見分けが要る候補（題と書いた人が同じ）にだけ内部リンクの下見で書き出しを取る。
 * 取れなくても候補は出す（タグと更新日時で見分けられる）
 */
async function withExcerpts(api: CompletionApi, notes: NoteSummary[]): Promise<Candidate[]> {
  const ids = [...sameTitleAndAuthor(notes)];
  if (ids.length === 0) return notes;
  try {
    const previews = new Map(
      (await api.notes.linkPreviews({ ids })).notes.map((p) => [p.id, p.excerpt]),
    );
    return notes.map((n) => ({ ...n, excerpt: previews.get(n.id) ?? null }));
  } catch {
    return notes;
  }
}

/** 候補の題の見せ方。書いた人が「この情報は古い」としたノートなら、長い題が切り詰められても見えるよう、題の前にその印を書く */
function numbered(n: NoteSummary, { t, displayTitle }: NoteWords) {
  const label = `#${n.number} ${displayTitle(n.title)}`;
  return { label, displayLabel: n.status === 'outdated' ? `${t('outdated')} · ${label}` : label };
}

type NoteOption = Completion & { notePath?: string };

const openNote = (path: string) => window.open(path, '_blank', 'noopener');

export function selectedNotePath({ state }: EditorView) {
  const selected: NoteOption | null = selectedCompletion(state);
  return selected?.notePath;
}

export function openSelectedNote(view: EditorView): boolean {
  const path = selectedNotePath(view);
  if (!path) return false;
  openNote(path);
  return true;
}

/** 長い題でも省略されないように、全文へのリンクを題の前に置く。キーボードでは候補を選んで Alt+Enter で開く */
export function noteOptionLink({ t }: NoteWords) {
  return {
    position: 20,
    render({ notePath }: NoteOption) {
      if (!notePath) return null;
      const link = document.createElement('span');
      link.className = 'mr-2 underline';
      link.title = t('readCandidateHint');
      const label = document.createElement('span');
      label.setAttribute('aria-hidden', 'true');
      label.textContent = t('readCandidate');
      const hint = document.createElement('span');
      hint.className = 'sr-only';
      hint.textContent = link.title;
      link.append(label, hint);
      // CodeMirror は mousedown で候補を挿入する。全文を見るときは本文とカーソルをそのままにする
      link.addEventListener('mousedown', (event) => {
        event.stopPropagation();
        event.preventDefault();
      });
      link.addEventListener('click', () => openNote(notePath));
      return link;
    },
  };
}

/**
 * 候補。同じ題のノートがありうるので、書いた人を添えて選び分けられるようにする。
 * 題も書いた人も同じ候補（同じ人の Windows 用と Mac 用の「環境設定」など）にだけ、タグと更新日時も添え、
 * 選ぶ前に（候補に移ると）本文の抜粋を見せる。ほかの候補は大きくしない
 */
function options(notes: Candidate[], words: NoteWords) {
  const { authorName, joinTags, formatDateTime } = words;
  const ambiguous = sameTitleAndAuthor(notes);
  return notes.map((n) => {
    const author = authorName(n.author);
    const option = {
      ...numbered(n, words),
      label: n.title,
      detail: author,
      apply: linkTo(n),
      notePath: `/notes/${n.id}`,
    } satisfies NoteOption;
    if (!ambiguous.has(n.id)) return option;
    const tags = joinTags(n.tags.map((tag) => `#${tag}`));
    const excerpt = n.excerpt ? n.excerpt : undefined;
    return {
      ...option,
      detail: [author, tags, formatDateTime(n.updatedAt)].filter((part) => part !== '').join(' · '),
      ...(excerpt === undefined ? {} : { info: excerpt }),
    };
  });
}

/**
 * 自分のまだ公開していないノートのうち、題か本文に q を含むもの（新しい順）。検索（GET /search）は公開中の版だけを探すので、別に読む。
 * 公開したことのあるノートは検索が返すので除く。取れなくても、公開済みのノートの候補は出す
 */
async function unpublishedDrafts(
  api: CompletionApi,
  q: string,
  editing: EditingNote,
): Promise<DraftItem[]> {
  try {
    const { drafts } = await api.me.drafts({
      q,
      match: 'literal',
      state: 'unpublished',
      limit: LIMIT,
    });
    return linkable(drafts.filter((d) => d.id !== editing.id()));
  } catch {
    return [];
  }
}

/** まだ公開していない自分のノートの候補。ほかの人は開けないことと、同じ題のメモを見分ける更新日時を添える */
const unpublishedOption = (
  note: { id: string; title: string; updatedAt: string },
  { t, formatDateTime }: NoteWords,
) => ({
  label: note.title,
  detail: `${t('unpublished')} · ${formatDateTime(note.updatedAt)}`,
  apply: linkTo(note),
});

/** 題を打つ前の候補。新しい順の一覧（自分のまだ公開していないノートも並ぶ） */
async function recentOptions(
  api: CompletionApi,
  editing: EditingNote | null,
  words: NoteWords,
): Promise<Completion[]> {
  const notes = linkable((await api.notes.list({ limit: LIMIT })).notes);
  const published = notes.filter((n) => n.published);
  const byId = new Map(
    options(await withExcerpts(api, published), words).map((option, i) => [
      published[i]?.id,
      option,
    ]),
  );
  return notes.flatMap(
    (n) =>
      byId.get(n.id) ??
      (editing !== null && n.id !== editing.id() ? [unpublishedOption(n, words)] : []),
  );
}

/** 打った文字に一致する候補。検索と同じく題に含むものを先にし、そのなかでは自分のまだ公開していないノートを先にする */
async function foundOptions(
  api: CompletionApi,
  q: string,
  editing: EditingNote | null,
  words: NoteWords,
): Promise<Completion[]> {
  const [{ results }, drafts] = await Promise.all([
    api.search({ q, limit: LIMIT }),
    editing === null ? [] : unpublishedDrafts(api, q, editing),
  ]);
  // 検索と同じく、英字の大小と、濁点を分けて書いたかを区別しない
  const folded = (text: string) => text.normalize('NFC').toLowerCase();
  const inTitle = (d: DraftItem) => folded(d.title).includes(folded(q));
  return [
    ...drafts.filter(inTitle).map((d) => unpublishedOption(d, words)),
    ...options(linkable(results), words),
    ...drafts.filter((d) => !inTitle(d)).map((d) => unpublishedOption(d, words)),
  ];
}

/**
 * 補完の口。候補を取れなければ補完を出さない。editing は本文を書いているノートで、渡せば [[ の候補に自分のまだ公開していない
 * ノートも出す（書いている途中の [[ の文字が自動保存され、いつも自分自身に一致するので、そのノートは除く）。
 * コメントの欄では null。書いたらすぐほかの人が読み、開けないリンクになるだけなので出さない
 */
export function noteCompletionSources(
  api: CompletionApi,
  editing: EditingNote | null,
  words: NoteWords,
): CompletionSource[] {
  const link: CompletionSource = async (context) => {
    const trigger = triggerAt(context);
    if (trigger === null) return null;
    const q = trigger.query.trim();
    let choices: Completion[];
    try {
      choices =
        q === ''
          ? await recentOptions(api, editing, words)
          : await foundOptions(api, q, editing, words);
    } catch {
      return null;
    }
    if (context.aborted) return null;
    // [[ から置き換える。閉じたリンクの中なら、カーソルのあとの題と ]] も置き換えて、記法を崩さない
    const line = context.state.doc.lineAt(context.pos);
    const rest = LINK_REST.exec(line.text.slice(context.pos - line.from));
    return {
      from: trigger.from - '[['.length,
      to: context.pos + (rest?.[0].length ?? 0),
      options: choices,
      // 検索の並び（題に含むものが先）のまま出す
      filter: false,
    };
  };

  const number: CompletionSource = async (context) => {
    const trigger = numberTriggerAt(context);
    if (trigger === null) return null;
    let notes: NoteSummary[];
    try {
      // 番号のリンクは公開したノートにだけつながるので、まだ公開していないノートは除く
      notes =
        trigger.query === ''
          ? (await api.notes.list({ limit: LIMIT })).notes.filter((n) => n.published)
          : (await api.search({ q: trigger.query, limit: LIMIT })).results;
    } catch {
      return null;
    }
    if (context.aborted) return null;
    // # から打った言葉までを置き換える。日本語の文は空白で区切らないので、カーソルのあとの文字は言葉の続きとみなさず残す
    return {
      from: trigger.from,
      to: context.pos,
      options: notes.map((n) => ({
        ...numbered(n, words),
        detail: words.authorName(n.author),
        apply: `#${n.number}`,
      })),
      filter: false,
    };
  };

  return [link, number];
}
