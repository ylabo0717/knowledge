'use client';

import { autocompletion, currentCompletions, selectedCompletion } from '@codemirror/autocomplete';
import { indentLess, indentMore } from '@codemirror/commands';
import {
  deleteMarkupBackward,
  insertNewlineContinueMarkupCommand,
  markdown,
} from '@codemirror/lang-markdown';
import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import {
  Compartment,
  EditorState,
  type Extension,
  Prec,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { keymap, placeholder, type ViewUpdate } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { safe } from '@orpc/client';
import { EditorView, minimalSetup } from 'codemirror';
import { useLocale, useTranslations } from 'next-intl';
import {
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { AgentText } from '../../components/ui/agent-text';
import { Button, press } from '../../components/ui/button';
import { PaperclipIcon, ShapesIcon } from '../../components/ui/icons';
import { createToolbarController } from '../../components/ui/toolbar';
import { HelpTip } from '../../components/ui/tooltip';
import { agentEdit, textChanges } from '../../lib/agent-tools';
import { browserApi, type EditorMode } from '../../lib/api';
import { useApiErrorMessage } from '../../lib/api-error-message';
import type { WaitingAttachments } from '../../lib/autosave';
import { type BodyImage, nextPhotoLocation, originalPhotoLocations } from '../../lib/body-images';
import { startDiagramUpload } from '../../lib/diagram';
import {
  bodyState,
  changeBody,
  type EditorBody,
  editorBody,
  hasUnsavedDialog,
  mapDialog,
  type OpenDialog,
} from '../../lib/editor-body';
import { emojiCompletionSource } from '../../lib/emoji-completion';
import { endSentence } from '../../lib/end-sentence';
import {
  attachLimits,
  attachmentMarkdown,
  carriesFiles,
  carriesText,
  distinctName,
  type FilesTarget,
  filesTarget,
  htmlTitle,
  planFilePaste,
} from '../../lib/file-paste';
import { livePreview } from '../../lib/live-preview';
import { focusToolbarCommand, formats, insertCompletionSource } from '../../lib/markdown-commands';
import { noteSyntax } from '../../lib/markdown-syntax';
import {
  MENTION_OPTION,
  mentionCompletionSource,
  singleMentionSpace,
} from '../../lib/mention-completion';
import {
  noteCompletionSources,
  noteOptionLink,
  openSelectedNote,
  selectedNotePath,
} from '../../lib/note-completion';
import { ownTemplateSource, retrySelection } from '../../lib/own-templates';
import {
  dismissTableOffer,
  focusTableOfferCommand,
  pasteTransactions,
} from '../../lib/paste-commands';
import {
  cancelImageUpload,
  failImageUpload,
  findPending,
  finishImageUpload,
  pendingImages,
  pendingUploads,
  progressImageUpload,
  readOnlyGuard,
  replacementLost,
  resumeImageUploads,
  retryImageUpload,
  startImageReplacement,
  startImageUploads,
  type Waiting,
} from '../../lib/pending-images';
import { unreached, watchReconnect } from '../../lib/reconnect';
import { prepareRichPaste, toRichText } from '../../lib/rich-paste';
import { storableDoc } from '../../lib/storable-doc';
import { treeUpTo } from '../../lib/syntax-tree';
import { tableColumns } from '../../lib/table-columns';
import { nextCell, previousCell, rowBelow } from '../../lib/table-keys';
import { plainPasteKey } from '../../lib/text-paste';
import { type UndescribedImage, undescribedImages } from '../../lib/undescribed-images';
import { newUsageId, sendUsage } from '../../lib/usage-recorder';
import { useNoteWords } from '../../lib/use-note-words';
import { FailureMessage } from '../failure-message';
import { hint, textLink } from '../styles';
import { DiagramDialog } from './diagram-dialog';
import {
  editTableButtons,
  imageTools,
  insertButton,
  SelectionToolbar,
  selectionToolbar,
  TableOfferBar,
  type TableOfferHost,
  type ToolbarHost,
  tableOfferBar,
  tableOfferSize,
  toggleEmbedButtons,
  visibleTooltipSpace,
} from './editor-menus';
import { TableDialog } from './table-dialog';

type UserEvent = 'input.paste' | 'input.drop' | 'input';

/** エディターに当たった変更か、画面を離れている間に残した中身に当てた変更 */
type FollowedChange = Pick<ViewUpdate | Transaction, 'docChanged' | 'state'>;

/** 本文に入るのを待っている添付の行 */
interface UploadRow extends Waiting {
  name: string;
}

const sameRows = (a: readonly UploadRow[], b: readonly UploadRow[]) =>
  a.length === b.length &&
  a.every(
    (row, i) =>
      row.key === b[i]?.key && row.failure === b[i]?.failure && row.percent === b[i]?.percent,
  );

/**
 * ページにあるエディター（読む画面ではコメントの欄がいくつも開く）。エディターの外に落としたファイルと、落とす先の案内は、
 * 最後に触った（触っていなければ最後に開いた）エディターだけが受ける。どれもが受けると、1 つのファイルがすべての欄に入る
 */
const dropTargets: symbol[] = [];

export interface MarkdownEditorHandle {
  /** 本文にカーソルを置く */
  focus(): void;
  /** 送れなかった添付の行（再試行と取り消しのボタンがある）へ移る。いくつもあれば最初の行 */
  showFailedUpload(): void;
  /** 画像の説明の文字を選び、本文の欄を返す。その画像がもうなければ、カーソルは動かさない */
  selectDescription(image: UndescribedImage): HTMLElement | null;
}

/** 本文の右に並べる丸いボタン（添付と図、末尾へ移動、タスクの完了） */
export const sideButton = `grid size-10 cursor-pointer place-items-center rounded-full border border-border bg-bg text-muted hover:border-accent hover:text-accent disabled:pointer-events-none disabled:opacity-60 ${press}`;

/** 記法を残したまま、見出しの段階とコードを見分けられるようにする */
const markdownStructure = HighlightStyle.define([
  { tag: tags.heading, fontWeight: 'bold' },
  { tag: tags.heading1, fontWeight: 'bold', fontSize: '1.6em' },
  { tag: tags.heading2, fontWeight: 'bold', fontSize: '1.35em' },
  { tag: tags.heading3, fontWeight: 'bold', fontSize: '1.15em' },
  // 行の中のコードと、コードブロックの中身
  { tag: tags.monospace, fontFamily: 'ui-monospace, monospace', fontSize: '0.9em' },
]);

/** 既定の配色。見出しに付く下線はリンクに見えるので、見出しの見た目は markdownStructure だけで決める */
const baseHighlight = HighlightStyle.define(
  defaultHighlightStyle.specs.filter((spec) => spec.tag !== tags.heading),
);

/** 表の中では、Tab と Shift+Tab で前後のセルに、Enter で下の行に移る。リストの中の表でも効くよう、リストの続きより先に見る */
const tableKeymap = Prec.high(
  keymap.of([
    { key: 'Tab', run: nextCell, shift: previousCell },
    { key: 'Enter', run: rowBelow },
  ]),
);

// 項目の間の空行も一緒に字下げするので、ListItem ではなくリスト全体を見る。
const indentBlocks = new Set(['BulletList', 'OrderedList', 'FencedCode', 'CodeBlock']);

/**
 * 通常の文章で次の欄に移ろうとして字下げが残らないよう、リストとコードブロックだけで Tab を使う。
 * indentMore と indentLess が変える行をすべて見る。選択が次の行頭で終われば、その行は含まない。
 * 行頭や字下げの空白にカーソルがあっても項目を判別できるよう、行末まで読む。
 */
function tabIndents({ state }: EditorView) {
  return state.selection.ranges.every(({ from, to, empty }) => {
    const last = state.doc.lineAt(empty ? to : to - 1);
    const tree = treeUpTo(state, last.to);
    for (let pos = from; pos <= last.to; ) {
      const line = state.doc.lineAt(pos);
      let node = tree.resolve(line.to, line.length === 0 ? 1 : -1);
      while (!indentBlocks.has(node.name)) {
        if (!node.parent) return false;
        node = node.parent;
      }
      pos = line.to + 1;
    }
    return true;
  });
}

/**
 * リストの続き。空の項目で Enter を押すと、項目の数によらずリストを終える
 * （組み込みのキーは、2 つ目の項目が空だと終えずに空行を足すので、代わりに入れる）
 */
const markdownKeymap = Prec.high(
  keymap.of([
    { key: 'Enter', run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) },
    { key: 'Backspace', run: deleteMarkupBackward },
    {
      key: 'Tab',
      run: (view) => tabIndents(view) && indentMore(view),
      shift: (view) => tabIndents(view) && indentLess(view),
    },
  ]),
);

/**
 * 書き進めて画面を送るときに、カーソルの上下に残す幅（px）。残るヘッダーと操作の行（NoteBody）に隠さない高さにする。
 * 画面の端を隠れた範囲とみなす scrollMargins は使わない（端の近くで選んだ文字に書式のツールバーが出なくなる）
 */
const cursorMargins = EditorView.cursorScrollMargin.of({ x: 5, y: 130 });

/** 表示方式ごとに足す拡張。記法を見せる方式は何も足さない */
const modeExtension = (mode: EditorMode) => (mode === 'live' ? livePreview : []);

/** 読み取り専用のあいだは、人に打たせず、フォーカスも置かせない。コードからの変更は readOnlyGuard が断る */
const readOnlyExtension = (readOnly: boolean) => [
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(!readOnly),
];

/**
 * Markdown のソースをそのまま書くエディター（CodeMirror 6）。表示方式は mode で、
 * source は記法を見せ、live はカーソルのない行の記法を隠す（lib/live-preview.ts）。
 * ファイルを貼り付けるか、ページのどこかへ落とすか、横の「添付」のボタンで選ぶと、アップロードして本文に画像かリンクの Markdown を入れる
 * （手順は lib/file-paste.ts と lib/pending-images.ts）。ファイルをページの上でドラッグしている間は、エディターに落とす先を見せる。
 * 横の「図を描く」か挿入の候補の「図」で図のエディターを開き、本文の図の後ろの「図を編集」で描き直す（diagram-dialog.tsx）。
 * 本文の画像の後ろの「画像を編集」で切り抜きやぼかしのダイアログを開く（photo-dialog.tsx）。
 * 描いた図も編集した画像も、貼ったファイルと同じ道で送り、送り終えたら本文に入れる。画像はその画像だけを、図は本文にある同じ図をすべて替える。
 * 本文の表の「表を編集」で、升目の画面を開いて直す（table-dialog.tsx）。
 * 本文に入るのを待っている添付は、本文の下にファイル名を並べ、「添付を取り消す」と、送れなかったものには「再試行」を出す。
 * [[ でノートの題を、# でノートの通し番号を（lib/note-completion.ts）、@ で呼ぶ人を（lib/mention-completion.ts）、: で絵文字を（lib/emoji-completion.ts）補完する。
 * 文字を選ぶと書式のツールバーを出し、空の行の「挿入」か行頭の / で表・コード・ひな形などの候補を開く
 * （表と編集処理は lib/markdown-commands.ts、エディターに出す部品は editor-menus.tsx）。
 * 文字を選んで URL を貼るとリンクにし、表計算ソフトのセルの範囲を貼ると「表にする」の案内を出し、書式つきの文章を貼ると
 * 書式を保った Markdown にする（lib/paste-commands.ts）。
 * readOnly のあいだは本文を変えさせず（エージェントの書き換えは誤りで返す）、添付も再試行も受け付けない。
 */
export function MarkdownEditor({
  writer,
  fileMaxMib,
  label,
  initialDoc,
  mode,
  readOnly,
  editing = null,
  commentOn = null,
  onChange,
  onUploadsChange,
  onHtmlTitle,
  onReview,
  placeholder: givenPlaceholder,
  onSubmit,
  sideAction,
  extension = [],
  body: givenBody,
  hidden = false,
  ref,
}: {
  /** 書いている人のユーザー ID。別の人がログインしていれば、添付をその人のファイルにせずに API が断る */
  writer: string;
  /** 画像でないファイルの上限（MiB。全体設定）。書く欄の下に見せ、超えるファイルは送らない */
  fileMaxMib: number;
  /** 欄の名前。読み上げとエージェントがこの欄を指すのに使う。渡さなければノートの本文 */
  label?: string;
  initialDoc: string;
  mode: EditorMode;
  readOnly: boolean;
  /** 本文を書いているノート（まだ作っていなければ id は null）。渡すと [[ の候補に自分の未公開のノートも出す。コメントでは渡さない */
  editing?: { id: string | null } | null;
  /** コメントを書いているノートの ID。渡すと、@ の候補でこのノートを読めない人に印を付ける。書いている間は変えない */
  commentOn?: string | null;
  onChange: (doc: string) => void;
  /** 本文に入るのを待っている添付の数が変わった */
  onUploadsChange: (attachments: WaitingAttachments) => void;
  /** 本文に入れた HTML のファイルの題が分かった。ノートの題のないコメントでは渡さない */
  onHtmlTitle?: (title: string) => void;
  /** 選んだ文のレビューを AI に頼む画面を開く。渡すと、選んだ文のツールバーに入口を出す */
  onReview?: () => void;
  /** 空の欄に出す案内の文。渡さなければノートの本文のもの */
  placeholder?: string;
  /** Mod-Enter で送る。渡さなければ（「このサイトについて」）、エディターの既定の動きのまま */
  onSubmit?: () => void;
  /** 右の丸いボタンの下に並べる、ノートの本文の操作（末尾へ移動、タスクの完了） */
  sideAction?: ReactNode;
  /** この欄だけに足す機能（ノートの本文の検索と置換）。書いている間は変えない */
  extension?: Extension;
  /** 部品が作り直されても続けるエディターの中身（EditorSession の body）。渡さなければ（コメント）、この部品がある間だけ持つ */
  body?: EditorBody;
  /** 欄ごと隠しているか（言語の切り替えなど）。隠している間は、エディターの外に落としたファイルをほかの欄に譲る */
  hidden?: boolean;
  ref: Ref<MarkdownEditorHandle>;
}) {
  const words = useNoteWords();
  const t = useTranslations('BodyEditor');
  const errorMessage = useApiErrorMessage();
  const locale = useLocale();
  const name = label ?? t('body');
  const limits = attachLimits(fileMaxMib);
  const attachable = t('attachable', limits);
  const parent = useRef<HTMLDivElement>(null);
  // 表示方式は開いたときの自分の設定で決まり、書いている間は変えない
  const currentModeExtension = useEffectEvent(() => modeExtension(mode));
  const currentExtension = useEffectEvent(() => extension);
  // 読み取り専用かどうかは書いている間にも変わるので、エディターを作り直さずに入れ替える
  const readOnlyCompartment = useRef(new Compartment());
  const currentReadOnlyExtension = useEffectEvent(() => readOnlyExtension(readOnly));
  const changed = useEffectEvent(onChange);
  const currentLabel = useEffectEvent(() => name);
  const currentPlaceholder = useEffectEvent(() => givenPlaceholder ?? t('placeholder'));
  const submitted = useEffectEvent(() => {
    onSubmit?.();
    return onSubmit !== undefined;
  });
  const currentWriter = useEffectEvent(() => writer);
  const outlivesScreen = useEffectEvent(() => givenBody !== undefined);
  const maxMib = useEffectEvent(() => fileMaxMib);
  const editingId = useEffectEvent(() => editing?.id ?? null);
  const editsNote = useEffectEvent(() => editing !== null);
  const noteCompletions = useEffectEvent(() =>
    noteCompletionSources(browserApi, editing === null ? null : { id: () => editingId() }, words),
  );
  const mentionCandidates = useEffectEvent(() =>
    mentionCompletionSource(
      browserApi,
      commentOn === null ? null : { noteId: commentOn, unreadable: t('mentionUnreadable') },
    ),
  );
  const ownTemplates = useEffectEvent(() =>
    ownTemplateSource(browserApi, {
      editingId: () => editingId(),
      report: (failure, editId) =>
        setInsertError({ messages: failure === null ? [] : [failure], editId }),
      words,
      t,
    }),
  );
  // エディターに出す文言。言語はページを読み込み直して変わるので、エディターは作り直さない
  const texts = useEffectEvent(() => ({ t, locale, errorMessage, words }));
  const uploadsChanged = useEffectEvent(onUploadsChange);
  const htmlTitled = useEffectEvent((title: string) => onHtmlTitle?.(title));
  // 大きすぎて送らなかったファイルと、入れられなかったひな形のわけ。次に入れるまで出しておく
  const [{ messages: insertErrors, editId }, setInsertError] = useState<{
    messages: string[];
    editId?: string;
  }>({ messages: [] });
  // 本文に入るのを待っている添付（エディターの状態から作る）
  const [uploads, setUploads] = useState<readonly UploadRow[]>([]);
  const uploadList = useRef<HTMLUListElement>(null);
  const shownUploads = useRef<readonly UploadRow[]>([]);
  const [ownBody] = useState(editorBody);
  const body = givenBody ?? ownBody;
  // エージェントに見せるいまの本文
  const [doc, setDoc] = useState(initialDoc);
  const [originals, setOriginals] = useState<readonly string[]>([]);
  // 画像を編集していない間は、入力のたびに本文全体を調べない。
  const locations = useMemo(
    () => (originals.length === 0 ? [] : originalPhotoLocations(doc, originals)),
    [doc, originals],
  );
  function nextOriginal() {
    const editor = body.view;
    if (editor === null) return;
    const current = originalPhotoLocations(editor.state.doc.toString(), originals);
    const at = nextPhotoLocation(current, editor.state.selection.main.head);
    if (at === null) return;
    editor.dispatch({
      selection: { anchor: at },
      effects: EditorView.scrollIntoView(at, { y: 'center' }),
    });
    editor.focus();
  }
  const firstDoc = useEffectEvent(() => initialDoc);
  // ファイルをページの上でドラッグしているか。落とす先を見せる
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  /**
   * 出している図・画像・表のダイアログ（開いていなければ null）。同じものを body.dialog に置き、画面を離れても残す。
   * また出たときは作り直して（id を替えて）、残した内容から続ける。図のエディターの枠は、隠れると読み込み直され、描きかけの図を失うため
   */
  const [shownDialog, setShownDialog] = useState<{ id: number; dialog: OpenDialog } | null>(null);
  const showDialog = useEffectEvent(() => {
    const { dialog } = body;
    setShownDialog((shown) => dialog && { id: (shown?.id ?? 0) + 1, dialog });
  });
  /** この部品のエディターを作ったことがあるか */
  const opened = useRef(false);
  // 使うときに読み込む、画像の編集のダイアログ
  const [photoDialog, setPhotoDialog] = useState<typeof import('./photo-dialog') | null>(null);
  /**
   * 描いた図か編集した画像を送り、start の変更で待ち始める。書き出しを待つ間に画面を離れていても、残した中身で待つ
   * （エディターを作るたびに作り直す）
   */
  const sendDrawn = useRef<
    | ((
        file: File,
        start: (state: EditorState, key: string) => TransactionSpec,
        editing?: string,
      ) => void)
    | null
  >(null);
  /** dropTargets の中のこのエディター */
  const [dropTarget] = useState(() => Symbol('markdown-editor'));
  /** エディターと添付のボタン。ここを触ったら、エディターの外に落としたファイルの受け先にする */
  const area = useRef<HTMLDivElement>(null);
  /** 図のエディターを開く。url は描き直すもとの図で、新しい図なら null（エディターを作るたびに作り直す） */
  const openDiagram = useRef<((url: string | null) => void) | null>(null);
  /** ボタンで選んだ・エディターの外に落としたファイルを入れる（エディターを作るたびに作り直す） */
  const insertPicked = useRef<((files: readonly File[]) => void) | null>(null);
  // 本文を一度でも触ったか。触っていなければ、ボタンで選んだファイルは先頭でなく末尾に入れる
  const touched = useRef(false);
  // 文字を選んでいる間の書式のツールバーの置き場所（CodeMirror が作る）と、キーボードでツールバーに入るための窓口
  const [toolbarHost, setToolbarHost] = useState<ToolbarHost | null>(null);
  const [toolbarController] = useState(createToolbarController);
  const focusToolbar = useEffectEvent(() => toolbarController.focus());
  // セルの範囲を貼ったときの「表にする」の案内の置き場所と、キーボードで案内に入るための窓口
  const [offerHost, setOfferHost] = useState<TableOfferHost | null>(null);
  const [offerController] = useState(createToolbarController);
  const focusOffer = useEffectEvent(() => offerController.focus());

  // エディターは開いたときと、隠して残した画面（cacheComponents の Activity）が戻る・進むでまた出たときに作る。
  // 隠すと作ったエディターは消えるので、また出たときは開いたときの本文ではなく、残した中身（body）から作り直す
  useEffect(() => {
    if (parent.current === null) return;
    const { t, locale, errorMessage, words } = texts();
    const nameOf = (key: string) => body.waiting.get(key)?.name ?? '';

    /**
     * 本文に入るのを待っている添付が変わったら、本文の下の行と、書く画面（公開の確認を開けるか）に同じ変更の中で知らせる。
     * 待つのをやめた（入った・取り消した）添付のファイルは捨てる
     */
    const showUploads = (state: EditorState) => {
      const rows = pendingUploads(state).map((pending) => ({
        ...pending,
        name: nameOf(pending.key),
      }));
      for (const [key, { reconnect }] of body.waiting) {
        if (rows.some((row) => row.key === key)) continue;
        reconnect?.stop();
        body.waiting.delete(key);
      }
      if (sameRows(shownUploads.current, rows)) return;
      shownUploads.current = rows;
      setUploads(rows);
      const uploading = rows.filter((row) => row.failure === null).length;
      uploadsChanged({ uploading, failed: rows.length - uploading });
    };

    const showDoc = (state: EditorState) => {
      const next = state.doc.toString();
      setDoc(next);
      changed(next);
    };

    /** 本文が変わったことを、待っている添付の行と書く画面に伝える */
    const follow = ({ docChanged, state }: FollowedChange) => {
      if (docChanged) showDoc(state);
      // 届いた添付は、入れた本文を先に伝える。先に待っている添付が減ると、添付を待っていたログアウトなどが、その本文を保存せずに進む
      showUploads(state);
    };

    /** 本文に入るのを待っている添付の、画面に出している名前 */
    const shownNames = () => new Set([...body.waiting.values()].map(({ name }) => name));

    /** 送っている添付の変更を当てる。画面を離れていれば、残した中身に当てて、書く画面に同じように知らせる */
    const settleUpload = (change: (state: EditorState) => TransactionSpec | null) => {
      const applied = changeBody(body, change);
      if (applied !== null) follow(applied);
    };

    /**
     * key のファイルを送る。送り終えたら待っていた場所に入れ、送れなければ場所を残して、わけを付けて再試行か取り消しを待つ。
     * 通信が届かずに送れなかったものは、通信が戻ったら自動で送り直す。
     * 画面を離れていても、残した本文に入れる。待つのをやめていれば（取り消した）、応答が届いても何もしない
     */
    const send = (key: string) => {
      const entry = body.waiting.get(key);
      if (entry === undefined) return;
      entry.reconnect?.stop();
      const reconnect = watchReconnect(() => body.resend?.(key));
      entry.reconnect = reconnect;
      const onUploadProgress = (ratio: number) =>
        settleUpload((state) => progressImageUpload(state, key, ratio));
      void safe(
        browserApi.attachments.upload(
          { file: entry.file, editing: entry.editing },
          { context: { onUploadProgress, writer: currentWriter() } },
        ),
      ).then(({ error, data }) => {
        const lost = error !== null && unreached(error);
        if (!lost) {
          reconnect.stop();
          delete entry.reconnect;
        }
        const state = bodyState(body);
        if (state === null) return;
        const pending = findPending(state, key);
        if (pending === undefined) return;
        if (error === null && pending.kind === 'replace') {
          if (replacementLost(state, key)) setInsertError({ messages: [t('photo.lost')] });
          else
            setOriginals((previous) =>
              previous.includes(pending.url) ? previous : [...previous, pending.url],
            );
        }
        // 端末が切断に気づいていなければ、戻った知らせも来ないので、自動で再試行するとは言わない
        const reason = t(lost && !navigator.onLine ? 'reconnect' : 'offline');
        settleUpload((now) =>
          error === null
            ? finishImageUpload(now, key, {
                markdown: attachmentMarkdown(data),
                separator: entry.separator,
                url: data.url,
              })
            : failImageUpload(now, key, errorMessage(error, reason)),
        );
        // 見えなくなった欄では、後始末のあとに送り始めたものも、また出るまで見張らない
        if (lost && !outlivesScreen() && body.view === null) reconnect.stop();
        else if (lost) reconnect.catchUp();
        if (data?.contentType === 'text/html') {
          void htmlTitle(entry.file).then((title) => {
            if (title !== null) htmlTitled(title);
          });
        }
      });
    };

    /** 送れなかった key のファイルを送り直す。送っている最中のものは二重に送らない。読み取り専用のあいだは、見張りが本文の変更を断るので、送りもしない */
    const sendAgain = (key: string) => {
      const state = bodyState(body);
      if (state === null || state.readOnly) return;
      if ((findPending(state, key)?.failure ?? null) === null) return;
      settleUpload((now) => retryImageUpload(now, key));
      send(key);
    };

    /**
     * 取消や失敗で原稿を失わないよう、最初の添付が届いたときに選択範囲を改行と添付で置き換える。
     * 送れなければわけを出す。ファイルがなければ false で、エディターの既定の動き（文字の貼り付けなど）に任せる
     */
    const pasteFiles = (
      files: readonly File[],
      { at, to, prefix, separator }: FilesTarget,
      userEvent: UserEvent,
    ) => {
      // 読み取り専用のあいだに貼った・落としたファイルは、受け取って捨てる（ブラウザーにファイルを開かせない）
      if (editor.state.readOnly) return true;
      const plan = planFilePaste(files, () => crypto.randomUUID(), maxMib(), shownNames(), t);
      if (plan === null) return false;
      setInsertError({ messages: plan.rejected.map(({ message }) => message) });
      if (plan.rejected.some(({ reason }) => reason === 'tooLarge')) {
        sendUsage({ id: newUsageId(), kind: 'stumble', code: 'FILE_TOO_LARGE' });
      }
      for (const { file, name, key } of plan.uploads) {
        body.waiting.set(key, { file, name, separator });
      }
      if (plan.uploads.length > 0) {
        editor.dispatch(
          startImageUploads(
            plan.uploads.map((u) => u.key),
            at,
            to,
            userEvent,
            prefix,
          ),
        );
      }
      for (const { key } of plan.uploads) send(key);
      return true;
    };

    const open = (dialog: OpenDialog | null) => {
      body.dialog = dialog;
      showDialog();
    };
    /** カーソルの場所。本文を触っていなければ null */
    const cursor = () => {
      const { from, to } = editor.state.selection.main;
      return touched.current ? { from, to } : null;
    };
    openDiagram.current = (url) => open({ kind: 'diagram', url, range: cursor(), unsaved: null });

    /** 画像の編集のダイアログを読み込む。読み込めなければわけを出す */
    const loadPhotoDialog = () => {
      import('./photo-dialog').then(
        (dialog) => {
          // 読み込む間に読み取り専用になったら（コメントの送信など）、編集しても本文に入れられないので開かない
          if (editor.state.readOnly) open(null);
          setPhotoDialog(dialog);
        },
        () => {
          open(null);
          setInsertError({ messages: [t('photo.openFailed')] });
        },
      );
    };
    /** 「画像を編集」。ダイアログは初めて使うときに読み込む */
    const openPhoto = (place: BodyImage) => {
      open({ kind: 'photo', place, unsaved: null });
      setInsertError({ messages: [] });
      loadPhotoDialog();
    };

    // 書式なし貼り付けのキー（Ctrl+Shift+V）を押したか。続く貼り付けで、文字をそのまま入れる
    let plainPaste = false;
    // コメントの欄は読む画面にも出るので、書き始めたとき（focus）に読み込む
    if (editsNote()) prepareRichPaste();

    const left = bodyState(body);
    const editor = new EditorView({
      parent: parent.current,
      doc: left?.doc ?? firstDoc(),
      extensions: [
        minimalSetup,
        currentModeExtension(),
        readOnlyCompartment.current.of(currentReadOnlyExtension()),
        // 公開時の変換と同じ書き方で読む（lib/markdown-syntax.ts）。
        // URL の貼り付けは lib/paste-commands.ts が受け持つので、同じことをする組み込みの処理（書式なし貼り付けや複数の URL でもリンクにする）は外す
        markdown({ extensions: noteSyntax, pasteURLAsLink: false, addKeymap: false }),
        tableKeymap,
        tableColumns,
        markdownKeymap,
        cursorMargins,
        pendingImages(nameOf, t),
        readOnlyGuard,
        storableDoc,
        // Firefox は別のタブで全文を開いても本文に blur を送る。元のタブの入力先が本文のままなら、候補を閉じずに残す
        EditorView.domEventHandlers({
          blur: (_, view) =>
            view.root.activeElement === view.contentDOM && selectedNotePath(view) !== undefined,
        }),
        // 候補が出ている間は Enter で選び、上下の矢印で移り、Esc で閉じる。
        // 日本語の変換中のキーは CodeMirror が候補に渡さない。挿入の候補の「添付」はファイルを選ぶ画面を、「図」は図のエディターを開く
        autocompletion({
          // 候補に種類の印を付けないので、印の場所を空けない
          icons: false,
          addToOptions: [noteOptionLink(words)],
          optionClass: ({ type }) =>
            type === 'template' ? 'own-template' : type === MENTION_OPTION ? MENTION_OPTION : '',
          override: [
            ...noteCompletions(),
            mentionCandidates(),
            insertCompletionSource(
              {
                attach: () => fileInput.current?.click(),
                diagram: () => openDiagram.current?.(null),
              },
              t,
            ),
            ownTemplates(),
            emojiCompletionSource(locale),
          ],
        }),
        singleMentionSpace,
        EditorState.transactionExtender.of((tr) =>
          tr.effects.length
            ? retrySelection(selectedCompletion(tr.state), currentCompletions(tr.startState))
            : null,
        ),
        visibleTooltipSpace,
        selectionToolbar(setToolbarHost),
        insertButton(t),
        imageTools(
          { diagram: ({ url }) => openDiagram.current?.(url), photo: openPhoto },
          nameOf,
          t,
        ),
        editTableButtons(
          (source) => open({ kind: 'table', source, range: source, unsaved: null }),
          t,
        ),
        toggleEmbedButtons(t),
        tableOfferBar(setOfferHost),
        // 配色を足すと minimalSetup の既定の配色（ほかに配色がないときだけ効く）が外れるので、
        // 既定の配色も明示して重ねる
        syntaxHighlighting(markdownStructure),
        syntaxHighlighting(baseHighlight),
        // 書式のショートカットは、選択ツールバーのボタンと同じ処理を使う。minimalSetup の Mod-i（構文の親を選ぶ）より先に効かせる。
        // 書式のツールバーか「表にする」の案内が出ている間は、Alt+F10 でそこに移る（両方なら書式のツールバー）。
        // 案内が出ている間の Esc は案内を閉じる
        Prec.high(
          keymap.of([
            ...Object.values(formats),
            { key: 'Alt-F10', run: focusToolbarCommand(focusToolbar) },
            { key: 'Alt-F10', run: focusTableOfferCommand(focusOffer) },
            { key: 'Escape', run: dismissTableOffer },
            { key: 'Alt-Enter', run: openSelectedNote },
            { key: 'Mod-Enter', run: () => submitted() },
          ]),
        ),
        currentExtension(),
        EditorView.lineWrapping,
        placeholder(currentPlaceholder()),
        EditorView.contentAttributes.of({ 'aria-label': currentLabel() }),
        EditorView.updateListener.of((update) => {
          mapDialog(body, update.changes);
          follow(update);
        }),
        EditorView.domEventHandlers({
          keydown(event) {
            plainPaste = plainPasteKey(event);
            return false;
          },
          paste(event, view) {
            const plain = plainPaste;
            plainPaste = false;
            const data = event.clipboardData;
            if (data === null) return false;
            const text = data.getData('text/plain');
            const files = [...data.files];
            if (carriesText(text, files)) {
              // 文字として貼る（Excel や Word が一緒に入れる絵は送らない）。どの貼り付け方にもならなければ、エディターの既定の貼り付けに任せる
              const pasted = { text, html: data.getData('text/html'), plain };
              const transactions = pasteTransactions(view.state, pasted, toRichText);
              if (transactions === null) return false;
              view.dispatch(transactions);
            } else {
              const target = filesTarget(view.state, view.state.selection.main);
              if (!pasteFiles(files, target, 'input.paste')) return false;
            }
            event.preventDefault();
            return true;
          },
          focus() {
            touched.current = true;
            prepareRichPaste();
          },
          drop(event, view) {
            const pointed = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
            const target = filesTarget(view.state, { from: pointed, to: pointed });
            const files = [...(event.dataTransfer?.files ?? [])];
            if (!pasteFiles(files, target, 'input.drop')) return false;
            event.preventDefault();
            view.focus();
            return true;
          },
        }),
      ],
    });
    body.view = editor;
    body.resend = sendAgain;
    // カーソルの場所（本文を触っていなければ末尾）に入れる
    insertPicked.current = (files) => {
      const { state } = editor;
      pasteFiles(files, filesTarget(state, touched.current ? state.selection.main : null), 'input');
      editor.focus();
    };
    sendDrawn.current = (file, start, editing) => {
      const key = crypto.randomUUID();
      body.waiting.set(key, {
        file,
        editing,
        name: distinctName(file.name, shownNames(), t),
        separator: '',
      });
      settleUpload((state) => start(state, key));
      send(key);
    };
    touched.current = false;
    if (left !== null) {
      setDoc(left.doc.toString());
      editor.dispatch(resumeImageUploads(left));
    }
    showUploads(editor.state);
    // リンクで開き直した画面では、何も変えていないダイアログは開かない。戻る・進むで来た画面には、離れたときのまま出す
    if (!opened.current && !hasUnsavedDialog(body)) body.dialog = null;
    opened.current = true;
    showDialog();
    if (body.dialog?.kind === 'photo') loadPhotoDialog();
    return () => {
      // 開き直すと、次のエディターが先に続きを受け取っていることがある
      if (body.view === editor) {
        body.left = editor.state;
        body.view = null;
      }
      // コメントなどの書く欄は、閉じたら中身を捨てる。見張りを残すと、閉じたあとも送り直し、添付のファイルがメモリーに残る。
      // 離れても本文を残すノートだけは、見えない間も見張る
      if (!outlivesScreen()) for (const { reconnect } of body.waiting.values()) reconnect?.stop();
      editor.destroy();
      insertPicked.current = null;
    };
  }, [body]);

  useEffect(() => {
    body.view?.dispatch({
      effects: readOnlyCompartment.current.reconfigure(readOnlyExtension(readOnly)),
    });
    // 書けない間か、画面を隠している間に通信が戻っていた添付を送り直す
    for (const { reconnect } of body.waiting.values()) reconnect?.catchUp();
  }, [body, readOnly]);

  /** 「添付を取り消す」。送っている最中なら、あとで応答が届いても入れない */
  function cancelUpload(key: string) {
    const editor = body.view;
    const spec = editor && cancelImageUpload(editor.state, key);
    if (editor && spec) editor.dispatch(spec);
  }

  /** 図・画像・表のダイアログを閉じる。まだ本文に入れていない内容も捨てる */
  function closeDialog() {
    body.dialog = null;
    setShownDialog(null);
  }

  /**
   * ダイアログの内容を本文に入れられないわけ。ほかの人が編集し始めて本文を書けないあいだは、ダイアログを閉じずに出し、
   * 描いた図などを失わせない。入れられるなら null
   */
  const refusal = () =>
    (body.view?.state ?? body.left)?.readOnly === true ? t('beingEdited') : null;

  /** 描いた図を送り、図のエディターを閉じる。送り終えたら本文に入れる。入れられなければ閉じずにわけを返す */
  function saveDiagram(dialog: OpenDialog & { kind: 'diagram' }, file: File): string | null {
    // 書き出しを待つ間に離れて戻り、破棄したか確定し直していれば、前の書き出しは入れない
    if (body.dialog !== dialog) return null;
    const refused = refusal();
    if (refused !== null) return refused;
    // 先に閉じる。画面を離れていれば、送り始めたことを書く画面に知らせるときに、描きかけが残っていないようにする
    closeDialog();
    sendDrawn.current?.(file, (state, key) =>
      startDiagramUpload(state, key, dialog.url, dialog.range),
    );
    return null;
  }

  /** 編集した画像を送り、画像の編集を閉じる。送り終えたら、本文のその画像と替える。替えられなければ閉じずにわけを返す */
  function savePhoto(
    dialog: OpenDialog & { kind: 'photo' },
    file: File,
    editing: string | undefined,
  ): string | null {
    if (body.dialog !== dialog) return null;
    const refused = refusal();
    if (refused !== null) return refused;
    closeDialog();
    sendDrawn.current?.(file, (_, key) => startImageReplacement(key, dialog.place), editing);
    return null;
  }

  /** 「表を編集」で変えた表を、1 つの変更で本文に戻して閉じる。開いたあとに本文の表が変わっていれば、上書きせずにわけを返す */
  function saveTable(
    { source, range: { from, to } }: OpenDialog & { kind: 'table' },
    markdown: string,
  ): string | null {
    const editor = body.view;
    if (editor === null) return null;
    const refused = refusal();
    if (refused !== null) return refused;
    if (editor.state.sliceDoc(from, to) !== source.text) return t('table.moved');
    // 表の中で送っている最中の画像の場所を保つよう、変わった所だけを替える
    editor.dispatch({
      changes: textChanges(source.text, markdown).map((change) => ({
        ...change,
        from: from + change.from,
        to: from + change.to,
      })),
      // 長い表でも、「表を編集」を押したときに見ていた所から動かさない
      selection: { anchor: from },
      scrollIntoView: true,
      userEvent: 'input',
    });
    closeDialog();
    return null;
  }

  // ファイルはエディターの外（題やタグの欄など）に落としても本文に入れる。ブラウザーの既定の動き（ファイルを開いてページを離れる）はさせない
  useEffect(() => {
    if (hidden) return;
    dropTargets.push(dropTarget);
    const chosen = () => dropTargets.at(-1) === dropTarget;
    const touchedHere = () => {
      dropTargets.splice(dropTargets.indexOf(dropTarget), 1);
      dropTargets.push(dropTarget);
    };
    const here = area.current;
    here?.addEventListener('focusin', touchedHere);
    const dragover = (event: DragEvent) => {
      if (!chosen() || !carriesFiles([...(event.dataTransfer?.types ?? [])])) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    };
    const dragleave = (event: DragEvent) => {
      // ページの外へ出たときだけ。ページの中で要素を移るときは relatedTarget がある
      if (event.relatedTarget === null) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      setDragging(false);
      const files = [...(event.dataTransfer?.files ?? [])];
      // エディターの中に落としたものは、エディターが落とした場所に入れている
      if (!chosen() || files.length === 0 || event.defaultPrevented) return;
      event.preventDefault();
      const editor = body.view;
      // 「プレビュー」を開いていて本文が見えないときは、どこに入ったか見えないので入れない
      if (editor === null || !editor.dom.checkVisibility()) return;
      insertPicked.current?.(files);
    };
    window.addEventListener('dragover', dragover);
    window.addEventListener('dragleave', dragleave);
    window.addEventListener('drop', drop);
    return () => {
      dropTargets.splice(dropTargets.indexOf(dropTarget), 1);
      here?.removeEventListener('focusin', touchedHere);
      window.removeEventListener('dragover', dragover);
      window.removeEventListener('dragleave', dragleave);
      window.removeEventListener('drop', drop);
    };
  }, [body, dropTarget, hidden]);

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        body.view?.focus();
        body.view?.dispatch({ scrollIntoView: true });
      },
      showFailedUpload() {
        const row = uploadList.current?.querySelector<HTMLElement>('[data-failed]');
        // 上に残る操作の行に隠れないよう、行を画面の中ほどに出す
        row?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: 'center' });
      },
      selectDescription({ from, url }) {
        const editor = body.view;
        if (editor === null) return null;
        // 確認を開いている間に、AI エージェントが本文を書き換えることがある
        const images = undescribedImages(editor.state.doc.toString());
        const image =
          images.find((i) => i.from === from && i.url === url) ?? images.find((i) => i.url === url);
        if (image !== undefined)
          editor.dispatch({ selection: { anchor: image.from, head: image.to } });
        return editor.contentDOM;
      },
    }),
    [body],
  );

  /**
   * エージェントが書き換えた本文を、変わった所だけエディターに入れる。人のカーソルと送っている最中のファイルの場所は保つ。
   * 読み取り専用なら、誤りを投げてエージェントに断ったと返す
   */
  function agentChange(next: string) {
    const editor = body.view;
    if (editor === null) return;
    const changes = agentEdit(
      { text: editor.state.doc.toString(), readOnly: editor.state.readOnly },
      next,
    );
    if (changes.length > 0) editor.dispatch({ changes });
  }

  const dialog = shownDialog?.dialog;
  return (
    <>
      {toolbarHost !== null &&
        createPortal(
          <SelectionToolbar
            view={toolbarHost.view}
            controller={toolbarController}
            onReview={onReview}
          />,
          toolbarHost.dom,
        )}
      {offerHost !== null &&
        createPortal(
          <TableOfferBar host={offerHost} controller={offerController} />,
          offerHost.dom,
        )}
      {/* 案内は本文の上に浮かぶだけで読み上げられないので、出たことを知らせる */}
      <p role="status" className="sr-only">
        {offerHost !== null &&
          (offerHost.offer.kind === 'cells'
            ? `${t('tableOffered', { offer: tableOfferSize(offerHost.offer, t) })} ${t('pasteChoice')}`
            : offerHost.offer.kind === 'singleColumn'
              ? t('singleColumn')
              : `${endSentence(t(offerHost.offer.kind))} ${t('restoreHint', { kind: offerHost.offer.kind })}`)}
      </p>
      {/* 長い原稿の末尾まで移動せずに読めるよう、警告は本文の前に置く。題に切れ目のない長い語があっても枠内で折り返す。 */}
      {insertErrors.length > 0 && (
        <p role="alert" className="wrap-anywhere text-danger">
          {insertErrors.join(' ')}{' '}
          {editId && (
            <a
              href={`/notes/${encodeURIComponent(editId)}/edit`}
              target="_blank"
              rel="noopener"
              className={textLink}
            >
              {t('template.edit')}
            </a>
          )}
        </p>
      )}
      {locations.length > 0 && (
        <div
          role="status"
          className="mb-2 flex flex-wrap items-center gap-2 rounded-control border border-notice/30 bg-notice-bg px-3 py-2 text-meta"
        >
          {t('photo.originals', { count: locations.length })}
          <Button size="small" onClick={nextOriginal}>
            {t('photo.nextOriginal')}
          </Button>
        </div>
      )}
      <div ref={area} className="flex items-start gap-3">
        <div className="relative min-w-0 flex-1">
          <AgentText label={name} value={doc} onAgentChange={agentChange}>
            <div ref={parent} className="markdown-editor" />
          </AgentText>
          {dragging && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center rounded-control border-2 border-accent border-dashed bg-accent-soft/90 font-semibold text-accent">
              <span className="rounded-control bg-bg px-3 py-1.5 text-center">
                {t('drop')}
                <span className="block font-normal text-meta">{t('attachLimits', limits)}</span>
              </span>
            </div>
          )}
        </div>
        {/* 本文の右に丸いボタンを縦に並べる。書いている間も、上に残る行（NoteBody）の下についてくる */}
        <div className="sticky top-[calc(var(--body-bar-bottom)+--spacing(3))] grid gap-2">
          <button
            type="button"
            aria-label={t('attach')}
            disabled={readOnly}
            // エージェントはファイルを選べない（本文には API の添付で入れる）
            data-agent-hidden=""
            title={`${t('attach')}\n${attachable}`}
            className={sideButton}
            onClick={() => fileInput.current?.click()}
          >
            <PaperclipIcon className="size-5" />
          </button>
          <button
            type="button"
            aria-label={t('diagram.draw')}
            disabled={readOnly}
            // エージェントは図のエディターを操作できない
            data-agent-hidden=""
            title={t('diagram.draw')}
            className={sideButton}
            onClick={() => openDiagram.current?.(null)}
          >
            <ShapesIcon className="size-5" />
          </button>
          {!readOnly && sideAction}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-agent-hidden=""
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              // 同じファイルを続けて選んでも change が起きるよう、選んだものを空にする
              event.target.value = '';
              if (files.length > 0) insertPicked.current?.(files);
            }}
          />
        </div>
      </div>
      {commentOn === null ? (
        // 右の丸いボタンはアイコンだけなので、初めての人にも分かるよう、添付の仕方と対象を文字でも見せる
        <div className={`${hint} mt-2 flex flex-wrap items-center gap-1`}>
          <Button
            size="small"
            disabled={readOnly}
            // エージェントはファイルを選べない（本文には API の添付で入れる）
            data-agent-hidden=""
            onClick={() => fileInput.current?.click()}
          >
            <PaperclipIcon />
            {t('attachFile')}
          </Button>
          <HelpTip label={t('attachableLabel')}>{attachable}</HelpTip>
          <span>{t('attachWays')}</span>
        </div>
      ) : (
        // コメントは短く書いてすぐ送るので、送信までの Tab の回数を増やさない
        <p className={`${hint} mt-1.5 mb-0`}>{t('attachLimits', limits)}</p>
      )}
      {dialog?.kind === 'diagram' && (
        <DiagramDialog
          key={shownDialog?.id}
          url={dialog.url}
          initial={dialog.unsaved}
          onEdit={(xml) => {
            dialog.unsaved = xml;
          }}
          onSave={(file) => saveDiagram(dialog, file)}
          onClose={closeDialog}
          finalFocus={() => body.view?.contentDOM ?? null}
        />
      )}
      {dialog?.kind === 'table' && (
        <TableDialog
          key={shownDialog?.id}
          source={dialog.source}
          initial={dialog.unsaved}
          onEdit={(grid) => {
            dialog.unsaved = grid;
          }}
          onSave={(markdown) => saveTable(dialog, markdown)}
          onClose={closeDialog}
          finalFocus={() => body.view?.contentDOM ?? null}
        />
      )}
      {dialog?.kind === 'photo' && photoDialog !== null && (
        <photoDialog.PhotoDialog
          key={shownDialog?.id}
          url={dialog.place.url}
          initial={dialog.unsaved}
          onEdit={(draft) => {
            dialog.unsaved = draft;
          }}
          onSave={(file, editing) => savePhoto(dialog, file, editing)}
          onClose={closeDialog}
          finalFocus={() => body.view?.contentDOM ?? null}
        />
      )}
      {uploads.length > 0 && (
        <ul
          aria-label={t('attachments', { label: name })}
          className="m-0 grid list-none gap-1.5 p-0"
          ref={uploadList}
        >
          {uploads.map(({ key, name, failure, percent }) => (
            <li
              key={key}
              // 公開のボタンの下の「失敗した添付へ移動」から移る先（showFailedUpload）
              data-failed={failure === null ? undefined : ''}
              tabIndex={failure === null ? undefined : -1}
              className="flex flex-wrap items-center gap-2"
            >
              {failure === null ? (
                <span className="text-muted tabular-nums">
                  {percent === null
                    ? t('uploading', { name })
                    : t('uploadingPercent', { name, percent })}
                </span>
              ) : (
                <>
                  <span role="alert" className="text-danger">
                    <FailureMessage>
                      {t('uploadFailed', { name, failure: endSentence(failure) })}
                    </FailureMessage>
                  </span>
                  <Button
                    size="small"
                    aria-label={t('retryFile', { name })}
                    disabled={readOnly}
                    onClick={() => body.resend?.(key)}
                  >
                    {t('retry')}
                  </Button>
                </>
              )}
              <Button
                size="small"
                aria-label={t('cancelFile', { name })}
                onClick={() => cancelUpload(key)}
              >
                {t('cancel')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
