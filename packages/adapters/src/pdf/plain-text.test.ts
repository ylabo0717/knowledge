import { describe, expect, it } from 'vitest';
import { decodePlainText } from './plain-text.ts';

const bytes = (...values: number[]) => Uint8Array.from(values);
const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const utf8 = (text: string) => new TextEncoder().encode(text);

/** 「部署,売上」と「①髙橋」。Windows の Excel が書く Shift_JIS（CP932） */
const SJIS_DEPT = bytes(0x95, 0x94, 0x8f, 0x90, 0x2c, 0x94, 0x84, 0x8f, 0xe3);
const SJIS_VENDOR = bytes(0x87, 0x40, 0xfb, 0xfc, 0x8b, 0xb4);

describe('decodePlainText', () => {
  it('BOM があれば、BOM の文字コードで読み、BOM は残さない', () => {
    expect(decodePlainText(concat(bytes(0xef, 0xbb, 0xbf), utf8('売上')))).toBe('売上');
    expect(decodePlainText(bytes(0xff, 0xfe, 0xf2, 0x58, 0x0a, 0x4e))).toBe('売上');
    expect(decodePlainText(bytes(0xfe, 0xff, 0x58, 0xf2, 0x4e, 0x0a))).toBe('売上');
  });

  it('UTF-8 の日本語と、英数字だけの文字を読む', () => {
    expect(decodePlainText(utf8('部署,売上\r\n営業,𠮷野'))).toBe('部署,売上\r\n営業,𠮷野');
    expect(decodePlainText(utf8('id,name'))).toBe('id,name');
    expect(decodePlainText(bytes())).toBe('');
  });

  it('Shift_JIS の CSV を、丸数字と「はしご高」のような Windows の文字も読む', () => {
    expect(decodePlainText(concat(SJIS_DEPT, latin1('\r\n'), SJIS_VENDOR))).toBe(
      '部署,売上\r\n①髙橋',
    );
    // 半角カタカナ（ﾃｽﾄ）
    expect(decodePlainText(concat(SJIS_DEPT, bytes(0xc3, 0xbd, 0xc4)))).toBe('部署,売上ﾃｽﾄ');
  });

  it('EUC-JP と ISO-2022-JP の日本語を読む', () => {
    // 「売上の表」
    expect(decodePlainText(bytes(0xc7, 0xe4, 0xbe, 0xe5, 0xa4, 0xce, 0xc9, 0xbd))).toBe('売上の表');
    expect(decodePlainText(latin1('\x1b$BGd>e$NI=\x1b(B (1)'))).toBe('売上の表 (1)');
  });

  it('一部が壊れた UTF-8 は、壊れたところだけを U+FFFD にして、ほかの文字コードとは読まない', () => {
    const log = utf8('接続に失敗しました。再接続を試みます。');
    expect(decodePlainText(concat(log, bytes(0xe3, 0x81)))).toBe(
      '接続に失敗しました。再接続を試みます。\ufffd',
    );
  });
});
