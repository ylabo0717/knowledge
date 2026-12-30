/**
 * PDF のビューア（/attachments/{ID}）で読んでいたページを同じタブの sessionStorage に残し、同じ添付を開き直したときにそのページから見せる。
 * 残すのは添付の ID とページの番号だけで、PDF の中身や描いた画像は残さない。
 * 開き直すたびに画面のサーバーが読めるかを確かめるので、いま読めない添付を残したもので見せることはない。
 * タブを閉じれば消える（共有の端末に、読んだ資料の記録を残さない）
 */

/** 残す添付の数。新しく残したものから残し、あふれた古いものは消す */
export const PDF_PAGE_LIMIT = 50;

const KEY = 'knowledge:pdf-pages';

interface StoredPage {
  id: string;
  page: number;
}

const isStoredPage = (value: unknown): value is StoredPage => {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && Number.isInteger(v.page) && (v.page as number) >= 1;
};

/** 残したページ。新しく残した順。壊れていれば（ほかの版の画面が書いたものなど）空 */
function storedPages(storage: Pick<Storage, 'getItem'>): StoredPage[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isStoredPage) : [];
  } catch {
    return [];
  }
}

/** id の添付で前に読んでいたページ（1 から数える）。残していなければ null */
export function readPdfPage(storage: Pick<Storage, 'getItem'>, id: string): number | null {
  return storedPages(storage).find((stored) => stored.id === id)?.page ?? null;
}

/**
 * id の添付でいま読んでいるページを残す。1 ページ目なら続きはないので残さず、前に残したページも消す（次は初めから開く）。
 * 残せなければ（容量の上限など）何もしない
 */
export function savePdfPage(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  id: string,
  page: number,
): void {
  const others = storedPages(storage).filter((stored) => stored.id !== id);
  const next = page > 1 ? [{ id, page }, ...others] : others;
  try {
    storage.setItem(KEY, JSON.stringify(next.slice(0, PDF_PAGE_LIMIT)));
  } catch {
    // 残せなくても読むのは止めない
  }
}

/**
 * いま読んでいるページ（1 から数える）。上端が線（line）より上にある最後のページで、まだどのページも線に届いていなければ 1 ページ目。
 * tops はページの順に並んだ上端の、画面の上からの距離
 */
export function pageAt(tops: readonly number[], line: number): number {
  const passed = tops.findLastIndex((top) => top <= line);
  return passed === -1 ? 1 : passed + 1;
}

/** 本文の「大きく表示」で指定したページがあれば、保存済みの続きより先に開く。 */
export function initialPdfPage(hash: string, saved: number | null, count: number): number {
  const requested = Number(/^#pdf-page-([1-9]\d*)$/.exec(hash)?.[1]);
  if (requested <= count) return requested;
  return saved !== null && saved <= count ? saved : 1;
}

// 保存を許可しない設定のブラウザーでは、sessionStorage を読むだけで例外になる。
export function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** スクロールの記録が再描画より先に届いたら、新しい幅でずれたページを保存しない。 */
export function pdfPositionAt(
  rects: readonly { top: number; height: number }[],
  line: number,
  width: number,
  renderedWidth: number,
) {
  if (width !== renderedWidth) return null;
  const page = pageAt(
    rects.map((rect) => rect.top),
    line,
  );
  const rect = rects[page - 1];
  return rect?.height ? { page, ratio: (line - rect.top) / rect.height } : null;
}

export function pdfPageStep(
  event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0;
  switch (event.key) {
    case 'ArrowRight':
    case 'PageDown':
      return 1;
    case 'ArrowLeft':
    case 'PageUp':
      return -1;
    default:
      return 0;
  }
}
