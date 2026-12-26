/**
 * 日本語の変換（IME）の中のキーか、変換を確定したキーか。
 * Safari は確定の Enter を変換の終わりのあとに isComposing を false にして送るので、変換のキーを表す keyCode 229 でも見分ける
 */
export const inConversion = (key: { isComposing: boolean; keyCode: number }): boolean =>
  key.isComposing || key.keyCode === 229;
