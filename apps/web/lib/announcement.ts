import { bareUrlBeforeCjk } from '@knowledge/contract';
import { type Announcement, browserApi } from './api';
import { newestRead } from './newest-read';

/** だれが、どのお知らせを閉じたかを、この端末に 1 人分だけ覚えておく名前 */
const CLOSED_KEY = 'closed-announcement';

/** userId の人がこの端末で閉じたお知らせの id。ほかの人の記録（ログアウトせずに離れた）は、閉じていないとみなす */
function storedClosed(userId: string): string | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(CLOSED_KEY) ?? 'null');
    return stored?.userId === userId && typeof stored.id === 'string' ? stored.id : null;
  } catch {
    return null;
  }
}

/** 閉じた記録を消す（ログアウト）。共有の端末で、次の人にもお知らせを出す */
export function forgetClosedAnnouncement(): void {
  try {
    window.localStorage.removeItem(CLOSED_KEY);
  } catch {
    // 使えなければ、もともと残っていない
  }
}

/** お知らせと、読んだ人。閉じた記録を、読んだ人ごとに照らし合わせる */
export type ReaderAnnouncement = Announcement & { userId: string };

const isSame = (a: ReaderAnnouncement | null, b: ReaderAnnouncement | null) =>
  a?.id === b?.id && a?.userId === b?.userId;

/**
 * 全員へのお知らせの置き場。読めなければ（ログインしていない、届かない）、前に読んだものを残す。
 * 閉じたお知らせは、文の変更や再掲載で id が新しくなるまで、閉じた人にはこの端末では出さない
 */
function createAnnouncement() {
  let current: ReaderAnnouncement | null = null;
  let closed: ReaderAnnouncement | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    /** いま見せるお知らせ。なければ null */
    get: () =>
      current === null || isSame(current, closed) || current.id === storedClosed(current.userId)
        ? null
        : current,
    close(announcement: ReaderAnnouncement): void {
      const { userId, id } = announcement;
      closed = announcement;
      try {
        // ほかのタブで、より新しいお知らせを先に閉じていれば、その記録を残す（id は新しいほど大きい UUIDv7）
        if ((storedClosed(userId) ?? '') < id) {
          window.localStorage.setItem(CLOSED_KEY, JSON.stringify({ userId, id }));
        }
      } catch {
        // 覚えられなければ、次に開いたときにまた出す
      }
      notify();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      // ほかのタブで閉じたら、このタブでも消す
      window.addEventListener('storage', listener);
      return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', listener);
      };
    },
    reread: newestRead(
      async () => {
        const { announcement } = await browserApi.announcement();
        if (announcement === null) return null;
        return { ...announcement, userId: (await browserApi.me.get()).id };
      },
      (announcement) => {
        if (isSame(announcement, current) && announcement?.expiresAt === current?.expiresAt) return;
        current = announcement;
        notify();
      },
      () => {},
    ),
  };
}

/** このページのお知らせ。画面の隅に出し、管理画面で変えたら読み直す */
export const siteAnnouncement = createAnnouncement();

/** 文を、URL とそれ以外に分ける。URL は奇数番目。URL の終わりは、ノートの本文に書いた URL と同じ決まりで見分ける */
export function splitUrls(text: string): string[] {
  const parts: string[] = [];
  const candidates = /https?:\/\/[^\s<>]+/g;
  let rest = 0;
  for (let found = candidates.exec(text); found !== null; found = candidates.exec(text)) {
    // 空白か文の終わりで終わる URL も、続く文があるときと同じく終わりの句読点を除く
    const url = bareUrlBeforeCjk(`${found[0]}。`);
    // 空白を挟まずに続く文の中の URL も探す
    candidates.lastIndex = found.index + (url ?? 'http://').length;
    if (url === undefined) continue;
    parts.push(text.slice(rest, found.index), url);
    rest = candidates.lastIndex;
  }
  return [...parts, text.slice(rest)];
}
