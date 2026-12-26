import { describe, expect, it } from 'vitest';
import { newestRead } from './newest-read';

/** 読んだ回数を数え、返す値をテストが決めるまで返さない読み手 */
function manualReader() {
  const pending: { resolve: (value: string) => void; reject: (error: Error) => void }[] = [];
  const read = () =>
    new Promise<string>((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  return { pending, read };
}

/** 返した応答の後始末（then の中の処理）が済むまで待つ */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('読み始めた順で新しい応答だけを出す読み込み（newestRead）', () => {
  it('呼ぶたびに読み直す。前の読み込みが済んでいても、まだ返っていなくても', async () => {
    const { pending, read } = manualReader();
    const shown: string[] = [];
    const load = newestRead(
      read,
      (value) => shown.push(value),
      () => shown.push('failed'),
    );
    load();
    pending[0]?.resolve('一覧 1');
    await settle();
    load();
    load();
    expect(pending).toHaveLength(3);
    pending[2]?.resolve('一覧 3');
    await settle();
    expect(shown).toEqual(['一覧 1', '一覧 3']);
  });

  it('あとから読み始めたものが先に返ったら、前に読み始めたものの応答では上書きしない', async () => {
    const { pending, read } = manualReader();
    const shown: string[] = [];
    const load = newestRead(
      read,
      (value) => shown.push(value),
      () => shown.push('failed'),
    );
    load();
    load();
    pending[1]?.resolve('新しい一覧');
    await settle();
    pending[0]?.resolve('古い一覧');
    await settle();
    expect(shown).toEqual(['新しい一覧']);
  });

  it('前に読み始めたものが先に返ったら、それを出しておき、あとの応答で置き換える', async () => {
    const { pending, read } = manualReader();
    const shown: string[] = [];
    const load = newestRead(
      read,
      (value) => shown.push(value),
      () => shown.push('failed'),
    );
    load();
    load();
    pending[0]?.resolve('先読みの一覧');
    await settle();
    pending[1]?.reject(new Error('読めない'));
    await settle();
    expect(shown).toEqual(['先読みの一覧', 'failed']);
  });
});
