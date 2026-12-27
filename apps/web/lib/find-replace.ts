import {
  closeSearchPanel,
  getSearchQuery,
  openSearchPanel,
  SearchQuery,
  search,
  searchPanelOpen,
  setSearchQuery,
} from '@codemirror/search';
import {
  EditorSelection,
  EditorState,
  type Extension,
  Prec,
  StateEffect,
  StateField,
} from '@codemirror/state';
import { type Command, EditorView, keymap, type Panel } from '@codemirror/view';
import type { Words } from '../i18n/words';

/**
 * 書く画面の本文の中の検索と置換。探す・巡る・置き換えるのは @codemirror/search に任せ、
 * ここには検索の言葉の決まり、件数、欄を出す場所だけを置く。欄の見た目は app/notes/find-replace.tsx
 */

/** 数える一致の上限。超えたら「1000 件以上」とし、本文を打つたびに数え直す手間と覚えておく量を抑える */
const COUNT_LIMIT = 1000;
/** 一致を見せるとき、画面の端（上に残る検索の欄の下端を含む）から空ける幅（px） */
const MATCH_MARGIN = 80;

/** 全角と半角、大文字と小文字だけをそろえる */
const folded = (text: string) =>
  text
    .replace(/[\u3000\uFF01-\uFFEF]+/g, (wide) => wide.normalize('NFKC'))
    .normalize('NFC')
    .toLowerCase();

/** 前の文字に付いて 1 文字になる濁点やアクセント。見た目の形だけを選ぶ異体字セレクターは含めない */
const COMBINING = /^(?![\uFE00-\uFE0F\u{E0100}-\u{E01EF}])[\p{M}\uFF9E\uFF9F]/u;

/**
 * 検索の言葉。正規表現や \n などのエスケープとして読まず、書いたとおりに探す。
 * 検索の部品は互換の文字も濁点もほどいて比べ、「1」が「①」に、「は」が「ば」の前半に当たる。
 * 置換で別の文字を書き換えないよう、一致した文字の全体が同じで、続きの濁点を切り離さないものだけにする
 */
function findQuery(search: string, replace: string): SearchQuery {
  const wanted = folded(search);
  return new SearchQuery({
    search,
    replace,
    literal: true,
    test: (match, state, _from, to) =>
      folded(match) === wanted && !COMBINING.test(state.sliceDoc(to, to + 2)),
  });
}

/** 検索の欄に出す結果。current は選んでいる一致が何件目か（一致を選んでいなければ null）、more は total より多いか */
export type FindStatus =
  | { kind: 'empty' }
  | { kind: 'none' }
  | { kind: 'found'; current: number | null; total: number; more: boolean }
  | { kind: 'replaced'; count: number; remaining: boolean };

interface Found {
  matches: { from: number; to: number }[];
  more: boolean;
  /** 一括置換で置き換えた件数。次に本文か検索の言葉か選択が変わるまで覚えておく */
  replaced: number | null;
}

/** 一括置換で count 件を置き換えた */
const replacedAll = StateEffect.define<number>();

function countMatches(state: EditorState): Found {
  const query = getSearchQuery(state);
  const found: Found = { matches: [], more: false, replaced: null };
  if (!query.valid) return found;
  const cursor = query.getCursor(state);
  for (let next = cursor.next(); !next.done; next = cursor.next()) {
    if (found.matches.length === COUNT_LIMIT) return { ...found, more: true };
    found.matches.push({ from: next.value.from, to: next.value.to });
  }
  return found;
}

/** 検索の欄が開いている間の一致。閉じていれば null（数えない） */
const foundField = StateField.define<Found | null>({
  create: () => null,
  update(found, tr) {
    if (!searchPanelOpen(tr.state)) return null;
    for (const effect of tr.effects) {
      if (effect.is(replacedAll) && found !== null) return { ...found, replaced: effect.value };
    }
    if (
      found === null ||
      tr.docChanged ||
      getSearchQuery(tr.startState) !== getSearchQuery(tr.state)
    ) {
      return countMatches(tr.state);
    }
    return tr.selection !== undefined && found.replaced !== null
      ? { ...found, replaced: null }
      : found;
  },
});

export function findStatus(state: EditorState): FindStatus {
  const found = state.field(foundField);
  if (found === null || !getSearchQuery(state).valid) return { kind: 'empty' };
  if (found.replaced !== null)
    return { kind: 'replaced', count: found.replaced, remaining: found.matches.length > 0 };
  if (found.matches.length === 0) return { kind: 'none' };
  const { from, to } = state.selection.main;
  const index = found.matches.findIndex((match) => match.from === from && match.to === to);
  return {
    kind: 'found',
    current: index === -1 ? null : index + 1,
    total: found.matches.length,
    more: found.more,
  };
}

/** 一致を見せる。欄に隠れた範囲は CodeMirror が欄の高さから避ける */
const showMatch = (range: { from: number; to: number }) =>
  EditorView.scrollIntoView(EditorSelection.range(range.from, range.to), {
    y: 'nearest',
    yMargin: MATCH_MARGIN,
  });

/** 検索の言葉を変え、カーソル（選択の始まり）から先の初めの一致を選ぶ。なければ先頭に戻って探し、本文にもなければ選択はそのまま */
export function typeSearch(view: EditorView, search: string): void {
  const query = findQuery(search, getSearchQuery(view.state).replace);
  const { state } = view;
  const first = (from: number) => query.getCursor(state, from).next();
  let match = query.valid ? first(state.selection.main.from) : null;
  if (match?.done) match = first(0);
  view.dispatch({
    effects: setSearchQuery.of(query),
    ...(match && !match.done
      ? {
          selection: EditorSelection.single(match.value.from, match.value.to),
          effects: [setSearchQuery.of(query), showMatch(match.value)],
          userEvent: 'select.search',
        }
      : {}),
  });
}

/** 置き換える文字を変える */
export function setReplacement(view: EditorView, replace: string): void {
  view.dispatch({
    effects: setSearchQuery.of(findQuery(getSearchQuery(view.state).search, replace)),
  });
}

/** 確認中に本文や検索条件が変わったらやり直せるよう、一致箇所と一緒に記録する */
export function replacementPlan(state: EditorState) {
  const query = getSearchQuery(state);
  const matches: { from: number; to: number }[] = [];
  const cursor = query.getCursor(state);
  for (let item = cursor.next(); !item.done; item = cursor.next()) {
    const { from, to } = item.value;
    matches.push({ from, to });
  }
  return { doc: state.doc, query, matches };
}

/** 確認した箇所を 1 回の変更で置換する。読み取り専用のときや確認後に本文や条件が変わったときは何もしない */
export function replaceAllMatches(
  view: EditorView,
  plan: ReturnType<typeof replacementPlan>,
  excluded: ReadonlySet<number> = new Set(),
): void {
  const { doc, query, matches } = plan;
  if (view.state.readOnly || view.state.doc !== doc || getSearchQuery(view.state) !== query) return;
  const changes = matches
    .filter((m) => !excluded.has(m.from))
    .map((m) => ({ ...m, insert: query.replace }));
  if (changes.length === 0) return;
  view.dispatch({ changes, userEvent: 'input.replace.all' });
  view.dispatch({ effects: replacedAll.of(changes.length) });
}

/** 検索の欄のうち、言葉を打つ欄に付ける属性。CodeMirror がフォーカスを移す先になる */
export const SEARCH_INPUT = 'main-field';

/**
 * 検索の欄を開いて言葉の欄に入り、言葉をすべて選ぶ。本文で 1 行の中の文字を選んでいればそれを検索の言葉にする。
 * 選んでいないときと、欄が開いていて本文の外（置換の欄やボタン）から呼んだときは、前の言葉を残す
 */
export const openFind: Command = (view) => {
  const before = getSearchQuery(view.state);
  const { from, to } = view.state.selection.main;
  const chosen = searchPanelOpen(view.state) && !view.hasFocus ? '' : view.state.sliceDoc(from, to);
  // 欄を一度も開いていなければ、前の言葉も本文の選択から作られていて、改行を含むことがある
  const words = [chosen, before.search].find((words) => words && !words.includes('\n')) ?? '';
  openSearchPanel(view);
  // 検索の部品は開くときに言葉を作り直し、置き換える文字と一致の決まりを忘れる
  view.dispatch({ effects: setSearchQuery.of(findQuery(words, before.replace)) });
  view.dom.querySelector<HTMLInputElement>(`[${SEARCH_INPUT}]`)?.select();
  return true;
};

/** 検索の欄を入れる場所と、エディターの状態が変わったときの知らせ（React の useSyncExternalStore に渡す） */
export interface FindHost {
  view: EditorView;
  dom: HTMLElement;
  subscribe: (onChange: () => void) => () => void;
}

/** 本文の中の検索と置換を有効にする拡張。Mod-f で検索の欄を開いて場所を onHost に渡し、閉じたら null を渡す */
export function findReplace(
  onHost: (host: FindHost | null) => void,
  t: Words<'BodyEditor'>,
): Extension {
  const createPanel = (view: EditorView): Panel => {
    const dom = document.createElement('div');
    const listeners = new Set<() => void>();
    const subscribe = (onChange: () => void) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    };
    return {
      dom,
      top: true,
      mount: () => onHost({ view, dom, subscribe }),
      update: () => {
        for (const listener of listeners) listener();
      },
      destroy: () => onHost(null),
    };
  };
  return [
    search({ top: true, literal: true, createPanel, scrollToMatch: showMatch }),
    foundField,
    // 本文で押したときと、検索の欄で押したとき（app/notes/find-replace.tsx が渡す）
    Prec.high(
      keymap.of([
        { key: 'Mod-f', run: openFind, scope: 'editor search-panel' },
        { key: 'Escape', run: closeSearchPanel, scope: 'editor search-panel' },
      ]),
    ),
    // 検索の部品が読み上げる文。一括置換の件数は欄の status が知らせる
    EditorState.phrases.of({
      'current match': t('find.announceMatch'),
      'on line': t('find.announceLine'),
      'replaced match on line $': t('find.announceReplaced'),
      'replaced $ matches': '',
    }),
  ];
}
