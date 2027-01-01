import { detectImageType } from '../domain/attachment.js';
import { imageSize } from '../domain/image-size.js';
import {
  type LinkPageFailure,
  linkCardDescription,
  linkCardTitle,
  linkCardUrlsIn,
  nextLinkPageAttemptAt,
  staleLinkCardsBefore,
} from '../domain/link-card.js';
import { urlOrigin } from '../domain/webhook.js';
import type {
  Clock,
  DueLinkCard,
  IdGenerator,
  LinkCardImage,
  LinkCardRepository,
  LinkPageReader,
  NoteRepository,
  ObjectStorage,
  StorageCleanupRepository,
} from '../ports/index.js';
import type { Stoppable } from './stoppable.js';
import { putAndRegister } from './storage-cleanups.js';

/** カードの画像の、ストレージの保存先のキー */
export const linkCardImageKey = (imageId: string) => `link-cards/${imageId}`;

/** 画像の面積（ピクセル）の上限。小さなファイルでも、広げると読む人のブラウザーのメモリーを使い切る画像がある */
const IMAGE_MAX_PIXELS = 40_000_000;

/**
 * ノートのカードを、いまの公開中の版に合わせる（公開と完全削除のイベントを受けて呼ぶ）。ノートがなければ、カードもなくす。
 * 初めての URL と古くなった URL は、ジョブ（readLinkPages）が読む
 */
export async function reserveLinkCards(
  deps: {
    notes: Pick<NoteRepository, 'findById'>;
    linkCards: Pick<LinkCardRepository, 'replaceNote'>;
    webOrigin: string;
    clock: Clock;
  },
  noteId: string,
): Promise<void> {
  const note = await deps.notes.findById(noteId);
  const now = deps.clock.now();
  const urls = note === null ? [] : linkCardUrlsIn(note.renderedHtml, deps.webOrigin);
  await deps.linkCards.replaceNote(noteId, urls, { now, staleBefore: staleLinkCardsBefore(now) });
}

export interface LinkPageDeps extends Stoppable {
  linkCards: Pick<LinkCardRepository, 'listDue' | 'recordRead' | 'recordFailed'>;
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
}

/** 並べて読むページの数。遅いサイトがあっても、ほかのページは残りの枠で読み進める */
const READ_TOGETHER = 5;
/** 1 回の取り出しで読むページの数 */
const PAGE_BATCH_SIZE = 50;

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
  while (!deps.stopping?.aborted) {
    const due = await deps.linkCards.listDue(now, PAGE_BATCH_SIZE);
    if (due.length === 0) break;
    const rest = due.values();
    const readRest = async () => {
      for (const card of rest) {
        const failure = await readLinkPage(deps, card);
        if (failure === null) result.read++;
        else result.failed.push(failure);
        if (deps.stopping?.aborted) return;
      }
    };
    await Promise.all(Array.from({ length: READ_TOGETHER }, readRest));
  }
  return result;
}

/** 1 つのページを読んで記録する。読めれば null */
async function readLinkPage(
  deps: LinkPageDeps,
  { url, attempts: before }: DueLinkCard,
): Promise<FailedLinkPage | null> {
  const page = await deps.reader.read(url);
  const now = deps.clock.now();
  const title = page.kind === 'page' ? linkCardTitle(page.title) : null;
  if (page.kind === 'failed' || title === null) {
    const reason = page.kind === 'failed' ? page.reason : 'NO_TITLE';
    const attempts = before + 1;
    const nextAttemptAt = nextLinkPageAttemptAt(reason, attempts, now);
    await deps.linkCards.recordFailed(url, { attempts, nextAttemptAt });
    return { origin: urlOrigin(url), attempts, reason, nextAttemptAt };
  }
  const card = { title, description: linkCardDescription(page.description) };
  const bytes = page.image;
  const found = bytes && usableImage(bytes);
  if (!bytes || !found) {
    await deps.linkCards.recordRead(url, { ...card, image: null }, now);
    return null;
  }
  const image: LinkCardImage = { id: deps.ids.newId(), ...found };
  await putAndRegister(
    deps,
    { storageKey: linkCardImageKey(image.id), bytes, contentType: image.contentType },
    () => deps.linkCards.recordRead(url, { ...card, image }, now),
  );
  return null;
}

/** カードに出せる画像の種類と大きさ。種類は中身で決める。縦横を読めないものと広すぎるものは使わない */
function usableImage(bytes: Uint8Array): Omit<LinkCardImage, 'id'> | null {
  const contentType = detectImageType(bytes);
  const size = contentType === null ? null : imageSize(bytes, contentType);
  if (contentType === null || size === null) return null;
  return size.width * size.height > IMAGE_MAX_PIXELS ? null : { contentType, ...size };
}
