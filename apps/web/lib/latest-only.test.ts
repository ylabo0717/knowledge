import { describe, expect, it } from 'vitest';
import { latestOnly } from './latest-only';

/** 呼ばれた値を記録し、resolve を呼ぶまで返さない送り手 */
function slowSender() {
  const sent: string[] = [];
  const pending: (() => void)[] = [];
  const send = (value: string) =>
    new Promise<string>((resolve) => {
      sent.push(value);
      pending.push(() => resolve(`ok:${value}`));
    });
  const flush = async () => {
    // 次の送信がつながるまで待ちながら、返していない送信を返す
    for (let i = 0; i < 10; i++) {
      for (const resolve of pending.splice(0)) resolve();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  return { sent, send, flush };
}

describe('最後に選んだものだけを 1 本ずつ送る（latestOnly）', () => {
  it('送っている間に選び直すと、前の送信が返ってから最後の値だけを送り、結果も最後の分だけを返す', async () => {
    const { sent, send, flush } = slowSender();
    const save = latestOnly(send);
    const first = save('source');
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual(['source']);
    const second = save('live');
    const third = save('source');
    await flush();
    // 送っている間に選んだ live は送らず、最後の source だけを送る
    expect(sent).toEqual(['source', 'source']);
    expect(await first).toBeUndefined();
    expect(await second).toBeUndefined();
    expect(await third).toBe('ok:source');
  });

  it('同じ瞬間に続けて呼ぶと、最後の値だけを送る', async () => {
    const { sent, send, flush } = slowSender();
    const save = latestOnly(send);
    const first = save('live');
    const second = save('source');
    await flush();
    expect(sent).toEqual(['source']);
    expect(await first).toBeUndefined();
    expect(await second).toBe('ok:source');
  });

  it('前の送信が終わってから選べば、そのまま送って結果を返す', async () => {
    const { sent, send, flush } = slowSender();
    const save = latestOnly(send);
    const first = save('source');
    await flush();
    expect(await first).toBe('ok:source');
    const second = save('live');
    await flush();
    expect(await second).toBe('ok:live');
    expect(sent).toEqual(['source', 'live']);
  });

  it('前の送信が失敗しても、次の値を送る', async () => {
    let calls = 0;
    const save = latestOnly(async (value: string) => {
      calls++;
      if (calls === 1) throw new Error('落ちた');
      return value;
    });
    await expect(save('source')).rejects.toThrow('落ちた');
    expect(await save('live')).toBe('live');
  });
});
