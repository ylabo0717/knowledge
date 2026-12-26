import { DEFAULT_VISIBILITY, uniqueTagNames, withLf } from '@knowledge/contract';
import type { Words } from '../i18n/words';
import type { NoteDraft, SecretScan } from './api';
import type { NoteWords } from './note-display';
import { publicationAudience } from './restricted-audience';

/**
 * 書く画面の自動保存の状態遷移。
 * 入力が止まって 1.5 秒で保存し、送る要求は同時に 1 つだけ。食い違い（409）が起きたら自動保存を止めて選ばせる。
 * 副作用は持たず、送る要求を返すだけ。タイマーと API の呼び出しは画面（NoteEditor）がつなぐ。
 * 「未保存」かどうかは、画面の内容とサーバーにある内容を比べて決める（別の印は持たない）。
 * 自動保存は本人だけの下書きで、公開の確認（「公開設定へ」「変更を確認」で開く）で確定を押すと、確かめた題・タグ・本文を保存してから、
 * 保存したバージョン番号で公開を送る。確かめたあとに内容か公開先が変わっていたら、古い確認では公開しない（Confirmation）。
 * 確定のあとの入力は公開せず、公開のあとに次の下書きとして保存する。公開も同じ 1 つの要求の枠を使う。
 * 本文に秘密情報らしいものがあれば（保存したときに見つけたか、公開で止められたら）、見つけた箇所を出し、本人が確かめてから印を付けて送る。
 * 公開の要求には、確かめた公開先（公開範囲と、比べる公開中の版）を付ける。ほかの画面で公開先が変わっていて
 * 止められたら（409 PUBLISH_TARGET_CHANGED）、確かめた公開先といまの公開先を出し、本人がいまの公開先で確かめ直してから送り直す。
 * 公開は公開範囲を変えない。まだ公開していないあいだに公開範囲を選んだら、その場で公開範囲の変更を送って保存する
 * （未公開のあいだは本人にしか見えないので、先に変えても見える人は増えない）。この要求にも比べた公開中の版（まだ公開していない）を付け、
 * ほかの画面で先に公開されていて止められたら（409 PUBLISH_TARGET_CHANGED）、選ぶ前の公開範囲に戻して、公開と同じく確かめ直させる。
 * 送った要求の結果を受け取れなかった（通信が切れた・サーバーの 5xx）ときは、届いたかどうかが分からないものとして扱う。
 * 新しいノートの作成は原稿ごとに 1 つの Idempotency-Key を付けて送るので、同じ鍵と同じ内容で送り直してもノートは 1 つ。
 * 公開は自動では送り直さず、公開中の版を読んで、押したときの内容を公開できていたかを確かめる。
 * 共同編集者とは交代で書く。ほかの人が編集している間（beingEdited）は保存せず、
 * 編集が終わるか「引き継ぐ」を押すまで待つ。保存できていない入力がなければ、その人の書いた下書きを映す。
 */

/** 入力が止まってから保存するまでの時間 */
export const AUTOSAVE_DELAY_MS = 1500;
/** 打ち続けていても、保存していない入力ができてからこの時間がたてば保存する */
export const AUTOSAVE_MAX_WAIT_MS = 10_000;

/** 次に保存するまでの時間。waited は、保存していない入力ができてからの時間 */
export const autosaveDelay = (waited: number): number =>
  Math.max(0, Math.min(AUTOSAVE_DELAY_MS, AUTOSAVE_MAX_WAIT_MS - waited));

/** 画面に出ている題・タグ・絵文字・AI 生成の印・本文 */
export interface Draft {
  title: string;
  tags: string[];
  /** 選んだ絵文字。選んでいなければ null */
  emoji: string | null;
  /** AI 生成の印 */
  aiGenerated: boolean;
  markdown: string;
}

/**
 * 保存したノートを指すものと、公開の状態と、保存した本文で見つけた秘密情報と、保存した時刻。更新と公開の If-Match にバージョン番号を付ける。
 * どれもサーバーの応答のままで、公開範囲と公開中の版も、本人が確かめた公開先（AutosaveState.target）とは別に持つ
 */
type NoteRef = Pick<
  NoteDraft,
  | 'id'
  | 'version'
  | 'visibility'
  | 'publishedRevision'
  | 'readers'
  | 'coEditors'
  | 'hasUnpublishedChanges'
  | 'acceptsComments'
  | 'secrets'
  | 'updatedAt'
>;

/**
 * Idempotency-Key を付けて送るノートの作成。key は作るノートごとに 1 回だけ発行した値で、送り直しも同じ値を付ける。
 * inDoubt は、結果を受け取れなかった作成で送った内容。作れていたかもしれないので、作れたと分かるまでの送り直しはこの内容にする
 * （同じ鍵で違う内容を送ると、API は 422 IDEMPOTENCY_KEY_REUSED で断る）。サーバーが断った（作っていないと分かる）ときは覚えない
 */
interface Creation {
  key: string;
  inDoubt: Draft | null;
}

/** まだ作っていない（作れたと分かっていない）ノート。最初の入力で作る */
type NewNote = { id: null } & Creation;

/**
 * 食い違い（409）のあいだの「別の下書きに残す」（手元の内容で新しいノートを作る）。sending は送っている、failed は送れなかった
 * （手元の原稿はそのまま。もう一度押すと送り直す）、done は作った（id はそのノート、draft は残した内容）。
 * changed は、送り直した退避に、送った内容と違う下書きが返った（結果を受け取れなかったあいだに、ほかの画面が退避先 id を
 * 書き換えた）。手元の原稿は残っていないので、もう一度押すと、その退避先には送らず新しい鍵で別に残す
 */
type Fork =
  | { kind: 'sending'; creation: Creation; sent: Draft }
  | { kind: 'failed'; creation: Creation; message: string }
  | { kind: 'done'; id: string; draft: Draft }
  | { kind: 'changed'; id: string };

/**
 * 公開の確認で確かめる公開先。公開範囲と、共同編集者と、指定した人（「指定した人だけ」でなければ空）と、比べる公開中の版の番号（まだ公開していなければ null）。
 * 公開の要求に付け、サーバーはいまのノートと食い違えば公開しない（409 PUBLISH_TARGET_CHANGED）
 */
export type PublishTarget = Pick<
  NoteDraft,
  'visibility' | 'publishedRevision' | 'readers' | 'coEditors'
>;
/** 公開中の版を読んで分かる公開先。指定読者と共同編集者は、ノートを読む API が返さないので分からない */
export type SeenTarget = Pick<PublishTarget, 'visibility' | 'publishedRevision'>;

/** 読める人を足す（reads が true）か外す選択 */
interface ReaderChoice {
  handle: string;
  reads: boolean;
}

const targetOf = (note: PublishTarget): PublishTarget => ({
  visibility: note.visibility,
  publishedRevision: note.publishedRevision,
  readers: note.readers,
  coEditors: note.coEditors,
});

const sameSeen = (a: SeenTarget, b: SeenTarget) =>
  a.visibility === b.visibility && a.publishedRevision === b.publishedRevision;
/** 指定した人が同じかを比べる値。送り先と同じくユーザー名で比べる（表示名やアイコンが変わっても、同じ人への公開） */
export const peopleKey = ({ readers, coEditors }: PublishTarget): string => {
  const handles = (people: PublishTarget['readers']) => people.map(({ handle }) => handle).join();
  return `${handles(readers)}:${handles(coEditors)}`;
};
/**
 * 読んで分かった公開先（seen）に合わせた target。指定した人は分からないので、確かめた人のままにする。
 * 違っていれば、公開したときに照合で止まり、確かめ直せる
 */
const withSeen = (target: PublishTarget, seen: SeenTarget): PublishTarget => ({
  ...seen,
  coEditors: seen.visibility === 'private' ? [] : target.coEditors,
  readers: seen.visibility === 'restricted' ? target.readers : [],
});
const sameTarget = (a: PublishTarget, b: PublishTarget) =>
  sameSeen(a, b) && peopleKey(a) === peopleKey(b);

/**
 * 公開の確認で、本人が確かめた内容。題・タグ・本文（添付は本文から決まる）と、公開先（公開範囲と、比較元の公開中の版）。
 * 確定はこれを付けて送り、確かめたあとに画面の内容か公開先が変わっていたら公開しない（古い確認を使わない）
 */
export interface Confirmation {
  draft: Draft;
  target: PublishTarget;
}

/** いま画面に出している内容と公開先を、確かめる内容にする */
export const confirmationOf = (state: AutosaveState): Confirmation => ({
  draft: state.draft,
  target: state.target,
});

/** 確かめた内容が、いまの画面の内容と公開先のままか */
export const confirms = (state: AutosaveState, confirmation: Confirmation): boolean =>
  same(state.draft, confirmation.draft) && sameTarget(state.target, confirmation.target);

/** 題も本文も空白だけ（タグだけでも空とみなす）。空のノートは公開しない */
export const isBlank = (draft: Draft): boolean =>
  draft.title.trim() === '' && draft.markdown.trim() === '';

/** 秘密情報の警告を出すか。見つけたものがあるか、調べきれなかった */
export const hasSecretWarning = (scan: SecretScan): boolean =>
  scan.findings.length > 0 || !scan.complete;

/** 送る要求。作る前のノートは作成、作ったあとは更新。公開は保存済みの内容を、押したときの公開先で公開する */
export type SaveRequest =
  /** key は Idempotency-Key */
  | { kind: 'create'; key: string; draft: Draft }
  | { kind: 'update'; id: string; version: number; draft: Draft }
  /** confirmSecrets は、秘密情報らしいものを本人が確かめたときだけ付ける */
  | { kind: 'publish'; id: string; version: number; target: PublishTarget; confirmSecrets?: true }
  /**
   * まだ公開していないノートの公開範囲を変える（PUT /notes/{id}/visibility）。本文を変えないので、バージョン番号は付けない。
   * publishedRevision は比べた公開中の版で、サーバーはいまのノートと食い違えば変えない（409 PUBLISH_TARGET_CHANGED）
   */
  | {
      kind: 'visibility';
      id: string;
      visibility: PublishTarget['visibility'];
      publishedRevision: PublishTarget['publishedRevision'];
    }
  /** まだ公開していないノートの読める人を 1 人足す（PUT /notes/{id}/readers/{handle}）か、外す（DELETE） */
  | {
      kind: 'reader';
      id: string;
      handle: string;
      reads: boolean;
      publishedRevision: PublishTarget['publishedRevision'];
    }
  /** 公開の結果を受け取れなかったので、公開中の版を読んで（GET /notes/{id}）公開できていたかを確かめる */
  | { kind: 'check'; id: string }
  /** ほかの人の編集を引き継ぐ（POST /notes/{id}/takeover） */
  | { kind: 'takeOver'; id: string }
  /**
   * 食い違いのあいだの「別の下書きに残す」。手元の内容で新しいノートを作る（POST /notes）。key はこの退避の Idempotency-Key。
   * visibility は、もとのノートのいまの公開範囲（食い違いで返った最新のもの）を引き継ぐ。食い違いのあいだは変わらないので、
   * 送り直しも同じ公開範囲になる
   */
  | { kind: 'fork'; key: string; draft: Draft; visibility: PublishTarget['visibility'] };

export type AutosaveStatus =
  /** 送っている要求がない */
  | { kind: 'idle' }
  /**
   * 要求を 1 つ送っている。sent は送った内容。
   * flush は送っている間にページを離れようとした印で、返ったら残りの入力を待たずに送る
   */
  | { kind: 'saving'; sent: Draft; flush: boolean }
  /** 公開を送っている。flush は saving と同じ。target は送った公開先（応答の版と比べて、新しい版を公開したかを決める） */
  | { kind: 'publishing'; flush: boolean; target: PublishTarget }
  /**
   * ほかの画面で更新されていた。上書きか読み込みを選ぶまで自動保存を止める。fork は手元の内容を別の下書きに残す操作
   */
  | { kind: 'conflict'; current: NoteDraft; fork: Fork | null }
  /**
   * ほかの人が編集している。編集が終わるか引き継ぐまで、自動保存を止めて書かせない。current はその人の書いたいまの下書き。
   * takingOver は引き継ぎを送っている、failure は引き継げなかったわけ
   */
  | { kind: 'beingEdited'; current: NoteDraft; takingOver: boolean; failure: string | null }
  /** 保存に失敗したか、保存できたかが分からない。次の入力か「再試行」（かページを離れるとき）に保存し直す */
  | { kind: 'error'; message: string };

/**
 * 押したときの内容を保存したあとの公開がうまくいかなかった。failed はサーバーが断った（わけを出す）。unknown は結果を受け取れなかった
 * （checking は公開中の版を読んで確かめている。sent は公開を送った、押したときの内容）。notPublished は読み直したが、押したときの
 * 内容を公開したとは確かめられなかった。公開は自動では送り直さず、もう一度確定を押すまで出す
 */
export type PublishTrouble =
  | { kind: 'failed'; message: string }
  | { kind: 'unknown'; checking: boolean; sent: Draft }
  | { kind: 'notPublished' };

/**
 * 公開の結果を確かめるために読んだ、公開中の版（GET /notes/{id}）。公開範囲と版の番号と、公開中の題・タグ・本文。
 * 公開はバージョン番号を上げず、確かめるまでに書き足しを保存していることもあるので、下書きではなく公開中の版の内容で比べる
 */
export interface Publication {
  visibility: PublishTarget['visibility'];
  revision: number;
  content: Draft;
}

export interface AutosaveState {
  /** 作る前は NewNote。最初の入力で作る（空のノートは作らない） */
  note: NoteRef | NewNote;
  /** サーバーにあると分かっている題・タグ・本文。作る前は開いたときの内容（空か、渡された題だけ）で、これと違う入力があれば作る */
  saved: Draft;
  draft: Draft;
  status: AutosaveStatus;
  /** 最後に保存できた時刻（サーバーの時刻）。開いたノートは開いたときの更新日時で始め、新しいノートは作るまで null */
  lastSavedAt: string | null;
  /**
   * いまのバージョン番号（note.version）を付けて送り、結果を受け取れなかった更新の内容。続けて失うこともあるので、送った順にすべて覚える。
   * どれか 1 つが届いていれば次の更新は食い違い（409）になり、返る最新は次の版でその内容になるので、ほかの画面の更新と取り違えずに続ける。
   * サーバーにあるのが saved かどうかが分からないので、残っている間は、手元が saved と同じでも保存済みにしない。保存できたと分かったら下ろす
   */
  updatesInDoubt: readonly Draft[];
  /**
   * 公開の確認の確定が押され、確かめた題・タグ・本文（draft）の保存が済むのを待っている。target は確かめた公開先。
   * confirmSecrets は、見つけた秘密情報を確かめたうえで押した（確かめたのは draft と同じ、保存した本文）
   */
  publishWanted: { draft: Draft; target: PublishTarget; confirmSecrets: boolean } | null;
  /** 秘密情報らしいもの（か、調べきれなかったこと）で公開を止められた。本人が確かめるか書き換えるまで出す */
  secretsFound: SecretScan | null;
  publishTrouble: PublishTrouble | null;
  /**
   * 画面に出している、本人が確かめる公開先。開いたときのノートの値で始め、初めての公開の前に選んだ公開範囲を保存できたとき、
   * 公開できたとき、食い違いを見て確かめ直したときだけ変える。保存の応答では変えない（ほかの画面で変わった公開先を、
   * 本人が見ないまま確かめたことにしない）
   */
  target: PublishTarget;
  /**
   * 初めての公開の前に選んだ公開範囲と、読める人の保存。saving は送っている（画面は選んだ範囲を出し、確定は押させない）、
   * failed は送れなかった（画面は target の公開範囲に戻して知らせる）
   */
  visibilityChange:
    | {
        kind: 'saving';
        visibility: PublishTarget['visibility'];
        /** 足した（reads が true）か外した人。公開範囲を選んだときは付けない */
        reader?: ReaderChoice;
      }
    | { kind: 'failed'; message: string }
    | null;
  /**
   * ほかの画面で公開先が変わっていたと分かった（公開か公開範囲の変更を 409 PUBLISH_TARGET_CHANGED で止められたか、確認のために読んだ
   * 公開中の版が違った）ときの、いまの公開先。確かめ直す（acceptTarget）まで出し、公開しない
   */
  targetChanged: PublishTarget | null;
  /** この画面で確定した公開の結果。公開の確認が結果を出すのに使い、次に確定を押したら下ろす */
  lastPublish: PublishResult | null;
}

/**
 * 確定した公開の結果。published は新しい版を公開できた（revision はその版）。unchanged は下書きが公開中の版と同じで、
 * サーバーが何もしなかった（公開中の版が押したときのまま）。公開したとは告げない
 */
export type PublishResult = { kind: 'published'; revision: number } | { kind: 'unchanged' };

/** 公開のあとの公開中の版を、押したときの公開先の版と比べる。公開すれば必ず新しい版になるので、同じなら何もしなかった */
const publishResultOf = (revision: number | null, sent: PublishTarget): PublishResult =>
  revision === null || revision === sent.publishedRevision
    ? { kind: 'unchanged' }
    : { kind: 'published', revision };

export type AutosaveEvent =
  | { type: 'edited'; draft: Draft }
  /** 入力が止まった、ページを離れる、または「再試行」。保存するものがあれば送る */
  | { type: 'save' }
  /** Ctrl+S。保存するものがあれば送る。送っている間なら、残りの入力は止まるのを待って送る（ページを離れるときの save と違い、急いで送らない） */
  | { type: 'saveNow' }
  /** 作成の応答。current は作ったノートのいまの下書き（送り直しなら、先に作ったノートのいまの下書き） */
  | { type: 'created'; current: NoteDraft }
  | { type: 'saved'; current: NoteDraft }
  /**
   * 公開の確認の確定。confirmed は本人が確かめた内容。confirmSecrets は、確認に出した秘密情報の警告を確かめたうえで押した
   */
  | { type: 'publish'; confirmed: Confirmation; confirmSecrets?: boolean }
  | { type: 'published'; note: NoteRef }
  /** 秘密情報らしいもので公開を止められた（422 SECRETS_FOUND） */
  | { type: 'secretsFound'; secrets: SecretScan }
  /** 初めての公開の前に、公開範囲を選んだ */
  | { type: 'chooseVisibility'; visibility: PublishTarget['visibility'] }
  /** まだ公開していないノートの、読める人を足す（reads が true）か外す */
  | { type: 'chooseReader'; handle: string; reads: boolean }
  /** 選んだ公開範囲か読める人を保存できた。current は応答のいまの下書き */
  | { type: 'visibilityChanged'; current: NoteDraft }
  /** 選んだ公開範囲か読める人を保存できなかった */
  | { type: 'visibilityFailed'; message: string }
  /** ほかの画面で公開先が変わっていて、公開か公開範囲の変更を止められた（409 PUBLISH_TARGET_CHANGED）。current はいまの下書き */
  | { type: 'targetChanged'; current: NoteDraft }
  /** 「いまの公開先で確かめ直す」。いまの公開先を確かめる公開先にする（公開はしない。確かめ直した確認の確定で送る） */
  | { type: 'acceptTarget' }
  /** 公開の確認のために、公開中の版を読んだ（GET /notes/{id}）。current はその公開範囲と版の番号 */
  | { type: 'publicationSeen'; current: SeenTarget }
  | { type: 'conflicted'; current: NoteDraft }
  /** 保存か公開が失敗した。unknown は結果を受け取れなかった（届いたかが分からない）。false ならサーバーが断った */
  | { type: 'failed'; message: string; unknown: boolean }
  /** 「公開状態を確認」（非公開なら「確定できたかを確認」） */
  | { type: 'checkPublication' }
  /** 公開の結果を確かめるために読んだ公開中の版。まだ公開していなければ（404）null */
  | { type: 'publicationChecked'; published: Publication | null }
  /** 公開中の版を読めなかった */
  | { type: 'publicationCheckFailed' }
  /** 「別の下書きに残す」。key は押したときに発行した Idempotency-Key（前の退避を送り直すなら使わない） */
  | { type: 'fork'; key: string }
  /** 退避の応答の下書き（送り直しで、作ったあとにほかの画面が書き換えていたと断られたときは、そのいまの下書き） */
  | { type: 'forked'; current: NoteDraft }
  | { type: 'forkFailed'; message: string; unknown: boolean }
  /** 「この画面の内容で上書きする」 */
  | { type: 'overwrite' }
  /**
   * 「最新の内容を読み込む」。食い違ったあとにもほかの画面が書いていることがあるので、current は押したときに読み直したいまの下書き。
   * since は、押したときの手元の内容
   */
  | { type: 'loadLatest'; since: Draft; current: NoteDraft }
  /** 保存できない原稿の、保存していない分を捨てる（ノートがなくなっていた） */
  | { type: 'discard' }
  /**
   * 残しておいた画面が戻る・進むでまた出たか、残した原稿の続きから開き直した。current はそのときに読んだいまの下書きで、
   * since は読み始めたときの note
   */
  | { type: 'shownAgain'; since: AutosaveState['note']; current: NoteDraft }
  /**
   * ほかの人が編集していると分かった。保存か公開を断られた（409 NOTE_BEING_EDITED）か、下書きを読んだらそうだった。
   * current はその人の書いたいまの下書き。since は読み始めたときの note で、断られたなら null
   */
  | { type: 'beingEdited'; since: AutosaveState['note'] | null; current: NoteDraft }
  /** 「引き継いで編集する」 */
  | { type: 'takeOver' }
  /** 編集を引き継いだ。current は引き継いだあとの下書き */
  | { type: 'tookOver'; current: NoteDraft }
  | { type: 'takeOverFailed'; message: string };

interface Step {
  state: AutosaveState;
  save: SaveRequest | null;
}

const IDLE: AutosaveStatus = { kind: 'idle' };
const EMPTY: Draft = { title: '', tags: [], emoji: null, aiGenerated: false, markdown: '' };

const same = (a: Draft, b: Draft) =>
  a.title === b.title &&
  a.markdown === b.markdown &&
  a.emoji === b.emoji &&
  a.aiGenerated === b.aiGenerated &&
  a.tags.length === b.tags.length &&
  a.tags.every((tag, i) => tag === b.tags[i]);
/**
 * サーバーが保存したら同じになるタグか。API はタグの全角と半角・空白をそろえ、大文字と小文字だけが違うものは最初の 1 つだけを付けた順に残すので、
 * そろえて比べる（uniqueTagNames）。大文字と小文字の違いは、付けた人の表記の違いなので同じとみなさない
 */
export const sameTags = (a: string[], b: string[]) => {
  const [x, y] = [uniqueTagNames(a), uniqueTagNames(b)];
  return x.length === y.length && x.every((tag, i) => tag === y[i]);
};
/** サーバーが保存したら同じになる内容か */
const sameContent = (a: Draft, b: Draft) =>
  a.title === b.title &&
  a.markdown === b.markdown &&
  a.emoji === b.emoji &&
  a.aiGenerated === b.aiGenerated &&
  sameTags(a.tags, b.tags);
const stay = (state: AutosaveState): Step => ({ state, save: null });
/**
 * サーバーから届いたノートの内容。API が改行をそろえる前に保存した本文は CRLF のことがあるので、エディターと、次に保存して返る本文と
 * 同じ LF にそろえる（そろえないと、ほかを変えただけの自分の保存が、送った内容と違って返る）
 */
export const contentOf = (note: Draft): Draft => ({
  title: note.title,
  tags: note.tags,
  emoji: note.emoji,
  aiGenerated: note.aiGenerated,
  markdown: withLf(note.markdown),
});
/**
 * 保存していない入力があるか。まだ作っていないノートで題もタグも絵文字も本文も空で、AI 生成の印もなければ、渡された題を消しただけでも、作るものはない
 * （空のノートは作らない）。ただし、作れたか分からない作成か届いたか分からない更新があれば、元の内容へ戻していても、結果が分かるまで送り直す
 */
const unsaved = (state: Pick<AutosaveState, 'note' | 'draft' | 'saved' | 'updatesInDoubt'>) => {
  const { note } = state;
  if (note.id === null ? note.inDoubt !== null : state.updatesInDoubt.length > 0) return true;
  return !same(state.draft, state.saved) && !(note.id === null && same(state.draft, EMPTY));
};
/** 下書きの応答を、保存したノートを指すものにする */
export const refOf = (note: NoteDraft): NoteRef => ({
  id: note.id,
  version: note.version,
  visibility: note.visibility,
  publishedRevision: note.publishedRevision,
  readers: note.readers,
  coEditors: note.coEditors,
  hasUnpublishedChanges: note.hasUnpublishedChanges,
  acceptsComments: note.acceptsComments,
  secrets: note.secrets,
  updatedAt: note.updatedAt,
});
/** 作ったノート。まだ作っていなければ null */
export const createdNote = (state: AutosaveState): NoteRef | null =>
  state.note.id === null ? null : state.note;
/**
 * 作ったノートの書く画面の URL。新しいノートの書く画面（/notes/new）にいるときだけ、/notes/<id>/edit にする。
 * 画面の中でほかのページへ移ったあと（書く画面は隠れて残る）に作成が返っても、移った先の URL は変えない（戻ってきたときに変える）
 */
export function editPathOnceCreated(state: AutosaveState, pathname: string): string | null {
  const note = createdNote(state);
  return note !== null && pathname === '/notes/new' ? `/notes/${note.id}/edit` : null;
}

/**
 * 新しいノートの書く画面が、この原稿で作ったのではないノートの書く画面の URL（/notes/<id>/edit）に出ているか。
 * 作ったノートの URL は描画し直さずに置き換えるので、Next.js は履歴のその場所も新しいノートの画面だと覚えている。
 * 同じ画面で次のノートを書いたあとに戻る・進むでそこへ来ると、いまの原稿（次のノート）がその URL に出てしまう
 */
export function editsOtherNote(state: AutosaveState, pathname: string): boolean {
  const id = /^\/notes\/([^/]+)\/edit$/.exec(pathname)?.[1];
  return id !== undefined && id !== createdNote(state)?.id;
}
/** 作成を送り直すなら、結果が分からなかった作成で送った内容（同じ鍵には同じ内容を送る）。なければいまの内容 */
const contentToCreate = (creation: Creation, draft: Draft) => creation.inDoubt ?? draft;
/** 作成が失敗したあと。結果が分からなければ、作れていたかもしれないので送った内容を覚える */
const afterCreateFailed = <C extends Creation>(creation: C, sent: Draft, unknown: boolean): C =>
  unknown ? { ...creation, inDoubt: sent } : creation;

const FRESH = {
  status: IDLE,
  updatesInDoubt: [],
  publishWanted: null,
  secretsFound: null,
  publishTrouble: null,
  targetChanged: null,
  visibilityChange: null,
  lastPublish: null,
} as const;

/** すでにあるノートの書く画面を開いたときの状態 */
export function initialAutosave(note: NoteRef & Draft): AutosaveState {
  const { title, tags, emoji, aiGenerated, markdown, ...ref } = note;
  const content = contentOf(note);
  return {
    ...FRESH,
    note: ref,
    saved: content,
    draft: content,
    target: targetOf(ref),
    lastSavedAt: ref.updatedAt,
  };
}

/**
 * 新しいノートの書く画面を開いたときの状態。key は作成に付ける Idempotency-Key で、原稿ごとに 1 回だけ発行する。
 * title を題に、tags をタグに入れて開く（未作成のノートへのリンク [[タイトル]] や「自分のひな形を作る」から来たとき）。
 * 開いただけでは作らないよう、その題とタグを「サーバーにあるもの」と同じに扱い、書き始めたら題ごと作る
 */
export function newAutosave(key: string, title = '', tags: string[] = []): AutosaveState {
  const opened = { ...EMPTY, title, tags };
  return {
    ...FRESH,
    note: { id: null, key, inDoubt: null },
    saved: opened,
    draft: opened,
    target: { visibility: DEFAULT_VISIBILITY, publishedRevision: null, readers: [], coEditors: [] },
    lastSavedAt: null,
  };
}

/**
 * draft を保存する要求を送る。作る前のノートは作成で、作れたか分からない作成があれば、draft ではなく
 * そのとき送った内容を同じ鍵で送り直す（draft は作れてから更新で送る）
 */
function sendSave(state: AutosaveState, draft: Draft, flush: boolean): Step {
  const { note } = state;
  if (note.id === null) {
    const sent = contentToCreate(note, draft);
    return {
      state: { ...state, status: { kind: 'saving', sent, flush } },
      save: { kind: 'create', key: note.key, draft: sent },
    };
  }
  return {
    state: { ...state, status: { kind: 'saving', sent: draft, flush } },
    save: { kind: 'update', id: note.id, version: note.version, draft },
  };
}

/**
 * 送った内容を保存できたあと。ページを離れるなら、入力が止まるのを待つ画面がもうないので、残りをすぐ送る。公開を待っていれば続けて送る
 */
function afterSaved(next: AutosaveState, flush: boolean): Step {
  return flush || next.publishWanted !== null ? startSave(next, flush) : stay(next);
}

/**
 * 公開を待っていれば、押したときの内容を保存してから、そのバージョン番号で公開を送る（押したあとの入力は残す）。
 * 待っていなければ、未保存の入力を保存する。flush（ページを離れようとした印）は、押したときの内容の保存や公開のあとにまだ残りの入力があるので引き継ぐ。
 * 未保存の入力の保存は残りをすべて送るので、印はそこで消す
 */
function startSave(state: AutosaveState, flush = false): Step {
  const { note, publishWanted } = state;
  if (publishWanted !== null && note.id !== null) {
    // 届いたか分からない更新があれば、いまのバージョン番号が分からないので、公開の前に確かめた内容を保存して確かめる
    if (state.updatesInDoubt.length > 0 || !same(state.saved, publishWanted.draft)) {
      return sendSave(state, publishWanted.draft, flush);
    }
    return {
      state: {
        ...state,
        status: { kind: 'publishing', flush, target: publishWanted.target },
        publishWanted: null,
      },
      save: {
        kind: 'publish',
        id: note.id,
        version: note.version,
        target: publishWanted.target,
        ...(publishWanted.confirmSecrets ? { confirmSecrets: true } : {}),
      },
    };
  }
  if (!unsaved(state)) {
    return stay(state.status.kind === 'idle' ? state : { ...state, status: IDLE });
  }
  return sendSave(state, state.draft, false);
}

/** 公開範囲と読める人を選べるのは初めての公開の前だけ。公開したあとは読む画面で変える（書く画面で公開中の版の範囲を変えない） */
const canChooseAudience = (state: AutosaveState): boolean =>
  state.target.publishedRevision === null &&
  state.publishWanted === null &&
  state.status.kind !== 'publishing' &&
  state.visibilityChange?.kind !== 'saving';

/** target で公開範囲か読める人を変えた（change）結果の current が、選んだとおりの公開範囲と読める人か */
function asChosen(
  target: PublishTarget,
  { visibility, reader }: { visibility: PublishTarget['visibility']; reader?: ReaderChoice },
  current: PublishTarget,
): boolean {
  // 公開範囲を選び直したときは、読める人はまだいない
  const expected = new Set(reader === undefined ? [] : target.readers.map(({ handle }) => handle));
  if (reader?.reads === true) expected.add(reader.handle);
  else if (reader !== undefined) expected.delete(reader.handle);
  return (
    current.visibility === visibility &&
    current.readers.length === expected.size &&
    current.readers.every(({ handle }) => expected.has(handle))
  );
}

/** 手元の内容と current（ほかで書かれたいまの下書き）の、どちらを残すかを選ばせる */
const conflictWith = (state: AutosaveState, current: NoteDraft): AutosaveState => ({
  ...state,
  // 送り直した作成が食い違ったときは、作ったノートを指す（書く画面の URL もそのノートに移す）
  note: state.note.id === null ? refOf(current) : state.note,
  status: { kind: 'conflict', current, fork: null },
  publishWanted: null,
  updatesInDoubt: [],
});

/** 保存か公開を送っている（その応答で状態が決まる） */
const sending = ({ status }: AutosaveState): boolean =>
  status.kind === 'saving' || status.kind === 'publishing';

/** 公開を始められない状態か。公開中・どちらを残すか選んでいる間・ほかの人が編集している間は始めない */
const blocksPublish = ({ kind }: AutosaveState['status']): boolean =>
  kind === 'publishing' || kind === 'conflict' || kind === 'beingEdited';

/**
 * 手元の内容（sent）を保存する前に、下書きが current に変わっていた。結果を受け取れなかったこの画面の保存が届いていただけなら続け、
 * ほかで書かれていればどちらを残すかを選ばせる
 */
function reconcile(state: AutosaveState, current: NoteDraft, sent: Draft, flush: boolean): Step {
  const savedAs = (saved: Draft): AutosaveState => ({
    ...state,
    note: refOf(current),
    saved,
    lastSavedAt: current.updatedAt,
    status: IDLE,
    updatesInDoubt: [],
  });
  // 前の保存が届いていて、送り直しがその保存と食い違った。最新は送った内容なので、保存できたとして続ける
  if (sameContent(contentOf(current), sent)) return afterSaved(savedAs(sent), flush);
  // 前の更新が届いていて、そのあとの入力の保存が食い違った。最新は前の更新の内容なので、それを保存できたものとして、
  // そのバージョン番号で入力をすぐ送り直す
  const arrived =
    state.note.id !== null && current.version === state.note.version + 1
      ? state.updatesInDoubt.find((update) => sameContent(contentOf(current), update))
      : undefined;
  if (arrived !== undefined) return startSave(savedAs(arrived), flush);
  return stay(conflictWith(state, current));
}

/**
 * 保存できていない入力がないので、読み直した下書き（current）に合わせる。この画面でした公開と、公開範囲の変更の成り行きは、
 * 下書きを読んでも分からないので残す
 */
const follow = (state: AutosaveState, current: NoteDraft): AutosaveState => ({
  ...initialAutosave(current),
  publishTrouble: state.publishTrouble,
  visibilityChange: state.visibilityChange,
  lastPublish: state.lastPublish,
});

/** ほかの人の編集が終わったか引き継いだので、current（いまの下書き）の続きを書く。保存できていない入力が残っていれば送る */
function resumeEditing(state: AutosaveState, current: NoteDraft): Step {
  if (!unsaved(state)) return stay({ ...follow(state, current), status: IDLE });
  const { note } = state;
  if (note.id !== null && current.version === note.version) {
    return startSave({ ...state, status: IDLE });
  }
  // ほかの人が書いたあとなので、手元の入力を送って断られたときと同じに扱う（届いていた保存なら続け、違えば選ばせる）
  return reconcile(state, current, state.draft, false);
}

export function transition(state: AutosaveState, event: AutosaveEvent): Step {
  const { status } = state;
  switch (event.type) {
    case 'edited':
      // 読み直した下書きを本文の欄に映すと、同じ内容のまま届く。書き始めたのではないので、出しているわけを下ろさない
      if (same(event.draft, state.draft)) return stay(state);
      return stay({
        ...state,
        draft: event.draft,
        status: status.kind === 'error' ? IDLE : status,
        secretsFound: null,
        // 結果の分からない公開は、確かめ終えるまで出す。断られた・確かめた公開は、保存の失敗と同じく書き始めたら下ろす
        publishTrouble: state.publishTrouble?.kind === 'unknown' ? state.publishTrouble : null,
      });
    case 'save':
      if (status.kind === 'saving' || status.kind === 'publishing') {
        return stay({ ...state, status: { ...status, flush: true } });
      }
      return transition(state, { type: 'saveNow' });
    case 'saveNow':
      return status.kind === 'idle' || status.kind === 'error' ? startSave(state) : stay(state);
    case 'created': {
      if (status.kind !== 'saving' || state.note.id !== null) return stay(state);
      const { current } = event;
      const next = { ...state, note: refOf(current), status: IDLE, updatesInDoubt: [] };
      // 送り直した作成には、先に作ったノートのいまの下書きが返る。送った内容と違えば（作ったあとにほかの画面で書き換えた）、
      // 上書きする前に、ほかの画面での更新との食い違いと同じく選ばせる
      if (!sameContent(contentOf(current), status.sent)) {
        return stay({ ...next, status: { kind: 'conflict', current, fork: null } });
      }
      return afterSaved(
        { ...next, saved: status.sent, lastSavedAt: current.updatedAt },
        status.flush,
      );
    }
    case 'saved': {
      if (status.kind !== 'saving') return stay(state);
      const { current } = event;
      // 成功の応答でも、送った内容と違えば保存済みにしない。手元の原稿を残し、食い違いと同じく選ばせる
      if (!sameContent(contentOf(current), status.sent)) {
        return stay({
          ...state,
          status: { kind: 'conflict', current, fork: null },
          publishWanted: null,
          updatesInDoubt: [],
        });
      }
      return afterSaved(
        {
          ...state,
          note: refOf(current),
          saved: status.sent,
          lastSavedAt: current.updatedAt,
          status: IDLE,
          updatesInDoubt: [],
        },
        status.flush,
      );
    }
    case 'publish': {
      // 前の公開の結果は、確定を押し直したら下ろす（断った確定を、前の公開の結果と取り違えない）
      const pressed = { ...state, lastPublish: null };
      if (pressed.note.id === null || blocksPublish(status)) return stay(pressed);
      // 選んだ公開範囲の保存を待つ（確かめた公開先が決まっていない）
      if (pressed.visibilityChange?.kind === 'saving') return stay(pressed);
      // 確かめたあとに内容か公開先が変わっていたら、古い確認では公開しない。ほかの画面で公開先が変わったと分かっていれば、
      // いまの公開先で確かめ直すまで公開しない。空のノートは公開しない
      const { confirmed } = event;
      if (
        !confirms(pressed, confirmed) ||
        pressed.targetChanged !== null ||
        isBlank(confirmed.draft)
      ) {
        return stay(pressed);
      }
      // 確かめた印は、確認に見つけた箇所を出している（出してから書き換えていない）本文にだけ付ける
      const wanted = {
        ...pressed,
        publishWanted: {
          draft: confirmed.draft,
          target: confirmed.target,
          confirmSecrets: event.confirmSecrets === true && secretsToConfirm(pressed) !== null,
        },
        secretsFound: null,
        publishTrouble: null,
      };
      return status.kind === 'saving' ? stay(wanted) : startSave(wanted);
    }
    case 'published': {
      if (status.kind !== 'publishing') return stay(state);
      // 押したときの公開先で公開できた（か、公開中の版と同じで何もしなかった）ので、そのあとの公開範囲と公開中の版を、次に確かめる公開先にする
      const next = {
        ...state,
        note: event.note,
        target: targetOf(event.note),
        targetChanged: null,
        visibilityChange: null,
        status: IDLE,
        lastPublish: publishResultOf(event.note.publishedRevision, status.target),
      };
      return status.flush ? startSave(next) : stay(next);
    }
    case 'chooseVisibility': {
      const { note, target } = state;
      if (note.id === null || !canChooseAudience(state)) return stay(state);
      if (event.visibility === target.visibility) return stay({ ...state, visibilityChange: null });
      return {
        state: { ...state, visibilityChange: { kind: 'saving', visibility: event.visibility } },
        save: {
          kind: 'visibility',
          id: note.id,
          visibility: event.visibility,
          publishedRevision: target.publishedRevision,
        },
      };
    }
    case 'chooseReader': {
      const { note, target } = state;
      if (note.id === null || !canChooseAudience(state)) return stay(state);
      return {
        state: {
          ...state,
          visibilityChange: {
            kind: 'saving',
            visibility: target.visibility,
            reader: { handle: event.handle, reads: event.reads },
          },
        },
        save: {
          kind: 'reader',
          id: note.id,
          handle: event.handle,
          reads: event.reads,
          publishedRevision: target.publishedRevision,
        },
      };
    }
    case 'visibilityChanged': {
      if (state.visibilityChange?.kind !== 'saving') return stay(state);
      // 応答の公開範囲と指定した人を、確かめたものにする。比べる公開中の版は変えず、ほかの画面が先に公開していたら確かめ直させる。
      // 下書きのバージョン番号は応答で進めない（ほかの画面の保存に気づかないまま上書きしない）
      const current = targetOf(event.current);
      // 選んだとおりになっていなければ、ほかの画面も公開範囲か読める人を変えている。確かめていない公開先にせず、確かめ直させる
      if (!asChosen(state.target, state.visibilityChange, current)) {
        return stay({ ...state, targetChanged: current, visibilityChange: null });
      }
      const target = { ...current, publishedRevision: state.target.publishedRevision };
      return stay({
        ...state,
        target,
        targetChanged: current.publishedRevision === target.publishedRevision ? null : current,
        visibilityChange: null,
      });
    }
    case 'visibilityFailed':
      if (state.visibilityChange?.kind !== 'saving') return stay(state);
      return stay({ ...state, visibilityChange: { kind: 'failed', message: event.message } });
    case 'targetChanged': {
      // 選んだ公開範囲の保存を止められた。公開範囲は変わっていないので選ぶ前に戻し、いまの公開先を出す
      // （公開範囲の保存を送っているあいだは公開を送らないので、公開の 409 とは取り違えない）
      if (state.visibilityChange?.kind === 'saving') {
        return stay({ ...state, visibilityChange: null, targetChanged: targetOf(event.current) });
      }
      if (status.kind !== 'publishing') return stay(state);
      // 押したときの内容は保存してあり、公開だけを止められた。下書きのバージョン番号は、応答を作るまでにほかの画面で
      // 進んでいることがあるので、ノートを指すもの（note）は変えず、いまの公開先だけを出す
      const next = { ...state, status: IDLE, targetChanged: targetOf(event.current) };
      return status.flush ? startSave(next) : stay(next);
    }
    case 'acceptTarget':
      if (state.targetChanged === null) return stay(state);
      return stay({ ...state, target: state.targetChanged, targetChanged: null });
    case 'publicationSeen': {
      // 公開か公開範囲の保存を送っているあいだは、その応答（409 か成功）に任せる
      if (status.kind === 'publishing' || state.publishWanted !== null) return stay(state);
      if (state.visibilityChange?.kind === 'saving') return stay(state);
      if (sameSeen(event.current, state.target)) return stay(state);
      return stay({ ...state, targetChanged: withSeen(state.target, event.current) });
    }
    case 'secretsFound': {
      if (status.kind !== 'publishing') return stay(state);
      // 公開を送ったあとに書き換えていたら、一覧は見ていない本文のものではない。出さずに、保存した本文の警告と
      // もう一度の確定に任せる（古い一覧で確かめた印を付けると、新しく書いた秘密情報まで公開してしまう）
      const secretsFound = unsaved(state) ? null : event.secrets;
      const next = { ...state, status: IDLE, secretsFound };
      return status.flush ? startSave(next) : stay(next);
    }
    case 'conflicted':
      if (status.kind === 'saving') {
        return reconcile(state, event.current, status.sent, status.flush);
      }
      return stay(status.kind === 'publishing' ? conflictWith(state, event.current) : state);
    case 'failed': {
      const { note } = state;
      if (status.kind === 'saving') {
        // 結果が分からなければ、作れていたかもしれない作成か、届いていたかもしれない更新として、送った内容を覚える
        return stay({
          ...state,
          note: note.id === null ? afterCreateFailed(note, status.sent, event.unknown) : note,
          updatesInDoubt:
            event.unknown &&
            note.id !== null &&
            !state.updatesInDoubt.some((sent) => same(sent, status.sent))
              ? [...state.updatesInDoubt, status.sent]
              : state.updatesInDoubt,
          status: { kind: 'error', message: event.message },
          publishWanted: null,
        });
      }
      if (status.kind !== 'publishing' || note.id === null) return stay(state);
      // 押したときの内容は保存してあり、公開だけがうまくいかなかった。公開は自動では送り直さない。
      // 結果が分からなければ公開中の版を読んで確かめる（ページを離れるなら、確かめるより先に残りの入力を保存する）
      const publishTrouble: PublishTrouble = event.unknown
        ? { kind: 'unknown', checking: !status.flush, sent: state.saved }
        : { kind: 'failed', message: event.message };
      const next = { ...state, status: IDLE, publishTrouble };
      if (status.flush) return startSave(next);
      return event.unknown ? { state: next, save: { kind: 'check', id: note.id } } : stay(next);
    }
    case 'checkPublication': {
      const { note, publishTrouble } = state;
      if (note.id === null || publishTrouble?.kind !== 'unknown' || publishTrouble.checking) {
        return stay(state);
      }
      return {
        state: { ...state, publishTrouble: { ...publishTrouble, checking: true } },
        save: { kind: 'check', id: note.id },
      };
    }
    case 'publicationCheckFailed': {
      const { publishTrouble } = state;
      if (publishTrouble?.kind !== 'unknown' || !publishTrouble.checking) return stay(state);
      return stay({ ...state, publishTrouble: { ...publishTrouble, checking: false } });
    }
    case 'publicationChecked': {
      const { note, publishTrouble, target } = state;
      if (note.id === null || publishTrouble?.kind !== 'unknown' || !publishTrouble.checking) {
        return stay(state);
      }
      const { published } = event;
      const now: SeenTarget | null = published && {
        visibility: published.visibility,
        publishedRevision: published.revision,
      };
      // 公開中の版が、押したときの内容を確かめた公開範囲で公開したものなら、送った公開は届いていた（公開できたときと同じにする）。
      // 確かめるまでに書き足して保存していれば、書き足した分は公開していない変更として残す
      if (
        published !== null &&
        now?.visibility === target.visibility &&
        sameContent(published.content, publishTrouble.sent)
      ) {
        return stay({
          ...state,
          note: {
            ...note,
            ...now,
            hasUnpublishedChanges: !sameContent(state.saved, published.content),
          },
          target: { ...target, ...now },
          targetChanged: null,
          visibilityChange: null,
          publishTrouble: null,
          lastPublish: publishResultOf(published.revision, target),
        });
      }
      // 公開されていないか、ほかの画面が公開先を変えていた（別の範囲か別の内容で公開した）。後者は確定の食い違いと同じく、
      // いまの公開先を確かめ直させる
      return stay({
        ...state,
        publishTrouble: { kind: 'notPublished' },
        targetChanged:
          now !== null && !sameSeen(now, target) ? withSeen(target, now) : state.targetChanged,
      });
    }
    case 'fork': {
      if (status.kind !== 'conflict') return stay(state);
      const { fork } = status;
      if (fork?.kind === 'sending' || forkKeepsDraft(state)) return stay(state);
      // 前の退避が送れなかったら、その鍵で送り直す（結果が分からなかったなら、そのとき送った内容で）。
      // 残したあとに書き足していれば、書き足した内容を新しい鍵で別に残す
      const creation = fork?.kind === 'failed' ? fork.creation : { key: event.key, inDoubt: null };
      const sent = contentToCreate(creation, state.draft);
      return {
        state: { ...state, status: { ...status, fork: { kind: 'sending', creation, sent } } },
        save: {
          kind: 'fork',
          key: creation.key,
          draft: sent,
          visibility: status.current.visibility,
        },
      };
    }
    case 'forked': {
      if (status.kind !== 'conflict' || status.fork?.kind !== 'sending') return stay(state);
      const { current } = event;
      const { sent } = status.fork;
      // 送った内容と同じ下書きが返ったときだけ残せたとする
      const fork: Fork = sameContent(contentOf(current), sent)
        ? { kind: 'done', id: current.id, draft: sent }
        : { kind: 'changed', id: current.id };
      return stay({ ...state, status: { ...status, fork } });
    }
    case 'forkFailed': {
      if (status.kind !== 'conflict' || status.fork?.kind !== 'sending') return stay(state);
      const { creation, sent } = status.fork;
      const fork: Fork = {
        kind: 'failed',
        creation: afterCreateFailed(creation, sent, event.unknown),
        message: event.message,
      };
      return stay({ ...state, status: { ...status, fork } });
    }
    case 'overwrite': {
      if (status.kind !== 'conflict' || status.fork?.kind === 'sending') return stay(state);
      const { current } = status;
      return startSave({
        ...state,
        note: refOf(current),
        saved: contentOf(current),
        status: IDLE,
      });
    }
    case 'loadLatest': {
      if (status.kind !== 'conflict' || status.fork?.kind === 'sending') return stay(state);
      const { since, current } = event;
      // 読んでいる間に書き足していれば、その分を消さない。読んだ内容との差を出して、もう一度選ばせる
      if (!same(state.draft, since)) return stay({ ...state, status: { ...status, current } });
      // 公開先は本文と別に確かめるので、読み込んでも変えない（違っていれば、次の公開の確認で確かめ直させる）
      return stay({
        ...state,
        note: refOf(current),
        saved: contentOf(current),
        draft: contentOf(current),
        status: IDLE,
        publishWanted: null,
        secretsFound: null,
      });
    }
    case 'discard':
      // 作れていたかもしれない作成も送り直さない
      return stay({
        ...state,
        ...FRESH,
        note: state.note.id === null ? { ...state.note, inDoubt: null } : state.note,
        draft: state.saved,
      });
    case 'shownAgain': {
      // 隠れていた間に、同じノートをほかの画面（「広げる」で開いた書く画面など）で書いていれば、そこから続ける。
      // 未保存の入力があれば触らない（次の保存で食い違いとして選ばせる）。もう食い違っていれば、差を比べる最新だけを新しくする
      // 読んでいる間にこの画面で保存か公開をしていれば、読んだ下書きのほうが古いかもしれないので使わない
      const settled =
        status.kind === 'idle' &&
        state.publishTrouble === null &&
        state.visibilityChange === null &&
        !unsaved(state);
      if (state.note !== event.since) return stay(state);
      if (status.kind === 'beingEdited') return resumeEditing(state, event.current);
      if (status.kind === 'conflict' && event.current.version > status.current.version) {
        return stay({ ...state, status: { ...status, current: event.current } });
      }
      return stay(settled ? follow(state, event.current) : state);
    }
    case 'beingEdited': {
      // 読んだ下書きなら、読んでいる間にこの画面で保存か公開をしていれば、古いかもしれないので使わない
      if (event.since !== null && (state.note !== event.since || sending(state)))
        return stay(state);
      // 食い違いは、どちらを残すかを選ばせてから送る（そのとき、まだ編集していれば断られてここに来る）
      if (status.kind === 'conflict') return stay(state);
      const { current } = event;
      // 保存できていない入力がなければ、その人の書いた内容を映す。あれば消さずに残し、書けるようになったら続ける
      const followed = unsaved(state) ? { ...state, publishWanted: null } : follow(state, current);
      // 待っている間に読み直しただけなら、引き継ぎの成り行きは残す
      const { takingOver, failure } =
        status.kind === 'beingEdited' ? status : { takingOver: false, failure: null };
      return stay({ ...followed, status: { kind: 'beingEdited', current, takingOver, failure } });
    }
    case 'takeOver':
      if (status.kind !== 'beingEdited' || status.takingOver) return stay(state);
      return {
        state: { ...state, status: { ...status, takingOver: true, failure: null } },
        save: { kind: 'takeOver', id: status.current.id },
      };
    case 'tookOver':
      return status.kind === 'beingEdited' ? resumeEditing(state, event.current) : stay(state);
    case 'takeOverFailed':
      if (status.kind !== 'beingEdited') return stay(state);
      return stay({ ...state, status: { ...status, takingOver: false, failure: event.message } });
  }
}

/**
 * 食い違いのあいだに、手元の原稿をいまの内容のまま別の下書きに残せているか。残したあとに書き足していれば（送り直しで残したのが
 * 前の内容だったときも）残っていない
 */
export function forkKeepsDraft(state: AutosaveState): boolean {
  const { status } = state;
  return status.kind === 'conflict' && status.fork?.kind === 'done'
    ? same(status.fork.draft, state.draft)
    : false;
}

/** 入力が止まるのを待っている（このあいだ画面はタイマーを動かす） */
export function waitingToSave(state: AutosaveState): boolean {
  return state.status.kind === 'idle' && unsaved(state);
}

/**
 * ログアウトなどが、書いたものがすべてサーバーに届くのを待っているときに、次にすること（lib/pending-saves.ts）。
 * 送っている添付は、本文に入って保存されるまで待つ。送れなかった添付が残っていれば、書いた分を保存してから断る
 * （ログアウトやゴミ箱へ移したあとでは、添付を再試行できない）。
 * retried は、待ち始めてからエラーで保存し直したか。一度だけにして、回線が切れたままでも送り直し続けない
 */
export function logoutStep(
  state: AutosaveState,
  attachments: WaitingAttachments,
  retried: boolean,
): 'done' | 'save' | 'wait' | 'retry' | 'refuse' {
  if (attachments.uploading > 0) return 'wait';
  if (settled(state)) return attachments.failed > 0 ? 'refuse' : 'done';
  if (waitingToSave(state)) return 'save';
  if (state.status.kind === 'error') return retried ? 'refuse' : 'retry';
  if (state.status.kind === 'conflict' || state.status.kind === 'beingEdited') return 'refuse';
  return 'wait';
}

/**
 * 送った要求の結果を当てたあとの状態で、ログアウトが待つその要求（lib/pending-saves.ts の trackSave）を、入力を失わずに済んだと
 * 数えてよいか。保存に失敗したか食い違った（送り直した作成に、ほかの画面で書き換えた下書きが返ったときも）なら数えない。
 * 公開だけがうまくいかなかったときは、内容は保存してあるので数える
 */
export const keptAfter = (state: AutosaveState): boolean =>
  state.status.kind !== 'error' &&
  state.status.kind !== 'conflict' &&
  (state.status.kind !== 'beingEdited' || !unsaved(state));

/** 画面に出す保存の状態（文言は Editor の status）。作る前で何も書いていないときと、ほかの人が編集していて手元の入力もないときは出さない */
export function statusLabel(
  state: AutosaveState,
): 'saved' | 'unsaved' | 'saving' | 'publishing' | 'failed' | 'stopped' | null {
  switch (state.status.kind) {
    case 'saving':
      return 'saving';
    case 'publishing':
      return 'publishing';
    case 'error':
      return 'failed';
    case 'conflict':
      return 'stopped';
    case 'beingEdited':
      return unsaved(state) ? 'stopped' : null;
    case 'idle':
      if (unsaved(state)) return 'unsaved';
      return state.note.id === null ? null : 'saved';
  }
}

/** 画面の入力を保存したと確かめてある（か、何も書いていない新しいノート） */
const settled = (state: AutosaveState) => {
  const label = statusLabel(state);
  return label === 'saved' || label === null;
};

/**
 * タブを閉じる・ほかのサイトへ移る前に、ブラウザーに確かめさせるか。保存したと確かめていない入力か、本文に入るのを待っている添付が
 * あれば確かめる（離れるときの keepalive の保存は送るが、届いたかを知らせられず、本文が大きいと送れない。添付は送り終えられない）
 */
export const confirmLeave = (state: AutosaveState, attachments: WaitingAttachments): boolean =>
  !settled(state) || !attachmentsSettled(attachments);

/** 手元の原稿（題・タグ・絵文字・AI 生成の印・本文）を、ほかの場所に貼って残せる 1 つの文にする。本文のほかは、あるものだけを本文の前に置く */
export function draftText(
  { title, tags, emoji, aiGenerated, markdown }: Draft,
  t: Words<'Editor'>,
  { joinTags }: Pick<NoteWords, 'joinTags'>,
): string {
  const parts = [
    [
      ...(title === '' ? [] : [title]),
      ...(tags.length === 0 ? [] : [t('copy.tags', { tags: joinTags(tags) })]),
      ...(emoji === null ? [] : [t('copy.emoji', { emoji })]),
      ...(aiGenerated ? [t('copy.aiGenerated')] : []),
    ],
    markdown === '' ? [] : [markdown],
  ].filter((part) => part.length > 0);
  return parts.map((part) => part.join('\n')).join('\n\n');
}

/** 公開中の版と違う内容（送っている入力と未保存の入力を含む）があるか */
const hasUnpublished = (state: AutosaveState, note: NoteRef) =>
  note.hasUnpublishedChanges || state.status.kind === 'saving' || unsaved(state);

/**
 * 本文に入るのを待っている添付（書く画面のエディターが数える）。uploading は送っている最中のもの、
 * failed は送れずに再試行か取り消しを待っているもの
 */
export interface WaitingAttachments {
  uploading: number;
  failed: number;
}

const attachmentsSettled = (attachments: WaitingAttachments) =>
  attachments.uploading === 0 && attachments.failed === 0;

/**
 * 空でも添付待ちでもないときに、確認を開くボタン（「公開設定へ」「変更を確認」）を押せるか。公開中の版と違う内容があり
 * （まだ作っていないノートは、作る入力があり）、公開も公開範囲の保存も送っていなければ押せる
 */
function openable(state: AutosaveState): boolean {
  const { note, status } = state;
  if (state.publishWanted !== null || state.visibilityChange?.kind === 'saving') return false;
  if (blocksPublish(status)) return false;
  return note.id === null ? unsaved(state) : hasUnpublished(state, note);
}

/**
 * 確認を開くボタンを押せるか。空のノートと、本文に入るのを待つ添付があるあいだは押せない（添付がまだ入っていない本文を公開しない）。
 * まだ作り終えていないノートでも押せる（確認を開くと保存し、確定は作ってから）。ほかの画面で公開先が変わったと分かっていても、
 * 確かめ直すために押せる
 */
export function canOpenPublish(state: AutosaveState, attachments: WaitingAttachments): boolean {
  return !isBlank(state.draft) && openable(state) && attachmentsSettled(attachments);
}

/**
 * 公開の確認の確定（と「確かめたので…」）を押せるか。作ったノートで、空でなく、公開中の版と違う内容があり、
 * 公開を送っておらず、公開先が変わったと分かっておらず、本文に入るのを待つ添付がなければ押せる
 */
export function canPublish(state: AutosaveState, attachments: WaitingAttachments): boolean {
  return (
    state.note.id !== null && state.targetChanged === null && canOpenPublish(state, attachments)
  );
}

/**
 * 確認を開くボタンを押せないときに、画面に出すわけ（空のノートと、添付を待っているとき）。押せるときと、
 * ほかのわけ（公開した版から変えていない、公開を送っている）で押せないときは null
 */
export function publishWaitReason(
  state: AutosaveState,
  attachments: WaitingAttachments,
  t: Words<'Publish'>,
): string | null {
  if (isBlank(state.draft)) return t('wait.blank');
  if (!openable(state)) return null;
  if (attachments.uploading > 0) return t('wait.uploading', { uploading: attachments.uploading });
  if (attachments.failed > 0) {
    return t('wait.failed');
  }
  return null;
}

/**
 * 公開の確認で見せる秘密情報の警告。公開で止められた一覧（secretsFound）か、いまの内容を保存したときに見つけたもの
 * （見つけたか、調べきれなかった）。いまの内容をまだ保存していなければ調べた結果がないので null（確定するとサーバーが調べて止める）
 */
export function secretsToConfirm(state: AutosaveState): SecretScan | null {
  if (state.secretsFound !== null) return state.secretsFound;
  const { note } = state;
  if (note.id === null || unsaved(state)) return null;
  return hasSecretWarning(note.secrets) ? note.secrets : null;
}

/** 公開範囲（だれに見せるか。指定した人だけなら、その人の名前）を画面に出す文 */
export const audienceLabel = (
  { visibility, readers }: Pick<PublishTarget, 'visibility' | 'readers'>,
  t: Words<'Publish'>,
  { authorName }: Pick<NoteWords, 'authorName'>,
): string =>
  visibility === 'restricted'
    ? t('restrictedTo', {
        count: readers.length,
        names: readers.map(authorName).join(t('nameSeparator')),
      })
    : t(`audience.${visibility}`);

/** 公開先を画面に出す文。公開範囲と、公開中の版 */
export const targetLabel = (
  target: PublishTarget,
  t: Words<'Publish'>,
  words: Pick<NoteWords, 'authorName'>,
): string =>
  t('targetText', {
    audience:
      target.visibility === 'restricted' && target.coEditors.length > 0
        ? t('withCoEditors', {
            audience: audienceLabel(target, t, words),
            names: target.coEditors
              .map((person) => `${words.authorName(person)} @${person.handle}`)
              .join(t('nameSeparator')),
          })
        : audienceLabel(target, t, words),
    published: target.publishedRevision === null ? 'no' : 'yes',
    revision: target.publishedRevision ?? 0,
    closed: publicationAudience(target).closed,
  });

/** 画面に出す公開の状態（文言は Editor の publication）。作る前は出さない */
export function publicationLabel(
  state: AutosaveState,
): 'unpublished' | 'published' | 'changed' | null {
  const { note } = state;
  if (note.id === null) return null;
  if (note.publishedRevision === null) return 'unpublished';
  return hasUnpublished(state, note) ? 'changed' : 'published';
}
