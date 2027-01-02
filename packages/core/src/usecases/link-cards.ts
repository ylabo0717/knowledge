import { detectImageType } from '../domain/attachment.js';
import { imageSize } from '../domain/image-size.js';
import {
  COMMENT_LINK_CARD_MAX,
  isExcludedLink,
  isTemporary,
  type LinkPageFailure,
  linkCardDescription,
  linkCardTitle,
  linkCardUrlsIn,
  nextLinkPageAttemptAt,
  staleLinkCardsBefore,
  urlHost,
} from '../domain/link-card.js';
import type { Viewer } from '../domain/note.js';
import { urlOrigin } from '../domain/webhook.js';
import type {
  Clock,
  CommentRepository,
  DueLinkCard,
  IdGenerator,
  LinkCard,
  LinkCardContent,
  LinkCardImage,
  LinkCardRepository,
  LinkPageReader,
  LinkPageResult,
  NoteRepository,
  ObjectStorage,
  SiteSettingsRepository,
  StorageCleanupRepository,
} from '../ports/index.js';
import { siteSettings } from './admin.js';
import { getNote, type NoteDeps } from './notes.js';
import type { Stoppable } from './stoppable.js';
import { putAndRegister } from './storage-cleanups.js';

/** カードの画像の、ストレージの保存先のキー */
export const linkCardImageKey = (imageId: string) => `link-cards/${imageId}`;

/** 画像の面積（ピクセル）の上限。小さなファイルでも、広げると読む人のブラウザーのメモリーを使い切る画像がある */
const IMAGE_MAX_PIXELS = 40_000_000;

/**
 * ノートのカードを、いまの公開中の版とコメントに合わせる（公開・完全削除と、コメントの書き込み・編集・削除のイベントを受けて呼ぶ）。ノートがなければ、カードもなくす。
 * 初めての URL は、ジョブ（readLinkPages）が読む。古くなった URL と、あきらめた URL を読み直すのは、ノートが変わったときだけ。
 * コメントのたびに読み直すと、読めないページを何度も開きに行く
 */
export async function reserveLinkCards(
  deps: {
    notes: Pick<NoteRepository, 'findById'>;
    comments: Pick<CommentRepository, 'listHtmlWithLinkCards'>;
    linkCards: Pick<LinkCardRepository, 'replaceNote'>;
    webOrigin: string;
    clock: Clock;
  },
  noteId: string,
  cause: 'note' | 'comment',
): Promise<void> {
  const note = await deps.notes.findById(noteId);
  const now = deps.clock.now();
  const urls = new Set<string>();
  if (note !== null) {
    const comments = await deps.comments.listHtmlWithLinkCards(noteId, COMMENT_LINK_CARD_MAX);
    const inComments = comments.join('');
    for (const url of linkCardUrlsIn(note.renderedHtml, deps.webOrigin)) urls.add(url);
    for (const url of linkCardUrlsIn(inComments, deps.webOrigin, COMMENT_LINK_CARD_MAX)) {
      urls.add(url);
    }
  }
  const staleBefore = cause === 'note' ? staleLinkCardsBefore(now) : null;
  await deps.linkCards.replaceNote(noteId, [...urls], { now, staleBefore });
}

/**
 * 読む画面が本文とコメントのリンクをカードにするのに使う、ノートのカード。読めないノートなら null。
 * カードはノートを通してだけ返す。URL から引けると、ほかの人の非公開ノートにその URL があると分かる。
 * 読めなかったわけも返さない。返すと、内部のネットワークでどのサーバーが動いているかを調べるのに使える
 */
export async function noteLinkCards(
  deps: {
    notes: NoteDeps['notes'];
    linkCards: Pick<LinkCardRepository, 'listForNote'>;
    siteSettings: SiteSettingsRepository;
  },
  viewer: Viewer,
  noteId: string,
): Promise<LinkCard[] | null> {
  const [note, settings] = await Promise.all([getNote(deps, viewer, noteId), siteSettings(deps)]);
  if (note === null) return null;
  if (!settings.linkCards) return [];
  const cards = await deps.linkCards.listForNote(noteId);
  return cards.filter(({ url }) => !isExcludedLink(url, settings.linkCardExcludedHosts));
}

export interface LinkPageDeps extends Stoppable {
  linkCards: Pick<LinkCardRepository, 'listDue' | 'recordRead' | 'recordFailed'>;
  siteSettings: SiteSettingsRepository;
  reader: LinkPageReader;
  storage: ObjectStorage;
  storageCleanups: StorageCleanupRepository;
  ids: IdGenerator;
  clock: Clock;
}

/** 読めなかったページ。URL のパスとクエリーには合言葉が入ることがあるので、ログに残すのはオリジンだけ */
export interface FailedLinkPage {
  origin: string;
  attempts: number;
  reason: LinkPageFailure;
  nextAttemptAt: Date | null;
  /** 保存できなかったとき（SAVE_FAILED）の誤り */
  error?: unknown;
}

/** 並べて読むページの数。遅いサイトがあっても、ほかのページは残りの枠で読み進める */
const READ_TOGETHER = 5;
/** 1 回の取り出しで読むページの数 */
const PAGE_BATCH_SIZE = 50;
/** 除いたサイトのページを、まだ除いているかを見直すまでの時間 */
const EXCLUDED_RECHECK_MS = 60 * 60_000;

/**
 * 読む時刻の来たページを読み、カードを保存する（ジョブ処理が 1 秒おきに呼ぶ）。いま読めるものが尽きるまで続ける。
 * 読むのを待つ間、DB のトランザクションは開かない。保存する前に止まれば、次に起動したときに読み直す。
 * 時刻は始めたときのものを使い続けるので、この回に失敗したページをこの回にまた読むことはない
 */
export async function readLinkPages(
  deps: LinkPageDeps,
): Promise<{ read: number; failed: FailedLinkPage[] }> {
  const now = deps.clock.now();
  const result: { read: number; failed: FailedLinkPage[] } = { read: 0, failed: [] };
  /**
   * この回にページが時間切れになったホスト。同じホストへのリンクがほかにもたくさんあるとき、ほかのカードを 10 秒ずつ待たせないよう、
   * 残りは読まずに時間切れとする。名前の違うホストと、画像だけの時間切れは見分けない（1 つのノートで待つのは LINK_CARD_MAX 件と COMMENT_LINK_CARD_MAX 件まで）
   */
  const silent = new Set<string>();
  while (!deps.stopping?.aborted) {
    const due = await deps.linkCards.listDue(now, PAGE_BATCH_SIZE);
    // 管理者が止めている間は読まず、予約だけを残す。また使い始めたら、そこから読む
    if (due.length === 0 || !(await siteSettings(deps)).linkCards) break;
    const rest = due.values();
    const readRest = async () => {
      for (const card of rest) {
        // 止めたか除いたあとにつながないよう、1 ページごとに見る
        const { linkCards, linkCardExcludedHosts } = await siteSettings(deps);
        if (!linkCards) return;
        const allows = (url: string) => !isExcludedLink(url, linkCardExcludedHosts);
        if (allows(card.url)) {
          const failure = await readLinkPage(deps, card, allows, now, silent);
          if (failure === null) result.read++;
          else result.failed.push(failure);
        } else {
          // 予約をそのまま残すと、除いたものだけで取り出しの枠が埋まり、ほかのページが読まれなくなる
          const nextAttemptAt = new Date(now.getTime() + EXCLUDED_RECHECK_MS);
          await deps.linkCards.recordFailed(
            card.url,
            { attempts: card.attempts, nextAttemptAt },
            now,
          );
        }
        if (deps.stopping?.aborted) return;
      }
    };
    // 1 つが誤りを投げても、ほかが読み終えるのを待つ。待たないと、次の回の読み取りと重なる
    const settled = await Promise.allSettled(Array.from({ length: READ_TOGETHER }, readRest));
    const broken = settled.find((outcome) => outcome.status === 'rejected');
    if (broken !== undefined) throw broken.reason;
  }
  return result;
}

/** 1 つのページを読んで記録する。読めれば null。画像だけを読めなかったときは、題と説明を保存してから失敗として返す */
async function readLinkPage(
  deps: LinkPageDeps,
  { url, attempts: before }: DueLinkCard,
  allows: (url: string) => boolean,
  listedAt: Date,
  silent: Set<string>,
): Promise<FailedLinkPage | null> {
  const host = urlHost(url);
  const page: LinkPageResult = silent.has(host)
    ? { kind: 'failed', reason: 'TIMEOUT' }
    : await deps.reader.read(url, allows);
  const now = deps.clock.now();
  const failure = (reason: LinkPageFailure): FailedLinkPage => {
    // 除いたサイトに当たったのは、ページのせいではない。数えると、除くのをやめたあとの読み直しが減る
    const attempts = reason === 'HOST_EXCLUDED' ? before : before + 1;
    return {
      origin: urlOrigin(url),
      attempts,
      reason,
      nextAttemptAt: nextLinkPageAttemptAt(reason, attempts, now),
    };
  };
  const giveUp = async (failed: FailedLinkPage) => {
    const { attempts, nextAttemptAt } = failed;
    await deps.linkCards.recordFailed(url, { attempts, nextAttemptAt }, listedAt);
    return failed;
  };
  if (page.kind === 'failed') {
    if (page.reason === 'TIMEOUT') silent.add(host);
    return giveUp(failure(page.reason));
  }
  const title = linkCardTitle(page.title);
  if (title === null) return giveUp(failure('NO_TITLE'));
  const card = { title, description: linkCardDescription(page.description) };
  try {
    if (typeof page.image === 'string' && isTemporary(page.image)) {
      const failed = failure(page.image);
      const { attempts, nextAttemptAt } = failed;
      const retry = { attempts, nextAttemptAt };
      await deps.linkCards.recordRead(url, { ...card, image: 'keep' }, { listedAt, retry });
      return failed;
    }
    await saveCard(deps, url, card, typeof page.image === 'string' ? null : page.image, listedAt);
    return null;
  } catch (error) {
    // ここで待ち時間を空けないと、ストレージが止まっている間、相手のページを 1 分おきに読み続ける
    return giveUp({ ...failure('SAVE_FAILED'), error });
  }
}

/** 読めたカードを保存する。bytes が画像として使えなければ、画像なしにする */
async function saveCard(
  deps: LinkPageDeps,
  url: string,
  card: Omit<LinkCardContent, 'image'>,
  bytes: Uint8Array | null,
  listedAt: Date,
): Promise<void> {
  const at = { listedAt, retry: null };
  const found = bytes && usableImage(bytes);
  if (!bytes || !found) {
    await deps.linkCards.recordRead(url, { ...card, image: null }, at);
    return;
  }
  const image: LinkCardImage = { id: deps.ids.newId(), ...found };
  await putAndRegister(
    deps,
    { storageKey: linkCardImageKey(image.id), bytes, contentType: image.contentType },
    () => deps.linkCards.recordRead(url, { ...card, image }, at),
  );
}

/** カードに出せる画像の種類と大きさ。種類は中身で決める。縦横を読めないものと広すぎるものは使わない（undefined） */
function usableImage(bytes: Uint8Array): Omit<LinkCardImage, 'id'> | undefined {
  const contentType = detectImageType(bytes);
  const size = contentType && imageSize(bytes, contentType);
  if (!contentType || !size || size.width * size.height > IMAGE_MAX_PIXELS) return;
  return { contentType, ...size };
}
