import { latestOnly } from './latest-only';

/** 保存の結果。error が null なら通った */
type SaveResult = { error: unknown };

/**
 * 選んだ値をその場で保存する選択肢。続けて選び直しても、最後に選んだものだけを 1 本ずつ送る（latestOnly）。
 * 保存が通った値（追い越された保存が通った分も含む）を覚えておき、失敗したら revertTo にその値を返す。
 * 画面はそこへ選択を戻すので、同じ値を選び直して保存し直せる
 */
export function savedChoice<T, R extends SaveResult>(initial: T, save: (value: T) => Promise<R>) {
  let saved = initial;
  const send = latestOnly(async (value: T) => {
    const result = await save(value);
    if (result.error === null) saved = value;
    return result;
  });
  /** 選んだ。あとから選び直していれば undefined */
  return async (
    value: T,
  ): Promise<{ ok: true } | { ok: false; error: R['error']; revertTo: T } | undefined> => {
    const result = await send(value);
    if (result === undefined) return undefined;
    return result.error === null
      ? { ok: true }
      : { ok: false, error: result.error, revertTo: saved };
  };
}
