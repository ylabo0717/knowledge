import { describe, expect, it } from 'vitest';
import { savedChoice } from './saved-choice';

/** 呼ばれた値を記録し、テストが答えるまで返さない保存 */
function manualSave() {
  const sent: string[] = [];
  const waiting: ((ok: boolean) => void)[] = [];
  const save = (value: string) =>
    new Promise<{ error: string | null }>((resolve) => {
      sent.push(value);
      waiting.push((ok) => resolve({ error: ok ? null : '失敗' }));
    });
  /** いちばん古い保存に答え、続く送信がつながるまで待つ */
  const answer = async (ok: boolean) => {
    waiting.shift()?.(ok);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return { sent, save, answer, settle };
}

describe('その場で保存する選択肢（savedChoice）', () => {
  it('通れば ok', async () => {
    const t = manualSave();
    const choose = savedChoice<string, { error: string | null }>('s', t.save);
    const result = choose('b');
    await t.settle();
    await t.answer(true);
    expect(await result).toEqual({ ok: true });
  });

  it('続けて選び直して両方失敗したら、押す前の画面の値ではなく、保存されている値に戻す', async () => {
    const t = manualSave();
    const choose = savedChoice<string, { error: string | null }>('s', t.save);
    const first = choose('b');
    await t.settle();
    const second = choose('c');
    await t.answer(false);
    await t.answer(false);
    expect(t.sent).toEqual(['b', 'c']);
    expect(await first).toBeUndefined();
    expect(await second).toEqual({ ok: false, error: '失敗', revertTo: 's' });
  });

  it('追い越された保存が通っていれば、そのあとの失敗ではその値に戻す', async () => {
    const t = manualSave();
    const choose = savedChoice<string, { error: string | null }>('s', t.save);
    choose('b');
    await t.settle();
    const second = choose('c');
    await t.answer(true);
    await t.answer(false);
    expect(await second).toEqual({ ok: false, error: '失敗', revertTo: 'b' });
  });
});
