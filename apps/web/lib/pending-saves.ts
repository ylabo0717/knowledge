/**
 * ログアウトとゴミ箱へ移す前に済ませる保存。ログアウトでセッションが消えたあとは保存が 401 になり、
 * ページを離れるときの保存（keepalive）も失敗を知らせられないので、ログアウトのボタンは保存が済むのを待ってから API を呼ぶ。
 * ゴミ箱へ移したノートも書き込めないので、「ゴミ箱へ移す」はそのノートの保存だけを待つ（ほかのノートの保存の失敗に巻き込まれない）。
 * 版の復元は下書きを置き換えるので、いまの下書きが履歴に残るよう、そのノートの保存を待つ。
 * 待つものは 2 つ。書く画面がまだ保存していない入力（registerPendingSave。離れたあとも、保存できるまで残る）と、
 * 送っている最中の保存（trackSave）。後者は登録を解いたあとも残り、返ったあとに残りの入力を続けて送ることがある。
 * どちらも、どのノートの保存か（作る前は null）を添えて登録する
 */
const saves = new Map<
  () => Promise<boolean>,
  { noteId: () => string | null; open: () => boolean }
>();
const inFlight = new Map<Promise<boolean>, string | null>();

/**
 * 書く画面の入力を保存し終えるのを待つ関数を登録する。関数は保存できたら true を返す。
 * noteId は、いま書いているノートの ID（作る前は null）、open は、その書く画面がいま出ているかを返す。登録を解く関数を返す
 */
export function registerPendingSave(
  save: () => Promise<boolean>,
  noteId: () => string | null,
  open: () => boolean = () => true,
): () => void {
  saves.set(save, { noteId, open });
  return () => {
    saves.delete(save);
  };
}

/** 保存が済むのを待っている操作の数 */
let waits = 0;
const waitListeners = new Set<() => void>();

/** 操作（「書く」・ゴミ箱へ移す・ログアウトなど）が、保存と添付が済むのを待っているか */
export const waitingForSaves = (): boolean => waits > 0;

/** waitingForSaves が変わるたびに listener を呼ぶ（app/waiting-for-saves.tsx）。やめる関数を返す */
export function watchWaitingForSaves(listener: () => void): () => void {
  waitListeners.add(listener);
  return () => {
    waitListeners.delete(listener);
  };
}

/** 操作を待たせている間の印を付けて待つ */
async function heldUp(wait: Promise<boolean>): Promise<boolean> {
  const count = (change: number) => {
    waits += change;
    for (const listener of waitListeners) listener();
  };
  count(1);
  try {
    return await wait;
  } finally {
    count(-1);
  }
}

/** 送った保存を、返るまで待つ対象にする。保存できたら true になる Promise と、どのノートの保存か（作成は null）を渡し、Promise をそのまま返す */
export function trackSave(save: Promise<boolean>, noteId: string | null): Promise<boolean> {
  inFlight.set(save, noteId);
  void save.then(() => inFlight.delete(save));
  return save;
}

/**
 * 登録した書く画面の保存と、送っている最中の保存（返ってから続けて送ったものも）を待つ。1 つでも保存できなければ false。
 * noteId を渡すとそのノートの保存だけを、渡さなければ（ログアウト）すべてを待つ
 */
export const settlePendingSaves = (noteId?: string): Promise<boolean> => heldUp(settle(noteId));

async function settle(noteId?: string): Promise<boolean> {
  const waited = (id: string | null) => noteId === undefined || id === noteId;
  const pending = [...saves].filter(([, { noteId }]) => waited(noteId())).map(([save]) => save());
  const ok = (await Promise.all(pending)).every(Boolean);
  return (await settleSentSaves(waited)) && ok;
}

/** waited に当たるノートの、送っている最中の保存（返ってから続けて送ったものも）を待つ。1 つでも保存できなければ false */
async function settleSentSaves(waited: (noteId: string | null) => boolean): Promise<boolean> {
  let ok = true;
  for (;;) {
    const sent = [...inFlight].filter(([, id]) => waited(id)).map(([save]) => save);
    if (sent.length === 0) return ok;
    ok = (await Promise.all(sent)).every(Boolean) && ok;
  }
}

/**
 * noteId のノートの送っている最中の保存が返ってから、read で読む。戻る・進むでまた出た書く画面が使う。離れた書く画面は、離れるときに
 * 残りの入力を送るので、待たずに読むとその保存の前の下書きが返ることがある。保存できたかによらず読み、開いている書く画面には保存させない
 */
export async function readAfterSentSaves<T>(noteId: string, read: () => Promise<T>): Promise<T> {
  await settleSentSaves((id) => id === noteId);
  return read();
}

/**
 * 開いている書く画面（registerPendingSave）の保存だけを待つ。1 つでも保存できなければ false。
 * ヘッダーの「書く」が、いまの原稿を新しい原稿に替える前に使う。替えると保存できていない入力が画面から消えるため。
 * 離れた書く画面の原稿は替えないので、その画面の保存は待たない
 */
export function settleOpenEditors(): Promise<boolean> {
  const pending = [...saves].filter(([, { open }]) => open()).map(([save]) => save());
  return heldUp(Promise.all(pending).then((saved) => saved.every(Boolean)));
}
