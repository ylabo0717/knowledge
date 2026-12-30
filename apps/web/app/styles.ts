import { buttonClass } from '../components/ui/button';

/**
 * いくつもの画面で同じ見た目にする要素のクラス（Tailwind のユーティリティ）。
 * 1 か所でしか使わない見た目は、その要素に直接書く
 */

/** ノートを並べる一覧（ul・ol）。項目はカード（NoteItem、ゴミ箱の TrashItem、版の一覧の項目） */
export const noteList = 'grid list-none grid-cols-[minmax(0,1fr)] gap-3 p-0';

/**
 * 一覧の 1 件を載せるカード。白い面の中では枠で区切り、一覧の画面（main[data-layout="list"]）の地の上では枠を消して白さで浮かせる。
 * 影は付けない
 */
export const card =
  'rounded-card border border-border bg-bg px-5 py-4 in-data-[layout=list]:border-transparent';

/** リンクをボタンの見た目にする（ヘッダーの「書く」、空の状態の次の一歩、一覧の「次へ」） */
export const linkButton = (...args: Parameters<typeof buttonClass>) =>
  `${buttonClass(...args)} no-underline hover:no-underline`;

/** 文の途中に置くリンク（t.rich で差し込むものなど）。色だけに頼らず、下線でも見分けられるようにする */
export const textLink = 'underline underline-offset-3';

/** 一覧の続きを読む「次へ」 */
export const pager = `${linkButton('default', 'small')} mt-3`;

/** 題の下の行の、書いた人（人のページへのリンク）。行の文字と同じ色にし、ポインターを載せたときだけ強める */
export const authorLink = 'wrap-anywhere text-muted no-underline hover:text-fg hover:underline';

/** 題の下の、書いた人・日時・印の行。空白のない長い名前も折り返し、画面の外へ広げない */
export const noteMeta =
  'wrap-anywhere flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted';

/** 指で使う端末では、文字のままのリンクと選択肢も押しやすい高さと幅（40px）に広げる。マウスでは変えない */
export const touchTarget = 'pointer-coarse:min-h-10 pointer-coarse:min-w-10';

/** 題の下や書く画面の上の行に、文字のまま並べる操作のリンク（編集する・履歴など）。名前の左にアイコンを置く */
export const actionLink = `inline-flex items-center gap-1 ${touchTarget}`;

/** 題の下に actionLink と並べ、リンクと同じ見た目にするボタン（ミュート・本に入れるなど） */
export const actionButton = `${actionLink} cursor-pointer border-0 bg-transparent p-0 text-accent text-meta hover:underline`;

/** 目次の項目のリンク。いま読んでいる項目（aria-current）の左の線を濃くする */
export const tocLink =
  '-ml-px border-l-2 border-transparent py-1 pl-3 text-muted no-underline hover:text-fg hover:no-underline aria-[current]:border-accent aria-[current]:font-semibold aria-[current]:text-fg';

/** タグのリンクを横に並べる一覧（ul）。中には TagLink を並べる */
export const tagList = 'flex list-none flex-wrap gap-1.5 p-0';

/**
 * タグのリンク（TagLink）の札。白い丸い札に淡い枠を付けた小さな印で、アイコンと名前を並べる（名前に # は付けない。本文のハッシュタグの記法と紛らわしいため）
 */
export const tagChip =
  'inline-flex items-center gap-1 rounded-full border border-border bg-bg pr-2.5 pl-2 py-0.5 text-label text-fg no-underline transition-colors hover:border-brand hover:text-accent hover:no-underline';

/** 押せない札（最近の興味と、公開の確認のタグ）。押せないので、枠のあるタグの札と見分けられるよう淡い面にする */
export const plainChip = 'wrap-anywhere rounded-full bg-accent-soft px-3 py-1 text-meta';

/** 検索の結果の題と抜粋で、探した語に一致したところ（mark）。淡い面と太字で示す。
 * 貼り付け時に書いた人の強調と見分けられるよう、search-match は lib/rich-html.ts とそろえる。
 */
export const searchMark = 'search-match bg-accent-soft font-semibold text-fg';

const badgeShape = 'rounded-full px-2 py-0.5 text-label font-bold leading-normal';
/** 「非公開」「未公開」などの印 */
export const badge = `${badgeShape} bg-subtle-bg text-muted`;
/** フィードの「新規」の印。「更新」は badge */
export const newBadge = `${badgeShape} bg-accent-soft text-accent`;
/** AI が書いたことの印 */
export const aiBadge = `${badgeShape} bg-ai-bg text-ai`;
/** 書いた人が「この情報は古い」としたノートの印。黄色の文字は淡い地で読みにくいので、文字は本文の色にし、枠を黄色にする */
export const outdatedBadge = `${badgeShape} whitespace-nowrap inset-ring inset-ring-notice/30 bg-notice-bg text-fg`;
/** トークンの期限切れの印。有効期限の下に置く */
export const expiredBadge = `${badgeShape} mt-0.5 block w-fit bg-danger-bg text-danger`;

/** 赤い枠の警告（秘密情報、ほかの画面での更新） */
export const alert = 'rounded-control border border-danger/30 bg-danger-bg px-4 py-3';

/** 青い枠 */
export const noticeBox = 'rounded-control border border-accent/30 bg-accent-soft px-4 py-3';

/** 青い枠のお知らせ（操作が済んだこと、公開していない変更があること） */
export const notice = `mt-0 mb-4 ${noticeBox}`;

/** 書いた人が古いとしたノートと、最終更新から 1 年以上たったノートの注意（本文の :::message と同じ黄色） */
export const staleNotice =
  'mt-0 mb-4 flex items-start gap-2 rounded-control border border-notice/30 bg-notice-bg px-4 py-3';

/** コピーして使う値（トークン、MCP のつなぎ方）。1 回の操作で全体を選べるようにし、手でもコピーしやすくする */
export const copyValue =
  'wrap-anywhere whitespace-pre-wrap select-all rounded-tag border border-border bg-bg px-2 py-1 font-mono';

/** 補足の説明 */
export const hint = 'text-meta text-muted';

/** ボタンを横に並べる */
export const actions = 'flex flex-wrap gap-2';

/**
 * 説明の付いた操作を 1 行に 1 つずつ並べる面（持ち主だけの操作）。説明の長さが違っても行と行でそろうよう、ボタンの列と説明の列を分ける。
 * 狭い画面では、説明をボタンの下に置く
 */
export const describedActions =
  'grid gap-y-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-3 sm:gap-y-2';

/** describedActions の 1 行。ボタン、説明（describedActionGuide）の順に置き、結果やエラーは col-span-full で下に出す */
export const describedAction =
  'grid items-center justify-items-start gap-y-1 sm:col-span-full sm:grid-cols-subgrid sm:justify-items-stretch';

/** describedAction の説明 */
export const describedActionGuide = 'm-0 text-meta text-muted';

/** 入力欄を縦に並べるフォーム（ログイン、トークンの発行） */
export const form = 'grid max-w-90 grid-cols-1 gap-3';

/** 表（ScrollArea に入れる）。狭い画面では、行の見出しのほかは折り返さず、表を横に送る。行の見出しは、切れ目のない長い語も折り返して、ほかの列を押し出さない */
export const table = 'w-full border-collapse text-meta';
const cell = 'border-b border-b-border px-2 py-1.5 align-top';
export const columnHeader = `${cell} whitespace-nowrap text-left font-normal text-muted`;
export const rowHeader = `${cell} min-w-[10em] wrap-anywhere text-left`;
export const dataCell = `${cell} whitespace-nowrap text-left`;
/** 数の列は右にそろえる */
export const numberColumnHeader = `${cell} whitespace-nowrap text-right font-normal text-muted tabular-nums`;
export const numberCell = `${cell} whitespace-nowrap text-right tabular-nums`;

/** 自分のノートの絞り込みの上に並べる入口（今日のメモ・未完了タスク） */
export const ownNotesShortcut =
  'flex items-center gap-2 rounded-control px-3 py-1.5 font-semibold text-accent no-underline transition-colors hover:bg-bg hover:no-underline';

/** 本文の横でノートを操作したときに失敗の理由を示す（side-reactions.tsx）。広い画面ではボタンの右、狭い画面ではボタンの並びの上に、画面の幅に収めて浮かべる */
export const sideAlert =
  'absolute m-0 w-64 rounded-control border border-border bg-bg px-3 py-2 text-danger text-meta shadow-md max-lg:bottom-full max-lg:left-0 max-lg:mb-3 max-lg:max-w-[calc(100vw-2rem)] max-lg:box-border lg:top-0 lg:left-full lg:ml-2';

/**
 * カードの題のリンク。::after でカード全体に広げ、フォーカスの枠もカード全体に出す。
 * カードの側に group と relative が要る。角丸（after:rounded-*）はカードに合わせて足す
 */
export const cardLink =
  'no-underline outline-none after:absolute after:inset-0 hover:no-underline group-hover:text-accent focus-visible:after:outline-2 focus-visible:after:outline-accent';

/** 一覧の切り替えのリンク。丸い札にし、いま出している一覧は濃く塗って強める。スマートフォンでは余白を詰め、4 つを 1 行に収める */
const tab =
  'inline-block rounded-full px-2 py-1.5 font-bold no-underline transition-colors hover:no-underline sm:px-4';
export const currentTab = `${tab} bg-fg text-bg forced-colors:contrast-selected`;
export const otherTab = `${tab} text-muted hover:bg-bg hover:text-fg`;

/** ひと続きの切り替え（segments）に並べる、同じ種類の画面へのリンク。いまの画面だけを地の色で浮かせる */
export const segmentLink =
  'rounded-full border border-transparent px-3.5 py-0.5 font-bold text-muted no-underline hover:text-fg hover:no-underline aria-[current=true]:border-border aria-[current=true]:bg-bg aria-[current=true]:text-fg forced-colors:aria-[current=true]:contrast-selected';
