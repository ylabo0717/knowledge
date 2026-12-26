// @vitest-environment jsdom
import { NOTE_TITLE_MAX_LENGTH } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { htmlTitle, noteTitleFromHtml } from './file-paste';

/** jsdom の Blob は text() を持たないので、読むところだけを持つファイルを使う */
const file = (bytes: Uint8Array | string) =>
  ({
    text: async () => (typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)),
  }) as Blob;

describe('htmlTitle', () => {
  it('<title> の文字を、文字参照を戻し、空白と改行を 1 つにつめて返す', async () => {
    const html = '<!doctype html><title>\n  売上 &amp; 利益\n  の報告 </title><h1>見出し</h1>';
    expect(await htmlTitle(file(html))).toBe('売上 & 利益 の報告');
  });

  it('題がないか、UTF-8 でなくて読めなければ null', async () => {
    expect(await htmlTitle(file('<!doctype html><h1>見出し</h1>'))).toBeNull();
    const shiftJis = Uint8Array.from([...new TextEncoder().encode('<title>'), 0x82, 0xa0]);
    expect(await htmlTitle(file(shiftJis))).toBeNull();
  });
});

describe('noteTitleFromHtml', () => {
  it('ノートに題がないか、空白だけなら、HTML の題', () => {
    expect(noteTitleFromHtml('', '売上の報告')).toBe('売上の報告');
    expect(noteTitleFromHtml(' 　', '売上の報告')).toBe('売上の報告');
  });

  it('ノートに題があれば、書き換えないので null', () => {
    expect(noteTitleFromHtml('週報', '売上の報告')).toBeNull();
  });

  it('題の上限で切る。絵文字の途中で切れるなら、その絵文字ごと落とす', () => {
    const full = 'あ'.repeat(NOTE_TITLE_MAX_LENGTH);
    expect(noteTitleFromHtml('', full)).toBe(full);
    expect(noteTitleFromHtml('', `${full}い`)).toBe(full);
    const almost = 'あ'.repeat(NOTE_TITLE_MAX_LENGTH - 1);
    expect(noteTitleFromHtml('', `${almost}😀`)).toBe(almost);
  });
});
