import { describe, expect, it } from 'vitest';
import {
  readAfterSentSaves,
  registerPendingSave,
  settleOpenEditors,
  settlePendingSaves,
  trackSave,
} from './pending-saves';

/** 作る前の書く画面（どのノートの保存でもない） */
const noNote = () => null;

describe('ログアウトの前に保存を済ませる', () => {
  it('保存を待つものがなければ、すぐ済んだことにする', async () => {
    expect(await settlePendingSaves()).toBe(true);
  });

  it('登録したすべての保存が済むまで待ち、どれも済めば true', async () => {
    const order: string[] = [];
    const unregisterA = registerPendingSave(async () => {
      await new Promise((r) => setTimeout(r, 10));
      order.push('a');
      return true;
    }, noNote);
    const unregisterB = registerPendingSave(async () => {
      order.push('b');
      return true;
    }, noNote);
    expect(await settlePendingSaves()).toBe(true);
    expect(order.sort()).toEqual(['a', 'b']);
    unregisterA();
    unregisterB();
  });

  it('1 つでも保存できなければ false', async () => {
    const unregisterA = registerPendingSave(async () => true, noNote);
    const unregisterB = registerPendingSave(async () => false, noNote);
    expect(await settlePendingSaves()).toBe(false);
    unregisterA();
    unregisterB();
  });

  it('登録を解いたものは待たない', async () => {
    const unregister = registerPendingSave(async () => false, noNote);
    unregister();
    expect(await settlePendingSaves()).toBe(true);
  });

  it('送っている最中の保存を待つ（書く画面を離れて登録を解いたあとに残った保存も）', async () => {
    let finish: (saved: boolean) => void = () => {};
    trackSave(new Promise((resolve) => (finish = resolve)), 'a');
    let settled = false;
    const settling = settlePendingSaves().then((ok) => {
      settled = true;
      return ok;
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);
    finish(true);
    expect(await settling).toBe(true);
  });

  it('保存が返ってから続けて送った保存も待ち、それが失敗すれば false', async () => {
    let chained: Promise<boolean> | null = null;
    trackSave(
      Promise.resolve().then(() => {
        // 返ったときに残りの入力を送る（autosave の flush）
        chained = trackSave(new Promise((r) => setTimeout(() => r(false), 10)), 'a');
        return true;
      }),
      'a',
    );
    expect(await settlePendingSaves()).toBe(false);
    expect(chained).not.toBeNull();
  });

  it('済んだ保存は次のログアウトでは待たない', async () => {
    trackSave(Promise.resolve(false), 'a');
    await settlePendingSaves();
    expect(await settlePendingSaves()).toBe(true);
  });
});

describe('ゴミ箱へ移す前に、そのノートの保存だけを済ませる', () => {
  it('ほかのノートの送っている最中の保存は待たず、失敗しても巻き込まれない', async () => {
    let finishA: (saved: boolean) => void = () => {};
    const a = trackSave(new Promise((resolve) => (finishA = resolve)), 'a');
    expect(await settlePendingSaves('b')).toBe(true);
    finishA(false);
    await a;
  });

  it('そのノートの送っている最中の保存（返ってから続けて送ったものも）を待ち、失敗すれば false', async () => {
    trackSave(
      Promise.resolve().then(() => {
        trackSave(Promise.resolve(false), 'b');
        return true;
      }),
      'b',
    );
    expect(await settlePendingSaves('b')).toBe(false);
  });

  it('登録した書く画面のうち、いまそのノートを書いているものだけを待つ', async () => {
    let writing: string | null = null;
    const unregisterA = registerPendingSave(
      async () => false,
      () => 'a',
    );
    const unregisterB = registerPendingSave(
      async () => true,
      () => writing,
    );
    // 作る前の書く画面は、どのノートの保存でもない
    expect(await settlePendingSaves('b')).toBe(true);
    writing = 'b';
    expect(await settlePendingSaves('b')).toBe(true);
    expect(await settlePendingSaves('a')).toBe(false);
    unregisterA();
    unregisterB();
  });

  it('ログアウトは、どのノートの保存も待つ', async () => {
    let finishA: (saved: boolean) => void = () => {};
    let finishB: (saved: boolean) => void = () => {};
    trackSave(new Promise((resolve) => (finishA = resolve)), 'a');
    trackSave(new Promise((resolve) => (finishB = resolve)), 'b');
    const settling = settlePendingSaves();
    finishA(true);
    finishB(false);
    expect(await settling).toBe(false);
  });
});

describe('「書く」で新しい原稿に替える前に、開いている書く画面の保存を済ませる（settleOpenEditors）', () => {
  it('開いている書く画面がなければ、すぐ済んだことにする', async () => {
    expect(await settleOpenEditors()).toBe(true);
  });

  it('開いている書く画面の保存を待ち、保存できなければ false', async () => {
    const unregisterA = registerPendingSave(async () => true, noNote);
    expect(await settleOpenEditors()).toBe(true);
    const unregisterB = registerPendingSave(
      async () => false,
      () => 'b',
    );
    expect(await settleOpenEditors()).toBe(false);
    unregisterA();
    unregisterB();
  });

  it('離れた書く画面が送っている最中の保存は待たず、その失敗でも断らない（離れた画面の原稿は替えないので）', async () => {
    let finish: (saved: boolean) => void = () => {};
    const sending = trackSave(new Promise((resolve) => (finish = resolve)), 'a');
    trackSave(Promise.resolve(false), 'b');
    expect(await settleOpenEditors()).toBe(true);
    finish(true);
    await sending;
  });
});

/** テストが resolve を呼ぶまで返らない保存 */
function heldSave() {
  let resolve: (saved: boolean) => void = () => {};
  const promise = new Promise<boolean>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** 返った保存を待っていた処理が、進めるところまで進むのを待つ */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('そのノートの送っている最中の保存のあとに読む（readAfterSentSaves）', () => {
  it('離れた書く画面が送った保存（返ってから続けて送ったものも）がすべて返ってから読む', async () => {
    const first = heldSave();
    const second = heldSave();
    let read = false;
    trackSave(
      first.promise.then((ok) => {
        trackSave(second.promise, 'a');
        return ok;
      }),
      'a',
    );
    const reading = readAfterSentSaves('a', async () => {
      read = true;
    });
    await settled();
    expect(read).toBe(false);
    first.resolve(true);
    await settled();
    expect(read).toBe(false);
    second.resolve(true);
    await reading;
    expect(read).toBe(true);
  });

  it('保存できなくても読む。ほかのノートの保存は待たず、開いている書く画面にも保存させない', async () => {
    const other = heldSave();
    trackSave(other.promise, 'b');
    trackSave(Promise.resolve(false), 'a');
    let asked = false;
    const unregister = registerPendingSave(
      async () => (asked = true),
      () => 'a',
    );
    expect(await readAfterSentSaves('a', async () => '下書き')).toBe('下書き');
    expect(asked).toBe(false);
    unregister();
    other.resolve(true);
  });
});
