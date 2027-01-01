import { invertedEffects, isolateHistory } from '@codemirror/commands';
import {
  Annotation,
  type ChangeDesc,
  EditorState,
  type Extension,
  StateEffect,
  StateField,
  Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import type { Words } from '../i18n/words';
import type { BodyImage } from './body-images';

/**
 * 書く画面で、貼ったファイル（画像など）を送り終えるまで待つ場所。本文には何も書かず、場所だけを覚えて「アップロード中…」を重ねて見せる。
 * 送り終えたらその場所に画像かリンクの Markdown を入れる（取り消しの 1 手になるので、取り消すと消える）。
 * 送れなければ場所を残して「アップロードできませんでした」を重ね、再試行か取り消しを待つ。取り消したものは、あとで応答が届いても入れない。
 * 本文に印を書かないので、送っている間に保存・公開・移動をしても、本文に印が残らない。
 * 書く画面で編集した画像と描き直した図も同じに待ち、送り終えたら、本文にあるもとの画像の URL を替える
 */

export interface Waiting {
  key: string;
  /** 送れなかったわけ。送っている最中は null */
  failure: string | null;
  /** 送った割合（%）。まだ分からなければ null */
  percent: number | null;
}

/** 本文に新しく入れるファイル */
interface Insertion extends Waiting {
  kind: 'insert';
  /** 画像を入れる場所。前の文字が変わるたびに写す */
  pos: number;
  to: number;
  prefix: string;
  /** 同時に貼った画像の組と、その中での順番。同じ場所で待つ画像を、送り終えた順によらず貼った順に並べる */
  batch: string;
  order: number;
}

/** 本文にある画像と替えるファイル */
interface Replacement extends Waiting, BodyImage {
  kind: 'replace';
}

/**
 * 描き直した図。画像と違い、本文にある同じ図（url）をすべて替える。待つ間にもとの図が本文から消えていれば、描いた図を失わないよう、
 * もとの図のあった pos に新しい図として入れる
 */
interface Redrawing extends Waiting {
  kind: 'redraw';
  url: string;
  pos: number;
}

type Pending = Insertion | Replacement | Redrawing;

/** 変更のあとの、画像の URL の場所。消してから戻した画像と、まわりごと書き換えた画像も中から探せるよう、変わった所を含めて広げる */
export const mapBodyImage = <T extends BodyImage>(image: T, mapping: ChangeDesc): T => ({
  ...image,
  from: mapping.mapPos(image.from, -1),
  to: mapping.mapPos(image.to, 1),
});

function mapUpload(p: Pending, mapping: ChangeDesc, image?: Pending): Pending {
  if (p.kind === 'replace') return mapBodyImage(p, mapping);
  if (p.kind === 'redraw') return { ...p, pos: mapping.mapPos(p.pos, -1) };
  // 同じ組の最初の 1 件が選択を置き換え、改行も足す。残りはその添付の前（改行の後ろ）か後ろに並べる
  if (
    image?.kind === 'insert' &&
    p.batch === image.batch &&
    (p.pos === image.pos || p.pos === image.to)
  ) {
    const pos =
      p.order > image.order
        ? mapping.mapPos(p.to, 1)
        : mapping.mapPos(image.pos, -1) + image.prefix.length;
    return { ...p, pos, to: pos, prefix: '' };
  }
  // 選択の両端への追記は置き換えない。中を書き換えたら、編集した文を残して添付だけを入れる
  const pos = mapping.mapPos(p.pos, p.pos < p.to ? 1 : -1);
  let to = mapping.mapPos(p.to, -1);
  mapping.iterChangedRanges((from, end) => {
    if (from < p.to && end > p.pos) to = pos;
  });
  return { ...p, pos, to };
}

const mapPending = { map: mapUpload };
const added = StateEffect.define<Pending>(mapPending);
const settled = StateEffect.define<string>();
const failed = StateEffect.define<{ key: string; reason: string }>();
const retried = StateEffect.define<string>();
const progressed = StateEffect.define<{ key: string; percent: number }>();
/**
 * 送り終えた画像を入れた印。同じ場所で後ろに並ぶ画像の場所を、入った画像の後ろへ写すのに使う。
 * 取り消すと removed に、やり直すとまた inserted になるので、やり直しで画像が入ったときも同じに写せる
 */
const inserted = StateEffect.define<Pending>(mapPending);
const removed = StateEffect.define<Pending>(mapPending);

const pendingField = StateField.define<readonly Pending[]>({
  create: () => [],
  update(value, tr) {
    const image = tr.effects.find((e) => e.is(inserted))?.value;
    let next = tr.docChanged ? value.map((p) => mapUpload(p, tr.changes, image)) : value;
    const change = (key: string, to: Pick<Waiting, 'failure' | 'percent'>) => {
      next = next.map((p) => (p.key === key ? { ...p, ...to } : p));
    };
    for (const effect of tr.effects) {
      if (effect.is(removed) && effect.value.kind === 'insert' && effect.value.prefix) {
        const { batch, prefix } = effect.value;
        next = next.map((p) => (p.kind === 'insert' && p.batch === batch ? { ...p, prefix } : p));
      }
      if (effect.is(added)) {
        const p = effect.value;
        // カーソルを動かさず追加した分も、同じ場所で待っている組の後ろに並べる
        const previous =
          p.kind === 'insert' && p.pos === p.to
            ? next.findLast((item) => item.kind === 'insert' && item.to === p.pos)
            : undefined;
        next = [
          ...next,
          p.kind === 'insert' && previous?.kind === 'insert'
            ? { ...p, batch: previous.batch, order: previous.order + 1, prefix: previous.prefix }
            : p,
        ];
      }
      if (effect.is(settled)) next = next.filter((p) => p.key !== effect.value);
      if (effect.is(failed)) {
        change(effect.value.key, { failure: effect.value.reason, percent: null });
      }
      if (effect.is(retried)) change(effect.value, { failure: null, percent: null });
      if (effect.is(progressed)) {
        change(effect.value.key, { failure: null, percent: effect.value.percent });
      }
    }
    return next;
  },
});

class MarkWidget extends WidgetType {
  constructor(
    readonly className: string,
    readonly text: string,
  ) {
    super();
  }
  override eq(other: MarkWidget) {
    return other.className === this.className && other.text === this.text;
  }
  toDOM() {
    const span = document.createElement('span');
    this.updateDOM(span);
    return span;
  }
  /** 割合が変わるたびに作り直すと、隣で続けている日本語の変換が途切れかねないので、同じ要素の文字だけを替える */
  override updateDOM(span: HTMLElement) {
    span.className = this.className;
    span.textContent = this.text;
    return true;
  }
}

/** 待っている添付の key から、画面に出すファイルの名前を引く */
export type NameOf = (key: string) => string;

/** 送っている最中か送れなかった添付の印。送れなかった印は、隣の添付が失敗したと読めないよう、名前を入れて独立した行に出す（globals.css） */
export const pendingMark = (
  { key, failure, percent }: Waiting,
  nameOf: NameOf,
  t: Words<'BodyEditor'>,
): WidgetType =>
  failure === null
    ? new MarkWidget(
        'cm-uploading',
        percent === null ? t('pending') : t('pendingPercent', { percent }),
      )
    : new MarkWidget('cm-uploading cm-upload-failed', t('pendingFailed', { name: nameOf(key) }));

const insertions = (state: EditorState) =>
  state.field(pendingField, false)?.filter((p) => p.kind === 'insert') ?? [];

/** 入れるのを待っている添付の場所に、印を出す。替えるのを待っている画像の印は、画像の後ろのボタン（editor-menus.tsx）の代わりに出す */
function pendingMarks(nameOf: NameOf, t: Words<'BodyEditor'>): Extension {
  return EditorView.decorations.compute([pendingField], (state) =>
    Decoration.set(
      insertions(state).map((p) =>
        Decoration.widget({ widget: pendingMark(p, nameOf, t), side: -1 }).range(p.pos),
      ),
      true,
    ),
  );
}

/** エディターに足す拡張。貼り付けを取り消したら、その画像を待つのもやめる（送り終えても入れない） */
export const pendingImages = (nameOf: NameOf, t: Words<'BodyEditor'>): Extension => [
  pendingField,
  pendingMarks(nameOf, t),
  invertedEffects.of((tr) =>
    tr.effects.flatMap((e): StateEffect<unknown>[] => {
      if (e.is(added)) return [settled.of(e.value.key)];
      if (e.is(inserted)) return [removed.of(e.value)];
      if (e.is(removed)) return [inserted.of(e.value)];
      return [];
    }),
  ),
];

/** 確定した下書きに本文を合わせる変更に付ける印。ほかの人が編集していて書けないあいだも、readOnlyGuard が通す */
export const followsDraft = Annotation.define<true>();

/**
 * 読み取り専用のあいだ、本文を変える変更をすべて断る見張り。CodeMirror の読み取り専用は人がキーで打つのを止めるだけで、
 * コードからの変更（エージェントの書き換え・添付の再試行など）は止めないので、本文を変える入口をここ 1 か所でふさぐ。
 * 新しい添付と再試行も待ち始めない。通すのは、読み取り専用になる前から送っている添付が届いて入るもの（保存を待つ処理がこれを待つため）と、
 * 確定した下書きに合わせるもの（followsDraft）だけ
 */
export const readOnlyGuard: Extension = EditorState.transactionFilter.of((tr) => {
  if (!tr.startState.readOnly || tr.annotation(followsDraft)) return tr;
  const sending = tr.startState.field(pendingField, false) ?? [];
  const arrives = tr.effects.some(
    (e) => e.is(inserted) && sending.some((p) => p.key === e.value.key && p.failure === null),
  );
  const starts = tr.effects.some((e) => e.is(added) || e.is(retried));
  return starts || (tr.docChanged && !arrives) ? [] : tr;
});

/** 本文を変えずに選択範囲を覚え、貼った順に添付を待つ */
export function startImageUploads(
  keys: readonly string[],
  from: number,
  to: number,
  userEvent: 'input.paste' | 'input.drop' | 'input',
  prefix = '',
): TransactionSpec {
  return {
    selection: { anchor: to },
    effects: keys.map((key, order) =>
      added.of({
        kind: 'insert',
        key,
        pos: from,
        to,
        prefix,
        batch: keys[0] ?? key,
        order,
        failure: null,
        percent: null,
      }),
    ),
    userEvent,
  };
}

/**
 * 編集した画像を、本文の image と替えるために待ち始める変更。本文はまだ変えない。
 * 待ち始めることは取り消しの 1 手にしない（送り終えて替えたことだけが 1 手になる）
 */
export const startImageReplacement = (key: string, image: BodyImage): TransactionSpec => ({
  effects: added.of({ kind: 'replace', key, failure: null, percent: null, ...image }),
  annotations: Transaction.addToHistory.of(false),
});

/**
 * 描き直した図を、本文にあるもとの図（url）と替えるために待ち始める変更。画像の編集と同じく、本文はまだ変えない。
 * もとの図が本文になければ null
 */
export function startDiagramRedraw(
  state: EditorState,
  key: string,
  url: string,
): TransactionSpec | null {
  const [first] = occurrences(state.doc.toString(), url);
  if (first === undefined) return null;
  // 画像の記法の前で待つ。記法の途中で待つと、もとの図の URL だけが書き換わったときに、新しい図が記法の中に入る
  const line = state.doc.lineAt(first.from);
  const open = line.text.lastIndexOf('![', first.from - line.from);
  const pos = open === -1 ? first.from : line.from + open;
  return {
    effects: added.of({ kind: 'redraw', key, failure: null, percent: null, url, pos }),
    annotations: Transaction.addToHistory.of(false),
  };
}

/**
 * 本文の url の場所。url は添付ごとに違う ID を含むので、文字のまま探す。
 * 構文の解析には時間の上限があり、長い本文では終わらずに、もとの図を見落としうる
 */
function occurrences(text: string, url: string) {
  const found: { from: number; to: number }[] = [];
  for (let from = text.indexOf(url); from !== -1; from = text.indexOf(url, from + url.length)) {
    found.push({ from, to: from + url.length });
  }
  return found;
}

/**
 * 送り終えたら替える、もとの画像の URL のいまの場所。描き直した図は、本文にある同じ図のすべて。編集した画像は 1 か所だけで、
 * 本文から消えたか、どれか見分けられなければ空。新しく入れるものは空
 */
function replacedBy(state: EditorState, pending: Pending): { from: number; to: number }[] {
  if (pending.kind === 'insert') return [];
  const { url } = pending;
  if (pending.kind === 'redraw') return occurrences(state.doc.toString(), url);
  const found = occurrences(state.sliceDoc(pending.from, pending.to), url);
  return found.length === 1
    ? found.map(({ from, to }) => ({ from: pending.from + from, to: pending.from + to }))
    : [];
}

/** 本文の image と替えるのを待っている添付。なければ undefined */
export const replacing = (state: EditorState, image: BodyImage) =>
  state
    .field(pendingField, false)
    ?.find((p) => replacedBy(state, p).some(({ from }) => from === image.from));

/**
 * 本文の at の後ろに置くボタンの side。ふだんは、そこで書き足す文字の後ろ（1）。at で待つ添付の印（side は -1）があれば、
 * その前（-2）。印の後ろだと、送れなかった添付のボタンに見える
 */
export const buttonSide = (state: EditorState, at: number): 1 | -2 =>
  insertions(state).some((p) => p.pos === at) ? -2 : 1;

/** 待っている添付が、前の状態から変わっていないか */
export const samePending = (before: EditorState, after: EditorState): boolean =>
  before.field(pendingField, false) === after.field(pendingField, false);

/** 替えるはずの画像を、本文に見つけられなくなったか */
export function replacementLost(state: EditorState, key: string): boolean {
  const pending = findPending(state, key);
  return pending?.kind === 'replace' && replacedBy(state, pending).length === 0;
}

export const findPending = (state: EditorState, key: string) =>
  state.field(pendingField, false)?.find((p) => p.key === key);

/** 送り終えた画像。markdown は本文に新しく入れる文字、url は本文にある画像と替えるときの URL */
export interface UploadedImage {
  markdown: string;
  separator?: string;
  url: string;
}

/**
 * 送り終えた画像を、待っていた場所に入れる変更。本文の画像や図と替えるものなら、その URL を替える
 * （画像を見失っていれば、待つのをやめるだけ）。
 * もう待っていない（貼り付けを取り消した・添付を取り消した）画像は null
 */
export function finishImageUpload(
  state: EditorState,
  key: string,
  { markdown, url, separator }: UploadedImage,
): TransactionSpec | null {
  const pending = findPending(state, key);
  if (pending === undefined) return null;
  const replaced = replacedBy(state, pending);
  if (replaced.length > 0) {
    return {
      changes: replaced.map((at) => ({ ...at, insert: url })),
      effects: [settled.of(key), inserted.of(pending)],
      annotations: isolateHistory.of('full'),
    };
  }
  if (pending.kind === 'replace') return cancelImageUpload(state, key);
  // 送信中に取り消したものの区切りを残さない。後ろの添付から先に届くこともある。
  const to = pending.kind === 'insert' ? pending.to : pending.pos;
  const prefix = pending.kind === 'insert' ? pending.prefix : '';
  let insert = markdown;
  if (separator) {
    const before = state.sliceDoc(state.doc.lineAt(pending.pos).from, pending.pos);
    const after = state.sliceDoc(to, state.doc.lineAt(to).to);
    if (!prefix && /\]\(\/files\/[^/\s()]+\/[^\s()]+\)$/.test(before)) insert = separator + insert;
    if (/^!?\[(?:\\.|[^\\\]])*\]\(\/files\/[^/\s()]+\/[^\s()]+\)/.test(after)) insert += separator;
  }
  // 入るまでカーソルを入る場所から動かしていなければ、カーソルを入れたものの後ろへ移す（続けて貼るものが後ろに並ぶ）
  const cursor = state.selection.main;
  const text = prefix + insert;
  const follow = cursor.empty && cursor.head === to;
  return {
    changes: { from: pending.pos, to, insert: text },
    ...(follow ? { selection: { anchor: pending.pos + text.length } } : {}),
    effects: [settled.of(key), inserted.of(pending)],
    // 続けて届いた画像を履歴の 1 手にまとめると、取り消しで両方消え、やり直しで後ろの画像を写せないので、1 枚ずつにする
    annotations: isolateHistory.of('full'),
  };
}

/** 送れなかった画像の場所を残し、わけを付けて再試行か取り消しを待つ変更。もう待っていない画像は null */
export function failImageUpload(
  state: EditorState,
  key: string,
  reason: string,
): TransactionSpec | null {
  return findPending(state, key) === undefined ? null : { effects: failed.of({ key, reason }) };
}

/**
 * 送った割合（0〜1）を知らせる変更。送り終えてもサーバーでの保存が残るので、応答が届くまでは 99% で止める。
 * もう待っていない画像と、割合の変わらない画像は null
 */
export function progressImageUpload(
  state: EditorState,
  key: string,
  ratio: number,
): TransactionSpec | null {
  const pending = findPending(state, key);
  const percent = Math.min(99, Math.floor(ratio * 100));
  if (pending === undefined || pending.percent === percent) return null;
  return { effects: progressed.of({ key, percent }) };
}

/** 送れなかった画像を、もう一度送っている最中に戻す変更。もう待っていない画像は null */
export function retryImageUpload(state: EditorState, key: string): TransactionSpec | null {
  return findPending(state, key) === undefined ? null : { effects: retried.of(key) };
}

/** 画像を待つのをやめる変更（「添付を取り消す」）。あとで応答が届いても入れない。もう待っていない画像は null */
export function cancelImageUpload(state: EditorState, key: string): TransactionSpec | null {
  return findPending(state, key) === undefined ? null : { effects: settled.of(key) };
}

/** 離れる前の状態（left）で待っていた画像を、同じ本文で作り直したエディターで続けて待つ変更 */
export const resumeImageUploads = (left: EditorState): TransactionSpec => ({
  effects: (left.field(pendingField, false) ?? []).map((p) => added.of(p)),
  annotations: Transaction.addToHistory.of(false),
});

/** 待っている画像。貼った順に並ぶ */
export const pendingUploads = (state: EditorState): Waiting[] =>
  (state.field(pendingField, false) ?? []).map(({ key, failure, percent }) => ({
    key,
    failure,
    percent,
  }));

/** 待っている画像の場所（テストと確かめのため） */
export const pendingImagePositions = (state: EditorState): number[] =>
  insertions(state).map((p) => p.pos);
