/**
 * フォームにいま書いてある値を、比べられる 1 つの文字列にする。送るときと応答が返ったときで比べて、
 * 待つ間に書き換えたかを見分ける（送った分しか保存されていないので、書き換えていれば保存済みにせず、欄も空にしない）
 */
export const writtenIn = (form: HTMLFormElement): string =>
  JSON.stringify([...new FormData(form)].map(([name, value]) => [name, String(value)]));
