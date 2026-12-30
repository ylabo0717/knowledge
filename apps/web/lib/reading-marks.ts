import type { Note } from './api';
import { type SectionLanding, sectionLanding } from './section-link';

/**
 * 読む人の直近の読み位置（読む画面が自動で残す）を、同じ端末の localStorage にだけ残す。
 * サーバーには送らないので、書いた人の分析にも出ない。
 * 残すのは利用者・ノートの ID・版の番号・節のアンカー・日時だけで、題や本文は残さない（出すときに読む人の権限で取り直す）。
 * アンカーは見出しの文字からほぼそのまま作るので、見出しの文字は残る。
 * 端末に残すのは 1 人分だけで、ほかの人が使うと前の人の分を消す。ログアウトでも消し、端末で残さない設定にもできる。
 * 書く画面の編集位置（edit-position.ts）とは別の記録で、互いに消さない
 */

/** 記録を残す名前。1 人分だけを入れる */
export const READING_KEY = 'knowledge:reading';
/** 端末で残さない設定。利用者によらず、ログアウトしても残る。フィードの確認位置（feed-check.ts）と保存した検索（saved-searches.ts）も残さない */
export const READING_OFF_KEY = 'knowledge:reading-off';
/**
 * フィードの確認位置（feed-check.ts）を残す名前。読み位置とは別の記録（一覧を確認しても記事を読んだことにはしない）だが、
 * 同じく 1 人分だけで、ログアウトと端末で残さない設定で一緒に消す
 */
export const FEED_CHECK_KEY = 'knowledge:feed-check';
/**
 * 保存した検索の条件（saved-searches.ts）を残す名前。検索語を含むので、同じく 1 人分だけで、ログアウトと端末で残さない設定で一緒に消す
 */
export const SAVED_SEARCHES_KEY = 'knowledge:saved-searches';
/** ログアウトと端末で残さない設定で消す、端末の記録 */
const DEVICE_RECORD_KEYS = [READING_KEY, FEED_CHECK_KEY, SAVED_SEARCHES_KEY];
/** 記録を残す期間。最後に読んだ時から数える */
export const READING_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** 読み位置を残すノートの数。超えたら古く読んだものから消す */
export const READ_LIMIT = 100;

/**
 * 直近の読み位置。revision は最後に読んだ公開中の版、heading はそのときいま読んでいた節（見出しより上なら null）。
 * at は最後に読んだ時（ミリ秒）
 */
export interface ReadPosition {
  noteId: string;
  revision: number;
  heading: string | null;
  at: number;
}

interface Records {
  userId: string;
  reads: ReadPosition[];
}

type ReadingStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const isRead = (value: unknown): value is ReadPosition => {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.noteId === 'string' &&
    Number.isInteger(v.revision) &&
    typeof v.at === 'number' &&
    Number.isFinite(v.at) &&
    (typeof v.heading === 'string' || v.heading === null)
  );
};

/**
 * userId の人の記録のうち、期限内のもの。ほかの人の記録が残っていれば（利用者が替わった）その場で消して空を返す。
 * 壊れていれば（ほかの版の画面が書いたものなど）空
 */
function load(storage: ReadingStorage, userId: string, now: number, clearPrevious = true): Records {
  const empty = { userId, reads: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(storage.getItem(READING_KEY) ?? 'null');
  } catch {
    return empty;
  }
  if (typeof parsed !== 'object' || parsed === null) return empty;
  const { userId: owner, reads } = parsed as Record<string, unknown>;
  if (owner !== userId) {
    // 前の人の読み位置だけを消す（フィードの確認位置は、だれのものかを feed-check.ts が確かめる）
    if (clearPrevious) storage.removeItem(READING_KEY);
    return empty;
  }
  return {
    userId,
    reads: Array.isArray(reads)
      ? reads.filter(isRead).filter((read) => now - read.at <= READING_TTL_MS)
      : [],
  };
}

/** 残す。残さない設定なら何もせず off、残せなければ（容量の上限など）failed */
function save(storage: ReadingStorage, records: Records): 'saved' | 'off' | 'failed' {
  if (isReadingOff(storage)) return 'off';
  try {
    storage.setItem(READING_KEY, JSON.stringify(records));
    return 'saved';
  } catch {
    return 'failed';
  }
}

/** 端末で残さない設定か。読めなければ（ストレージを使えない）残さないとみなす */
export function isReadingOff(storage: Pick<Storage, 'getItem'>): boolean {
  try {
    return storage.getItem(READING_OFF_KEY) !== null;
  } catch {
    return true;
  }
}

/** 端末で残さない設定にする（off）か戻す。残さないなら、いま残っている記録（フィードの確認位置・保存した検索も）も消す */
export function setReadingOff(storage: ReadingStorage, off: boolean): void {
  try {
    if (off) {
      storage.setItem(READING_OFF_KEY, '1');
      for (const key of DEVICE_RECORD_KEYS) storage.removeItem(key);
    } else {
      storage.removeItem(READING_OFF_KEY);
    }
  } catch {
    // 使えないストレージには、もともと残っていない
  }
}

/** 端末の記録（フィードの確認位置・保存した検索も）を消す（ログアウト）。残さない設定はそのまま */
export function forgetReading(storage: Pick<Storage, 'removeItem'>): void {
  try {
    for (const key of DEVICE_RECORD_KEYS) storage.removeItem(key);
  } catch {
    // 使えないストレージには、もともと残っていない
  }
}

/**
 * 別のタブでの記録の変化（storage イベントの key と newValue）で、userId の人の記録が終わったか。
 * 記録が消えた（ログアウト・残さない設定）か、ほかの人の記録や壊れた記録に替わったら終わりで、開いていた画面はもう残さない。
 * 続けると、消えた記録を前の人の分として作り直したり、次の人の記録を消したりする
 */
export function readingEnded(
  change: { key: string | null; newValue: string | null },
  userId: string,
): boolean {
  if (change.key !== null && change.key !== READING_KEY) return false;
  try {
    const parsed: unknown = JSON.parse(change.newValue ?? 'null');
    return (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as Record<string, unknown>).userId !== userId
    );
  } catch {
    return true;
  }
}

/** userId の人の noteId のノートの直近の読み位置。なければ null */
export function lastRead(
  storage: ReadingStorage,
  userId: string,
  noteId: string,
  now: number,
): ReadPosition | null {
  return load(storage, userId, now).reads.find((read) => read.noteId === noteId) ?? null;
}

/**
 * userId の人の直近の読み位置を、読んだ新しい順に（ノートごとに 1 つ）。ヘッダーの検索の「最近読んだノート」に使う。
 * 端末で残さない設定なら空。読むだけで記録は作らない（ノートの題は残していないので、出す前に読む人の権限で取り直す）
 */
export function recentReads(storage: ReadingStorage, userId: string, now: number): ReadPosition[] {
  if (isReadingOff(storage)) return [];
  return load(storage, userId, now).reads;
}

/**
 * 読み位置を残す。節がない（見出しより上にいる）ときは、同じ版なら前に読んだ節を残す（読み返しに先頭へ戻っただけで続きを失わない）。
 * 残せなくても読むことは続けられるので、知らせない
 */
export function recordRead(
  storage: ReadingStorage,
  userId: string,
  read: Omit<ReadPosition, 'at'>,
  now: number,
): void {
  if (isReadingOff(storage)) return;
  const records = load(storage, userId, now);
  const before = records.reads.find((item) => item.noteId === read.noteId);
  const heading = read.heading ?? (before?.revision === read.revision ? before.heading : null);
  const reads = [
    { ...read, heading, at: now },
    ...records.reads.filter((item) => item.noteId !== read.noteId),
  ].slice(0, READ_LIMIT);
  save(storage, { ...records, reads });
}

/** 古いタブから今の利用者の記録を消さないように、一覧では参照だけにする。 */
export function updatedSinceRead(
  storage: ReadingStorage | null,
  userId: string,
  noteId: string,
  publishedRevision: number | null | undefined,
  now: number,
): boolean {
  if (!storage || !publishedRevision || isReadingOff(storage)) return false;
  const read = load(storage, userId, now, false).reads.find((item) => item.noteId === noteId);
  return !!read && read.revision > 0 && read.revision < publishedRevision;
}

/** 直近の読み位置をすべて消す */
export function clearReads(storage: ReadingStorage, userId: string): void {
  save(storage, { ...load(storage, userId, 0), reads: [] });
}

/**
 * 読む画面に出す「続きから」の案内。どれも移るかは読む人が選び、画面は勝手に移らない。
 * updatedFrom: 前回読んだ版から公開し直されていれば、前回読んだ版の番号。
 * read: 前回読んでいた節の扱い（節へのリンクで着いたときと同じ決まり。版が違えば revised か missing で、同じ節とは決めつけない）。
 * 案内することがなければ null
 */
export interface ResumeOffer {
  updatedFrom: number | null;
  read: SectionLanding | null;
}

export function resumeOffer(
  read: ReadPosition | null,
  note: Pick<Note, 'id' | 'revision' | 'headings'>,
): ResumeOffer | null {
  const offer: ResumeOffer = {
    updatedFrom: read !== null && read.revision !== note.revision ? read.revision : null,
    read:
      read?.heading == null
        ? null
        : sectionLanding({ revision: read.revision, heading: read.heading }, note, null),
  };
  return offer.updatedFrom === null && offer.read === null ? null : offer;
}
