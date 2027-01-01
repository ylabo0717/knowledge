/**
 * テキスト（CSV を含む）のバイト列を、文字コードを見分けて文字にする。日本語のファイルは Shift_JIS（Windows の Excel が書く CSV）が多く、
 * 文字コードを書く場所もないので、中身から決める。BOM のない UTF-16 は受け付けない（中核の detectAttachmentType が断る）。
 * worker スレッドで動くので、TypeScript だけの書き方（enum など）は使わない
 */
export function decodePlainText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  // ISO-2022-JP は ASCII のバイトだけで書くので、UTF-8 としても正しい。先に、漢字に切り替える印（ESC $ @ か ESC $ B）を探す
  if (hasKanjiEscape(bytes)) {
    const text = decodeStrictly(bytes, 'iso-2022-jp');
    if (text !== null) return text;
  }
  const utf8 = new TextDecoder().decode(bytes);
  if (readsAsUtf8(utf8)) return utf8;
  // Shift_JIS の日本語は EUC-JP として正しいバイト列にならない。半角カタカナだけなら正しくなりうるので、かながあることも確かめる
  const eucJp = decodeStrictly(bytes, 'euc-jp');
  if (eucJp !== null && /[ぁ-んァ-ヶ]/u.test(eucJp)) return eucJp;
  return new TextDecoder('shift_jis').decode(bytes);
}

/** 正しくないバイト列があれば null */
function decodeStrictly(bytes: Uint8Array, encoding: string): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function hasKanjiEscape(bytes: Uint8Array): boolean {
  for (let at = bytes.indexOf(0x1b); at >= 0; at = bytes.indexOf(0x1b, at + 1)) {
    if (bytes[at + 1] === 0x24 && (bytes[at + 2] === 0x40 || bytes[at + 2] === 0x42)) return true;
  }
  return false;
}

/**
 * UTF-8 として読んだ文字が、もとから UTF-8 か。途中で切れたログのように一部だけ壊れていることがあるので、読めないところ（U+FFFD）が
 * 英数字以外の文字の 1 割までなら UTF-8 とする。Shift_JIS と EUC-JP の日本語は、ほとんどが読めないところになる
 */
function readsAsUtf8(text: string): boolean {
  let broken = 0;
  let others = 0;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code === 0xfffd) broken++;
    else if (code > 0x7f) others++;
  }
  return broken * 10 <= others;
}
